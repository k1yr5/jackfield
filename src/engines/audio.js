"use strict";

// Speech-to-text (transcribe) and text-to-speech (speak) adapters for OpenAI-compatible
// audio servers (whisper.cpp server, faster-whisper, speaches, Kokoro, openedai-speech, ...).
// Zero dependencies: multipart bodies are assembled by hand and HTTP goes through http.js
// (shared timeouts, bounded error snippets, redacted URLs).

const crypto = require("node:crypto");
const { joinUrl, snippet, fetchJson, fetchBuffer } = require("./http.js");

const DEFAULT_TIMEOUT_MS = 60000;
const LIST_TIMEOUT_MS = 4000;
// Largest delay AbortSignal.timeout handles as a plain 32-bit signed timer (about 24.8 days).
// Bigger values either overflow to a 1 ms timer (2^31..2^32-1 ms) or make AbortSignal.timeout
// throw a RangeError, which http.js would misreport as an unreachable engine, so clamp there.
const MAX_TIMEOUT_MS = 2147483647;

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

// Per-request timeoutMs wins, then engine.config.timeoutMs, then the adapter default.
// Only positive finite numbers and non-empty numeric strings count; booleans, arrays,
// objects and junk text are treated as "unset" (same rule as the ollama/openai adapters).
function timeoutFor(value, fallback, engine) {
  for (const raw of [value, engine && engine.config && engine.config.timeoutMs]) {
    let n = NaN;
    if (typeof raw === "number") n = raw;
    else if (typeof raw === "string" && raw.trim() !== "") n = Number(raw.trim());
    // Floor at 1 ms: a positive sub-millisecond value (0.5) must not round down to 0,
    // because http.js treats 0 as "unset" and would silently wait the 60 s default.
    // Huge values are clamped to MAX_TIMEOUT_MS instead of breaking the timer in http.js.
    if (Number.isFinite(n) && n > 0) return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(n)));
  }
  return fallback;
}

// Strip characters that would break a Content-Disposition header (quotes, line breaks,
// tabs and other control characters).
function headerSafe(value) {
  return String(value == null ? "" : value)
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/"/g, "%22")
    .trim();
}

const MAX_FILENAME_LENGTH = 180;

// Keep a client-supplied filename from stretching the Content-Disposition part header without
// bound. The extension (if short) is preserved so servers that pick a decoder by suffix still
// recognise the upload; the cut never splits a surrogate pair and never leaves trailing dots
// or spaces on the stem.
function capFilename(name) {
  if (name.length <= MAX_FILENAME_LENGTH) return name;
  const dot = name.lastIndexOf(".");
  let ext = "";
  if (dot > 0 && name.length - dot <= 16) ext = name.slice(dot);
  const stem = ext ? name.slice(0, dot) : name;
  let room = MAX_FILENAME_LENGTH - ext.length;
  if (room > 0) {
    const last = stem.charCodeAt(room - 1);
    if (last >= 0xd800 && last <= 0xdbff) room -= 1;
  }
  let cut = stem.slice(0, Math.max(1, room)).replace(/[. ]+$/, "");
  if (!cut) cut = "audio";
  return cut + ext;
}

