"use strict";

// Speech-to-text (transcribe) and text-to-speech (speak) adapters for OpenAI-compatible
// audio servers (whisper.cpp server, faster-whisper, speaches, Kokoro, openedai-speech, ...).
// Zero dependencies: multipart bodies are assembled by hand and requests use the built-in fetch.

const crypto = require("node:crypto");

const DEFAULT_TIMEOUT_MS = 60000;
const LIST_TIMEOUT_MS = 4000;
const SNIPPET_MAX = 200;

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function cleanTimeout(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

// One-line, bounded excerpt of an engine response body for error messages.
function snippet(value, max = SNIPPET_MAX) {
  const text = String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)) + "\u2026";
}

// Strip characters that would break a Content-Disposition header.
function headerSafe(value) {
  return String(value == null ? "" : value)
    .replace(/[\r\n]+/g, " ")
    .replace(/"/g, "%22")
    .trim();
}

function trimUrl(url) {
  return String(url == null ? "" : url)
    .trim()
    .replace(/\/+$/, "");
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "engine";
  }
}

// engine.url may or may not end in /v1; path prefixes (e.g. http://host/openai) are preserved.
function apiBase(engine) {
  const base = trimUrl(engine && engine.url);
  if (!base) throw new Error("engine URL is not configured");
  if (/\/v1$/i.test(base)) return base;
  return base + "/v1";
}

function defaultFilename(mime) {
  const type = String(mime || "").toLowerCase().split(";")[0].trim();
  switch (type) {
    case "audio/mpeg":
    case "audio/mp3":
      return "audio.mp3";
    case "audio/ogg":
    case "audio/opus":
      return "audio.ogg";
    case "audio/webm":
      return "audio.webm";
    case "audio/flac":
    case "audio/x-flac":
      return "audio.flac";
    case "audio/mp4":
    case "audio/m4a":
    case "audio/x-m4a":
      return "audio.m4a";
    case "audio/aac":
      return "audio.aac";
    default:
      return "audio.wav";
  }
}

function networkError(label, err, timeoutMs, url) {
  const name = err && err.name;
  if (name === "TimeoutError" || name === "AbortError" || (err && err.code === "ABORT_ERR")) {
    return new Error(`${label} timed out after ${timeoutMs} ms`);
  }
  const cause = err && err.cause;
  const detail =
    (cause && (cause.code || cause.message)) || (err && err.message) || "connection failed";
  return new Error(`${label}: could not reach engine at ${hostOf(url)} (${snippet(detail, 120)})`);
}

async function request(url, { method = "GET", headers, body, timeoutMs, label, binary = false } = {}) {
  const ms = cleanTimeout(timeoutMs, DEFAULT_TIMEOUT_MS);
  let res;
  let data;
  try {
    res = await fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(ms),
    });
    data = binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
  } catch (err) {
    throw networkError(label || "request", err, ms, url);
  }
  return {
    status: res.status,
    ok: res.ok,
    contentType: res.headers.get("content-type") || "",
    data,
  };
}

function httpStatusError(label, status, body) {
  const detail = snippet(body == null ? "" : Buffer.isBuffer(body) ? body.toString("utf8") : body);
  return new Error(`${label} failed (HTTP ${status})${detail ? ": " + detail : ""}`);
}

