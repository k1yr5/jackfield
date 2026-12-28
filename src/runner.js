// Sequential pipeline runner: template rendering, engine calls, artifacts, persistence and
// cooperative cancellation. See docs/SPEC.md §7.2.

"use strict";

const crypto = require("node:crypto");
const { render, isSingleRef } = require("./template.js");

const MAX_ERROR = 400;
// Engine text (and rendered template/output text) is capped before it enters a step record, so a
// hostile or broken engine cannot inflate runs, SSE frames and SQLite (docs/THREAT-MODEL.md §4.8).
const MAX_TEXT = 100000;
// Engine-returned model names use the same 80-character ceiling as pipeline validation.
const MAX_MODEL = 80;
const DIM_RANGE = [64, 4096];
const STEPS_RANGE = [1, 150];
const SEED_MAX = 2147483647;
const STEP_TYPES = ["llm", "stt", "tts", "image", "template", "output"];
const ENGINE_STEPS = new Set(["llm", "stt", "tts", "image"]);
const CAPABILITY_METHOD = { llm: "chat", stt: "transcribe", tts: "speak", image: "generate" };
const DEMO_MODELS = { llm: "demo-text-1", stt: "demo-whisper-1", tts: "demo-speech-1", image: "demo-canvas-1" };
const KIND_CAPABILITIES = {
  ollama: ["llm"],
  openai: ["llm"],
  stt: ["stt"],
  tts: ["tts"],
  comfyui: ["image"],
  a1111: ["image"],
  demo: ["llm", "stt", "tts", "image"],
};
const ADAPTER_METHODS = ["chat", "transcribe", "speak", "generate", "listModels"];
const FALLBACK_MODULES = {
  ollama: "./engines/ollama.js",
  openai: "./engines/openai.js",
  stt: "./engines/audio.js",
  tts: "./engines/audio.js",
  comfyui: "./engines/comfyui.js",
  a1111: "./engines/a1111.js",
};
const DEFAULT_TITLES = {
  llm: "Language model",
  stt: "Transcribe",
  tts: "Read aloud",
  image: "Paint the picture",
  template: "Template",
  output: "Output",
};
const MIME_EXT = {
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
  "audio/flac": ".flac",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "image/gif": ".gif",
};

// ---------- small pure helpers ----------

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function elapsed(startMs, endMs) {
  return Math.max(0, Math.round(endMs - startMs));
}

function toInputString(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return String(value);
  } catch {
    return "";
  }
}

function normalizeMime(mime, fallback) {
  if (typeof mime !== "string") return fallback;
  const clean = mime.split(";")[0].trim().toLowerCase();
  return clean || fallback;
}

// Engine-returned mime types are folded onto the media types the server will serve
// (SR-013): aliases map to one canonical spelling and anything else becomes the kind's default.
const MEDIA_MIMES = {
  audio: new Set(["audio/wav", "audio/mpeg", "audio/ogg", "audio/webm", "audio/flac", "audio/mp4", "audio/aac", "audio/opus", "audio/pcm"]),
  image: new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"]),
};
const MIME_ALIASES = {
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/mp3": "audio/mpeg",
  "audio/x-mpeg": "audio/mpeg",
  "audio/m4a": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/x-flac": "audio/flac",
  "audio/x-aac": "audio/aac",
  "audio/x-opus": "audio/opus",
  "audio/x-pcm": "audio/pcm",
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
};

// Canonical media mime for a generated artifact of `kind` ("audio" | "image").
function mediaMime(kind, mime, fallback) {
  const clean = normalizeMime(mime, "");
  const canonical = MIME_ALIASES[clean] || clean;
  return MEDIA_MIMES[kind].has(canonical) ? canonical : fallback;
}

function extForMime(mime) {
  const clean = normalizeMime(mime, "");
  if (MIME_EXT[clean]) return MIME_EXT[clean];
  const sub = clean.split("/")[1] || "";
  const token = sub.split("+")[0].replace(/[^a-z0-9]/g, "");
  return token ? "." + token : ".bin";
}

function kindForMime(mime) {
  const clean = normalizeMime(mime, "");
  if (clean.startsWith("image/")) return "image";
  if (clean.startsWith("audio/")) return "audio";
  return null;
}

// Truncates to at most `max` UTF-16 units, appending a marker when text is cut. Never splits a
// surrogate pair: a high surrogate at the cut boundary is dropped instead.
function capText(value, max, marker = "…") {
  if (value.length <= max) return value;
  let cut = max - marker.length;
  if (cut < 0) cut = 0;
  if (cut > 0) {
    const last = value.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  }
  return value.slice(0, cut) + marker;
}

// Trimmed model name of at most MAX_MODEL characters (empty string when unusable).
function capModel(value) {
  if (typeof value !== "string") return "";
  return capText(value.trim(), MAX_MODEL, "");
}

// Integer coercion for engine-returned or loosely typed numeric step fields.
function toInt(value, fallback) {
  let n;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && value.trim() !== "") n = Number(value);
  else return fallback;
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n);
}

function clampInt(value, range, fallback) {
  const n = toInt(value, fallback);
  return Math.min(range[1], Math.max(range[0], n));
}

// engine.config.timeoutMs is the per-engine request budget (registry validate: 250..600000 ms).
// Chat and audio adapters read it themselves, but the image adapters only honour an explicit
// timeoutMs option, so the runner forwards the configured value on every engine call. Junk or
// missing values are ignored (the adapter default applies); usable values are clamped to 1 ms
// and the 32-bit timer ceiling.
const MAX_TIMEOUT_MS = 2147483647;
function configuredTimeout(engine) {
  const config = engine && engine.config && typeof engine.config === "object" ? engine.config : null;
  if (!config || config.timeoutMs === undefined || config.timeoutMs === null) return undefined;
  const raw = typeof config.timeoutMs === "number" ? config.timeoutMs : typeof config.timeoutMs === "string" && config.timeoutMs.trim() !== "" ? Number(config.timeoutMs) : NaN;
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(raw)));
}