// engine.url may be the server root (http://host:8880), a path prefix (http://host:8880/tts)
// or already end in /v1. Path prefixes are preserved; /v1 is appended only when missing.
// People also paste the endpoint a server prints in its UI ("http://localhost:8880/v1/audio/speech",
// "http://localhost:8178/v1/audio/transcriptions", ".../v1/models"), so a trailing audio endpoint
// or /models suffix is dropped instead of being joined onto the base a second time. A trailing /v1
// in any letter case is normalized to lowercase. A query string or fragment (for example from a
// URL copied out of a browser tab) is dropped: endpoints are joined onto the path, so keeping it
// would corrupt every request.
function apiBase(engine) {
  let base = String(engine && engine.url != null ? engine.url : "")
    .trim()
    .replace(/[?#][\s\S]*$/, "")
    .replace(/\/+$/, "");
  if (!base) throw new Error("The audio engine has no URL configured.");
  // Drop a pasted endpoint suffix from the path only, never from the host: a hostname that
  // happens to end in "models" (for example "http://models" or "http://models:8880") has no
  // path at all and must keep its hostname intact instead of being cut down to "http:/".
  const parts = /^(https?:\/\/[^/]*)(\/[\s\S]*)?$/i.exec(base);
  if (parts) {
    const path = (parts[2] || "").replace(/\/(?:audio\/(?:transcriptions|speech)|models)$/i, "").replace(/\/+$/, "");
    base = parts[1] + path;
  } else {
    // No scheme yet: still strip a suffix such as "/models" so the "no URL" message wins over
    // the scheme message when nothing but an endpoint was pasted.
    base = base.replace(/\/(?:audio\/(?:transcriptions|speech)|models)$/i, "").replace(/\/+$/, "");
  }
  if (!base) throw new Error("The audio engine has no URL configured.");
  if (/\/v1$/i.test(base)) base = base.replace(/\/v1$/i, "/v1");
  else base = base + "/v1";
  // Fail fast on typos ("localhost:8880", "127.0.0.1:8880", "ftp://...") with a clear message
  // instead of letting fetch fail with a generic "could not reach" later.
  if (!/^https?:\/\//i.test(base)) {
    throw new Error("The audio engine URL must start with http:// or https://.");
  }
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    throw new Error("The audio engine URL is not a valid address.");
  }
  if (!parsed.hostname) throw new Error("The audio engine URL is not a valid address.");
  // fetch() refuses URLs that carry credentials with an opaque TypeError, which would surface
  // as a misleading "could not reach" message; say what is actually wrong up front.
  if (parsed.username || parsed.password) {
    throw new Error("The audio engine URL must not include a username or password; use the plain server address.");
  }
  return base;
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

const MIME_TOKEN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

function normalizeMime(value, fallback) {
  // Drop parameters and anything after the first ";". The remaining type/subtype must be a
  // plain token pair without control characters, so a crafted value (for example
  // "audio/wav\r\nX-Injected: 1") can never add header lines to a multipart part, and
  // anything else falls back instead of being echoed.
  const head = String(value == null ? "" : value).split(";")[0].trim();
  if (/[\x00-\x1f\x7f]/.test(head)) return fallback;
  const mime = head.toLowerCase();
  return MIME_TOKEN.test(mime) ? mime : fallback;
}

// Upload containers recognised by filename extension. Only consulted by transcribe() when the
// caller supplies no usable mime type, so a file like "memo.mp3" is still sent with an honest
// audio content type instead of application/octet-stream. buildMultipart() itself stays
// explicit: it never guesses a type from the name.
const MIME_BY_EXTENSION = Object.freeze({
  wav: "audio/wav",
  wave: "audio/wav",
  mp3: "audio/mpeg",
  mpga: "audio/mpeg",
  mpeg: "audio/mpeg",
  mpg: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  webm: "audio/webm",
  weba: "audio/webm",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  pcm: "audio/pcm",
  l16: "audio/pcm",
});

// "C:\fakepath\Voice Memo.WAV" -> "audio/wav". Unknown, missing or dot-only ("/.mp3") extensions
// return "" so the caller keeps its generic default. The base name is taken first so dots in
// directory names ("recordings.v2/note") cannot be mistaken for an extension.
function mimeFromFilename(name) {
  const base = String(name == null ? "" : name).trim().replace(/^.*[\\/]/, "");
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  const ext = base.slice(dot + 1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(MIME_BY_EXTENSION, ext) ? MIME_BY_EXTENSION[ext] : "";
}

// ---------------------------------------------------------------------------
// Response mime handling for speak()
// The mime is chosen by this adapter, never copied blindly from the engine: only known
// audio types are accepted (aliases fold onto the canonical type used for artifacts),
// generic/missing types are sniffed from the first bytes, and a reply that is explicitly
// something else (HTML page, JSON error, image, ...) is rejected instead of being stored
// as audio.
// ---------------------------------------------------------------------------

const AUDIO_MIME_ALIASES = Object.freeze({
  "audio/wav": "audio/wav",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-wave": "audio/wav",
  "audio/x-pn-wav": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/mpeg": "audio/mpeg",
  "audio/mp3": "audio/mpeg",
  "audio/x-mp3": "audio/mpeg",
  "audio/x-mpeg": "audio/mpeg",
  "audio/mpeg3": "audio/mpeg",
  "audio/x-mpeg-3": "audio/mpeg",
  "audio/mpg": "audio/mpeg",
  "audio/ogg": "audio/ogg",
  "audio/x-ogg": "audio/ogg",
  "application/ogg": "audio/ogg",
  "audio/opus": "audio/opus",
  "audio/x-opus": "audio/opus",
  "audio/webm": "audio/webm",
  "audio/flac": "audio/flac",
  "audio/x-flac": "audio/flac",
  "audio/mp4": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/aac": "audio/aac",
  "audio/x-aac": "audio/aac",
  "audio/aacp": "audio/aac",
  "audio/pcm": "audio/pcm",
  "audio/l16": "audio/pcm",
  "audio/x-l16": "audio/pcm",
  "audio/x-pcm": "audio/pcm",
});

const GENERIC_BINARY_MIMES = new Set(["application/octet-stream", "binary/octet-stream"]);

// ID3v2 tag header (10 bytes): "ID3", major version 2..4, revision not 0xFF, flag bits
// %abc00000, then four syncsafe size bytes (high bit clear). Plain text that merely starts
// with "ID3" (an error page such as "ID3 tags are missing") is not audio.
function hasId3Header(buf) {
  if (!buf || buf.length < 10) return false;
  if (buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return false;
  if (buf[3] < 2 || buf[3] > 4 || buf[4] === 0xff) return false;
  if ((buf[5] & 0x0f) !== 0) return false;
  for (let i = 6; i < 10; i++) {
    if (buf[i] & 0x80) return false;
  }
  return true;
}

// MPEG audio frame header (4 bytes): 11-bit sync, version and layer not reserved,
// bitrate index not 1111 (invalid) and sample-rate index not 11 (reserved). Without the
// byte-2 checks random binary starting FF FB/FF F3/... was mistaken for MP3 audio.
function looksLikeMpegFrame(buf) {
  if (!buf || buf.length < 4) return false;
  if (buf[0] !== 0xff || (buf[1] & 0xe0) !== 0xe0) return false;
  if ((buf[1] & 0x18) === 0x08 || (buf[1] & 0x06) === 0x00) return false;
  if ((buf[2] & 0xf0) === 0xf0 || (buf[2] & 0x0c) === 0x0c) return false;
  return true;
}

// First-bytes sniffing for replies that do not declare a known audio type.
function sniffAudioMime(buf) {
  if (!buf || buf.length < 2) return "";
  const head4 = buf.length >= 4 ? buf.subarray(0, 4).toString("latin1") : "";
  if (buf.length >= 12 && head4 === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WAVE") return "audio/wav";
  if (head4 === "OggS") return "audio/ogg";
  if (head4 === "fLaC") return "audio/flac";
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "audio/webm";
  if (buf.length >= 12 && head4 === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "";
  if (buf.length >= 12 && buf.subarray(4, 8).toString("latin1") === "ftyp") return "audio/mp4";
  // UTF-16 text with a byte-order mark (some Windows proxies and local servers send error
  // pages that way) can begin with FF FE, which would otherwise read as an MPEG Layer I frame
  // sync and turn a text error page into audio/mpeg whenever the first character's bytes
  // happen to pass the frame header checks ("E" = 45 00 is enough). Recognise it as text here
  // so it is never sniffed as audio, even under a declared audio type.
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
    const head = buf.subarray(0, Math.min(buf.length, 512));
    if (utf16Text(head)) return "";
  }
  if (hasId3Header(buf)) return "audio/mpeg";
  if (looksLikeMpegFrame(buf)) return "audio/mpeg";
  // AAC: ADIF header form, or an ADTS frame (12-bit sync 0xFFF, layer bits 00, sample-rate index not 0xF).
  // MPEG frame sync above requires layer bits != 00, so the two patterns never overlap.
  if (head4 === "ADIF") return "audio/aac";
  if (buf.length >= 7 && buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0 && (buf[2] & 0x3c) !== 0x3c) {
    return "audio/aac";
  }
  return "";
}

function controlFree(text) {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d) continue;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return false;
  }
  return true;
}

// Windows-1252 bytes 0x80..0x9F that are printable punctuation (curly quotes, dashes, euro,
// ellipsis, ...). The five undefined slots (0x81, 0x8D, 0x8F, 0x90, 0x9D) stay binary.
const CP1252_PUNCTUATION = new Set([
  0x80, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8e,
  0x91, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9e,
]);

// Legacy single-byte text (ISO-8859-1 / Windows-1252): every byte is tab, newline, CR, ASCII
// printable, CP1252 punctuation or 0xA0..0xFF; the first byte after leading whitespace is an
// ASCII printable character and at least one ASCII printable character is present. Real error
// pages start with markup, JSON punctuation or a letter, while a short high-byte run such as
// an AudioSpecificConfig or raw audio fragment does not qualify and stays binary.
function isLegacyTextBytes(head) {
  let ascii = false;
  let started = false;
  for (const b of head) {
    if (b === 0x09 || b === 0x0a || b === 0x0d) continue;
    if (b >= 0x20 && b <= 0x7e) {
      ascii = true;
      started = true;
      continue;
    }
    if (!started) return false;
    if (b >= 0xa0 || CP1252_PUNCTUATION.has(b)) continue;
    return false;
  }
  return ascii;
}

// UTF-16 text with a byte-order mark (some Windows proxies send error pages this way). Decoded
// without throwing on a cut-off final code unit; control code points and bodies without any
// ASCII printable character are treated as binary.
function utf16Text(head) {
  if (head.length < 4) return "";
  let enc = "";
  if (head[0] === 0xff && head[1] === 0xfe) enc = "utf-16le";
  else if (head[0] === 0xfe && head[1] === 0xff) enc = "utf-16be";
  else return "";
  const even = head.subarray(0, head.length - (head.length % 2));
  let text;
  try {
    text = new TextDecoder(enc).decode(even);
  } catch {
    return "";
  }
  if (!controlFree(text)) return "";
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x20 && cp <= 0x7e) return text;
  }
  return "";
}

// A 200 reply that is entirely printable text (JSON, HTML or XML error page, plain prose, in
// any language) is never audio, even when the server forgot the Content-Type or sent
// application/octet-stream. Real containers (RIFF, ID3, OggS, fLaC, EBML, ftyp) and raw PCM
// all carry non-text bytes in their first 512 bytes, so those are sniffed or accepted before
// this check applies.
// Only the first 512 bytes are inspected. Strict UTF-8 is tried first (control characters other
// than tab/newline/CR are rejected, so error pages in Chinese, Japanese, Arabic, ... count as
// text); when the bytes are not valid UTF-8, legacy single-byte encodings (Latin-1/Windows-1252)
// and UTF-16 with a BOM are recognised too, so old-style proxy error pages are not saved as
// audio/wav. A fresh decoder per call: stream mode keeps an incomplete trailing sequence
// buffered for the next decode() call, which must never leak from one reply into another.
function isPrintableTextReply(buf) {
  if (!buf || buf.length === 0) return false;
  const head = buf.subarray(0, Math.min(buf.length, 512));
  let text;
  try {
    // stream: true buffers a multi-byte character cut off by the 512-byte window instead of
    // failing on it; complete invalid sequences still throw.
    text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
  } catch {
    return isLegacyTextBytes(head) || !!utf16Text(head);
  }
  return controlFree(text);
}

// Readable preview text for an error reply: strict UTF-8 when valid, UTF-16 when a BOM says so,
// else Latin-1 (every byte maps to a character, so nothing is lost or thrown).
function decodePreviewText(buf) {
  try {
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf);
    if (buf.length >= 4 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf);
  } catch {
    // fall through to the single-byte view
  }
  try {
    // Tolerate a multi-byte character cut in half by the preview window instead of falling
    // back to Latin-1 and turning the whole readable preview into mojibake.
    return new TextDecoder("utf-8", { fatal: true }).decode(buf, { stream: true });
  } catch {
    return buf.toString("latin1");
  }
}