function normalizeMime(value, fallback) {
  const mime = String(value || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  return mime || fallback;
}

// ---------------------------------------------------------------------------
// Multipart builder (manual, no deps)
// ---------------------------------------------------------------------------

/**
 * Build a multipart/form-data body.
 * @param {Record<string, unknown>} fields plain text fields (undefined/null values are skipped)
 * @param {{fieldName?: string, buffer: Buffer|Uint8Array, filename?: string, mime?: string}} file
 * @returns {{body: Buffer, contentType: string}}
 */
function buildMultipart(fields, file) {
  if (!file || typeof file !== "object") {
    throw new Error("buildMultipart: a file part {buffer, filename, mime} is required");
  }
  const buffer = Buffer.isBuffer(file.buffer)
    ? file.buffer
    : file.buffer instanceof Uint8Array
      ? Buffer.from(file.buffer)
      : null;
  if (!buffer) throw new Error("buildMultipart: file.buffer must be a Buffer or Uint8Array");

  const boundary = "----jackfield-" + crypto.randomBytes(16).toString("hex");
  const chunks = [];

  if (fields && typeof fields === "object") {
    for (const [name, value] of Object.entries(fields)) {
      if (value === undefined || value === null) continue;
      const fieldName = headerSafe(name);
      if (!fieldName) continue;
      chunks.push(
        Buffer.from(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${fieldName}"\r\n` +
            `\r\n` +
            `${String(value)}\r\n`,
          "utf8"
        )
      );
    }
  }

  const fieldName = headerSafe(file.fieldName || "file") || "file";
  const mime = normalizeMime(file.mime, "application/octet-stream");
  const rawName = String(file.filename == null ? "" : file.filename).trim();
  const filename = headerSafe(rawName || defaultFilename(mime)) || "audio.wav";

  chunks.push(
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
        `Content-Type: ${mime}\r\n` +
        `\r\n`,
      "utf8"
    )
  );
  chunks.push(buffer);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

function requireModel(model, label) {
  const value = model == null ? "" : String(model).trim();
  if (!value) throw new Error(`${label}: model is required`);
  return value;
}

/**
 * POST <base>/v1/audio/transcriptions (multipart) -> {text, model}
 */
async function transcribe({ engine, model, file, language, timeoutMs } = {}) {
  const modelName = requireModel(model, "transcribe");
  if (!file || typeof file !== "object") {
    throw new Error("transcribe: file {buffer, filename, mime} is required");
  }
  const buffer = Buffer.isBuffer(file.buffer)
    ? file.buffer
    : file.buffer instanceof Uint8Array
      ? Buffer.from(file.buffer)
      : null;
  if (!buffer || buffer.length === 0) {
    throw new Error("transcribe: file buffer is empty or missing");
  }

  const fields = { model: modelName };
  if (language !== undefined && language !== null && String(language).trim() !== "") {
    fields.language = String(language).trim();
  }
  const mime = normalizeMime(file.mime, "application/octet-stream");
  const multipart = buildMultipart(fields, {
    fieldName: "file",
    buffer,
    filename: file.filename || defaultFilename(mime),
    mime,
  });

  const url = `${apiBase(engine)}/audio/transcriptions`;
  const res = await request(url, {
    method: "POST",
    headers: {
      "Content-Type": multipart.contentType,
      "Content-Length": String(multipart.body.length),
      Accept: "application/json",
    },
    body: multipart.body,
    timeoutMs: cleanTimeout(timeoutMs, DEFAULT_TIMEOUT_MS),
    label: "transcribe",
  });

  if (!res.ok) throw httpStatusError("transcribe", res.status, res.data);

  let parsed;
  try {
    parsed = JSON.parse(res.data);
  } catch {
    throw new Error(`transcribe: invalid JSON response from engine: ${snippet(res.data, 140) || "(empty body)"}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("transcribe: unexpected response from engine (expected JSON object with text)");
  }
  const text = parsed.text;
  if (typeof text !== "string" && typeof text !== "number") {
    throw new Error("transcribe: engine response did not include text");
  }
  return { text: String(text), model: modelName };
}

/**
 * POST <base>/v1/audio/speech (JSON) -> {audio: Buffer, mime, model}
 */
async function speak({ engine, model, text, voice, timeoutMs } = {}) {
  const modelName = requireModel(model, "speak");
  if (typeof text !== "string" || text.trim() === "") {
    throw new Error("speak: text is required");
  }
  const voiceName = typeof voice === "string" && voice.trim() ? voice.trim() : "alloy";
  const url = `${apiBase(engine)}/audio/speech`;
  const payload = JSON.stringify({ model: modelName, input: text, voice: voiceName });

  const res = await request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload, "utf8")),
      Accept: "audio/*, application/octet-stream;q=0.9, */*;q=0.8",
    },
    body: payload,
    timeoutMs: cleanTimeout(timeoutMs, DEFAULT_TIMEOUT_MS),
    label: "speak",
    binary: true,
  });

  if (!res.ok) throw httpStatusError("speak", res.status, res.data);

  const audio = res.data;
  if (!audio || audio.length === 0) {
    throw new Error("speak: engine returned empty audio");
  }
  return {
    audio,
    mime: normalizeMime(res.contentType, "audio/wav"),
    model: modelName,
  };
}

function extractModels(parsed) {
  let list = null;
  if (Array.isArray(parsed)) list = parsed;
  else if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.data)) list = parsed.data;
    else if (Array.isArray(parsed.models)) list = parsed.models;
  }
  if (!list) return null;
  const out = [];
  const seen = new Set();
  for (const item of list) {
    let id = null;
    if (typeof item === "string") id = item;
    else if (item && typeof item === "object") {
      if (typeof item.id === "string") id = item.id;
      else if (typeof item.name === "string") id = item.name;
      else if (typeof item.model === "string") id = item.model;
    }
    id = id == null ? "" : id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id });
  }
  return out;
}

/**
 * Best-effort model list: GET <base>/v1/models, falling back to an explicit
 * engine.config.model or a sensible default for the capability. Never throws.
 */
async function listModels(engine, capability, options = {}) {
  const cfg = (engine && engine.config) || {};
  const cap = capability || (engine && engine.kind === "tts" ? "tts" : "stt");
  const override = typeof cfg.model === "string" && cfg.model.trim() ? cfg.model.trim() : "";
  const fallbackId = override || (cap === "tts" ? "tts-1" : "whisper-1");
  const timeoutMs = cleanTimeout(options && options.timeoutMs, LIST_TIMEOUT_MS);

  try {
    const url = `${apiBase(engine)}/models`;
    const res = await request(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      timeoutMs,
      label: "listModels",
    });
    if (!res.ok) return { models: [{ id: fallbackId }] };
    const models = extractModels(JSON.parse(res.data));
    if (!models || models.length === 0) return { models: [{ id: fallbackId }] };
    if (override && !models.some((m) => m.id === override)) models.unshift({ id: override });
    return { models };
  } catch {
    return { models: [{ id: fallbackId }] };
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  LIST_TIMEOUT_MS,
  buildMultipart,
  transcribe,
  speak,
  listModels,
};
