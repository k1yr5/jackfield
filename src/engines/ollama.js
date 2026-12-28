"use strict";

// Ollama chat adapter: GET /api/tags for the model list, POST /api/chat for generation.
// See docs/SPEC.md §6.2. All requests go through src/engines/http.js (built-in fetch only);
// no credentials or auth headers are ever attached.

const { fetchJson, joinUrl, safeUrl, snippet } = require("./http.js");

const LABEL = "Ollama";
const DEFAULT_TIMEOUT_MS = 60000;
const LIST_TIMEOUT_MS = 4000;
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_MAX_TOKENS = 1024;
// Largest delay AbortSignal.timeout handles as a plain 32-bit signed timer (about 24.8 days).
// Bigger values either overflow to a 1 ms timer (2^31..2^32-1 ms) or make AbortSignal.timeout
// throw a RangeError, which http.js would misreport as an unreachable engine, so clamp there.
const MAX_TIMEOUT_MS = 2147483647;

// Explicit timeoutMs wins, then engine.config.timeoutMs, then the default. Only positive finite
// numbers (or numeric strings) count: booleans, arrays and objects are ignored instead of being
// coerced (Number(true) is 1, which would cut every request down to the 50 ms floor).
// A positive sub-millisecond value is kept at 1 ms so http.js still applies its 50 ms floor;
// rounding it down to 0 would make http.js treat it as unset and wait the full 60 s default.
// Huge values are clamped to MAX_TIMEOUT_MS instead of breaking the timer in http.js.
function timeoutFor(value, fallback, engine) {
  for (const raw of [value, engine && engine.config && engine.config.timeoutMs]) {
    let n = NaN;
    if (typeof raw === "number") n = raw;
    else if (typeof raw === "string" && raw.trim() !== "") n = Number(raw.trim());
    if (Number.isFinite(n) && n > 0) return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(n)));
  }
  return fallback;
}

// Suffix stripping works on path segments from the end inwards and lowercases the path once, so
// even a programmatically over-long URL (thousands of repeated /api/chat segments, far past the
// 300-character cap the registry applies) costs linear time instead of the quadratic string
// copying a repeated end-anchored regular-expression replace would do (SR-018).
const STRIP_SUFFIXES = [
  ["api"],
  ["api", "tags"],
  ["api", "chat"],
  ["api", "generate"],
  ["v1"],
  ["v1", "chat", "completions"],
  ["v1", "completions"],
  ["v1", "models"],
  ["v1", "embeddings"],
  ["v1", "responses"],
];

function stripEndpointSuffix(path) {
  const segments = path.split("/");
  const lower = segments.map((s) => s.toLowerCase());
  let end = segments.length;
  for (;;) {
    // A stripped suffix can expose empty segments ("/llama//api" -> "/llama/"); drop them too.
    while (end > 1 && segments[end - 1] === "") end--;
    let matched = 0;
    for (const suffix of STRIP_SUFFIXES) {
      // The whole path must not be consumed as a suffix: the match has to start after a "/".
      if (suffix.length >= end) continue;
      let ok = true;
      for (let i = 0; i < suffix.length; i++) {
        if (lower[end - suffix.length + i] !== suffix[i]) {
          ok = false;
          break;
        }
      }
      if (ok && suffix.length > matched) matched = suffix.length;
    }
    if (!matched) break;
    end -= matched;
  }
  return segments.slice(0, end).join("/");
}