// Generic/missing content types keep a 4-byte sniff floor: one to three bytes carry no container
// signature and an undeclared server may still answer with a tiny raw clip, so they fall back to
// audio/wav. A declared container type has no such excuse: even "{}" or "ok\n" is a text error.
function looksLikeTextReply(buf) {
  return !!buf && buf.length >= 4 && isPrintableTextReply(buf);
}

// Returns the canonical audio mime, or "" when the reply is not audio (explicitly another
// type, or a text body without an audio declaration).
function resolveSpeakMime(rawContentType, audio) {
  const type = normalizeMime(rawContentType, "");
  if (type && Object.prototype.hasOwnProperty.call(AUDIO_MIME_ALIASES, type)) {
    const canonical = AUDIO_MIME_ALIASES[type];
    // Raw PCM can legitimately be all-printable bytes (low-volume 8-bit samples), so it is
    // always trusted as declared. Container formats cannot: if the declared type is not what
    // the bytes sniff as and the body is entirely printable text, it is an error page or JSON
    // reply sent with a 200 and an audio label, not audio.
    if (canonical === "audio/pcm") return canonical;
    if (sniffAudioMime(audio) === canonical) return canonical;
    if (isPrintableTextReply(audio)) return "";
    return canonical;
  }
  if (!type || GENERIC_BINARY_MIMES.has(type)) {
    const sniffed = sniffAudioMime(audio);
    if (sniffed) return sniffed;
    // Generic/missing declarations keep the 4-byte sniff floor: a one-to-three byte body
    // carries no container signature and may be a tiny raw clip, so it defaults to audio/wav.
    if (looksLikeTextReply(audio)) return "";
    return "audio/wav";
  }
  if (type.startsWith("audio/")) {
    const sniffed = sniffAudioMime(audio);
    if (sniffed) return sniffed;
    // An unrecognised audio/* label is still an audio declaration, so every printable body
    // counts as text (even "{}" or "no"): such short error tokens are never saved as audio.
    if (isPrintableTextReply(audio)) return "";
    return "audio/wav";
  }
  return "";
}

