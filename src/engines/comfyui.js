"use strict";

// ComfyUI image adapter (docs/SPEC.md §6.2).
//
// Public surface:
//   listModels(engine) -> { models: [{ id, name }] }
//       Best-effort GET <base>/object_info/CheckpointLoaderSimple; checkpoint names come from
//       CheckpointLoaderSimple.input.required.ckpt_name[0]. Any failure yields { models: [] }.
//   generate({ engine, prompt, negative, width, height, seed, steps, workflowJson, timeoutMs })
//       POST <base>/prompt { prompt: <graph>, client_id: "jackfield-<random>" } -> prompt_id;
//       poll GET <base>/history/<prompt_id> every POLL_INTERVAL_MS until timeoutMs;
//       fetch the first output image via GET <base>/view?filename=&subfolder=&type=
//       -> { image: Buffer, mime, width, height, seed }.
//
// Workflow templates — token substitution rule:
//   - workflowJson is JSON text. Tokens are replaced in one pass over that text, so token-like
//     words inside the user's prompt or negative prompt are never substituted again.
//   - {{PROMPT}} and {{NEGATIVE}} belong INSIDE a JSON string, for example:
//         "text": "{{PROMPT}}"
//     They are replaced with the JSON-escaped string content, i.e.
//     JSON.stringify(value).slice(1, -1), so quotes, backslashes, newlines and unicode survive.
//   - {{WIDTH}}, {{HEIGHT}}, {{SEED}} and {{STEPS}} are numbers and must be written UNQUOTED:
//         "width": {{WIDTH}}, "height": {{HEIGHT}}, "seed": {{SEED}}, "steps": {{STEPS}}
//     They are replaced with plain integer text. Writing "{{SEED}}" in quotes would leave a
//     JSON string after substitution, which ComfyUI's numeric inputs reject.
//   - The substituted text must parse as a JSON object; otherwise the error is exactly
//     "workflowJson is not valid after substitution".
//   - The parsed graph must contain a SaveImage-style output node (a node whose class_type
//     mentions save, preview, output or combine, e.g. SaveImage, PreviewImage, Image Save,
//     VHS_VideoCombine). Otherwise generate() fails before POST /prompt.
//
// Requests go through the shared engine HTTP helpers (./http.js) when they are available;
// the local fallback below mirrors that contract (joinUrl, fetchJson, fetchBuffer with
// per-request timeoutMs) so the adapter also works on its own.

const crypto = require("node:crypto");

const DEFAULT_LIST_TIMEOUT_MS = 4000;
const DEFAULT_GENERATE_TIMEOUT_MS = 60000;
const POLL_INTERVAL_MS = 450;
const LABEL = "ComfyUI";
const TOKEN_RE = /\{\{(PROMPT|NEGATIVE|WIDTH|HEIGHT|SEED|STEPS)\}\}/g;
const OUTPUT_NODE_RE = /(save|preview|output|combine)/i;

let sharedHttp = null;
try {
  const mod = require("./http.js");
  if (mod && typeof mod === "object") sharedHttp = mod;
} catch {
  sharedHttp = null;
}

// ---------------------------------------------------------------------------
// HTTP helpers (shared ./http.js when present, local fallback otherwise)

function joinUrl(base, pathPart) {
  const root = String(base == null ? "" : base).trim().replace(/\/+$/, "");
  if (sharedHttp && typeof sharedHttp.joinUrl === "function") {
    try {
      return sharedHttp.joinUrl(root, pathPart);
    } catch {
      // fall through to the local join
    }
  }
  return root + "/" + String(pathPart).replace(/^\/+/, "");
}

function isWrapper(value, key) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Buffer.isBuffer(value)) return false;
  if (!(key in value)) return false;
  return "status" in value || "statusCode" in value || "headers" in value || "ok" in value;
}