// engine.url is already normalized (no trailing slash); a base path such as /llama is kept and
// the Ollama endpoints are appended to it. A query string or fragment (for example from a URL
// copied out of a browser tab) is dropped: endpoints are joined onto the path, so keeping it
// would corrupt every request. Endpoint URLs pasted from Ollama's docs or a client
// (http://host:11434/api/tags, .../api/chat, .../api/generate) are accepted as well: the endpoint
// suffix is dropped before /api/tags or /api/chat is joined, so it is never sent twice. The API root
// (.../api) is dropped the same way, so http://host:11434/api still reaches /api/tags instead
// of /api/api/tags; only a whole trailing segment counts, so /llama/my-api stays intact. The same goes
// for the OpenAI-compatible address Ollama documents for other clients: a trailing /v1 (or
// /v1/chat/completions, /v1/completions, /v1/models, /v1/embeddings, /v1/responses) on an Ollama
// engine URL is dropped too, so a URL like http://host:11434/v1 (or any endpoint URL from
// Ollama's OpenAI-compatibility docs) still reaches the native /api endpoints instead of
// /v1/api/tags. A /v1/<endpoint> pair is only dropped directly after /v1, so lookalike path
// prefixes such as /llama/completions or /llama/embeddings are kept.
// Suffixes are stripped from the path only, never from the host name: a host called "v1"
// (http://v1) is a valid address, not a trailing /v1 segment.
function apiBase(engine) {
  let base = String((engine && engine.url) || "")
    .trim()
    .replace(/[?#][\s\S]*$/, "")
    .replace(/\/+$/, "");
  if (!base) throw new Error("The Ollama engine has no URL configured.");
  // Split off scheme://authority so suffix stripping only ever touches the path.
  const m = /^(https?:\/\/[^/]*)(\/[\s\S]*)?$/i.exec(base);
  const authority = m ? m[1] : "";
  const path = stripEndpointSuffix(m ? m[2] || "" : base);
  base = authority + path;
  if (!base) throw new Error("The Ollama engine has no URL configured.");
  if (!/^https?:\/\//i.test(base)) throw new Error("The Ollama engine URL must start with http:// or https://.");
  let parsed;
  try {
    parsed = new URL(base);
    if (!parsed.hostname) throw new Error("no host");
  } catch {
    throw new Error("The Ollama engine URL is not a valid address.");
  }
  // Credentials in the URL are never sent (fetch refuses such URLs) and are never echoed in
  // errors, so reject them up front with an actionable message instead of a generic
  // "Could not reach ..." failure. Mirrors the audio adapter.
  if (parsed.username || parsed.password) {
    throw new Error("The Ollama engine URL must not include a username or password; use the plain server address.");
  }
  return base;
}

// Error payloads seen in the wild: Ollama's {error:"..."}, OpenAI/vLLM's {error:{message:"..."}}
// and FastAPI-style {detail:"..."} or a validation-error list {detail:[{msg:"..."}]}. A list is
// joined in order, skipping unusable entries, and bounded before snippet() trims it.
function detailText(raw) {
  if (typeof raw === "string") return raw.trim();
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    if (typeof raw.message === "string") return raw.message.trim();
    if (typeof raw.msg === "string") return raw.msg.trim();
    if (typeof raw.detail === "string") return raw.detail.trim();
  }
  return "";
}

function errorDetail(raw) {
  if (!Array.isArray(raw)) return detailText(raw);
  let out = "";
  for (const item of raw) {
    const piece = detailText(item);
    if (!piece) continue;
    const next = out ? `${out}; ${piece}` : piece;
    if (next.length >= 400) return next.slice(0, 400);
    out = next;
  }
  return out;
}

// Accepts finite numbers and numeric strings. Booleans, arrays, objects and other non-numeric
// values are rejected instead of being coerced (Number(true) is 1, Number([5]) is 5). A blank
// string counts as "not set" and falls back to the default, like timeoutMs does.
function optionNumber(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string" && value.trim() === "") return fallback;
  let n = NaN;
  if (typeof value === "number") n = value;
  else if (typeof value === "string") n = Number(value.trim());
  if (!Number.isFinite(n)) throw new Error(`Ollama chat option ${name} must be a number.`);
  return n;
}

// Reasoning models (gpt-oss, qwen3, deepseek-r1, ...) may spend a long time thinking before
// they answer, which is rarely wanted in a short pipeline step. Ollama takes a top-level `think`
// field on /api/chat: true or false, and (for gpt-oss) "low" / "medium" / "high". The field is
// left out unless the caller passes `think` or the engine config sets `think`, so other models
// and servers see exactly the documented request body. An explicit `think` argument wins over
// engine.config.think. Booleans pass through; level names are trimmed and lowercased. Anything
// else is a clear Error instead of a silently ignored typo or a confusing 400 from Ollama.
const THINK_LEVELS = new Set(["low", "medium", "high"]);

function thinkOption(value, source) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && THINK_LEVELS.has(value.trim().toLowerCase())) {
    return value.trim().toLowerCase();
  }
  throw new Error(`Ollama chat option ${source} must be true, false, "low", "medium" or "high".`);
}

