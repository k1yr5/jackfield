"use strict";

// AUTOMATIC1111 / Forge image adapter (docs/SPEC.md §6.2).
//
// Public surface:
//   listModels(engine) -> { models: [{ id, name }] }
//       GET <base>/sdapi/v1/sd-models; id = title || model_name, sorted by id.
//   generate({ engine, prompt, negative, width, height, seed, steps, timeoutMs })
//       POST <base>/sdapi/v1/txt2img { prompt, negative_prompt, width, height, steps, seed }
//       -> { image: Buffer, mime: "image/png", width, height, seed }
//       The upstream `info` field is never passed through.
//
// Requests go through the shared engine HTTP helpers (./http.js) when they are available;
// the local fallback below mirrors that contract (joinUrl, fetchJson with per-request
// timeoutMs) so the adapter also works on its own.

const DEFAULT_LIST_TIMEOUT_MS = 4000;
const DEFAULT_GENERATE_TIMEOUT_MS = 60000;
const LABEL = "AUTOMATIC1111";
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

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

function timeoutError(timeoutMs) {
  const err = new Error(LABEL + " timed out after " + timeoutMs + " ms");
  err.code = "ETIMEDOUT";
  return err;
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

function cleanDetail(text) {
  if (typeof text !== "string") return "";
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > 180 ? cleaned.slice(0, 177) + "..." : cleaned;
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

function modelIdOf(entry) {
  if (typeof entry === "string") return entry.trim();
  if (!entry || typeof entry !== "object") return "";
  for (const key of ["title", "model_name", "id", "name"]) {
    const value = entry[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function compareIds(a, b) {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la < lb) return -1;
  if (la > lb) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Decode images[0] strictly (standard base64, optionally a data:image/...;base64, URL).
 * Throws a short Error when the value is not valid base64.
 */
function decodeBase64Image(value) {
  const bad = () => new Error(LABEL + " returned an image that is not valid base64");
  if (typeof value !== "string") throw bad();
  let data = value.trim();
  const dataUrl = /^data:image\/[a-z0-9.+-]+;base64,/i.exec(data);
  if (dataUrl) data = data.slice(dataUrl[0].length);
  data = data.replace(/\s+/g, "");
  if (!data || data.length % 4 !== 0 || !BASE64_RE.test(data)) throw bad();
  let buffer;
  try {
    buffer = Buffer.from(data, "base64");
  } catch {
    throw bad();
  }
  if (buffer.length === 0 || buffer.toString("base64") !== data) throw bad();
  return buffer;
}

// ---------------------------------------------------------------------------
// public API

async function listModels(engine) {
  const base = engineBase(engine);
  const payload = await fetchJson(joinUrl(base, "/sdapi/v1/sd-models"), {
    method: "GET",
    headers: { Accept: "application/json" },
    timeoutMs: DEFAULT_LIST_TIMEOUT_MS,
  });
  if (!Array.isArray(payload)) throw new Error(LABEL + " returned an unexpected model list");
  const models = [];
  for (const entry of payload) {
    const id = modelIdOf(entry);
    if (id) models.push({ id, name: id });
  }
  models.sort((a, b) => compareIds(a.id, b.id));
  return { models };
}

async function generate(options) {
  const o = options && typeof options === "object" ? options : {};
  const base = engineBase(o.engine);
  const timeoutMs = resolveTimeout(o.timeoutMs, DEFAULT_GENERATE_TIMEOUT_MS);
  const width = toInt(o.width, 768);
  const height = toInt(o.height, 512);
  const steps = toInt(o.steps, 20);
  const seed = toInt(o.seed, -1);
  const body = {
    prompt: o.prompt == null ? "" : String(o.prompt),
    negative_prompt: o.negative == null ? "" : String(o.negative),
    width,
    height,
    steps,
    seed,
  };

  const payload = await fetchJson(joinUrl(base, "/sdapi/v1/txt2img"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    timeoutMs,
  });

  const images = payload && typeof payload === "object" ? payload.images : null;
  if (!Array.isArray(images) || images.length === 0 || typeof images[0] !== "string" || images[0].trim() === "") {
    throw new Error(LABEL + " returned no images");
  }
  const image = decodeBase64Image(images[0]);
  return { image, mime: "image/png", width, height, seed };
}

module.exports = {
  listModels,
  generate,
  decodeBase64Image,
};