// snippet() slices by UTF-16 code units, so an emoji or other astral character sitting on the
// cut boundary leaves a lone high surrogate in front of the ellipsis. That renders as a broken
// glyph in run history, logs and the UI, so drop the dangling half (the whole character is
// simply omitted) while keeping the snippet within the same budget.
function displaySnippet(text, max) {
  const s = snippet(text, max);
  const ellipsis = s.endsWith("…");
  const cut = ellipsis ? s.length - 1 : s.length;
  if (cut > 0) {
    const last = s.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) return s.slice(0, cut - 1) + (ellipsis ? "…" : "");
  }
  return s;
}

function printableType(value) {
  return String(value || "")
    .split(";")[0]
    .trim()
    .toLowerCase()
    .replace(/[^\x20-\x7e]/g, "?")
    .slice(0, 60) || "an unknown type";
}

// ---------------------------------------------------------------------------
// Multipart builder (manual, no deps)
// ---------------------------------------------------------------------------

/**
 * Build a multipart/form-data body.
 * @param {Record<string, unknown>} fieldsIn plain text fields (undefined/null values are skipped)
 * @param {{fieldName?: string, buffer: Buffer|Uint8Array, filename?: string, mime?: string}} file
 * @returns {{body: Buffer, contentType: string}}
 */
