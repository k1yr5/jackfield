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
//   - mime is never taken verbatim from the engine: the downloaded bytes are sniffed for a
//     raster signature (PNG, JPEG, GIF, WebP); failing that, the declared Content-Type is kept
//     only when it is one of those four, otherwise image/png. image/svg+xml and other
//     script-capable or unknown types are never returned.
//
// Workflow templates — token substitution rule:
//   - workflowJson is JSON text (a leading UTF-8 BOM is ignored). Tokens are replaced in one
//     pass over that text, so token-like words inside the user's prompt or negative prompt are
//     never substituted again.
//   - {{PROMPT}} and {{NEGATIVE}} belong INSIDE a JSON string, for example:
//         "text": "{{PROMPT}}"
//     They are replaced with the JSON-escaped string content, i.e.
//     JSON.stringify(value).slice(1, -1), so quotes, backslashes, newlines and unicode survive.
//   - {{WIDTH}}, {{HEIGHT}}, {{SEED}} and {{STEPS}} are numbers and must be written UNQUOTED:
//         "width": {{WIDTH}}, "height": {{HEIGHT}}, "seed": {{SEED}}, "steps": {{STEPS}}
//     They are replaced with plain integer text. Writing "{{SEED}}" in quotes would leave a
//     JSON string after substitution, which ComfyUI's numeric inputs reject.
//   - Missing, null, blank or non-numeric inputs fall back to width 768, height 512, seed -1,
//     steps 20 instead of silently becoming 0.
//   - The substituted text must parse as a JSON object; otherwise the error is exactly
//     "workflowJson is not valid after substitution".
//   - The parsed graph must contain a SaveImage-style output node (a node whose class_type
//     mentions save, preview, output or combine, e.g. SaveImage, PreviewImage, Image Save,
//     VHS_VideoCombine). Otherwise generate() fails before POST /prompt.
//
// Every request goes through the shared engine HTTP helpers (./http.js): redirects are refused,
// replies are size-capped, and there is no second fetch path that could drift from those rules.

const crypto = require("node:crypto");
const http = require("./http.js");

const DEFAULT_LIST_TIMEOUT_MS = 4000;
const DEFAULT_GENERATE_TIMEOUT_MS = 60000;
const POLL_INTERVAL_MS = 450;
const LABEL = "ComfyUI";
const TOKEN_RE = /\{\{(PROMPT|NEGATIVE|WIDTH|HEIGHT|SEED|STEPS)\}\}/g;
const OUTPUT_NODE_RE = /(save|preview|output|combine)/i;
// Raster image types the adapter will pass on to artifact storage. Anything else a ComfyUI
// endpoint declares (image/svg+xml, text/html, unknown subtypes) is never trusted; the mime
// reported to callers is derived from the downloaded bytes first (magic-byte sniffing),
// then from the declared Content-Type only when it is on this allowlist, else image/png.
const SAFE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

// ---------------------------------------------------------------------------
// errors: reshape http.js failures into short adapter messages (named engine, no HTML dumps)

function normalizeMime(value) {
  if (typeof value !== "string") return "";
  return value.split(";")[0].trim().toLowerCase();
}

/**
 * Identify a raster image by its magic bytes. Returns "" for anything that is not a
 * complete-enough PNG, JPEG, GIF or WebP header (including SVG text and HTML).
 */
function sniffImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return "";
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) {
    return "image/png";
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 6) {
    const head = buffer.toString("latin1", 0, 6);
    if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  }
  if (buffer.length >= 12 && buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return "";
}

/**
 * Pick the mime reported for downloaded bytes: the sniffed raster type wins; otherwise the
 * declared type is kept only when it is a safe raster subtype; otherwise image/png.
 */
