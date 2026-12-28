"use strict";

// OpenAI-compatible chat adapter (llama.cpp server, LM Studio, vLLM, ...):
// GET /v1/models for the model list, POST /v1/chat/completions for generation.
// See docs/SPEC.md §6.2. All requests go through src/engines/http.js (built-in fetch only);
// no credentials or auth headers are ever attached.

const { fetchJson, joinUrl, safeUrl, snippet } = require("./http.js");

const LABEL = "OpenAI-compatible engine";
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

// engine.url may be the server root (http://host:8080), a path prefix (http://host:8080/llama)
// or already end in /v1. Path prefixes are preserved; /v1 is appended only when missing.
// People also paste the endpoint a server prints in its UI ("Use this URL:
// http://localhost:1234/v1/chat/completions"), so a trailing /v1 endpoint suffix
// (/chat/completions, /completions, /models, /embeddings, /responses) is dropped only when
// it directly follows /v1 - the canonical endpoint form. Chained suffixes such as
// /v1/chat/completions/v1/models are peeled from the end in one linear pass, the same way
// the Ollama adapter strips its pasted endpoints. Real proxy prefixes that merely share
// those names (http://host/models, http://host/llama/chat/completions) are kept as base paths.
// A trailing /v1 in any letter case is normalized to lowercase. A
// query string or fragment (for example from a URL copied out of a browser tab) is dropped:
// endpoints are joined onto the path, so keeping it would corrupt every request. Suffix work
// happens on the path only, never on the host, so a host called "v1" stays intact.
const ENDPOINT_SEGMENTS = new Set(["completions", "models", "embeddings", "responses"]);

function stripEndpointSuffix(path) {
  const segments = path.split("/");
  const lower = segments.map((s) => s.toLowerCase());
  let end = segments.length;
  for (;;) {
    while (end > 1 && segments[end - 1] === "") end--;
    // "/v1/chat/completions": the two endpoint segments after /v1.
    if (
      end - 3 > 0 &&
      lower[end - 3] === "v1" &&
      lower[end - 2] === "chat" &&
      lower[end - 1] === "completions"
    ) {
      end -= 3;
      continue;
    }
    // "/v1/models" and friends: one endpoint segment after /v1.
    if (end - 2 > 0 && lower[end - 2] === "v1" && ENDPOINT_SEGMENTS.has(lower[end - 1])) {
      end -= 2;
      continue;
    }
    break;
  }
  return segments.slice(0, end).join("/");
}

