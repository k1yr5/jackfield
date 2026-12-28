// Engine registry: kinds, validation, capability map, model listing, status refresh and
// localhost discovery. See docs/SPEC.md §6.1.

"use strict";

const KINDS = {
  demo: {
    label: "Demo engines",
    capability: "demo",
    capabilities: ["llm", "stt", "tts", "image"],
    defaultUrl: "",
    hint: "Simulated engines built into jackfield. They run anywhere and never pretend to be real models.",
  },
  ollama: {
    label: "Ollama",
    capability: "llm",
    capabilities: ["llm"],
    defaultUrl: "http://127.0.0.1:11434",
    hint: "Ollama's own API (/api/tags, /api/chat). Install and run `ollama serve`.",
  },
  openai: {
    label: "OpenAI-compatible chat (llama.cpp, LM Studio, vLLM…)",
    capability: "llm",
    capabilities: ["llm"],
    defaultUrl: "http://127.0.0.1:8080",
    hint: "Anything speaking /v1/chat/completions, e.g. `llama-server -m model.gguf --port 8080` or LM Studio on 1234.",
  },
  stt: {
    label: "Speech to text (whisper.cpp, faster-whisper, speaches…)",
    capability: "stt",
    capabilities: ["stt"],
    defaultUrl: "http://127.0.0.1:8178",
    hint: "OpenAI-compatible /v1/audio/transcriptions, e.g. whisper.cpp server or speaches.",
  },
  tts: {
    label: "Text to speech (Kokoro, openedai-speech, Piper…)",
    capability: "tts",
    capabilities: ["tts"],
    defaultUrl: "http://127.0.0.1:8880",
    hint: "OpenAI-compatible /v1/audio/speech that returns audio bytes.",
  },
  comfyui: {
    label: "ComfyUI",
    capability: "image",
    capabilities: ["image"],
    defaultUrl: "http://127.0.0.1:8188",
    hint: "ComfyUI's /prompt + /history workflow API. Paste an API-format workflow JSON in the engine config (or the image step).",
  },
  a1111: {
    label: "AUTOMATIC1111 / Forge",
    capability: "image",
    capabilities: ["image"],
    defaultUrl: "http://127.0.0.1:7860",
    hint: "AUTOMATIC1111 or Forge started with --api (/sdapi/v1/txt2img).",
  },
};

const DEMO_MODELS = {
  llm: [{ id: "demo-text-1", name: "Demo Text" }],
  stt: [{ id: "demo-whisper-1", name: "Demo Ears" }],
  tts: [{ id: "demo-speech-1", name: "Demo Voice" }],
  image: [{ id: "demo-canvas-1", name: "Demo Canvas" }],
};

function capabilitiesOf(kind) {
  const k = KINDS[kind];
  if (!k) return [];
  return k.capabilities ? k.capabilities.slice() : [k.capability];
}

function capabilityOfKind(kind) {
  const k = KINDS[kind];
  if (!k) return null;
  return k.capability === "demo" ? "llm" : k.capability;
}

function demoModels(capability) {
  if (capability && DEMO_MODELS[capability]) return DEMO_MODELS[capability].map((m) => ({ ...m }));
  const all = [];
  for (const cap of ["llm", "stt", "tts", "image"]) {
    for (const m of DEMO_MODELS[cap]) all.push({ ...m, capability: cap });
  }
  return all;
}

function demoDefaultModel(capability) {
  const list = DEMO_MODELS[capability];
  return list && list.length ? list[0].id : "demo-text-1";
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function normalizeUrl(url) {
  let v = String(url === undefined || url === null ? "" : url).trim();
  if (!v) return "";
  if (!/^https?:\/\//i.test(v)) throw badRequest("The engine URL must start with http:// or https://.");
  v = v.replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(v);
  } catch {
    throw badRequest("That engine URL is not a valid address.");
  }
  if (!parsed.hostname) throw badRequest("That engine URL has no host.");
  if (v.length > 300) throw badRequest("The engine URL is too long (max 300 characters).");
  return v;
}

// Normalizes user input for POST /api/engines and PATCH /api/engines/:id.
function validateEngineInput(input = {}, { partial = false, existing = null } = {}) {
  const src = input && typeof input === "object" ? input : {};
  const kind = src.kind !== undefined ? String(src.kind) : existing ? existing.kind : "";
  if (!KINDS[kind]) throw badRequest("Unknown engine kind. Use one of: " + Object.keys(KINDS).join(", ") + ".");
  if (partial && existing && src.kind !== undefined && src.kind !== existing.kind) {
    throw badRequest("An engine's kind cannot be changed. Add a new engine instead.");
  }
  if (src.name !== undefined && typeof src.name !== "string") throw badRequest("Engine name must be 1-60 characters.");
  const rawName = src.name !== undefined ? src.name : existing ? existing.name : KINDS[kind].label;
  const name = rawName.trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 60) throw badRequest("Engine name must be 1-60 characters.");

  let url;
  if (kind === "demo") {
    url = "";
  } else {
    const rawUrl = src.url !== undefined ? src.url : existing ? existing.url : KINDS[kind].defaultUrl;
    url = normalizeUrl(rawUrl);
    if (!url) throw badRequest("An engine URL is required for " + KINDS[kind].label + ".");
  }

  let config;
  if (src.config !== undefined) {
    if (src.config === null || typeof src.config !== "object" || Array.isArray(src.config)) {
      throw badRequest("Engine config must be a JSON object.");
    }
    config = src.config;
  } else {
    config = existing ? existing.config || {} : {};
  }
  // keep config small and JSON-serializable
  let serialized;
  try {
    serialized = JSON.stringify(config);
  } catch {
    throw badRequest("Engine config must be plain JSON.");
  }
  if (serialized.length > 70000) throw badRequest("Engine config is too large (max 70 KB).");
  config = JSON.parse(serialized);
  if (config.workflowJson !== undefined && (typeof config.workflowJson !== "string" || config.workflowJson.length > 60000)) {
    throw badRequest("config.workflowJson must be a string of at most 60000 characters.");
  }
  if (config.defaultModel !== undefined && (typeof config.defaultModel !== "string" || config.defaultModel.length > 80)) {
    throw badRequest("config.defaultModel must be a string of at most 80 characters.");
  }
  if (config.timeoutMs !== undefined && (!Number.isFinite(Number(config.timeoutMs)) || Number(config.timeoutMs) < 250 || Number(config.timeoutMs) > 600000)) {
    throw badRequest("config.timeoutMs must be between 250 and 600000.");
  }
  return { kind, name, url, config };
}