function buildMultipart(fieldsIn, file) {
  if (!file || typeof file !== "object") {
    throw new Error("buildMultipart: a file part {buffer, filename, mime} is required");
  }
  const buffer = Buffer.isBuffer(file.buffer)
    ? file.buffer
    : file.buffer instanceof Uint8Array
      ? Buffer.from(file.buffer)
      : null;
  if (!buffer) throw new Error("buildMultipart: file.buffer must be a Buffer or Uint8Array");

  const fields = [];
  if (fieldsIn && typeof fieldsIn === "object") {
    for (const [name, value] of Object.entries(fieldsIn)) {
      if (value === undefined || value === null) continue;
      const fieldName = headerSafe(name);
      if (!fieldName) continue;
      fields.push({ name: fieldName, value: String(value) });
    }
  }

  const fieldName = headerSafe(file.fieldName || "file") || "file";
  const mime = normalizeMime(file.mime, "application/octet-stream");
  // Keep only the base name: callers sometimes pass a full client path ("C:\fakepath\memo.wav")
  // or a hostile relative one ("../../secret.wav"); engines only ever need the leaf name.
  const rawName = String(file.filename == null ? "" : file.filename).trim();
  const baseName = rawName.replace(/^.*[\\/]/, "");
  const leafName = baseName === "." || baseName === ".." ? "" : baseName;
  const filename = capFilename(headerSafe(leafName || defaultFilename(mime)) || "audio.wav");

  // Pick a random boundary that does not occur inside any field value or the file bytes, so a
  // payload can never be mistaken for a part delimiter and truncate or split the upload.
  let boundary = "";
  let delimiter = null;
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = "----jackfield-" + crypto.randomBytes(16).toString("hex");
    const candidateDelimiter = Buffer.from("--" + candidate, "latin1");
    if (buffer.includes(candidateDelimiter)) continue;
    if (fields.some((f) => Buffer.from(f.value, "utf8").includes(candidateDelimiter))) continue;
    boundary = candidate;
    delimiter = candidateDelimiter;
    break;
  }
  if (!delimiter) {
    throw new Error("buildMultipart: could not pick a boundary that is absent from the payload");
  }

  const chunks = [];
  for (const field of fields) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${field.name}"\r\n` +
          `\r\n` +
          `${field.value}\r\n`,
        "utf8"
      )
    );
  }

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