function apiBase(engine) {
  let base = String((engine && engine.url) || "")
    .trim()
    .replace(/[?#][\s\S]*$/, "")
    .replace(/\/+$/, "");
  if (!base) throw new Error("The OpenAI-compatible engine has no URL configured.");
  const m = /^(https?:\/\/[^/]*)(\/[\s\S]*)?$/i.exec(base);
  const authority = m ? m[1] : "";
  let path = m ? m[2] || "" : base;
  if (authority) {
    path = stripEndpointSuffix(path);
  } else {
    // A relative leftover such as "/models" or "/chat/completions" is not an address.
    path = path.replace(/\/(?:chat\/completions|models)$/i, "");
  }
  path = path.replace(/\/+$/, "");
  if (!authority && !path) throw new Error("The OpenAI-compatible engine has no URL configured.");
  if (/\/v1$/i.test(path)) path = path.replace(/\/v1$/i, "/v1");
  else path = path + "/v1";
  base = authority + path;
  if (!/^https?:\/\//i.test(base)) {
    throw new Error("The OpenAI-compatible engine URL must start with http:// or https://.");
  }
  let parsed;
  try {
    parsed = new URL(base);
    if (!parsed.hostname) throw new Error("no host");
  } catch {
    throw new Error("The OpenAI-compatible engine URL is not a valid address.");
  }
  // Credentials in the URL are never sent (fetch refuses such URLs) and are never echoed in
  // errors, so reject them up front with an actionable message instead of a generic
  // "Could not reach ..." failure. Mirrors the audio adapter.
  if (parsed.username || parsed.password) {
    throw new Error("The OpenAI-compatible engine URL must not include a username or password; use the plain server address.");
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
  if (!Number.isFinite(n)) throw new Error(`${LABEL} chat option ${name} must be a number.`);
  return n;
}

// Token-limit field name. Newer OpenAI reasoning models (o1, o3, gpt-5, ...) and gateways in
// front of them reject the classic `max_tokens` field and require `max_completion_tokens`
// instead. The body keeps `max_tokens` (the documented shape) unless the caller passes
// `maxTokensField` or the engine config sets `maxTokensField`, so every other server sees exactly
// the same request. An explicit argument wins over engine.config.maxTokensField and
// `maxTokensField: null` restores the default. Values are trimmed and lowercased; only the two
// OpenAI field names are accepted. Anything else is a clear Error instead of a silently ignored
// typo or a confusing 400 from the server.
const MAX_TOKENS_FIELDS = new Set(["max_tokens", "max_completion_tokens"]);

function maxTokensFieldOption(value, source) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (MAX_TOKENS_FIELDS.has(v)) return v;
  }
  throw new Error(`${LABEL} chat option ${source} must be "max_tokens" or "max_completion_tokens".`);
}

// Structured output: OpenAI-compatible servers take a top-level `response_format` on
// /v1/chat/completions: { type: "json_object" }, { type: "json_schema", json_schema: { name,
// schema, ... } } or { type: "text" }. It is left out unless the caller passes `responseFormat`
// or the engine config sets `responseFormat`, so other models and servers see exactly the
// documented request body. An explicit argument wins over engine.config.responseFormat and
// `responseFormat: null` clears it. The value is copied, never mutated: the type is trimmed and
// lowercased, and a json_schema entry must carry a non-empty name and a schema object. Anything
// else is a clear Error instead of a silently ignored typo or a confusing 400 from the server.
const RESPONSE_FORMAT_TYPES = new Set(["text", "json_object", "json_schema"]);

function responseFormatOption(value, source) {
  if (value === undefined || value === null) return undefined;
  const fail = () =>
    new Error(
      `${LABEL} chat option ${source} must be { type: "json_object" }, { type: "json_schema", json_schema: { name, schema } } or { type: "text" }.`
    );
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
  if (typeof value.type !== "string") throw fail();
  const type = value.type.trim().toLowerCase();
  if (!RESPONSE_FORMAT_TYPES.has(type)) throw fail();
  if (type === "json_schema") {
    const schema = value.json_schema;
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw fail();
    if (typeof schema.name !== "string" || !schema.name.trim()) throw fail();
    if (!schema.schema || typeof schema.schema !== "object" || Array.isArray(schema.schema)) throw fail();
  }
  return { ...value, type };
}

// Content is usually a string; newer APIs may return an array of parts such as
// [{ type: "text", text: "..." }]. Text parts are joined in order; null means no usable text.
// A lone part object ({ type: "text", text: "..." }) is accepted in place of a one-item array,
// because some gateways serialize a single part that way instead of wrapping it. Two more
// shapes seen in the wild are tolerated: a text payload serialized as { value: "..." }
// (responses-style parts) and a part list nested inside another array.
function textPayload(text) {
  if (typeof text === "string") return text;
  if (text && typeof text === "object" && !Array.isArray(text) && typeof text.value === "string") return text.value;
  return null;
}

function partText(part) {
  if (typeof part === "string") return part;
  if (
    part &&
    typeof part === "object" &&
    !Array.isArray(part) &&
    (part.type === undefined || part.type === "text" || part.type === "output_text")
  ) {
    return textPayload(part.text);
  }
  return null;
}

// Walks part lists with an explicit stack instead of recursion, so a malformed reply with
// thousands of nested arrays ends in the normal "without text content" error rather than a
// stack overflow. Order is preserved by pushing nested arrays back in reverse.
function collectParts(list, pieces) {
  const stack = [];
  for (let i = list.length - 1; i >= 0; i--) stack.push(list[i]);
  while (stack.length > 0) {
    const item = stack.pop();
    if (Array.isArray(item)) {
      for (let i = item.length - 1; i >= 0; i--) stack.push(item[i]);
      continue;
    }
    const text = partText(item);
    if (text !== null) pieces.push(text);
  }
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return partText(content);
  const pieces = [];
  collectParts(content, pieces);
  if (pieces.length === 0 && content.length > 0) return null;
  return pieces.join("");
}

// Newer chat-completions replies can decline to answer instead of producing text: the message
// then carries a `refusal` string (content is null or absent), or a content part shaped
// { type: "refusal", refusal: "..." } (in a content array, or on its own the way a lone text
// part may be serialized). Such replies are errors with the engine's own reason rather than an
// empty answer. The content array is walked with an explicit stack, the same way collectParts
// does, so deeply nested junk cannot overflow the call stack.
function refusalFromMessage(message) {
  if (!message || typeof message !== "object") return "";
  const direct = typeof message.refusal === "string" ? message.refusal.trim() : "";
  if (direct) return direct;
  const content = message.content;
  if (content && typeof content === "object" && !Array.isArray(content)) {
    if (content.type === "refusal" && typeof content.refusal === "string") return content.refusal.trim();
    return "";
  }
  if (!Array.isArray(content)) return "";
  const found = [];
  const stack = [];
  for (let i = content.length - 1; i >= 0; i--) stack.push(content[i]);
  while (stack.length > 0) {
    const item = stack.pop();
    if (Array.isArray(item)) {
      for (let i = item.length - 1; i >= 0; i--) stack.push(item[i]);
      continue;
    }
    if (item && typeof item === "object" && item.type === "refusal" && typeof item.refusal === "string") {
      const piece = item.refusal.trim();
      if (piece) found.push(piece);
    }
  }
  return found.join(" ").trim();
}

// Reasoning models behind OpenAI-compatible servers (llama.cpp, LM Studio, vLLM, ...) can spend
// the whole token budget on their reasoning trace and answer with no text at all: content is
// "" / null / [] while the trace sits in `reasoning_content` (llama.cpp, vLLM), `reasoning`
// (some gateways), `thinking` (gateways that pass Ollama-style messages through), or in
// reasoning-typed content parts such as { type: "thinking", thinking: "..." } /
// { type: "reasoning", text: "..." } (the parts are never treated as answer text by
// contentToText). That is not a usable answer, so chat() reports it with an actionable message
// instead of returning an empty string or a generic missing-content error. Blank or non-string
// values do not count as reasoning.
const REASONING_PART_TYPES = new Set(["thinking", "reasoning"]);

function partReasoning(part) {
  if (!part || typeof part !== "object" || Array.isArray(part)) return "";
  if (typeof part.type !== "string" || !REASONING_PART_TYPES.has(part.type.trim().toLowerCase())) return "";
  for (const key of ["thinking", "text", "reasoning"]) {
    const raw = part[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return "";
}

function reasoningFromMessage(message) {
  if (!message || typeof message !== "object") return "";
  for (const key of ["reasoning_content", "reasoning", "thinking"]) {
    const raw = message[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  const content = message.content;
  if (Array.isArray(content)) {
    // Explicit stack, the same way collectParts walks the array, so deeply nested junk cannot
    // overflow the call stack.
    const stack = [];
    for (let i = content.length - 1; i >= 0; i--) stack.push(content[i]);
    while (stack.length > 0) {
      const item = stack.pop();
      if (Array.isArray(item)) {
        for (let i = item.length - 1; i >= 0; i--) stack.push(item[i]);
        continue;
      }
      const piece = partReasoning(item);
      if (piece) return piece;
    }
    return "";
  }
  return partReasoning(content);
}

// GET /v1/models -> { models: [{ id }] } sorted by id.
async function listModels(engine, options = {}) {
  const base = apiBase(engine);
  const timeoutMs = timeoutFor(options && options.timeoutMs, LIST_TIMEOUT_MS, engine);
  const { json, text } = await fetchJson(joinUrl(base, "models"), { method: "GET", timeoutMs, label: LABEL });
  if (text === "") {
    throw new Error(`${LABEL} at ${safeUrl(base)} sent an empty reply to the model-list request (expected a JSON object listing models).`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error(`${LABEL} at ${safeUrl(base)} sent a reply in an unexpected shape (expected a JSON object listing models).`);
  }
  if (!Array.isArray(json.data)) {
    const detail = errorDetail(json.error) || errorDetail(json.detail);
    if (detail) throw new Error(`${LABEL} reported an error: ${snippet(detail, 200)}`);
    throw new Error(`${LABEL} at ${safeUrl(base)} did not return a model list (missing "data" array).`);
  }
  const ids = [];
  const seen = new Set();
  for (const entry of json.data) {
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.id !== "string") continue;
    const id = entry.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { models: ids.map((id) => ({ id })) };
}

// POST /v1/chat/completions -> { text, model }
async function chat(input) {
  const { engine, model, system, prompt, temperature, maxTokens, timeoutMs, responseFormat, maxTokensField } =
    input && typeof input === "object" ? input : {};
  const base = apiBase(engine);
  const modelName = typeof model === "string" ? model.trim() : "";
  if (!modelName) throw new Error(`Choose a model before sending a chat request to the ${LABEL.toLowerCase()}.`);
  if (typeof prompt !== "string") throw new Error(`${LABEL} chat needs a prompt string.`);
  // An omitted, null or blank system prompt means "no system message" (contract). Any other
  // non-string value is a caller mistake: reject it up front instead of silently dropping it.
  if (system !== undefined && system !== null && typeof system !== "string") {
    throw new Error(`${LABEL} chat option system must be a string.`);
  }

  const messages = [];
  if (typeof system === "string" && system.trim()) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: prompt });

  const temp = optionNumber(temperature, DEFAULT_TEMPERATURE, "temperature");
  // Floor before validating so a fraction such as 0.5 cannot slip through as max_tokens: 0.
  const max = Math.floor(optionNumber(maxTokens, DEFAULT_MAX_TOKENS, "maxTokens"));
  if (max <= 0) throw new Error(`${LABEL} chat option maxTokens must be greater than zero.`);

  const configuredResponseFormat =
    engine && engine.config && typeof engine.config === "object" ? engine.config.responseFormat : undefined;
  const responseFormatValue = responseFormat !== undefined ? responseFormat : configuredResponseFormat;
  const responseFormatField = responseFormatOption(
    responseFormatValue,
    responseFormat !== undefined ? "responseFormat" : "config.responseFormat"
  );

  const configuredMaxTokensField =
    engine && engine.config && typeof engine.config === "object" ? engine.config.maxTokensField : undefined;
  const maxTokensFieldValue = maxTokensField !== undefined ? maxTokensField : configuredMaxTokensField;
  const maxTokensFieldName =
    maxTokensFieldOption(maxTokensFieldValue, maxTokensField !== undefined ? "maxTokensField" : "config.maxTokensField") ||
    "max_tokens";

  const body = {
    model: modelName,
    messages,
    temperature: temp,
  };
  body[maxTokensFieldName] = max;
  if (responseFormatField !== undefined) body.response_format = responseFormatField;

  const { json, text: replyText } = await fetchJson(joinUrl(base, "chat/completions"), {
    method: "POST",
    json: body,
    timeoutMs: timeoutFor(timeoutMs, DEFAULT_TIMEOUT_MS, engine),
    label: LABEL,
  });

  if (replyText === "") {
    throw new Error(`${LABEL} at ${safeUrl(base)} sent an empty reply to the chat request (expected a JSON object).`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error(`${LABEL} at ${safeUrl(base)} sent a reply in an unexpected shape (expected a JSON object).`);
  }
  const choices = json.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    const detail = errorDetail(json.error) || errorDetail(json.detail);
    if (detail) throw new Error(`${LABEL} reported an error: ${snippet(detail, 200)}`);
    throw new Error(`${LABEL} at ${safeUrl(base)} replied without choices (missing "choices" array).`);
  }
  const first = choices[0];
  if (!first || typeof first !== "object" || Array.isArray(first)) {
    throw new Error(`${LABEL} at ${safeUrl(base)} sent a reply in an unexpected shape (choices[0] is not an object).`);
  }
  const message = first.message;
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new Error(`${LABEL} at ${safeUrl(base)} replied without a message (missing "choices[0].message").`);
  }
  const text = contentToText(message.content);
  const finishReason =
    typeof first.finish_reason === "string" ? first.finish_reason.trim().toLowerCase() : "";
  // A refusal with no text answer (content null, missing, an empty array or an empty string) is
  // reported with the engine's reason. A reply that does carry text is returned even if a
  // refusal field is also present.
  const refusal = text === null || text === "" ? refusalFromMessage(message) : "";
  // Some OpenAI-compatible servers (Azure OpenAI and gateways in front of it) answer from the
  // safety filter with finish_reason "content_filter" and no text at all: content null or "".
  // Report the filter as the reason instead of the generic missing-content error or an empty
  // answer. A reply that still carries text is returned as usual.
  const filtered = (text === null || text === "") && finishReason === "content_filter";
  if (text === null || text === "") {
    if (refusal) throw new Error(`${LABEL} refused to answer: ${snippet(refusal, 200)}`);
    if (filtered) throw new Error(`${LABEL} blocked the reply with its content filter (finish_reason "content_filter") and returned no text.`);
    // A reasoning-only reply (no answer text, but a reasoning trace) is reported as such. When
    // the engine also ran out of tokens, say so, because raising maxTokens is the fix.
    if (reasoningFromMessage(message)) {
      if (finishReason === "length") {
        throw new Error(`${LABEL} spent its whole token budget on reasoning and returned no answer (finish_reason "length"). Raise maxTokens for this step.`);
      }
      throw new Error(`${LABEL} returned reasoning but no answer. Raise maxTokens for this step.`);
    }
    // No refusal, filter or reasoning explanation: keep the original missing-content errors.
    if (text === null) {
      throw new Error(`${LABEL} at ${safeUrl(base)} replied without text content (missing "choices[0].message.content").`);
    }
  }
  const replyModel = typeof json.model === "string" && json.model.trim() ? json.model.trim() : modelName;
  return { text, model: replyModel };
}

module.exports = {
  listModels,
  chat,
  apiBase,
  contentToText,
  DEFAULT_TIMEOUT_MS,
  LIST_TIMEOUT_MS,
  DEFAULT_TEMPERATURE,
  DEFAULT_MAX_TOKENS,
  MAX_TIMEOUT_MS,
};