function modelCandidates(value) {
  let list = value;
  if (list && !Array.isArray(list) && typeof list === "object") {
    if (Array.isArray(list.models)) list = list.models;
    else if (Array.isArray(list.ids)) list = list.ids;
  }
  if (!Array.isArray(list)) return [];
  const ids = [];
  for (const item of list) {
    if (typeof item === "string" && item.trim()) ids.push(capModel(item));
    else if (item && typeof item === "object" && typeof item.id === "string" && item.id.trim()) ids.push(capModel(item.id));
  }
  return ids;
}

function pickModel(value, capability, demoOn) {
  const ids = modelCandidates(value);
  if (!ids.length) return "";
  if (demoOn) {
    const wanted = DEMO_MODELS[capability];
    if (wanted && ids.includes(wanted)) return wanted;
  }
  return ids[0];
}

// One-line, stack-free, <= 400 character error text for runs and step records.
function formatError(err) {
  let raw = "";
  if (typeof err === "string") raw = err;
  else if (err && typeof err.message === "string") raw = err.message;
  else if (err && typeof err === "object" && typeof err.stack === "string") raw = err.stack;
  else if (err !== null && err !== undefined) {
    try {
      raw = String(err);
    } catch {
      raw = "";
    }
  }
  const kept = [];
  for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^at\s+/.test(trimmed)) continue;
    if (kept.length > 0 && /^[A-Za-z_$][\w$]*:/.test(trimmed) && /Error\b/.test(trimmed)) continue;
    kept.push(trimmed);
  }
  let msg = kept.join(" ").replace(/\s+/g, " ").trim();
  if (!msg) msg = "Something went wrong.";
  msg = capText(msg, MAX_ERROR, "...");
  return msg;
}

function defaultTitle(type) {
  return DEFAULT_TITLES[type] || "Step";
}

function makePendingStep(def) {
  const title = typeof def.title === "string" && def.title.trim() ? def.title : defaultTitle(def.type);
  return {
    id: def.id,
    type: def.type,
    title,
    status: "pending",
    engine: null,
    model: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    error: null,
    output: null,
  };
}

function runPatch(run) {
  return {
    status: run.status,
    inputs: run.inputs,
    steps: run.steps,
    output: run.output,
    error: run.error,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    durationMs: run.durationMs,
  };
}

function hasAdapterMethods(obj) {
  return !!obj && typeof obj === "object" && ADAPTER_METHODS.some((name) => typeof obj[name] === "function");
}

function hasDemoMethods(obj) {
  return !!obj && typeof obj === "object" && ["chat", "transcribe", "speak", "generate"].some((name) => typeof obj[name] === "function");
}

// Accepts an adapter directly or wrapped in { adapter } / a factory function.
function unwrapAdapter(value, depth = 0) {
  if (!value || depth > 2) return null;
  if (typeof value === "function" && !hasAdapterMethods(value)) {
    try {
      const made = value();
      if (hasAdapterMethods(made)) return made;
    } catch {
      return null;
    }
    return null;
  }
  if (typeof value === "object") {
    if (hasAdapterMethods(value)) return value;
    if (value.adapter) return unwrapAdapter(value.adapter, depth + 1);
  }
  return null;
}

// Accepts a demo adapter directly, wrapped, or returned by a factory.
function asDemo(value) {
  if (hasDemoMethods(value)) return value;
  if (typeof value === "function") {
    try {
      const made = value();
      if (hasDemoMethods(made)) return made;
    } catch {
      return null;
    }
  }
  if (value && typeof value === "object" && value.adapter) {
    const inner = value.adapter;
    if (hasDemoMethods(inner)) return inner;
    if (typeof inner === "function") {
      try {
        const made = inner();
        if (hasDemoMethods(made)) return made;
      } catch {
        return null;
      }
    }
  }
  return null;
}

// Minimal built-in demo adapter used only when src/demo.js is not part of the build.
// It keeps demo pipelines runnable on any checkout; src/demo.js takes precedence when present.
function demoWav(seconds, freq) {
  const rate = 16000;
  const count = Math.max(1, Math.floor(rate * seconds));
  const buf = Buffer.alloc(44 + count * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + count * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    const envelope = Math.min(1, i / 400, (count - i) / 400);
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 6000 * envelope), 44 + i * 2);
  }
  return buf;
}