// Whisper-style servers expect a bare language code ("en", "zh", "yue"), not a locale tag:
// faster-whisper rejects "en-US" with HTTP 400 and whisper.cpp does not recognise it. Trim the
// value, drop the literal "auto" (auto-detection is an omitted field), lowercase bare codes and
// reduce locale tags ("en-US", "zh_CN", "pt-BR", "yue-Hant-HK") to their primary subtag. Any
// other value ("english", "auto-detect") is passed through trimmed, untouched.
// Only strings count as a language: numbers, booleans, arrays and objects are junk from a
// client form and are treated like an omitted field, never stringified into a bogus code.
function normalizeLanguage(value) {
  if (typeof value !== "string") return "";
  const lang = value.trim();
  if (!lang || lang.toLowerCase() === "auto") return "";
  const bare = /^[A-Za-z]{2,3}$/.test(lang);
  const locale = /^([A-Za-z]{2,3})(?:[-_][A-Za-z0-9]{1,8})+$/.test(lang);
  if (bare || locale) return lang.split(/[-_]/)[0].toLowerCase();
  return lang;
}

// Reason text from one error entry: a plain string, or an object carrying a string
// message/msg/detail (OpenAI: {"error":{"message":"..."}}, FastAPI validation items: {"msg":"..."},
// FastAPI HTTPException: {"detail":"..."}).
function detailText(raw) {
  if (typeof raw === "string") return raw.trim();
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    if (typeof raw.message === "string" && raw.message.trim()) return raw.message.trim();
    if (typeof raw.msg === "string" && raw.msg.trim()) return raw.msg.trim();
    if (typeof raw.detail === "string" && raw.detail.trim()) return raw.detail.trim();
  }
  return "";
}

// A FastAPI-style validation list ({detail:[{loc, msg, type}, ...]}) is joined in order with
// "; ", skipping entries that carry no usable text (bare strings, numbers, empty objects), and
// bounded before snippet() trims it. Bare strings outside a list are still accepted as a reason.
function errorDetail(raw) {
  if (!Array.isArray(raw)) return detailText(raw);
  let out = "";
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const piece = detailText(item);
    if (!piece) continue;
    const next = out ? `${out}; ${piece}` : piece;
    if (next.length >= 400) return next.slice(0, 400);
    out = next;
  }
  return out;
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
  // "auto" is not a language code any server knows; the portable way to ask for
  // auto-detection is to leave the field out (the UI placeholder says "auto" too).
  const lang = normalizeLanguage(language);
  if (lang) fields.language = lang;
  // An explicit usable mime always wins; otherwise the filename extension may fill it in.
  const mime = normalizeMime(file.mime, "") || mimeFromFilename(file.filename) || "application/octet-stream";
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
    // Some servers answer HTTP 200 with an error payload instead of a transcript
    // ({"error": "..."} or FastAPI's {"detail": "..."}). Surface that reason so the run
    // record says why the upload was refused instead of a generic "no text" message.
    // snippet() adds an ellipsis when it truncates, so 199 keeps the whole reason within 200 chars.
    const reason = errorDetail(parsed.error) || errorDetail(parsed.detail);
    if (reason) throw new Error(`transcribe: the engine reported an error: ${displaySnippet(reason, 199)}`);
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
  const mime = resolveSpeakMime(res.contentType, audio);
  if (!mime) {
    const declared = normalizeMime(res.contentType, "");
    const got = declared ? printableType(res.contentType) : "";
    const readable = /^text\/|json|xml/.test(got) || isPrintableTextReply(audio);
    const preview = readable ? displaySnippet(decodePreviewText(audio.subarray(0, 2048)), 120) : "";
    throw new Error(`speak: the engine replied with ${got || "text"} instead of audio${preview ? ": " + preview : ""}`);
  }
  return { audio, mime, model: modelName };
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