function resolveImageMime(declaredType, buffer) {
  const sniffed = sniffImageMime(buffer);
  if (sniffed) return sniffed;
  const declared = normalizeMime(declaredType);
  if (SAFE_IMAGE_MIMES.has(declared)) return declared;
  return "image/png";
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

function normalizeError(err, timeoutMs) {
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

async function fetchJson(url, opts) {
  try {
    const out = await http.fetchJson(url, {
      method: opts.method || "GET",
      headers: opts.headers,
      body: opts.body,
      timeoutMs: opts.timeoutMs,
      label: LABEL,
    });
    return out ? out.json : null;
  } catch (err) {
    throw normalizeError(err, opts.timeoutMs);
  }
}

async function fetchBuffer(url, opts) {
  try {
    const out = await http.fetchBuffer(url, {
      method: opts.method || "GET",
      headers: opts.headers,
      timeoutMs: opts.timeoutMs,
      label: LABEL,
    });
    return { buffer: out.buffer, mime: normalizeMime(out.contentType) };
  } catch (err) {
    throw normalizeError(err, opts.timeoutMs);
  }
}

// ---------------------------------------------------------------------------
// helpers

function engineBase(engine) {
  const url = typeof engine === "string" ? engine : engine && typeof engine === "object" ? engine.url : null;
  if (typeof url !== "string" || url.trim() === "") throw new Error(LABEL + " engine URL is missing");
  return url.trim().replace(/\/+$/, "");
}

function toInt(value, fallback) {
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : fallback;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return Math.trunc(n);
  }
  return fallback;
}

function resolveTimeout(value, fallback) {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  // Same ceiling as http.js: a larger delay overflows the 32-bit timer or throws RangeError,
  // and the local deadline / timeout messages must agree with the request timeout actually used.
  return Number.isFinite(n) && n > 0 ? Math.min(http.MAX_TIMEOUT_MS, Math.max(1, Math.floor(n))) : fallback;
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
  // A leading UTF-8 byte-order mark (common in files saved by Windows editors) is not
  // accepted by JSON.parse, so drop it before substituting.
  const template = workflowJson.replace(/^\uFEFF/, "");
  const v = values && typeof values === "object" ? values : {};
  const replacements = {
    PROMPT: jsonStringContent(v.prompt),
    NEGATIVE: jsonStringContent(v.negative),
    WIDTH: String(toInt(v.width, 768)),
    HEIGHT: String(toInt(v.height, 512)),
    SEED: String(toInt(v.seed, -1)),
    STEPS: String(toInt(v.steps, 20)),
  };
  return template.replace(TOKEN_RE, (match, name) => replacements[name]);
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
  let interrupted = "";
  for (const item of messages) {
    if (!Array.isArray(item)) continue;
    const kind = item[0];
    const detail = item[1];
    if (!detail || typeof detail !== "object") continue;
    if (kind === "execution_interrupted") {
      const nodeType = typeof detail.node_type === "string" && detail.node_type.trim() ? cleanDetail(detail.node_type, 60) : "";
      if (!interrupted) interrupted = nodeType ? "workflow was interrupted during " + nodeType : "workflow was interrupted";
      continue;
    }
    const text =
      (typeof detail.exception_message === "string" && detail.exception_message.trim()) ||
      (typeof detail.message === "string" && detail.message.trim()) ||
      (typeof detail.exception_type === "string" && detail.exception_type.trim()) ||
      "";
    if (!text) continue;
    if (kind === "execution_error") return cleanDetail(text);
    if (!fallback) fallback = cleanDetail(text);
  }
  return fallback || interrupted;
}

/**
 * Some ComfyUI builds answer POST /prompt with HTTP 200 and an `error` object instead of a 4xx.
 * Pull a short human message out of it.
 */
function queuedErrorText(queued) {
  if (!queued || typeof queued !== "object") return "";
  const err = queued.error;
  if (typeof err === "string") return cleanDetail(err);
  if (err && typeof err === "object") {
    const text =
      (typeof err.message === "string" && err.message.trim()) ||
      (typeof err.details === "string" && err.details.trim()) ||
      "";
    if (text) return cleanDetail(text);
  }
  return "";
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
    const payload = await fetchJson(http.joinUrl(base, "/object_info/CheckpointLoaderSimple"), {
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

  const queued = await fetchJson(http.joinUrl(base, "/prompt"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ prompt: graph, client_id: clientId }),
    timeoutMs,
  });
  const promptId = queued && typeof queued === "object" && typeof queued.prompt_id === "string" ? queued.prompt_id.trim() : "";
  if (!promptId) {
    const nodeError = queued && typeof queued === "object" ? firstNodeError(queued.node_errors) : "";
    const detail = nodeError || queuedErrorText(queued);
    throw new Error(detail ? LABEL + " rejected the workflow: " + detail : LABEL + " did not return a prompt_id");
  }

  const historyUrl = http.joinUrl(base, "/history/" + encodeURIComponent(promptId));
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
        const viewUrl = http.joinUrl(base, "/view") + "?" + query;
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
        const mime = resolveImageMime(fetched.mime, fetched.buffer);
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
  sniffImageMime,
  resolveImageMime,
  SAFE_IMAGE_MIMES,
  POLL_INTERVAL_MS,
};