function unwrapJson(value) {
  if (isWrapper(value, "data")) return value.data;
  if (isWrapper(value, "json")) return value.json;
  if (isWrapper(value, "body")) return value.body;
  return value;
}

function normalizeMime(value) {
  if (typeof value !== "string") return "";
  return value.split(";")[0].trim().toLowerCase();
}

function headerContentType(headers) {
  if (!headers) return "";
  if (typeof headers.get === "function") {
    const got = headers.get("content-type");
    return typeof got === "string" ? got : "";
  }
  const raw = headers["content-type"] !== undefined ? headers["content-type"] : headers["Content-Type"];
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
  return "";
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  return null;
}

function timeoutError(timeoutMs) {
  const err = new Error(LABEL + " timed out after " + timeoutMs + " ms");
  err.code = "ETIMEDOUT";
  return err;
}

function isTimeoutLike(err) {
  return !!(
    err &&
    (err.code === "ETIMEOUT" ||
      err.code === "ETIMEDOUT" ||
      (typeof err.message === "string" && /timed?\s*out|timeout|did not answer within|abort/i.test(err.message)))
  );
}

// Shared ./http.js helpers produce their own short messages; reshape timeouts, connection
// failures and HTTP errors so both paths read the same and HTML error pages are never echoed.
function normalizeSharedError(err, timeoutMs) {
  if (!err || typeof err !== "object") return new Error(String(err));
  const message = typeof err.message === "string" ? err.message : "";
  if (isTimeoutLike(err)) return timeoutError(timeoutMs);
  if (err.code === "ECONNREFUSED" || /^Could not reach\b/i.test(message)) return networkError(err);
  if (typeof err.status === "number") {
    const match = /HTTP\s+(\d{3})(?::\s*([\s\S]*))?$/i.exec(message);
    if (match) {
      const raw = (match[2] || "").trim();
      const detail = /^<(!doctype|html)/i.test(raw) ? "" : cleanDetail(raw);
      return new Error(LABEL + " returned HTTP " + err.status + (detail ? ": " + detail : ""));
    }
  }
  return err instanceof Error ? err : new Error(message || "Request failed");
}

function networkError(err) {
  const cause = err && err.cause ? err.cause : null;
  const code = (cause && cause.code) || (err && err.code) || "";
  if (code === "ECONNREFUSED") return new Error("Could not reach " + LABEL + " (connection refused)");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new Error("Could not reach " + LABEL + " (host not found)");
  if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") return new Error("Connection to " + LABEL + " was closed unexpectedly");
  if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") return new Error(LABEL + " timed out while connecting");
  return new Error("Could not reach " + LABEL);
}

function cleanDetail(text, max) {
  if (typeof text !== "string") return "";
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const limit = typeof max === "number" && max > 3 ? max : 240;
  return cleaned.length > limit ? cleaned.slice(0, limit - 3) + "..." : cleaned;
}

function extractErrorDetail(payload) {
  if (!payload) return "";
  if (typeof payload === "string") return cleanDetail(payload);
  if (typeof payload !== "object") return "";
  for (const candidate of [payload.error, payload.message, payload.detail]) {
    if (typeof candidate === "string" && candidate.trim()) return cleanDetail(candidate);
    if (candidate && typeof candidate === "object" && typeof candidate.message === "string" && candidate.message.trim()) {
      return cleanDetail(candidate.message);
    }
  }
  return "";
}

function statusError(status, statusText, payload) {
  const detail = extractErrorDetail(payload);
  let message = LABEL + " returned HTTP " + status;
  if (detail && !/^<(!doctype|html)/i.test(detail)) message += ": " + detail;
  else if (!detail && typeof statusText === "string" && statusText.trim()) message += " " + cleanDetail(statusText);
  return new Error(message);
}

async function localFetch(url, opts) {
  const timeoutMs = opts.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: opts.method || "GET",
      headers: opts.headers,
      body: opts.body,
      signal: controller.signal,
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    return { res, buffer };
  } catch (err) {
    if (controller.signal.aborted) throw timeoutError(timeoutMs);
    throw networkError(err);
  } finally {
    clearTimeout(timer);
  }
}