function createFallbackDemo() {
  return {
    listModels(capability) {
      if (DEMO_MODELS[capability]) return [{ id: DEMO_MODELS[capability], name: "Demo" }];
      return Object.keys(DEMO_MODELS).map((cap) => ({ id: DEMO_MODELS[cap], name: "Demo", capability: cap }));
    },
    async chat({ model, prompt }) {
      const clean = String(prompt === undefined || prompt === null ? "" : prompt).replace(/\s+/g, " ").trim();
      const text = clean ? `This is the built-in demo voice answering from a fixed set of rules. It received: ${clean.slice(0, 300)}` : "This is the built-in demo voice answering from a fixed set of rules. It received an empty prompt.";
      return { text, model: model || DEMO_MODELS.llm };
    },
    async transcribe({ model, file }) {
      const name = file && file.filename ? String(file.filename) : "audio";
      const seconds = Math.max(1, Math.round(((file && file.buffer && file.buffer.length) || 16000) / 32000));
      return { text: `Voice memo ${name.replace(/[_\-.]+/g, " ")} (${seconds} seconds). This is a short demo transcript.`, model: model || DEMO_MODELS.stt, durationSec: seconds };
    },
    async speak({ model, text }) {
      const seconds = Math.min(3, Math.max(0.6, String(text || "").length / 40));
      const freq = 220 + (String(text || "").length % 5) * 44;
      return { audio: demoWav(seconds, freq), mime: "audio/wav", durationSec: seconds, model: model || DEMO_MODELS.tts };
    },
    async generate({ model, prompt, width, height, seed }) {
      const w = Number(width) || 768;
      const h = Number(height) || 512;
      const s = Number.isFinite(Number(seed)) ? Number(seed) : 0;
      const hash = Array.from(String(prompt || "")).reduce((acc, ch) => (acc * 31 + ch.codePointAt(0)) >>> 0, 7);
      const band = hash % Math.max(1, Math.floor(h * 0.5));
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<rect width="${w}" height="${h}" fill="#EFEAE1"/>` +
        `<rect x="${Math.round(w * 0.08)}" y="${Math.round(h * 0.12)}" width="${Math.round(w * 0.84)}" height="${Math.round(h * 0.76)}" fill="${hash % 2 ? "#1E7F78" : "#E4572E"}"/>` +
        `<rect x="${Math.round(w * 0.16)}" y="${Math.round(h * 0.24) + band}" width="${Math.round(w * 0.5)}" height="${Math.round(h * 0.16)}" fill="#D9A21B"/>` +
        `<circle cx="${Math.round(w * 0.72)}" cy="${Math.round(h * 0.5)}" r="${Math.round(Math.min(w, h) * 0.18)}" fill="#4C7FB8"/>` +
        `<rect x="${Math.round(w * 0.16)}" y="${Math.round(h * 0.66)}" width="${Math.round(w * 0.68)}" height="${Math.round(h * 0.04)}" fill="#1C1B18"/>` +
        `</svg>`;
      return { image: Buffer.from(svg, "utf8"), mime: "image/svg+xml", width: w, height: h, seed: s, model: model || DEMO_MODELS.image };
    },
  };
}

function toCtxEntry(output) {
  const entry = { text: output && typeof output.text === "string" ? output.text : "" };
  if (output && typeof output.artifactId === "string" && output.artifactId) entry.artifact = output.artifactId;
  return entry;
}

// Maps a single reference to the artifact it names, when it names a step output with an artifact.
function artifactOutputForRef(path, stepOutputs, prevOutput) {
  const parts = String(path).trim().split(".");
  let source;
  if (parts[0] === "steps" && parts.length === 2) source = stepOutputs[parts[1]];
  else if (parts[0] === "steps" && parts.length === 3 && parts[2] === "artifact") source = stepOutputs[parts[1]];
  else if (parts[0] === "prev" && parts.length === 1) source = prevOutput;
  else if (parts[0] === "prev" && parts.length === 2 && parts[1] === "artifact") source = prevOutput;
  else return null;
  if (!source || typeof source !== "object") return null;
  if (typeof source.artifactId !== "string" || !source.artifactId) return null;
  const kind = source.kind === "audio" || source.kind === "image" ? source.kind : kindForMime(source.mime);
  if (!kind) return null;
  return { kind, artifactId: source.artifactId, mime: source.mime || "", name: source.name || "" };
}

// ---------- runner ----------