function adapterFor(kind) {
  switch (kind) {
    case "ollama":
      return require("./ollama.js");
    case "openai":
      return require("./openai.js");
    case "stt":
    case "tts":
      return require("./audio.js");
    case "comfyui":
      return require("./comfyui.js");
    case "a1111":
      return require("./a1111.js");
    default:
      return null;
  }
}

function normalizeModels(list) {
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(list) ? list : []) {
    let id;
    let name;
    if (typeof m === "string") id = m;
    else if (m && typeof m === "object") {
      id = m.id !== undefined ? m.id : m.name;
      name = m.name;
    }
    if (id === undefined || id === null) continue;
    id = String(id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(name ? { id, name: String(name) } : { id });
  }
  return out;
}

function shortError(err) {
  const msg = err && err.message ? String(err.message) : String(err || "unknown error");
  return msg.length > 200 ? msg.slice(0, 200) + "…" : msg;
}

// Live status for one engine row: {online, models:[{id,name?}], checkedAt, error}.
async function refreshEngine(engine, { timeoutMs } = {}) {
  const checkedAt = new Date().toISOString();
  if (!engine || !KINDS[engine.kind]) {
    return { online: false, models: [], checkedAt, error: "Unknown engine kind." };
  }
  if (engine.kind === "demo") {
    return { online: true, models: demoModels(), checkedAt, error: null };
  }
  const t = timeoutMs || (engine.config && Number(engine.config.timeoutMs)) || 4000;
  try {
    const adapter = adapterFor(engine.kind);
    if (!adapter || typeof adapter.listModels !== "function") throw new Error("The adapter for " + engine.kind + " is not available.");
    const cap = capabilityOfKind(engine.kind);
    const options = { timeoutMs: t };
    const result =
      engine.kind === "stt" || engine.kind === "tts"
        ? await adapter.listModels(engine, cap, options)
        : await adapter.listModels(engine, options);
    const models = normalizeModels(result && result.models ? result.models : result);
    return { online: true, models, checkedAt, error: null };
  } catch (err) {
    return { online: false, models: [], checkedAt, error: shortError(err) };
  }
}

const DISCOVER_CANDIDATES = [
  { kind: "ollama", url: "http://127.0.0.1:11434" },
  { kind: "openai", url: "http://127.0.0.1:8080" },
  { kind: "openai", url: "http://127.0.0.1:1234" },
  { kind: "openai", url: "http://127.0.0.1:8000" },
  { kind: "stt", url: "http://127.0.0.1:8178" },
  { kind: "tts", url: "http://127.0.0.1:8880" },
  { kind: "comfyui", url: "http://127.0.0.1:8188" },
  { kind: "a1111", url: "http://127.0.0.1:7860" },
];

// Probes the well-known localhost ports in parallel. `probe` is injectable for tests.
async function discoverLocal({ probe, timeoutMs = 700 } = {}) {
  const check = probe || ((candidate) => refreshEngine({ kind: candidate.kind, url: candidate.url, config: {} }, { timeoutMs }));
  const results = await Promise.all(
    DISCOVER_CANDIDATES.map(async (candidate) => {
      try {
        const status = await check(candidate);
        if (status && status.online) {
          return { kind: candidate.kind, url: candidate.url, name: KINDS[candidate.kind].label, models: status.models || [] };
        }
      } catch {
        // unreachable candidates are simply not reported
      }
      return null;
    })
  );
  return { found: results.filter(Boolean), probed: DISCOVER_CANDIDATES.length };
}

module.exports = {
  KINDS,
  DEMO_MODELS,
  DISCOVER_CANDIDATES,
  capabilitiesOf,
  capabilityOfKind,
  demoModels,
  demoDefaultModel,
  normalizeUrl,
  validateEngineInput,
  adapterFor,
  normalizeModels,
  refreshEngine,
  discoverLocal,
  shortError,
};