async function localFetchJson(url, opts) {
  const { res, buffer } = await localFetch(url, opts);
  const text = buffer.toString("utf8").trim();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      if (res.ok) throw new Error(LABEL + " returned an invalid JSON response");
      payload = null;
    }
  }
  if (!res.ok) throw statusError(res.status, res.statusText, payload);
  return payload;
}

async function fetchJson(url, opts) {
  if (sharedHttp && typeof sharedHttp.fetchJson === "function") {
    try {
      const out = await sharedHttp.fetchJson(url, {
        method: opts.method || "GET",
        headers: opts.headers,
        body: opts.body,
        timeoutMs: opts.timeoutMs,
        label: LABEL,
      });
      return unwrapJson(out);
    } catch (err) {
      // A TypeError usually means the helper rejected the call shape; the local path then
      // produces the adapter's own short error message.
      if (!(err instanceof TypeError)) throw normalizeSharedError(err, opts.timeoutMs);
    }
  }
  return localFetchJson(url, opts);
}

async function localFetchBuffer(url, opts) {
  const { res, buffer } = await localFetch(url, opts);
  if (!res.ok) {
    let payload = null;
    const text = buffer.toString("utf8").trim();
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    throw statusError(res.status, res.statusText, payload);
  }
  return { buffer, mime: normalizeMime(headerContentType(res.headers)) };
}

async function fetchBuffer(url, opts) {
  if (sharedHttp && typeof sharedHttp.fetchBuffer === "function") {
    try {
      const out = await sharedHttp.fetchBuffer(url, {
        method: opts.method || "GET",
        headers: opts.headers,
        timeoutMs: opts.timeoutMs,
        label: LABEL,
      });
      let buffer = toBuffer(out);
      let mime = "";
      if (!buffer && out && typeof out === "object") {
        buffer = toBuffer(out.buffer) || toBuffer(out.data) || toBuffer(out.body);
        mime = normalizeMime(out.mime || out.contentType || headerContentType(out.headers));
      }
      if (buffer) return { buffer, mime };
      // Unrecognized return shape: fall back to the local fetch below.
    } catch (err) {
      if (!(err instanceof TypeError)) throw normalizeSharedError(err, opts.timeoutMs);
    }
  }
  return localFetchBuffer(url, opts);
}

// ---------------------------------------------------------------------------
// helpers

function engineBase(engine) {
  const url = typeof engine === "string" ? engine : engine && typeof engine === "object" ? engine.url : null;
  if (typeof url !== "string" || url.trim() === "") throw new Error(LABEL + " engine URL is missing");
  return url.trim().replace(/\/+$/, "");
}

function toInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function resolveTimeout(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jsonStringContent(value) {
  return JSON.stringify(value == null ? "" : String(value)).slice(1, -1);
}

/**
 * Replace {{PROMPT}}, {{NEGATIVE}}, {{WIDTH}}, {{HEIGHT}}, {{SEED}} and {{STEPS}} in workflow
 * JSON text in a single pass. Text tokens become JSON-escaped string content (use them inside
 * quotes); numeric tokens become plain integer text (use them unquoted).
 */
function substituteWorkflow(workflowJson, values) {
  if (typeof workflowJson !== "string") throw new Error("workflowJson is required");
  const v = values && typeof values === "object" ? values : {};
  const replacements = {
    PROMPT: jsonStringContent(v.prompt),
    NEGATIVE: jsonStringContent(v.negative),
    WIDTH: String(toInt(v.width, 768)),
    HEIGHT: String(toInt(v.height, 512)),
    SEED: String(toInt(v.seed, -1)),
    STEPS: String(toInt(v.steps, 20)),
  };
  return workflowJson.replace(TOKEN_RE, (match, name) => replacements[name]);
}

function buildWorkflowGraph(workflowJson, values) {
  if (typeof workflowJson !== "string" || workflowJson.trim() === "") {
    throw new Error(LABEL + " workflowJson is required");
  }
  const text = substituteWorkflow(workflowJson, values);
  let graph;
  try {
    graph = JSON.parse(text);
  } catch {
    throw new Error("workflowJson is not valid after substitution");
  }
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) {
    throw new Error("workflowJson must describe a ComfyUI workflow object");
  }
  if (!hasOutputNode(graph)) {
    throw new Error(LABEL + " workflow has no SaveImage-style output node (add a SaveImage node to the template)");
  }
  return graph;
}