// Structured output works the same way: Ollama takes a top-level `format` field on /api/chat,
// either "json" (JSON mode) or a JSON schema object (structured outputs). It is left out unless
// the caller passes `format` or the engine config sets `format`, so other models and servers see
// exactly the documented request body. An explicit `format` argument wins over engine.config.format
// and `format: null` clears it. "json" is trimmed and lowercased; schema objects pass through as
// given. Anything else is a clear Error instead of a confusing 400 from Ollama.
function formatOption(value, source) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && value.trim().toLowerCase() === "json") return "json";
  if (typeof value === "object" && !Array.isArray(value)) return value;
  throw new Error(`Ollama chat option ${source} must be "json" or a JSON schema object.`);
}

// Model keep-alive: Ollama unloads a model 5 minutes after its last request unless told otherwise.
// A pipeline that calls the same model in several steps (or a person trying it out) can keep it
// loaded across calls with a top-level `keep_alive` field on /api/chat: a number of seconds
// (negative keeps it loaded indefinitely, 0 unloads it right after the reply) or a Go-style
// duration string such as "10m" or "1h30m". It is left out unless the caller passes `keepAlive`
// or the engine config sets `keepAlive`, so other models and servers see exactly the documented
// request body. An explicit `keepAlive` argument wins over engine.config.keepAlive and
// `keepAlive: null` clears it. Whole-number strings ("-1", "0", "300") are sent as numbers because
// Ollama's duration parser needs a unit; fraction and unit strings pass through trimmed. Anything
// else is a clear Error instead of a silently ignored typo or a confusing 400 from Ollama.
const KEEP_ALIVE_DURATION = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h)(?:(?:\d+(?:\.\d+)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))*$/;

function keepAliveOption(value, source) {
  const fail = () =>
    new Error(`Ollama chat option ${source} must be a number of seconds (for example 300, -1 or 0) or a duration string such as "10m" or "1h30m".`);
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw fail();
    return value;
  }
  if (typeof value === "string") {
    const v = value.trim();
    if (/^-?\d+$/.test(v)) {
      const n = Number(v);
      if (Number.isSafeInteger(n)) return n;
      throw fail();
    }
    if (KEEP_ALIVE_DURATION.test(v)) return v;
  }
  throw fail();
}

