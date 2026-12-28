"use strict";

// Speech-to-text (transcribe) and text-to-speech (speak) adapters for OpenAI-compatible
// audio servers (whisper.cpp server, faster-whisper, speaches, Kokoro, openedai-speech, ...).
// Zero dependencies: multipart bodies are assembled by hand and HTTP goes through http.js
// (shared timeouts, bounded error snippets, redacted URLs).

const crypto = require("node:crypto");
const { joinUrl, fetchJson, fetchBuffer } = require("./http.js");

const DEFAULT_TIMEOUT_MS = 60000;
const LIST_TIMEOUT_MS = 4000;

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function cleanTimeout(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

// Per-request timeoutMs wins, then engine.config.timeoutMs, then the adapter default.
function timeoutFor(value, fallback, engine) {
  const candidates = [value, engine && engine.config && engine.config.timeoutMs];
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return fallback;
}

// Strip characters that would break a Content-Disposition header.
function headerSafe(value) {
  return String(value == null ? "" : value)
    .replace(/[\r\n]+/g, " ")
    .replace(/"/g, "%22")
    .trim();
}

// engine.url may or may not end in /v1; path prefixes (e.g. http://host/openai) are preserved.
function apiBase(engine) {
  const base = String(engine && engine.url != null ? engine.url : "")
    .trim()
    .replace(/\/+$/, "");
  if (!base) throw new Error("Engine URL is not configured.");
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

  const url = joinUrl(apiBase(engine), "/audio/transcriptions");
  const res = await fetchJson(url, {
    method: "POST",
    headers: {
      "Content-Type": multipart.contentType,
      Accept: "application/json",
    },
    body: multipart.body,
    timeoutMs: timeoutFor(timeoutMs, DEFAULT_TIMEOUT_MS, engine),
    label: "transcribe",
  });

  const parsed = res.json;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("transcribe: the engine sent an invalid JSON reply (expected an object with text)");
  }
  const text = parsed.text;
  if (typeof text !== "string" && typeof text !== "number") {
    throw new Error("transcribe: the engine reply did not include text");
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
  const url = joinUrl(apiBase(engine), "/audio/speech");

  const res = await fetchBuffer(url, {
    method: "POST",
    headers: { Accept: "audio/*, application/json;q=0.9, */*;q=0.8" },
    json: { model: modelName, input: text, voice: voiceName },
    timeoutMs: timeoutFor(timeoutMs, DEFAULT_TIMEOUT_MS, engine),
    label: "speak",
  });

  const audio = res.buffer;
  if (!audio || audio.length === 0) {
    throw new Error("speak: the engine returned empty audio");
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
 * Best-effort model list: GET <base>/v1/models.
 * - Listed models are mapped to {id}; an explicit engine.config.model is kept first.
 * - HTTP errors (e.g. 404 on servers without the endpoint), invalid JSON, an unexpected
 *   shape or an empty list fall back to engine.config.model or the capability default.
 * - Connection failures and timeouts reject: an engine that does not answer is offline, so
 *   registry status checks and local discovery must not report it as available.
 */
async function listModels(engine, capability, options = {}) {
  const cfg = (engine && typeof engine.config === "object" && engine.config) || {};
  const cap = capability || (engine && engine.kind === "tts" ? "tts" : "stt");
  const override = typeof cfg.model === "string" && cfg.model.trim() ? cfg.model.trim() : "";
  const fallbackId = override || (cap === "tts" ? "tts-1" : "whisper-1");
  const timeoutMs = cleanTimeout(options && options.timeoutMs, LIST_TIMEOUT_MS);

  try {
    const url = joinUrl(apiBase(engine), "/models");
    const res = await fetchJson(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      timeoutMs,
      label: "listModels",
    });
    const models = extractModels(res.json);
    if (!models || models.length === 0) return { models: [{ id: fallbackId }] };
    if (override && !models.some((m) => m.id === override)) models.unshift({ id: override });
    return { models };
  } catch (err) {
    if (err && (err.code === "ECONNREFUSED" || err.code === "ETIMEOUT")) throw err;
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