/**
 * True when the graph has at least one output-style node (class_type mentioning save, preview,
 * output or combine). Catches templates that would run in ComfyUI but never store an image.
 */
function hasOutputNode(graph) {
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) return false;
  for (const node of Object.values(graph)) {
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;
    if (typeof node.class_type === "string" && OUTPUT_NODE_RE.test(node.class_type)) return true;
  }
  return false;
}

function checkpointNames(payload) {
  const loader = payload && typeof payload === "object" ? payload.CheckpointLoaderSimple : null;
  const input = loader && typeof loader === "object" ? loader.input : null;
  const required = input && typeof input === "object" ? input.required : null;
  const ckpt = required && typeof required === "object" ? required.ckpt_name : null;
  const names = Array.isArray(ckpt) ? ckpt[0] : null;
  if (!Array.isArray(names)) return [];
  const out = [];
  for (const name of names) {
    if (typeof name === "string" && name.trim() !== "") out.push(name.trim());
  }
  return out;
}

function extractComfyMessage(status) {
  const messages = status && Array.isArray(status.messages) ? status.messages : [];
  let fallback = "";
  for (const item of messages) {
    if (!Array.isArray(item)) continue;
    const kind = item[0];
    const detail = item[1];
    if (!detail || typeof detail !== "object") continue;
    const text =
      (typeof detail.exception_message === "string" && detail.exception_message.trim()) ||
      (typeof detail.message === "string" && detail.message.trim()) ||
      (typeof detail.exception_type === "string" && detail.exception_type.trim()) ||
      "";
    if (!text) continue;
    if (kind === "execution_error") return cleanDetail(text);
    if (!fallback) fallback = cleanDetail(text);
  }
  return fallback;
}

function firstNodeError(nodeErrors) {
  if (!nodeErrors || typeof nodeErrors !== "object") return "";
  for (const node of Object.values(nodeErrors)) {
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node.errors) && node.errors.length > 0) {
      const first = node.errors[0];
      const text = first && (first.message || first.details);
      if (typeof text === "string" && text.trim()) return cleanDetail(text);
    }
    if (typeof node.message === "string" && node.message.trim()) return cleanDetail(node.message);
  }
  return "";
}

/**
 * Choose the image to download from a history entry's outputs: the first image with
 * type "output", otherwise the first image of any type.
 */
function pickImage(outputs) {
  if (!outputs || typeof outputs !== "object") return null;
  const candidates = [];
  for (const node of Object.values(outputs)) {
    if (!node || typeof node !== "object" || !Array.isArray(node.images)) continue;
    for (const image of node.images) {
      if (image && typeof image === "object" && typeof image.filename === "string" && image.filename.trim() !== "") {
        candidates.push(image);
      }
    }
  }
  if (candidates.length === 0) return null;
  return candidates.find((image) => image.type === "output") || candidates[0];
}

// ---------------------------------------------------------------------------
// public API

async function listModels(engine) {
  try {
    const base = engineBase(engine);
    const payload = await fetchJson(joinUrl(base, "/object_info/CheckpointLoaderSimple"), {
      method: "GET",
      headers: { Accept: "application/json" },
      timeoutMs: DEFAULT_LIST_TIMEOUT_MS,
    });
    const models = checkpointNames(payload).map((name) => ({ id: name, name }));
    return { models };
  } catch {
    return { models: [] };
  }
}