function createRunner(options = {}) {
  const { store, artifacts, registry, demo, emit, now } = options;
  if (!store) throw new TypeError("createRunner requires a store.");
  if (!artifacts) throw new TypeError("createRunner requires artifacts.");

  const reg = registry && typeof registry === "object" ? registry : {};
  const active = new Map();
  const emitFn = typeof emit === "function" ? emit : null;

  function clock() {
    if (typeof now === "function") {
      try {
        const value = now();
        if (typeof value === "number" && Number.isFinite(value)) return value;
        if (value instanceof Date && !Number.isNaN(value.getTime())) return value.getTime();
        if (typeof value === "string") {
          const parsed = Date.parse(value);
          if (!Number.isNaN(parsed)) return parsed;
        }
      } catch {
        // fall through to the wall clock
      }
    }
    return Date.now();
  }

  function safeEmit(run) {
    if (!emitFn) return;
    try {
      emitFn(clone(run));
    } catch {
      // A listener must never break a run.
    }
  }

  // A cancelled step must not leave a saved artifact behind: when the cancel flag is seen after
  // artifacts.saveBuffer resolves, the fresh artifact is removed again (best effort).
  function discardArtifact(saved) {
    if (!saved || typeof saved !== "object" || typeof saved.id !== "string" || !saved.id) return;
    for (const name of ["remove", "removeArtifact", "deleteArtifact", "delete"]) {
      if (typeof artifacts[name] !== "function") continue;
      try {
        const pending = artifacts[name](saved.id);
        // Removers may be async: a rejected cleanup promise must never surface as an unhandled
        // rejection (Node would treat that as a fatal error) and cancel still succeeds.
        if (pending && typeof pending.then === "function") pending.then(undefined, () => {});
        return;
      } catch {
        // try the next remover
      }
    }
  }

  // ----- registry and adapter access -----

  function demoModeEnabled() {
    if (typeof demo === "boolean") return demo;
    if (demo && (typeof demo === "object" || typeof demo === "function")) return true;
    for (const key of ["useDemo", "isDemo", "demo"]) {
      if (!(key in reg)) continue;
      const value = reg[key];
      if (typeof value === "boolean") return value;
      if (typeof value === "function") {
        try {
          const result = value();
          if (typeof result === "boolean") return result;
          if (result && (typeof result === "object" || typeof result === "function")) return true;
        } catch {
          // try the next signal
        }
      } else if (value && typeof value === "object" && hasDemoMethods(value)) {
        return true;
      }
    }
    if (typeof reg.mode === "string") return reg.mode === "demo";
    return false;
  }

  function adapterFromRegistry(kind) {
    if (!kind) return null;
    for (const name of ["getAdapter", "adapterFor", "resolveAdapter", "getEngineAdapter"]) {
      if (typeof reg[name] !== "function") continue;
      for (const arg of [kind, { kind }]) {
        try {
          const found = unwrapAdapter(reg[name](arg));
          if (found) return found;
        } catch {
          // try another shape
        }
      }
    }
    for (const mapName of ["adapters", "ADAPTERS", "adapterMap"]) {
      const map = reg[mapName];
      if (!map || typeof map !== "object") continue;
      const found = unwrapAdapter(map[kind]);
      if (found) return found;
    }
    return null;
  }

  function getDemoAdapter() {
    const fromArg = asDemo(demo);
    if (fromArg) return fromArg;
    for (const name of ["getDemo", "demoAdapter", "createDemo"]) {
      if (typeof reg[name] !== "function") continue;
      try {
        const found = asDemo(reg[name]());
        if (found) return found;
      } catch {
        // try the next source
      }
    }
    if (reg.useDemo) {
      const direct = asDemo(reg.useDemo);
      if (direct) return direct;
      if (typeof reg.useDemo === "function") {
        for (const args of [["demo"], [{ kind: "demo" }], []]) {
          try {
            const found = asDemo(reg.useDemo(...args));
            if (found) return found;
          } catch {
            // try another call shape
          }
        }
      }
    }
    const fromDemoProp = asDemo(reg.demo);
    if (fromDemoProp) return fromDemoProp;
    const fromRegistry = adapterFromRegistry("demo");
    if (fromRegistry && hasDemoMethods(fromRegistry)) return fromRegistry;
    try {
      const mod = require("./demo.js");
      if (mod && typeof mod.createDemo === "function") {
        const made = asDemo(mod.createDemo());
        if (made) return made;
      }
    } catch {
      // demo module is not present in this build
    }
    return createFallbackDemo();
  }

  function getAdapterForKind(kind) {
    if (!kind) return null;
    if (kind === "demo") return getDemoAdapter();
    const fromRegistry = adapterFromRegistry(kind);
    if (fromRegistry) return fromRegistry;
    const modPath = FALLBACK_MODULES[kind];
    if (modPath) {
      try {
        const found = unwrapAdapter(require(modPath));
        if (found) return found;
      } catch {
        // adapter module is not present in this build
      }
    }
    return null;
  }

  async function resolveViaRegistry(params) {
    if (typeof reg.resolveEngine !== "function") return null;
    try {
      const result = await reg.resolveEngine(params);
      if (!result || typeof result !== "object") return null;
      const adapter = unwrapAdapter(result.adapter);
      if (!adapter && !result.engine) return null;
      return {
        adapter: adapter || null,
        engine: result.engine && typeof result.engine === "object" ? result.engine : null,
        model: typeof result.model === "string" ? result.model : "",
      };
    } catch {
      return null;
    }
  }

  function listEngines() {
    try {
      const list = typeof store.listEngines === "function" ? store.listEngines() : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function capabilitiesOfKind(kind) {
    if (typeof reg.capabilitiesOf === "function") {
      try {
        const caps = reg.capabilitiesOf(kind);
        if (Array.isArray(caps)) return caps;
      } catch {
        // fall back to the built-in map
      }
    }
    return KIND_CAPABILITIES[kind] || [];
  }

  function engineLabel(engine) {
    return engine && typeof engine.kind === "string" && engine.kind ? engine.kind : "engine";
  }

  function demoEngine() {
    return (
      listEngines().find((e) => e && e.kind === "demo" && e.enabled !== false && e.enabled !== 0) || {
        id: "demo",
        kind: "demo",
        name: "Demo engines",
        url: "",
        enabled: true,
        config: {},
      }
    );
  }

  async function selectEngine(capability, step) {
    const demoOn = demoModeEnabled();
    const requestedKind = typeof step.engine === "string" ? step.engine.trim() : "";

    if (demoOn) {
      const engine = demoEngine();
      // Prefer registry.resolveEngine when the registry exposes it; otherwise use the demo adapter.
      const viaRegistry = await resolveViaRegistry({ capability, kind: "demo", demo: true });
      const adapter = (viaRegistry && viaRegistry.adapter) || getDemoAdapter();
      if (!adapter) throw new Error("Demo mode is not available: no demo adapter was found.");
      return {
        adapter,
        engine: (viaRegistry && viaRegistry.engine) || engine,
        model: (viaRegistry && viaRegistry.model) || "",
        demoOn: true,
      };
    }

    const engines = listEngines();
    const enabled = engines.filter((e) => e && e.enabled !== false && e.enabled !== 0);
    const capable = enabled.filter((e) => capabilitiesOfKind(e.kind).includes(capability));
    const matching = requestedKind ? capable.filter((e) => e.kind === requestedKind) : capable;

    // Registry-first: resolveEngine({capability, kind, demo}) may pick the engine, adapter and a
    // default model. Fall back to the store + adapterFor path when it is absent or declines.
    const viaRegistry = await resolveViaRegistry({ capability, kind: requestedKind, demo: false });
    let engine = (viaRegistry && viaRegistry.engine) || matching[0] || null;
    if (!engine) {
      const suffix = requestedKind ? ` for kind "${requestedKind}"` : "";
      throw new Error(`No enabled ${capability} engine configured${suffix}. Register one in Engines, or start with --demo.`);
    }
    let adapter = viaRegistry && viaRegistry.adapter;
    let presetModel = (viaRegistry && viaRegistry.model) || "";
    if (!adapter) adapter = getAdapterForKind(engine.kind);
    if (!adapter) {
      const again = await resolveViaRegistry({ capability, kind: engine.kind, demo: false, engine, engines: enabled });
      if (again) {
        adapter = again.adapter;
        if (!presetModel) presetModel = again.model || "";
      }
    }
    if (!adapter) throw new Error(`No adapter is available for engine kind "${engineLabel(engine)}".`);
    return { adapter, engine, model: presetModel, demoOn: false };
  }

  async function resolveModel({ step, engine, capability, adapter, demoOn, presetModel }) {
    const rawExplicit = typeof step.model === "string" ? step.model.trim() : step.model;
    if (rawExplicit !== undefined && rawExplicit !== null) {
      const explicit = capModel(String(rawExplicit).trim());
      if (explicit && explicit.toLowerCase() !== "auto") return explicit;
    }
    const config = engine && engine.config && typeof engine.config === "object" ? engine.config : {};
    const configured = typeof config.defaultModel === "string" ? capModel(config.defaultModel) : "";
    if (configured && configured.toLowerCase() !== "auto") return configured;

    // A model supplied by registry.resolveEngine ranks after step.model and the engine default.
    const preset = typeof presetModel === "string" ? capModel(presetModel) : "";
    if (preset && preset.toLowerCase() !== "auto") return preset;

    const demoPick = demoOn || (engine && engine.kind === "demo");
    let lookupError = "";
    const noteError = (err) => {
      if (!lookupError && err !== null && err !== undefined && err !== "") lookupError = formatError(err);
    };
    if (typeof reg.getModelIds === "function") {
      try {
        const ids = await reg.getModelIds(engine, capability, { demo: demoOn });
        const id = pickModel(ids, capability, demoPick);
        if (id) return id;
      } catch (err) {
        noteError(err);
      }
    }

    if (typeof reg.refreshEngine === "function") {
      try {
        const status = await reg.refreshEngine(engine, { demo: demoOn, capability });
        let models = status && Array.isArray(status.models) ? status.models : null;
        if (!models && status && status.status && Array.isArray(status.status.models)) models = status.status.models;
        if (typeof reg.modelsFor === "function") {
          try {
            const filtered = reg.modelsFor(status && status.status ? status.status : status, capability);
            // An empty filtered list is an answer too: the registry has no model for this
            // capability, so the unfiltered status models (which may belong to another
            // capability) must not leak through as a fallback choice.
            if (Array.isArray(filtered)) models = filtered;
          } catch {
            // keep the unfiltered list
          }
        }
        const id = pickModel(models, capability, demoPick);
        if (id) return id;
        if (status && status.error) noteError(status.error);
      } catch (err) {
        noteError(err);
      }
    }

    if (typeof reg.listModels === "function") {
      for (const args of [
        [engine, capability],
        [engine, { capability, demo: demoOn }],
      ]) {
        try {
          const result = await reg.listModels(...args);
          const id = pickModel(result && Array.isArray(result.models) ? result.models : result, capability, demoPick);
          if (id) return id;
        } catch (err) {
          noteError(err);
        }
      }
    }

    if (adapter && typeof adapter.listModels === "function") {
      try {
        const result = demoPick ? await adapter.listModels(capability) : await adapter.listModels(engine, capability);
        const id = pickModel(result && Array.isArray(result.models) ? result.models : result, capability, demoPick);
        if (id) return id;
      } catch (err) {
        noteError(err);
        if (demoPick) {
          try {
            const result = await adapter.listModels(engine, capability);
            const id = pickModel(result && Array.isArray(result.models) ? result.models : result, capability, demoPick);
            if (id) return id;
          } catch (err2) {
            noteError(err2);
          }
        }
      }
    }

    if (demoPick && DEMO_MODELS[capability]) return capModel(DEMO_MODELS[capability]);
    const label = engine && engine.name ? engine.name : engineLabel(engine);
    let message = `No model is available for engine "${label}". Set a default model or choose one in the step.`;
    if (lookupError) message += ` (${lookupError})`;
    throw new Error(message);
  }

  // ----- run state helpers -----

  function fetchFresh(id, fallback) {
    try {
      if (typeof store.getRun === "function") {
        const row = store.getRun(id);
        if (row) return clone(row);
      }
    } catch {
      // use the in-memory run
    }
    return clone(fallback);
  }

  function commit(state, final) {
    const run = state.run;
    // Persist before releasing the run: if the final write throws, the run stays active and
    // execute()'s catch path records the failure instead of leaving the stored row "running".
    store.updateRun(run.id, clone(runPatch(run)));
    if (final) {
      state.finished = true;
      active.delete(run.id);
    }
    const fresh = fetchFresh(run.id, run);
    state.run = fresh;
    safeEmit(fresh);
    return fresh;
  }

  function buildCtx(state, index) {
    // Null-prototype maps: a step id such as "__proto__" (or any inherited key) must stay an
    // ordinary own entry, never touch the prototype chain or read through to Object.prototype.
    const ctx = { inputs: Object.assign(Object.create(null), state.run.inputs), steps: Object.create(null), prev: { text: "" } };
    for (let j = 0; j < index; j++) {
      const id = state.stepDefs[j].id;
      if (Object.prototype.hasOwnProperty.call(state.stepOutputs, id)) {
        ctx.steps[id] = toCtxEntry(state.stepOutputs[id]);
      }
    }
    if (index > 0) {
      const prevId = state.stepDefs[index - 1].id;
      if (Object.prototype.hasOwnProperty.call(state.stepOutputs, prevId)) {
        ctx.prev = toCtxEntry(state.stepOutputs[prevId]);
      }
    }
    return ctx;
  }

  function computeRunOutput(state) {
    let lastOutputStep;
    let lastNonTemplate;
    for (let i = 0; i < state.stepDefs.length; i++) {
      const step = state.run.steps[i];
      if (!step || step.status !== "done") continue;
      if (state.stepDefs[i].type === "output") lastOutputStep = step.output;
      if (state.stepDefs[i].type !== "template") lastNonTemplate = step.output;
    }
    const out = lastOutputStep !== undefined ? lastOutputStep : lastNonTemplate;
    if (!out || typeof out !== "object") return { kind: "text", text: "" };
    if (typeof out.artifactId === "string" && out.artifactId) {
      const kind = out.kind === "audio" || out.kind === "image" ? out.kind : kindForMime(out.mime);
      if (kind) return { kind, artifactId: out.artifactId, mime: out.mime || "", name: out.name || "" };
    }
    if (out.kind === "text" || typeof out.text === "string") {
      return { kind: "text", text: typeof out.text === "string" ? out.text : "" };
    }
    return { kind: "text", text: "" };
  }

  function finalizeCancelled(state, fromIndex) {
    if (state.finished) return;
    const run = state.run;
    const endMs = clock();
    for (let j = Math.max(0, fromIndex); j < run.steps.length; j++) {
      const step = run.steps[j];
      if (step.status === "running") {
        step.status = "cancelled";
        step.error = null;
        step.output = null;
        step.endedAt = iso(endMs);
        step.durationMs = state.stepStartMs[j] !== undefined ? elapsed(state.stepStartMs[j], endMs) : 0;
      } else if (step.status === "pending") {
        step.status = "cancelled";
      }
    }
    run.status = "cancelled";
    run.error = null;
    run.output = null;
    run.endedAt = iso(endMs);
    run.durationMs = state.startedAtMs !== null ? elapsed(state.startedAtMs, endMs) : 0;
    commit(state, true);
  }

  function failStep(state, index, err) {
    if (state.finished) return;
    const endMs = clock();
    const message = formatError(err);
    const run = state.run;
    const step = run.steps[index];
    if (step) {
      step.status = "failed";
      step.error = message;
      step.endedAt = iso(endMs);
      step.durationMs = state.stepStartMs[index] !== undefined ? elapsed(state.stepStartMs[index], endMs) : 0;
    }
    for (let j = index + 1; j < run.steps.length; j++) {
      if (run.steps[j].status === "pending") run.steps[j].status = "skipped";
    }
    run.status = "failed";
    run.error = message;
    run.output = null;
    run.endedAt = iso(endMs);
    run.durationMs = state.startedAtMs !== null ? elapsed(state.startedAtMs, endMs) : 0;
    commit(state, true);
  }

  function failUnexpected(state, err) {
    if (state.finished) return;
    try {
      let running = -1;
      for (let i = 0; i < state.run.steps.length; i++) {
        if (state.run.steps[i].status === "running") {
          running = i;
          break;
        }
      }
      if (running >= 0) {
        failStep(state, running, err);
        return;
      }
      const endMs = clock();
      const message = formatError(err);
      for (const step of state.run.steps) {
        if (step.status === "pending") step.status = "skipped";
      }
      state.run.status = "failed";
      state.run.error = message;
      state.run.output = null;
      state.run.endedAt = iso(endMs);
      state.run.durationMs = state.startedAtMs !== null ? elapsed(state.startedAtMs, endMs) : 0;
      commit(state, true);
    } catch {
      state.finished = true;
      active.delete(state.run.id);
    }
  }

  // ----- step execution -----

  async function runEngineStep(state, def, index, ctx) {
    const capability = def.type;
    const selection = await selectEngine(capability, def);
    if (state.cancelled) return { cancelled: true };
    const { adapter, engine, demoOn } = selection;
    const method = CAPABILITY_METHOD[capability];
    if (!adapter || typeof adapter[method] !== "function") {
      throw new Error(`Engine "${engine.name || engineLabel(engine)}" cannot run ${capability} steps.`);
    }
    const label = engineLabel(engine);
    const configured = configuredTimeout(engine);
    const timeoutOpt = configured === undefined ? {} : { timeoutMs: configured };
    let step = state.run.steps[index];
    step.engine = label;

    // Image engines are workflow-driven: ComfyUI graphs without a CheckpointLoaderSimple node and
    // A1111 installs that list no checkpoints still generate, and generate() takes no model. So an
    // image step with no step.model, no config.defaultModel and no listed models runs with an empty
    // model instead of failing before the engine is called; the engine's own error (if any) is
    // surfaced by generate(). LLM / STT / TTS steps still require a resolved model.
    let model;
    try {
      model = await resolveModel({ step: def, engine, capability, adapter, demoOn, presetModel: selection.model || "" });
    } catch (err) {
      if (capability !== "image") throw err;
      model = "";
    }
    if (state.cancelled) return { cancelled: true };
    step = state.run.steps[index];
    step.engine = label;
    step.model = model || null;

    if (capability === "llm") {
      const result = await adapter.chat({
        engine,
        model,
        // SR-021: rendered text is capped before it reaches an engine, so a large template of
        // repeated references cannot expand into a huge request body.
        system: capText(render(def.system || "", ctx), MAX_TEXT),
        prompt: capText(render(def.prompt, ctx), MAX_TEXT),
        temperature: def.temperature ?? 0.7,
        maxTokens: def.maxTokens ?? 1024,
        ...timeoutOpt,
      });
      if (state.cancelled) return { cancelled: true };
      if (!result || typeof result !== "object") throw new Error("The engine returned an invalid response.");
      const text = capText(result.text === null || result.text === undefined ? "" : String(result.text), MAX_TEXT);
      const usedModel = capModel(result.model) || model;
      state.run.steps[index].model = usedModel;
      return { output: { text, model: usedModel } };
    }

    if (capability === "stt") {
      const ref = capText(render(def.audio, ctx).trim(), MAX_TEXT);
      if (!ref) throw new Error("No audio reference is set for this step.");
      let file;
      try {
        file = await artifacts.read(ref);
      } catch {
        file = null;
      }
      if (state.cancelled) return { cancelled: true };
      if (!file || typeof file !== "object" || file.buffer === null || file.buffer === undefined) {
        throw new Error(`Audio artifact "${ref}" was not found.`);
      }
      const mime = normalizeMime(file.mime, "");
      if (!mime.startsWith("audio/")) throw new Error(`Artifact "${ref}" is not audio (${mime || "unknown type"}).`);
      const filename = typeof file.name === "string" && file.name ? file.name : ref;
      const result = await adapter.transcribe({
        engine,
        model,
        file: { buffer: file.buffer, filename, mime },
        language: def.language,
        ...timeoutOpt,
      });
      if (state.cancelled) return { cancelled: true };
      if (!result || typeof result !== "object") throw new Error("The engine returned an invalid response.");
      const text = capText(result.text === null || result.text === undefined ? "" : String(result.text), MAX_TEXT);
      const usedModel = capModel(result.model) || model;
      state.run.steps[index].model = usedModel;
      return { output: { text, model: usedModel } };
    }

    if (capability === "tts") {
      const text = capText(render(def.text || "{{prev}}", ctx), MAX_TEXT);
      if (!text || !text.trim()) throw new Error("Nothing to read aloud.");
      const result = await adapter.speak({ engine, model, text, voice: def.voice, ...timeoutOpt });
      if (state.cancelled) return { cancelled: true };
      if (!result || typeof result !== "object" || !result.audio) throw new Error("The engine returned no audio.");
      const mime = mediaMime("audio", result.mime, "audio/wav");
      const name = `${def.id}${extForMime(mime)}`;
      const saved = await artifacts.saveBuffer({ buffer: result.audio, mime, kind: "audio", name, runId: state.run.id, stepId: def.id });
      if (state.cancelled) {
        discardArtifact(saved);
        return { cancelled: true };
      }
      if (!saved || typeof saved !== "object" || !saved.id) throw new Error("The audio artifact could not be saved.");
      const usedModel = capModel(result.model) || model;
      state.run.steps[index].model = usedModel;
      return {
        output: {
          kind: "audio",
          artifactId: saved.id,
          mime: saved.mime || mime,
          name: saved.name || name,
          // Keep the spoken text for display (first 2000 UTF-16 units, never splitting a surrogate pair).
          text: capText(text, 2000, ""),
        },
      };
    }

    // image
    const prompt = capText(render(def.prompt || "{{prev}}", ctx), MAX_TEXT);
    if (!prompt || !prompt.trim()) throw new Error("Nothing to draw.");
    const negative = capText(render(def.negative || "", ctx), MAX_TEXT);
    const width = clampInt(def.width, DIM_RANGE, 768);
    const height = clampInt(def.height, DIM_RANGE, 512);
    const stepsCount = clampInt(def.steps, STEPS_RANGE, 20);
    const rawSeed = toInt(def.seed, -1);
    const seed = rawSeed === -1 ? Math.floor(Math.random() * 2147483648) : Math.min(SEED_MAX, Math.max(0, rawSeed));
    const workflowJson = def.workflowJson || (engine.config && engine.config.workflowJson) || "";
    const result = await adapter.generate({ engine, model, prompt, negative, width, height, steps: stepsCount, seed, workflowJson, ...timeoutOpt });
    if (state.cancelled) return { cancelled: true };
    if (!result || typeof result !== "object" || !result.image) throw new Error("The engine returned no image.");
    const mime = mediaMime("image", result.mime, "image/png");
    const outWidth = clampInt(result.width, DIM_RANGE, width);
    const outHeight = clampInt(result.height, DIM_RANGE, height);
    const outSeed = clampInt(result.seed, [0, SEED_MAX], seed);
    const name = `${def.id}${extForMime(mime)}`;
    const saved = await artifacts.saveBuffer({
      buffer: result.image,
      mime,
      kind: "image",
      name,
      runId: state.run.id,
      stepId: def.id,
      width: outWidth,
      height: outHeight,
    });
    if (state.cancelled) {
      discardArtifact(saved);
      return { cancelled: true };
    }
    if (!saved || typeof saved !== "object" || !saved.id) throw new Error("The image artifact could not be saved.");
    const usedModel = capModel(result.model);
    if (usedModel) state.run.steps[index].model = usedModel;
    return {
      output: {
        kind: "image",
        artifactId: saved.id,
        mime: saved.mime || mime,
        name: saved.name || name,
        width: outWidth,
        height: outHeight,
        seed: outSeed,
      },
    };
  }

  async function runStep(state, def, index, ctx) {
    const type = def.type;
    if (type === "template") {
      return { output: { text: capText(render(def.template, ctx), MAX_TEXT) } };
    }
    if (type === "output") {
      const template = def.value || "{{prev}}";
      const value = capText(render(template, ctx), MAX_TEXT);
      const ref = isSingleRef(template);
      if (ref) {
        const prevOutput = index > 0 && state.stepDefs[index - 1] ? state.stepOutputs[state.stepDefs[index - 1].id] : undefined;
        const artifactOut = artifactOutputForRef(ref, state.stepOutputs, prevOutput);
        if (artifactOut) return { output: artifactOut };
      }
      return { output: { kind: "text", text: value } };
    }
    if (!ENGINE_STEPS.has(type) || !STEP_TYPES.includes(type)) {
      throw new Error(`Unknown step type "${String(type ?? "")}".`);
    }
    return runEngineStep(state, def, index, ctx);
  }

  // ----- execution loop -----

  async function execute(state) {
    if (state.finished) return;
    if (state.cancelled) {
      finalizeCancelled(state, 0);
      return;
    }
    const defs = state.stepDefs;
    const startMs = clock();
    state.startedAtMs = startMs;
    state.run.status = "running";
    state.run.startedAt = iso(startMs);
    state.run.error = null;
    commit(state, false);

    for (let i = 0; i < defs.length; i++) {
      if (state.finished) return;
      if (state.cancelled) {
        finalizeCancelled(state, i);
        return;
      }
      const def = defs[i];
      const stepStartMs = clock();
      state.stepStartMs[i] = stepStartMs;
      const step = state.run.steps[i];
      step.status = "running";
      step.engine = null;
      step.model = null;
      step.startedAt = iso(stepStartMs);
      step.endedAt = null;
      step.durationMs = null;
      step.error = null;
      step.output = null;
      commit(state, false);

      if (state.cancelled) {
        finalizeCancelled(state, i);
        return;
      }

      const ctx = buildCtx(state, i);
      let result;
      try {
        result = await runStep(state, def, i, ctx);
      } catch (err) {
        if (state.cancelled) finalizeCancelled(state, i);
        else failStep(state, i, err);
        return;
      }
      if (state.finished) return;
      if (state.cancelled || (result && result.cancelled)) {
        finalizeCancelled(state, i);
        return;
      }

      const endMs = clock();
      const finishedStep = state.run.steps[i];
      const output = result && result.output !== undefined ? result.output : null;
      finishedStep.status = "done";
      finishedStep.output = output;
      finishedStep.error = null;
      finishedStep.endedAt = iso(endMs);
      finishedStep.durationMs = elapsed(state.stepStartMs[i], endMs);
      state.stepOutputs[def.id] = output;
      commit(state, false);

      if (state.cancelled) {
        finalizeCancelled(state, i + 1);
        return;
      }
    }

    if (state.finished) return;
    if (state.cancelled) {
      finalizeCancelled(state, defs.length);
      return;
    }
    const endMs = clock();
    state.run.status = "succeeded";
    state.run.error = null;
    state.run.output = computeRunOutput(state);
    state.run.endedAt = iso(endMs);
    state.run.durationMs = elapsed(state.startedAtMs, endMs);
    commit(state, true);
  }

  // ----- public API -----

  function startRun({ pipelineId, inputs } = {}) {
    const pipeline = store.getPipeline(pipelineId);
    if (!pipeline) throw new Error(`Pipeline not found: ${pipelineId}`);
    const id = "run_" + crypto.randomBytes(5).toString("hex");
    const createdAtMs = clock();
    const storedInputs = {};
    if (inputs && typeof inputs === "object" && !Array.isArray(inputs)) {
      // defineProperty keeps an input literally named "__proto__" as an ordinary own key; a plain
      // assignment would silently drop it as a prototype mutation.
      for (const key of Object.keys(inputs)) {
        Object.defineProperty(storedInputs, key, {
          value: toInputString(inputs[key]),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    const defs = Array.isArray(pipeline.steps) ? clone(pipeline.steps) : [];
    const run = {
      id,
      pipelineId: pipeline.id || pipelineId,
      pipelineName: typeof pipeline.name === "string" ? pipeline.name : "",
      status: "queued",
      inputs: storedInputs,
      steps: defs.map(makePendingStep),
      output: null,
      error: null,
      createdAt: iso(createdAtMs),
      startedAt: null,
      endedAt: null,
      durationMs: null,
    };
    store.addRun(clone(run));
    const state = {
      run,
      stepDefs: defs,
      stepOutputs: Object.create(null),
      stepStartMs: [],
      cancelled: false,
      finished: false,
      startedAtMs: null,
    };
    active.set(id, state);
    state.run = fetchFresh(id, run);
    safeEmit(state.run);
    setImmediate(() => {
      execute(state).catch((err) => failUnexpected(state, err));
    });
    return clone(state.run);
  }

  function cancel(runId) {
    if (typeof runId !== "string" || !runId) return false;
    const state = active.get(runId);
    if (state) {
      if (state.finished || state.cancelled) return false;
      const status = state.run.status;
      if (status === "queued") {
        state.cancelled = true;
        finalizeCancelled(state, 0);
        return true;
      }
      if (status === "running") {
        state.cancelled = true;
        return true;
      }
      return false;
    }

    // Not active here: a persisted queued/running run (for example after a restart).
    let run = null;
    try {
      run = typeof store.getRun === "function" ? store.getRun(runId) : null;
    } catch {
      run = null;
    }
    if (!run) return false;
    if (run.status !== "queued" && run.status !== "running") return false;
    const endMs = clock();
    for (const step of Array.isArray(run.steps) ? run.steps : []) {
      if (!step || (step.status !== "pending" && step.status !== "running")) continue;
      const wasRunning = step.status === "running";
      step.status = "cancelled";
      step.error = null;
      step.output = null;
      if (wasRunning) {
        const startMs = typeof step.startedAt === "string" ? Date.parse(step.startedAt) : NaN;
        step.endedAt = iso(endMs);
        step.durationMs = Number.isNaN(startMs) ? 0 : elapsed(startMs, endMs);
      }
    }
    const runStartMs = typeof run.startedAt === "string" ? Date.parse(run.startedAt) : NaN;
    run.status = "cancelled";
    run.error = null;
    run.output = null;
    run.endedAt = iso(endMs);
    run.durationMs = Number.isNaN(runStartMs) ? 0 : elapsed(runStartMs, endMs);
    try {
      store.updateRun(runId, clone(runPatch(run)));
      const fresh = fetchFresh(runId, run);
      safeEmit(fresh);
      return true;
    } catch {
      return false;
    }
  }

  return { startRun, cancel };
}

module.exports = { createRunner };