// Models pinned through engine config, in priority order: config.model is the audio
// adapter's explicit override; config.defaultModel is the engine-wide default the runner
// resolves for steps whose model is empty or "auto". Both are offered (deduplicated), and
// "auto" / non-strings are ignored for each key exactly like the runner does.
function configuredIds(cfg) {
  const ids = [];
  for (const key of ["model", "defaultModel"]) {
    const raw = typeof cfg[key] === "string" ? cfg[key].trim() : "";
    if (!raw || raw.toLowerCase() === "auto") continue;
    if (!ids.includes(raw)) ids.push(raw);
  }
  return ids;
}

/**
 * Best-effort model list: GET <base>/v1/models.
 * - Listed models are mapped to {id}; models pinned in engine.config (config.model, then
 *   config.defaultModel) are kept ahead of the listed ones, without duplicates.
 * - HTTP errors (e.g. 404 on servers without the endpoint), invalid JSON, an unexpected
 *   shape or an empty list fall back to the configured models, or the capability default
 *   (whisper-1 for stt, tts-1 for tts) when none is configured.
 * - Connection failures and timeouts reject: an engine that does not answer is offline, so
 *   registry status checks and local discovery must not report it as available.
 * - An unusable engine.url (missing, wrong scheme, malformed) rejects before any request:
 *   silently reporting fallback models would make registry status checks and local discovery
 *   show an engine that can never answer as online.
 * - Timeout: options.timeoutMs wins, then engine.config.timeoutMs, then LIST_TIMEOUT_MS.
 */
async function listModels(engine, capability, options = {}) {
  const cfg = (engine && typeof engine.config === "object" && engine.config) || {};
  const kind = engine && typeof engine.kind === "string" ? engine.kind.trim().toLowerCase() : "";
  // Capability names are matched case-insensitively and trimmed ("TTS", " tts " -> tts); an empty
  // or missing capability falls back to the engine kind so a tts engine still gets tts-1.
  const requested = typeof capability === "string" ? capability.trim().toLowerCase() : "";
  const cap = requested || (kind === "tts" ? "tts" : "stt");
  const configured = configuredIds(cfg);
  const fallbackId = configured[0] || (cap === "tts" ? "tts-1" : "whisper-1");
  const fallback = () => ({
    models: configured.length ? configured.map((id) => ({ id })) : [{ id: fallbackId }],
  });
  const timeoutMs = timeoutFor(options && options.timeoutMs, LIST_TIMEOUT_MS, engine);
  const url = joinUrl(apiBase(engine), "/models");

  try {
    const res = await fetchJson(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      timeoutMs,
      label: "listModels",
    });
    const models = extractModels(res.json);
    if (!models || models.length === 0) return fallback();
    const missing = configured.filter((id) => !models.some((m) => m.id === id));
    if (missing.length) models.unshift(...missing.map((id) => ({ id })));
    return { models };
  } catch (err) {
    if (err && (err.code === "ECONNREFUSED" || err.code === "ETIMEOUT")) throw err;
    // http.js reports a timeout or dropped connection while the reply body is still being read
    // as a plain Error without a code. Treat that as a transport failure too: a half-sent
    // /v1/models reply must not make a stalled engine look online with fallback models.
    const message = err && typeof err.message === "string" ? err.message : "";
    if (/ (?:stopped answering while sending its reply|closed the connection before replying)\.$/.test(message)) {
      if (!err.code) err.code = / stopped answering while sending its reply\.$/.test(message) ? "ETIMEOUT" : "ECONNRESET";
      throw err;
    }
    return fallback();
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  LIST_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  apiBase,
  buildMultipart,
  transcribe,
  speak,
  listModels,
};
