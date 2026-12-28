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

function timeoutFor(value, fallback, engine) {
  const candidates = [value, engine && engine.config && engine.config.timeoutMs];
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return fallback;
}

// engine.url is already normalized (no trailing slash); a base path such as /llama is kept and
// the Ollama endpoints are appended to it. A query string or fragment (for example from a URL
// copied out of a browser tab) is dropped: endpoints are joined onto the path, so keeping it
// would corrupt every request.
function apiBase(engine) {
  const base = String((engine && engine.url) || "")
    .trim()
    .replace(/[?#][\s\S]*$/, "")
    .replace(/\/+$/, "");
  if (!base) throw new Error("The Ollama engine has no URL configured.");
  return base;
}

function optionNumber(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Ollama chat option ${name} must be a number.`);
  return n;
}

// GET /api/tags -> { models: [{ id, name, sizeBytes? }] }
async function listModels(engine, options = {}) {
  const base = apiBase(engine);
  const timeoutMs = timeoutFor(options && options.timeoutMs, LIST_TIMEOUT_MS, engine);
  const { json } = await fetchJson(joinUrl(base, "/api/tags"), { method: "GET", timeoutMs, label: LABEL });
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error(`Ollama at ${safeUrl(base)} sent a reply in an unexpected shape (expected a JSON object listing models).`);
  }
  if (!Array.isArray(json.models)) {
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
  const { engine, model, system, prompt, temperature, maxTokens, timeoutMs } = input && typeof input === "object" ? input : {};
  const base = apiBase(engine);
  const modelName = typeof model === "string" ? model.trim() : "";
  if (!modelName) throw new Error("Choose a model before sending a chat request to Ollama.");
  if (typeof prompt !== "string") throw new Error("Ollama chat needs a prompt string.");

  const messages = [];
  if (typeof system === "string" && system.trim()) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: prompt });

  const temp = optionNumber(temperature, DEFAULT_TEMPERATURE, "temperature");
  // Floor before validating so a fraction such as 0.5 cannot slip through as num_predict: 0.
  const max = Math.floor(optionNumber(maxTokens, DEFAULT_MAX_TOKENS, "maxTokens"));
  if (max <= 0) throw new Error("Ollama chat option maxTokens must be greater than zero.");

  const body = {
    model: modelName,
    stream: false,
    messages,
    options: { temperature: temp, num_predict: max },
  };

  const { json } = await fetchJson(joinUrl(base, "/api/chat"), {
    method: "POST",
    json: body,
    timeoutMs: timeoutFor(timeoutMs, DEFAULT_TIMEOUT_MS, engine),
    label: LABEL,
  });

  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error(`Ollama at ${safeUrl(base)} sent a reply in an unexpected shape (expected a JSON object).`);
  }
  const message = json.message;
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    if (json.error) throw new Error(`Ollama reported an error: ${snippet(json.error, 200)}`);
    throw new Error(`Ollama at ${safeUrl(base)} replied without a message (missing "message" field).`);
  }
  if (typeof message.content !== "string") {
    throw new Error(`Ollama at ${safeUrl(base)} replied without text (missing "message.content" string).`);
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
};
