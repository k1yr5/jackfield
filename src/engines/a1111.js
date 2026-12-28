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
// Every request goes through the shared engine HTTP helpers (./http.js): redirects are refused,
// replies are size-capped, and there is no second fetch path that could drift from those rules.

const http = require("./http.js");

const DEFAULT_LIST_TIMEOUT_MS = 4000;
const DEFAULT_GENERATE_TIMEOUT_MS = 60000;
const LABEL = "AUTOMATIC1111";
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

// ---------------------------------------------------------------------------
// errors: reshape http.js failures into short adapter messages (named engine, no HTML dumps)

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

function cleanDetail(text) {
  if (typeof text !== "string") return "";
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > 180 ? cleaned.slice(0, 177) + "..." : cleaned;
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
  // and the timeout message must agree with the request timeout actually used.
  return Number.isFinite(n) && n > 0 ? Math.min(http.MAX_TIMEOUT_MS, Math.max(1, Math.floor(n))) : fallback;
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
  const payload = await fetchJson(http.joinUrl(base, "/sdapi/v1/sd-models"), {
    method: "GET",
    headers: { Accept: "application/json" },
    timeoutMs: DEFAULT_LIST_TIMEOUT_MS,
  });
  if (!Array.isArray(payload)) throw new Error(LABEL + " returned an unexpected model list");
  const seen = new Set();
  const models = [];
  for (const entry of payload) {
    const id = modelIdOf(entry);
    if (id && !seen.has(id)) {
      seen.add(id);
      models.push({ id, name: id });
    }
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

  const payload = await fetchJson(http.joinUrl(base, "/sdapi/v1/txt2img"), {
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