async function generate(options) {
  const o = options && typeof options === "object" ? options : {};
  const base = engineBase(o.engine);
  const timeoutMs = resolveTimeout(o.timeoutMs, DEFAULT_GENERATE_TIMEOUT_MS);
  const deadline = Date.now() + timeoutMs;
  const prompt = o.prompt == null ? "" : String(o.prompt);
  const negative = o.negative == null ? "" : String(o.negative);
  const width = toInt(o.width, 768);
  const height = toInt(o.height, 512);
  const seed = toInt(o.seed, -1);
  const steps = toInt(o.steps, 20);

  const graph = buildWorkflowGraph(o.workflowJson, { prompt, negative, width, height, seed, steps });
  const clientId = "jackfield-" + crypto.randomBytes(8).toString("hex");

  const queued = await fetchJson(joinUrl(base, "/prompt"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ prompt: graph, client_id: clientId }),
    timeoutMs,
  });
  const promptId = queued && typeof queued === "object" && typeof queued.prompt_id === "string" ? queued.prompt_id.trim() : "";
  if (!promptId) {
    const nodeError = queued && typeof queued === "object" ? firstNodeError(queued.node_errors) : "";
    throw new Error(nodeError ? LABEL + " rejected the workflow: " + nodeError : LABEL + " did not return a prompt_id");
  }

  const historyUrl = joinUrl(base, "/history/" + encodeURIComponent(promptId));
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timeoutError(timeoutMs);

    let history;
    try {
      history = await fetchJson(historyUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        timeoutMs: remaining,
      });
    } catch (err) {
      if (isTimeoutLike(err)) throw timeoutError(timeoutMs);
      throw err;
    }

    const entry =
      history && typeof history === "object"
        ? history[promptId] || (history.outputs || history.status ? history : null)
        : null;
    if (entry && typeof entry === "object") {
      const status = entry.status && typeof entry.status === "object" ? entry.status : null;
      if (status && status.status_str === "error") {
        const detail = extractComfyMessage(status);
        throw new Error(detail ? LABEL + " workflow failed: " + detail : LABEL + " workflow failed");
      }

      const chosen = pickImage(entry.outputs);
      if (chosen) {
        const query = new URLSearchParams({
          filename: chosen.filename,
          subfolder: typeof chosen.subfolder === "string" ? chosen.subfolder : "",
          type: typeof chosen.type === "string" && chosen.type ? chosen.type : "output",
        }).toString();
        const viewUrl = joinUrl(base, "/view") + "?" + query;
        const viewTimeout = Math.max(deadline - Date.now(), 1000);
        let fetched;
        try {
          fetched = await fetchBuffer(viewUrl, {
            method: "GET",
            timeoutMs: viewTimeout,
          });
        } catch (err) {
          if (isTimeoutLike(err)) throw timeoutError(timeoutMs);
          throw err;
        }
        const rawMime = normalizeMime(fetched.mime);
        const mime = rawMime.startsWith("image/") ? rawMime : "image/png";
        return { image: fetched.buffer, mime, width, height, seed };
      }

      if (status && (status.completed === true || status.status_str === "success")) {
        throw new Error(LABEL + " workflow finished without producing an image (add a SaveImage node to the workflow)");
      }
    }

    const left = deadline - Date.now();
    if (left <= 0) throw timeoutError(timeoutMs);
    await sleep(Math.min(POLL_INTERVAL_MS, left));
    if (Date.now() >= deadline) throw timeoutError(timeoutMs);
  }
}

module.exports = {
  listModels,
  generate,
  substituteWorkflow,
  substituteTokens: substituteWorkflow,
  pickImage,
  hasOutputNode,
  POLL_INTERVAL_MS,
};