// GET /api/tags -> { models: [{ id, name, sizeBytes? }] }
async function listModels(engine, options = {}) {
  const base = apiBase(engine);
  const timeoutMs = timeoutFor(options && options.timeoutMs, LIST_TIMEOUT_MS, engine);
  const { json, text } = await fetchJson(joinUrl(base, "/api/tags"), { method: "GET", timeoutMs, label: LABEL });
  if (text === "") {
    throw new Error(`Ollama at ${safeUrl(base)} sent an empty reply to the model-list request (expected a JSON object listing models).`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error(`Ollama at ${safeUrl(base)} sent a reply in an unexpected shape (expected a JSON object listing models).`);
  }
  if (!Array.isArray(json.models)) {
    const detail = errorDetail(json.error) || errorDetail(json.detail);
    if (detail) throw new Error(`Ollama reported an error: ${snippet(detail, 200)}`);
    throw new Error(`Ollama at ${safeUrl(base)} did not return a model list (missing "models" array).`);
  }
  const models = [];
  const seen = new Set();
  for (const entry of json.models) {
    if (!entry || typeof entry !== "object") continue;
    const rawName = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : "";
    const rawModel = typeof entry.model === "string" && entry.model.trim() ? entry.model.trim() : "";
    const id = rawName || rawModel;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const item = { id, name: id };
    if (typeof entry.size === "number" && Number.isFinite(entry.size) && entry.size >= 0) item.sizeBytes = entry.size;
    models.push(item);
  }
  return { models };
}

// POST /api/chat -> { text, model }
async function chat(input) {
  const { engine, model, system, prompt, temperature, maxTokens, timeoutMs, think, format, keepAlive } =
    input && typeof input === "object" ? input : {};
  const base = apiBase(engine);
  const modelName = typeof model === "string" ? model.trim() : "";
  if (!modelName) throw new Error("Choose a model before sending a chat request to Ollama.");
  if (typeof prompt !== "string") throw new Error("Ollama chat needs a prompt string.");
  // An omitted, null or blank system prompt means "no system message" (contract). Any other
  // non-string value is a caller mistake: reject it up front instead of silently dropping it.
  if (system !== undefined && system !== null && typeof system !== "string") {
    throw new Error("Ollama chat option system must be a string.");
  }

  const messages = [];
  if (typeof system === "string" && system.trim()) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: prompt });

  const temp = optionNumber(temperature, DEFAULT_TEMPERATURE, "temperature");
  // Floor before validating so a fraction such as 0.5 cannot slip through as num_predict: 0.
  const max = Math.floor(optionNumber(maxTokens, DEFAULT_MAX_TOKENS, "maxTokens"));
  if (max <= 0) throw new Error("Ollama chat option maxTokens must be greater than zero.");

  const configuredThink = engine && engine.config && typeof engine.config === "object" ? engine.config.think : undefined;
  const thinkValue = think !== undefined ? think : configuredThink;
  const thinkField = thinkOption(thinkValue, think !== undefined ? "think" : "config.think");

  const configuredFormat = engine && engine.config && typeof engine.config === "object" ? engine.config.format : undefined;
  const formatValue = format !== undefined ? format : configuredFormat;
  const formatField = formatOption(formatValue, format !== undefined ? "format" : "config.format");

  const configuredKeepAlive =
    engine && engine.config && typeof engine.config === "object" ? engine.config.keepAlive : undefined;
  const keepAliveValue = keepAlive !== undefined ? keepAlive : configuredKeepAlive;
  const keepAliveField = keepAliveOption(keepAliveValue, keepAlive !== undefined ? "keepAlive" : "config.keepAlive");

  const body = {
    model: modelName,
    stream: false,
    messages,
    options: { temperature: temp, num_predict: max },
  };
  if (thinkField !== undefined) body.think = thinkField;
  if (formatField !== undefined) body.format = formatField;
  if (keepAliveField !== undefined) body.keep_alive = keepAliveField;

  const { json, text: replyText } = await fetchJson(joinUrl(base, "/api/chat"), {
    method: "POST",
    json: body,
    timeoutMs: timeoutFor(timeoutMs, DEFAULT_TIMEOUT_MS, engine),
    label: LABEL,
  });

  if (replyText === "") {
    throw new Error(`Ollama at ${safeUrl(base)} sent an empty reply to the chat request (expected a JSON object).`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error(`Ollama at ${safeUrl(base)} sent a reply in an unexpected shape (expected a JSON object).`);
  }
  const message = json.message;
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    const detail = errorDetail(json.error) || errorDetail(json.detail);
    if (detail) throw new Error(`Ollama reported an error: ${snippet(detail, 200)}`);
    throw new Error(`Ollama at ${safeUrl(base)} replied without a message (missing "message" field).`);
  }
  if (typeof message.content !== "string") {
    throw new Error(`Ollama at ${safeUrl(base)} replied without text (missing "message.content" string).`);
  }
  // With thinking enabled (or on models that always think), a reasoning model can use up
  // num_predict before it writes any answer: message.content is "" and the trace sits in
  // message.thinking, with done_reason "length" when the token budget ran out. Report that
  // clearly instead of handing an empty answer to the pipeline. A real answer always wins, and
  // blank or non-string thinking values are ignored.
  if (message.content === "" && typeof message.thinking === "string" && message.thinking.trim()) {
    const doneReason = typeof json.done_reason === "string" ? json.done_reason.trim().toLowerCase() : "";
    if (doneReason === "length") {
      throw new Error(`Ollama spent its whole token budget on thinking and returned no answer (done_reason "length"). Raise maxTokens for this step or set think: false.`);
    }
    throw new Error(`Ollama returned thinking but no answer. Raise maxTokens for this step or set think: false.`);
  }
  const replyModel = typeof json.model === "string" && json.model.trim() ? json.model.trim() : modelName;
  return { text: message.content, model: replyModel };
}

module.exports = {
  listModels,
  chat,
  apiBase,
  DEFAULT_TIMEOUT_MS,
  LIST_TIMEOUT_MS,
  DEFAULT_TEMPERATURE,
  DEFAULT_MAX_TOKENS,
  MAX_TIMEOUT_MS,
};
