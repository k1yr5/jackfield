// jackfield HTTP + SSE server. See docs/SPEC.md §4, §7, §8.
// Zero runtime dependencies: node:http, node:sqlite (via ./store.js), global fetch (via engines).

"use strict";

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const { VERSION } = require("./cli.js");
const { createStore } = require("./store.js");
const { createArtifacts, contentDisposition, MAX_UPLOAD_BYTES } = require("./artifacts.js");
const registry = require("./engines/registry.js");
const { starters } = require("./starters.js");

const NAME = "jackfield";
const MAX_SSE_CLIENTS = 24;
const MAX_CONNECTIONS = 256;
const HEARTBEAT_MS = 15000;
const JSON_LIMIT = 512 * 1024;
const COOKIE_NAME = "jf_token";
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60;
const REFRESH_MS = 30000;
const MAX_RUNS_KEPT = 300;

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const ARTIFACT_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
// Artifacts are served with an allowlisted type only, and only allowlisted image/audio types
// may render inline; anything else (text/html, scripts, unknown media) is always a download.
const ARTIFACT_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "audio/wav",
  "audio/mpeg",
  "audio/ogg",
  "audio/webm",
  "audio/flac",
  "audio/mp4",
  "audio/aac",
  "audio/opus",
  "audio/pcm",
]);
const ARTIFACT_MIME_ALIASES = { "image/jpg": "image/jpeg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav" };

function servedArtifactMime(stored) {
  const base = String(stored || "").split(";")[0].trim().toLowerCase();
  const mime = Object.prototype.hasOwnProperty.call(ARTIFACT_MIME_ALIASES, base) ? ARTIFACT_MIME_ALIASES[base] : base;
  return ARTIFACT_MIMES.has(mime) ? mime : "application/octet-stream";
}

// The token form page has no scripts and uses one inline <style> block, so it needs its own
// policy instead of the app's `style-src 'self'` (which would leave it unstyled).
const TOKEN_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

// Path segments are never percent-encoded for the ids this server issues, so malformed
// encoding (e.g. "%E0%A4%A") is simply an unknown id instead of a 500 from URIError.
function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function defaultUi() {
  return {
    html: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>jackfield</title></head><body><main><h1>jackfield</h1><p>The web UI has not been built yet. Run <code>npm run build</code> in the repository.</p><p>The API is available at <a href="/api/state">/api/state</a>.</p></main></body></html>',
    css: "",
    js: "",
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="6" fill="#E4572E"/></svg>',
  };
}

function loadUi() {
  try {
    const b = require("./ui/bundle.js");
    const base = defaultUi();
    return {
      html: typeof b.html === "string" && b.html ? b.html : base.html,
      css: typeof b.css === "string" ? b.css : "",
      js: typeof b.js === "string" ? b.js : "",
      icon: typeof b.icon === "string" && b.icon ? b.icon : base.icon,
    };
  } catch {
    return defaultUi();
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function htmlEscape(s) {
  return String(s === undefined || s === null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function tokenPage(errorMessage) {
  const err = errorMessage ? `<p class="err">${htmlEscape(errorMessage)}</p>` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>jackfield — token required</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#EFEAE1;color:#1C1B18;font:16px/1.5 ui-sans-serif,system-ui,"Segoe UI",Roboto,Arial,sans-serif}main{max-width:420px;width:calc(100% - 32px);box-sizing:border-box;padding:30px;background:#FBFAF6;border:2px solid #1C1B18;border-radius:12px;box-shadow:4px 4px 0 #1C1B18}h1{font:800 1.8rem/1.1 ui-sans-serif,system-ui,"Segoe UI",Arial,sans-serif;letter-spacing:-0.02em;margin:0 0 8px}p{color:#6E6A60;margin:0 0 16px}label{font-size:0.72rem;font-weight:700;letter-spacing:0.1em;text-transform:uppercase}input{width:100%;box-sizing:border-box;margin-top:5px;padding:11px 12px;border-radius:8px;border:2px solid #1C1B18;background:#fff;color:#1C1B18;font:inherit;min-height:44px}button{margin-top:14px;width:100%;padding:11px 16px;border:2px solid #1C1B18;border-radius:8px;background:#E4572E;color:#fff;font-weight:800;font-size:1rem;min-height:44px;cursor:pointer;box-shadow:3px 3px 0 #1C1B18}.err{color:#C23B2A;font-weight:600}</style>
</head><body><main><h1>jackfield</h1><p>This bench is protected by a token. Paste the token from the startup banner or the URL you were given.</p>${err}
<form method="GET" action="/"><label for="token">Token</label><input id="token" name="token" type="password" autocomplete="off" autofocus required><button type="submit">Open the workbench</button></form>
</main></body></html>`;
}

function constantTimeEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  const same = crypto.timingSafeEqual(ha, hb);
  return same && a.length === b.length;
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of String(raw).split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    let v = part.slice(i + 1).trim();
    try {
      v = decodeURIComponent(v);
    } catch {
      // keep raw
    }
    if (k) out[k] = v;
  }
  return out;
}

function allowedLoopbackHosts(bindHost) {
  const set = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
  set.add(String(bindHost || "").toLowerCase());
  try {
    set.add(os.hostname().toLowerCase());
  } catch {
    // ignore
  }
  return set;
}

function hostHeaderName(value) {
  const v = String(value || "").trim().toLowerCase();
  if (!v) return "";
  if (v.startsWith("[")) {
    const m = /^\[([0-9a-f:.]+)\](?::([0-9]{1,5}))?$/.exec(v);
    return m ? `[${m[1]}]` : "";
  }
  const colons = (v.match(/:/g) || []).length;
  if (colons === 1) {
    const m = /^([^:]+):([0-9]{1,5})$/.exec(v);
    return m ? m[1] : "";
  }
  // Unbracketed IPv6 literals (e.g. "::1") have several colons and are matched as a whole
  // against the loopback allow-list; any other multi-colon value will simply not match it.
  return v;
}

// ---------- pipeline & run input validation ----------

const STEP_TYPES = ["llm", "stt", "tts", "image", "template", "output"];
const INPUT_TYPES = ["text", "audio", "image"];
const STEP_CAPABILITY = { llm: "llm", stt: "stt", tts: "tts", image: "image" };
const KEY_RE = /^[a-z][a-z0-9_]{0,24}$/;
const STEP_ID_RE = /^[a-z][a-z0-9_]{0,24}$/;

function bad(message) {
  throw new HttpError(400, message);
}

function optString(obj, field, def, max, where) {
  const v = obj[field];
  if (v === undefined) return def;
  if (typeof v !== "string") bad(`${where}: ${field} must be text.`);
  if (v.length > max) bad(`${where}: ${field} must be at most ${max} characters.`);
  return v;
}

function optNumber(obj, field, def, min, max, where, { integer = false } = {}) {
  const v = obj[field];
  if (v === undefined) return def;
  if (typeof v !== "number" || !Number.isFinite(v)) bad(`${where}: ${field} must be a number.`);
  const n = v;
  if (integer && !Number.isInteger(n)) bad(`${where}: ${field} must be a whole number.`);
  if (n < min || n > max) bad(`${where}: ${field} must be between ${min} and ${max}.`);
  return n;
}

function validateStep(raw, index, seenIds) {
  const s = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!s) bad(`Step ${index + 1} must be an object.`);
  const id = s.id === undefined ? "" : typeof s.id === "string" ? s.id : null;
  if (id === null || !STEP_ID_RE.test(id)) bad(`Step ${index + 1}: id must match [a-z][a-z0-9_]* (max 25 characters).`);
  if (seenIds.has(id)) bad(`Step ${index + 1}: id "${id}" is used twice.`);
  seenIds.add(id);
  const where = `Step "${id}"`;
  const type = s.type;
  if (!STEP_TYPES.includes(type)) bad(`${where}: type must be one of ${STEP_TYPES.join(", ")}.`);
  const title = optString(s, "title", "", 60, where).trim() || defaultTitle(type, index);
  if (s.engine !== undefined && s.engine !== null && typeof s.engine !== "string") bad(`${where}: engine must be text.`);
  const engine = s.engine === undefined || s.engine === null ? "" : s.engine;
  if (engine && !Object.prototype.hasOwnProperty.call(registry.KINDS, engine)) bad(`${where}: engine kind "${engine}" is not known.`);
  if (engine && engine !== "demo" && STEP_CAPABILITY[type] && registry.capabilityOfKind(engine) !== STEP_CAPABILITY[type]) {
    bad(`${where}: engine kind "${engine}" cannot be used for a ${type} step.`);
  }
  const model = optString(s, "model", "", 80, where).trim();
  const out = { id, type, title, engine, model };

  switch (type) {
    case "llm":
      out.system = optString(s, "system", "", 8000, where);
      out.prompt = optString(s, "prompt", "{{prev}}", 8000, where);
      out.temperature = optNumber(s, "temperature", 0.7, 0, 2, where);
      out.maxTokens = optNumber(s, "maxTokens", 1024, 16, 32768, where, { integer: true });
      break;
    case "stt":
      out.audio = optString(s, "audio", "{{prev}}", 400, where).trim() || "{{prev}}";
      out.language = optString(s, "language", "", 80, where).trim();
      break;
    case "tts":
      out.text = optString(s, "text", "{{prev}}", 8000, where);
      out.voice = optString(s, "voice", "", 80, where).trim();
      break;
    case "image":
      out.prompt = optString(s, "prompt", "{{prev}}", 8000, where);
      out.negative = optString(s, "negative", "", 4000, where);
      out.width = optNumber(s, "width", 768, 64, 4096, where, { integer: true });
      out.height = optNumber(s, "height", 512, 64, 4096, where, { integer: true });
      out.steps = optNumber(s, "steps", 20, 1, 150, where, { integer: true });
      out.seed = optNumber(s, "seed", -1, -1, 2147483647, where, { integer: true });
      out.workflowJson = optString(s, "workflowJson", "", 60000, where);
      break;
    case "template":
      out.template = optString(s, "template", "", 8000, where);
      break;
    case "output":
      out.value = optString(s, "value", "{{prev}}", 8000, where);
      break;
    default:
      break;
  }
  return out;
}

function defaultTitle(type, index) {
  const labels = { llm: "Language model", stt: "Transcribe", tts: "Read aloud", image: "Paint the picture", template: "Template", output: "Output" };
  return labels[type] ? `${labels[type]}` : `Step ${index + 1}`;
}

// Validates + normalizes a pipeline payload from POST/PUT /api/pipelines.
function validatePipeline(input, { existing = null } = {}) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const rawName = src.name !== undefined ? src.name : existing ? existing.name : "";
  if (typeof rawName !== "string") bad("name must be text.");
  const name = rawName.trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 80) bad("name must be 1-80 characters.");
  const description = optString(src, "description", existing ? existing.description : "", 300, "Pipeline").trim();

  const rawInputs = src.inputs !== undefined ? src.inputs : existing ? existing.inputs : [];
  if (!Array.isArray(rawInputs)) bad("inputs must be a list.");
  if (rawInputs.length > 8) bad("A pipeline can have at most 8 inputs.");
  const seenKeys = new Set();
  const inputs = rawInputs.map((raw, i) => {
    const it = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    if (it.key !== undefined && typeof it.key !== "string") bad(`Input ${i + 1}: key must match [a-z][a-z0-9_]* (max 25 characters).`);
    const key = it.key === undefined ? "" : it.key;
    if (!KEY_RE.test(key)) bad(`Input ${i + 1}: key must match [a-z][a-z0-9_]* (max 25 characters).`);
    if (seenKeys.has(key)) bad(`Input ${i + 1}: key "${key}" is used twice.`);
    seenKeys.add(key);
    if (it.type !== undefined && !INPUT_TYPES.includes(it.type)) bad(`Input "${key}": type must be one of ${INPUT_TYPES.join(", ")}.`);
    const type = it.type === undefined ? "text" : it.type;
    const label = optString(it, "label", "", 40, `Input "${key}"`).trim() || key;
    if (label.length > 40) bad(`Input "${key}": label must be at most 40 characters.`);
    const placeholder = optString(it, "placeholder", "", 120, `Input "${key}"`);
    const def = type === "text" ? optString(it, "default", "", 4000, `Input "${key}"`) : "";
    if (it.required !== undefined && typeof it.required !== "boolean") bad(`Input "${key}": required must be true or false.`);
    const required = it.required === undefined ? true : it.required;
    return { key, label, type, required, placeholder, default: def };
  });

  const rawSteps = src.steps !== undefined ? src.steps : existing ? existing.steps : [];
  if (!Array.isArray(rawSteps)) bad("steps must be a list.");
  if (rawSteps.length < 1 || rawSteps.length > 16) bad("A pipeline needs between 1 and 16 steps.");
  const seenIds = new Set();
  const steps = rawSteps.map((s, i) => validateStep(s, i, seenIds));
  if (!steps.some((s) => s.type !== "template")) bad("A pipeline needs at least one working step (llm, stt, tts, image or output).");

  return { name, description, inputs, steps };
}

// Validates run inputs against a pipeline's declared inputs. Returns the normalized inputs map.
function validateRunInputs(pipeline, rawInputs, store) {
  const raw = rawInputs && typeof rawInputs === "object" && !Array.isArray(rawInputs) ? rawInputs : {};
  const out = {};
  for (const inp of pipeline.inputs || []) {
    const v = raw[inp.key];
    const empty = v === undefined || v === null || (typeof v === "string" && v.trim() === "");
    if (inp.type === "text") {
      if (empty) {
        if (inp.required) bad(`"${inp.label}" is required.`);
        out[inp.key] = typeof inp.default === "string" ? inp.default : "";
        continue;
      }
      if (typeof v !== "string") bad(`"${inp.label}" must be text.`);
      if (v.length > 20000) bad(`"${inp.label}" is too long (max 20000 characters).`);
      out[inp.key] = v;
    } else {
      if (empty) {
        if (inp.required) bad(`"${inp.label}" is required: upload a${inp.type === "audio" ? "n audio file" : "n image"}.`);
        out[inp.key] = "";
        continue;
      }
      if (typeof v !== "string") bad(`"${inp.label}" must be an uploaded file id.`);
      const art = store.getArtifact(v);
      const okKind = art && art.kind === "upload" && (inp.type === "audio" ? /^audio\//.test(art.mime) : /^image\//.test(art.mime));
      if (!okKind) bad(`"${inp.label}" must be an uploaded ${inp.type} file (upload it first and pass its artifact id).`);
      out[inp.key] = v;
    }
  }
  return out;
}

function runSummary(run, store) {
  let inputPreview = "";
  for (const inp of Object.values(run.inputs || {})) {
    if (typeof inp === "string" && inp.trim() && !/^art_[a-z0-9]+$/.test(inp)) {
      inputPreview = inp.replace(/\s+/g, " ").trim().slice(0, 80);
      break;
    }
  }
  if (!inputPreview) {
    for (const inp of Object.values(run.inputs || {})) {
      if (typeof inp === "string" && /^art_[a-z0-9]+$/.test(inp)) {
        const a = store.getArtifact(inp);
        inputPreview = a ? String(a.name || "").slice(0, 80) : "";
        break;
      }
    }
  }
  const o = run.output;
  const outputKind = o && o.kind ? o.kind : null;
  let outputPreview = "";
  if (o && o.kind === "text") outputPreview = String(o.text || "").replace(/\s+/g, " ").trim().slice(0, 80);
  else if (o && (o.kind === "audio" || o.kind === "image")) outputPreview = String(o.name || o.kind);
  return {
    id: run.id,
    pipelineId: run.pipelineId,
    pipelineName: run.pipelineName,
    status: run.status,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    durationMs: run.durationMs,
    inputPreview,
    outputKind,
    outputPreview,
  };
}

// ---------- application ----------

function createJackfield(config = {}) {
  const cfg = {
    port: config.port === undefined ? 4340 : Number(config.port),
    host: config.host || config.bindHost || "127.0.0.1",
    token: config.token || null,
    demo: Boolean(config.demo),
    dataDir: path.resolve(config.dataDir || config.data || "./jackfield-data"),
  };

  fs.mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  const dbPath = path.join(cfg.dataDir, "jackfield.db");
  const store = createStore({ dbPath });
  const artifacts = createArtifacts({ dataDir: cfg.dataDir, store });
  const ui = loadUi();

  store.seedIfEmpty(starters());
  if (cfg.demo && store.listEngines().length === 0) {
    store.addEngine({ kind: "demo", name: "Demo engines", url: "", config: { defaultModel: "" } });
  }

  const state = {
    clients: new Set(),
    engineStatus: new Map(),
    heartbeat: null,
    refreshTimer: null,
    started: false,
    runner: null,
    runnerError: null,
  };

  try {
    const runnerMod = require("./runner.js");
    state.runner = runnerMod.createRunner({
      store,
      artifacts,
      registry,
      demo: cfg.demo,
      emit: (run) => broadcast("run", run),
    });
  } catch (err) {
    state.runnerError = err && err.message ? err.message : String(err);
  }

  // Public EngineWithStatus view (SPEC §8): exactly id, kind, name, url, enabled, config, status.
  // Store rows also carry createdAt internally; it is not part of the public shape.
  function publicEngine(engine, status) {
    return {
      id: engine.id,
      kind: engine.kind,
      name: engine.name,
      url: engine.url,
      enabled: engine.enabled,
      config: engine.config,
      status: status || state.engineStatus.get(engine.id) || { online: false, models: [], checkedAt: null, error: "Not checked yet." },
    };
  }

  function enginesWithStatus() {
    return store.listEngines().map((e) => publicEngine(e));
  }

  async function refreshEngineStatus(engine, timeoutMs) {
    const status = await registry.refreshEngine(engine, { timeoutMs: timeoutMs || (cfg.demo ? 700 : 2500) });
    state.engineStatus.set(engine.id, status);
    return status;
  }

  async function refreshAllEngines(timeoutMs) {
    const engines = store.listEngines();
    await Promise.all(
      engines.map(async (e) => {
        try {
          await refreshEngineStatus(e, timeoutMs);
        } catch (err) {
          state.engineStatus.set(e.id, { online: false, models: [], checkedAt: new Date().toISOString(), error: registry.shortError(err) });
        }
      })
    );
  }

  // ---------- SSE ----------
  function sseWrite(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // closed by client
    }
  }
  function broadcast(event, data) {
    for (const res of state.clients) {
      if (res.writableEnded || res.destroyed) {
        state.clients.delete(res);
        continue;
      }
      if (res.writableLength > 4 * 1024 * 1024) continue;
      sseWrite(res, event, data);
    }
  }
  function handleStream(req, res) {
    if (state.clients.size >= MAX_SSE_CLIENTS) {
      return sendJson(res, 503, { error: "Too many live connections. Close another jackfield tab and retry." }, { "Retry-After": "5" });
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    res.write(": connected to jackfield\n\n");
    state.clients.add(res);
    sseWrite(res, "hello", { version: VERSION, mode: cfg.demo ? "demo" : "live" });
    const cleanup = () => state.clients.delete(res);
    req.on("close", cleanup);
    req.on("error", cleanup);
    res.on("error", cleanup);
  }

  // ---------- HTTP helpers ----------
  function send(res, status, body, headers = {}) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
    res.writeHead(status, { "Content-Length": buf.length, ...headers });
    res.end(buf);
  }
  function sendJson(res, status, obj, headers = {}) {
    send(res, status, JSON.stringify(obj), { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  }

  function readRawBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let done = false;
      req.on("data", (chunk) => {
        if (done) return;
        size += chunk.length;
        if (size > limit) {
          done = true;
          reject(new HttpError(413, "The request body is too large."));
          req.resume();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (!done) {
          done = true;
          resolve(Buffer.concat(chunks));
        }
      });
      req.on("error", (err) => {
        if (!done) {
          done = true;
          reject(err);
        }
      });
    });
  }

  async function readJsonBody(req, { optional = false } = {}) {
    const buf = await readRawBody(req, JSON_LIMIT);
    if (buf.length === 0) {
      if (optional) return {};
      throw new HttpError(400, "A JSON body is required.");
    }
    const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") throw new HttpError(415, "Send JSON with Content-Type: application/json.");
    let value;
    try {
      value = JSON.parse(buf.toString("utf8"));
    } catch {
      throw new HttpError(400, "The request body is not valid JSON.");
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "The request body must be a JSON object.");
    return value;
  }

  function publicArtifact(a, withUrl = true) {
    if (!a) return null;
    const out = { id: a.id, kind: a.kind, mime: a.mime, name: a.name, bytes: a.bytes, sha256: a.sha256 };
    if (a.runId) out.runId = a.runId;
    if (a.stepId) out.stepId = a.stepId;
    if (a.width !== null && a.width !== undefined) out.width = a.width;
    if (a.height !== null && a.height !== undefined) out.height = a.height;
    if (a.durationSec !== null && a.durationSec !== undefined) out.durationSec = a.durationSec;
    if (withUrl) out.url = "/api/artifacts/" + a.id;
    return out;
  }

  function uniquePipelineName(base) {
    const names = new Set(store.listPipelines().map((p) => p.name));
    let candidate = base.slice(0, 80);
    if (!names.has(candidate)) return candidate;
    for (let n = 2; n < 100; n++) {
      const suffix = " " + n;
      candidate = base.slice(0, 80 - suffix.length) + suffix;
      if (!names.has(candidate)) return candidate;
    }
    return base.slice(0, 72) + " " + crypto.randomBytes(2).toString("hex");
  }

  // Methods a known API route accepts, so an unsupported verb gets 405 + Allow (not 404).
  function allowedMethods(pathname, parts) {
    if (pathname === "/api/healthz" || pathname === "/api/state") return ["GET"];
    if (pathname === "/api/engines") return ["GET", "POST"];
    if (pathname === "/api/engines/discover") return ["POST"];
    if (parts[1] === "engines" && parts.length === 3) return ["GET", "PATCH", "DELETE"];
    if (parts[1] === "engines" && parts.length === 4 && parts[3] === "refresh") return ["POST"];
    if (pathname === "/api/pipelines") return ["GET", "POST"];
    if (parts[1] === "pipelines" && parts.length === 3) return ["GET", "PUT", "DELETE"];
    if (parts[1] === "pipelines" && parts.length === 4 && parts[3] === "duplicate") return ["POST"];
    if (pathname === "/api/runs") return ["GET", "POST"];
    if (parts[1] === "runs" && parts.length === 3) return ["GET", "DELETE"];
    if (parts[1] === "runs" && parts.length === 4 && parts[3] === "cancel") return ["POST"];
    if (pathname === "/api/uploads") return ["POST"];
    if (parts[1] === "artifacts" && parts.length === 3) return ["GET"];
    if (pathname === "/api/stream") return ["GET", "HEAD"];
    return [];
  }

  // ---------- API ----------
  async function handleApi(req, res, url) {
    const method = (req.method || "GET").toUpperCase();
    const pathname = url.pathname;
    const parts = pathname.split("/").filter(Boolean); // ["api", ...]

    if (pathname === "/api/healthz" && method === "GET") return sendJson(res, 200, { ok: true, name: NAME, version: VERSION });

    if (pathname === "/api/state" && method === "GET") {
      const runs = store.listRuns({ limit: 100 }).slice(0, 20).map((r) => runSummary(r, store));
      return sendJson(res, 200, {
        meta: { name: NAME, version: VERSION, mode: cfg.demo ? "demo" : "live", demo: cfg.demo },
        engines: enginesWithStatus(),
        pipelines: store.listPipelines(),
        runs,
      });
    }

    // ----- engines -----
    if (pathname === "/api/engines" && method === "GET") return sendJson(res, 200, { engines: enginesWithStatus() });
    if (pathname === "/api/engines" && method === "POST") {
      const body = await readJsonBody(req);
      let clean;
      try {
        clean = registry.validateEngineInput(body);
      } catch (err) {
        throw new HttpError(err.status || 400, err.message);
      }
      const engine = store.addEngine(clean);
      const status = await refreshEngineStatus(engine);
      return sendJson(res, 201, { engine: publicEngine(engine, status), status });
    }
    if (pathname === "/api/engines/discover" && method === "POST") {
      const body = await readJsonBody(req, { optional: true });
      if (cfg.demo) {
        return sendJson(res, 200, { found: [], probed: registry.DISCOVER_CANDIDATES.length, added: 0, demo: true, notice: "Simulated mode: localhost discovery is off." });
      }
      const result = await registry.discoverLocal({});
      const existing = store.listEngines();
      const isReg = (f) => existing.some((e) => e.kind === f.kind && e.url === f.url);
      const found = result.found.map((f) => ({ ...f, registered: isReg(f) }));
      let added = 0;
      if (body.add === true) {
        for (const f of found) {
          if (f.registered) continue;
          try {
            const clean = registry.validateEngineInput({ kind: f.kind, name: f.name, url: f.url, config: {} });
            const engine = store.addEngine(clean);
            await refreshEngineStatus(engine, 1500);
            f.registered = true;
            added += 1;
          } catch {
            // skip malformed candidates
          }
        }
      }
      return sendJson(res, 200, { found, probed: result.probed, added });
    }
    if (pathname === "/api/engines/discover") {
      return sendJson(res, 405, { error: "Method not allowed." }, { Allow: "POST" });
    }
    if (parts[1] === "engines" && parts.length === 3) {
      const id = decodeSegment(parts[2]);
      const existing = store.getEngine(id);
      if (method === "PATCH") {
        if (!existing) throw new HttpError(404, "No engine with that id.");
        const body = await readJsonBody(req);
        let clean;
        try {
          clean = registry.validateEngineInput(body, { partial: true, existing });
        } catch (err) {
          throw new HttpError(err.status || 400, err.message);
        }
        // enabled is handled separately from validateEngineInput
        if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
          throw new HttpError(400, "enabled must be true or false.");
        }
        const enabled = body.enabled === undefined ? existing.enabled : body.enabled;
        const engine = store.updateEngine(id, { ...clean, enabled });
        const status = await refreshEngineStatus(engine);
        return sendJson(res, 200, { engine: publicEngine(engine, status), status });
      }
      if (method === "DELETE") {
        if (!existing) throw new HttpError(404, "No engine with that id.");
        store.deleteEngine(id);
        state.engineStatus.delete(id);
        return sendJson(res, 200, { ok: true });
      }
      if (method === "GET") {
        if (!existing) throw new HttpError(404, "No engine with that id.");
        await refreshEngineStatus(existing);
        const withStatus = publicEngine(existing, state.engineStatus.get(existing.id));
        return sendJson(res, 200, { engine: withStatus });
      }
    }
    if (parts[1] === "engines" && parts.length === 4 && parts[3] === "refresh" && method === "POST") {
      const id = decodeSegment(parts[2]);
      const existing = store.getEngine(id);
      if (!existing) throw new HttpError(404, "No engine with that id.");
      await readRawBody(req, 1024).catch(() => null);
      const status = await refreshEngineStatus(existing);
      return sendJson(res, 200, { engine: publicEngine(existing, status), status });
    }

    // ----- pipelines -----
    if (pathname === "/api/pipelines" && method === "GET") return sendJson(res, 200, { pipelines: store.listPipelines() });
    if (pathname === "/api/pipelines" && method === "POST") {
      const body = await readJsonBody(req);
      const clean = validatePipeline(body);
      const pipeline = store.addPipeline({ ...clean, builtin: false });
      return sendJson(res, 201, { pipeline });
    }
    if (parts[1] === "pipelines" && parts.length === 3) {
      const id = decodeSegment(parts[2]);
      const existing = store.getPipeline(id);
      if (method === "GET") {
        if (!existing) throw new HttpError(404, "No pipeline with that id.");
        return sendJson(res, 200, { pipeline: existing });
      }
      if (!existing) throw new HttpError(404, "No pipeline with that id.");
      if (method === "PUT") {
        const body = await readJsonBody(req);
        const clean = validatePipeline(body, { existing });
        const pipeline = store.updatePipeline(id, clean);
        return sendJson(res, 200, { pipeline });
      }
      if (method === "DELETE") {
        store.deletePipeline(id);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (parts[1] === "pipelines" && parts.length === 4 && parts[3] === "duplicate" && method === "POST") {
      const id = decodeSegment(parts[2]);
      const existing = store.getPipeline(id);
      if (!existing) throw new HttpError(404, "No pipeline with that id.");
      await readRawBody(req, 1024).catch(() => null);
      const pipeline = store.addPipeline({
        name: uniquePipelineName((existing.name + " copy").slice(0, 80)),
        description: existing.description,
        inputs: existing.inputs,
        steps: existing.steps,
        builtin: false,
      });
      return sendJson(res, 201, { pipeline });
    }

    // ----- runs -----
    if (pathname === "/api/runs" && method === "POST") {
      if (!state.runner) throw new HttpError(503, "The pipeline runner is not available in this build.");
      const body = await readJsonBody(req);
      const pipelineId = typeof body.pipelineId === "string" ? body.pipelineId : "";
      const pipeline = store.getPipeline(pipelineId);
      if (!pipeline) throw new HttpError(404, "No pipeline with that id.");
      const inputs = validateRunInputs(pipeline, body.inputs, store);
      const run = state.runner.startRun({ pipelineId: pipeline.id, inputs });
      // keep the history bounded
      try {
        const all = store.listRuns({ limit: MAX_RUNS_KEPT + 50 });
        for (const old of all.slice(MAX_RUNS_KEPT)) {
          const finished = old.status === "succeeded" || old.status === "failed" || old.status === "cancelled";
          if (!finished) continue;
          artifacts.removeByRun(old.id);
          store.deleteRun(old.id);
        }
      } catch {
        // pruning is best-effort
      }
      return sendJson(res, 202, { run });
    }
    if (pathname === "/api/runs" && method === "GET") {
      const limitRaw = url.searchParams.get("limit");
      let limit = 30;
      if (limitRaw !== null && limitRaw !== "") {
        const n = Number(limitRaw);
        if (!Number.isFinite(n)) throw new HttpError(400, "limit must be a number.");
        limit = Math.min(100, Math.max(1, Math.trunc(n)));
      }
      const pipelineId = url.searchParams.get("pipelineId") || null;
      const runs = store.listRuns({ limit, pipelineId }).map((r) => runSummary(r, store));
      return sendJson(res, 200, { runs });
    }
    if (parts[1] === "runs" && parts.length === 3) {
      const id = decodeSegment(parts[2]);
      const run = store.getRun(id);
      if (!run) throw new HttpError(404, "No run with that id.");
      if (method === "GET") return sendJson(res, 200, { run });
      if (method === "DELETE") {
        artifacts.removeByRun(id);
        store.deleteRun(id);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (parts[1] === "runs" && parts.length === 4 && parts[3] === "cancel" && method === "POST") {
      const id = decodeSegment(parts[2]);
      const run = store.getRun(id);
      if (!run) throw new HttpError(404, "No run with that id.");
      await readRawBody(req, 1024).catch(() => null);
      if (run.status !== "queued" && run.status !== "running") throw new HttpError(409, "That run has already finished.");
      if (state.runner) state.runner.cancel(id);
      const fresh = store.getRun(id);
      return sendJson(res, 200, { run: fresh });
    }

    // ----- uploads & artifacts -----
    if (pathname === "/api/uploads" && method === "POST") {
      const declared = String(req.headers["content-length"] || "");
      if (declared && Number(declared) > MAX_UPLOAD_BYTES) throw new HttpError(413, `That file is larger than the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`);
      const buf = await readRawBody(req, MAX_UPLOAD_BYTES).catch((err) => {
        if (err instanceof HttpError) throw new HttpError(413, `That file is larger than the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`);
        throw err;
      });
      if (!buf || buf.length === 0) throw new HttpError(400, "The uploaded file is empty.");
      const name = url.searchParams.get("name") || req.headers["x-filename"] || "upload";
      const mime = String(req.headers["content-type"] || "application/octet-stream");
      let artifact;
      try {
        artifact = artifacts.saveUpload({ buffer: buf, mime, name });
      } catch (err) {
        throw new HttpError(err.status || 400, err.message);
      }
      return sendJson(res, 201, { artifact: publicArtifact(artifact) });
    }
    if (parts[1] === "artifacts" && parts.length === 3 && method === "GET") {
      const id = decodeSegment(parts[2]);
      const found = artifacts.read(id);
      if (!found) throw new HttpError(404, "No artifact with that id.");
      const a = found;
      const mime = servedArtifactMime(a.mime);
      const canInline = ARTIFACT_MIMES.has(mime);
      const disp = canInline && url.searchParams.get("download") !== "1" ? "inline" : "attachment";
      // ASCII names keep the short `filename="..."` form; names with other characters also
      // carry the RFC 5987 `filename*` copy so browsers keep the real name on download.
      const rawName = String(a.name || a.id);
      const disposition = /[^\x20-\x7e]/.test(rawName)
        ? contentDisposition(rawName, { download: disp === "attachment" })
        : `${disp}; filename="${rawName.replace(/["\\]/g, "_") || a.id}"`;
      return send(res, 200, found.buffer, {
        ...SECURITY_HEADERS,
        "Content-Security-Policy": ARTIFACT_CSP,
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Type": mime,
        "Content-Length": found.buffer.length,
        "Cache-Control": "private, max-age=3600",
        "Content-Disposition": disposition,
      });
    }

    if (pathname === "/api/stream" && method === "GET") return handleStream(req, res);
    if (pathname === "/api/stream" && method === "HEAD") return send(res, 200, "", { "Content-Type": "text/event-stream; charset=utf-8" });

    const allow = allowedMethods(pathname, parts);
    if (allow.length && !allow.includes(method)) {
      return sendJson(res, 405, { error: "Method not allowed." }, { Allow: allow.join(", ") });
    }
    throw new HttpError(404, "No such API route.");
  }

  function serveStatic(req, res, url) {
    const method = (req.method || "GET").toUpperCase();
    const pathname = url.pathname;
    if (method !== "GET" && method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      return sendJson(res, 405, { error: "Method not allowed." });
    }
    const ASSETS = {
      "/assets/app.css": { type: "text/css; charset=utf-8", body: ui.css },
      "/assets/app.js": { type: "text/javascript; charset=utf-8", body: ui.js },
      "/assets/icon.svg": { type: "image/svg+xml; charset=utf-8", body: ui.icon },
    };
    if (pathname === "/" || pathname === "/index.html") {
      return send(res, 200, ui.html, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    }
    if (pathname === "/favicon.ico") return send(res, 204, "");
    if (Object.prototype.hasOwnProperty.call(ASSETS, pathname)) {
      const a = ASSETS[pathname];
      return send(res, 200, method === "HEAD" ? "" : a.body, { "Content-Type": a.type, "Cache-Control": "no-cache" });
    }
    return send(res, 404, "Not found.", { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  }

  const allowedHosts = allowedLoopbackHosts(cfg.host);
  function hostAllowed(req) {
    const name = hostHeaderName(req.headers.host);
    if (!name) return false;
    if (allowedHosts.has(name)) return true;
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name)) return true;
    const local = /^(.+)\.localhost$/.exec(name);
    if (local && local[1].length <= 253 - ".localhost".length) {
      const labels = local[1].split(".");
      if (labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return true;
    }
    return false;
  }

  // Opaque session handle derived from the shared token: the cookie never carries the raw
  // secret itself, but stays valid across restarts for the same token.
  const cookieSecret = crypto.createHmac("sha256", "jackfield-cookie-v1").update(String(cfg.token || "")).digest("base64url");

  function authenticate(req, url, method) {
    if (!cfg.token) return { ok: true };
    const cookies = parseCookies(req);
    const header = req.headers["x-jackfield-token"];
    let bearer = null;
    const auth = req.headers.authorization;
    if (typeof auth === "string" && /^Bearer\s+/i.test(auth)) bearer = auth.replace(/^Bearer\s+/i, "").trim();
    // The query-string exchange is a browser login: only GET/HEAD may carry ?token=.
    const queryToken = method === "GET" || method === "HEAD" ? url.searchParams.get("token") : null;
    let matched = false;
    for (const c of [header, bearer, queryToken]) {
      if (typeof c === "string" && constantTimeEquals(c, cfg.token)) matched = true;
    }
    const cookieValue = cookies[COOKIE_NAME];
    if (typeof cookieValue === "string" && constantTimeEquals(cookieValue, cookieSecret)) matched = true;
    if (matched) return { ok: true, viaQuery: typeof queryToken === "string" && constantTimeEquals(queryToken, cfg.token) };
    return { ok: false, hadQueryToken: queryToken !== null };
  }

  async function handler(req, res) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      return send(res, 400, "Bad request.", { "Content-Type": "text/plain; charset=utf-8" });
    }
    const method = (req.method || "GET").toUpperCase();
    const pathname = url.pathname;
    const isApi = pathname.startsWith("/api/");

    if (!cfg.token && !hostAllowed(req)) {
      if (isApi) return sendJson(res, 403, { error: "Host is not allowed." });
      return send(res, 403, "Host is not allowed.", { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    }

    const auth = authenticate(req, url, method);
    if (!auth.ok) {
      if (isApi) return sendJson(res, 401, { error: "A token is required." });
      return send(res, 401, tokenPage(auth.hadQueryToken ? "That token is not right." : null), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": TOKEN_PAGE_CSP });
    }
    if (auth.viaQuery) {
      const clean = new URL(url.toString());
      clean.searchParams.delete("token");
      const location = clean.pathname + (clean.search ? clean.search : "");
      return send(res, 303, "", {
        Location: location,
        "Set-Cookie": `${COOKIE_NAME}=${encodeURIComponent(cookieSecret)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Strict`,
        "Cache-Control": "no-store",
      });
    }

    try {
      if (isApi) {
        if (pathname === "/api/healthz" && method !== "GET") {
          return sendJson(res, 405, { error: "Method not allowed." }, { Allow: "GET" });
        }
        return await handleApi(req, res, url);
      }
      return serveStatic(req, res, url);
    } catch (err) {
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          // ignore
        }
        return;
      }
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      if (err && err.status && typeof err.message === "string") return sendJson(res, err.status, { error: err.message });
      return sendJson(res, 500, { error: "Something went wrong on the server." });
    }
  }

  const server = http.createServer(handler);
  server.maxConnections = MAX_CONNECTIONS;
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;
  let closedResolve;
  const closed = new Promise((resolve) => {
    closedResolve = resolve;
  });

  let lastInfo = null;
  async function start() {
    if (state.started) throw new Error("jackfield runtime already started");
    // stop() closes the store; open it again so the same runtime can be started once more.
    if (typeof store.reopen === "function") store.reopen();
    await refreshAllEngines();
    const info = await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener("error", onError);
        const addr = server.address();
        resolve({ host: cfg.host, port: typeof addr === "object" && addr ? addr.port : cfg.port });
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(cfg.port, cfg.host);
    });
    state.started = true;
    state.heartbeat = setInterval(() => {
      for (const res of state.clients) {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.write(": ping\n\n");
          } catch {
            state.clients.delete(res);
          }
        }
      }
    }, HEARTBEAT_MS);
    state.refreshTimer = setInterval(() => {
      refreshAllEngines().catch(() => {});
    }, REFRESH_MS);
    if (state.heartbeat.unref) state.heartbeat.unref();
    if (state.refreshTimer.unref) state.refreshTimer.unref();
    const engines = store.listEngines();
    const online = engines.filter((e) => (state.engineStatus.get(e.id) || {}).online).length;
    const enginesSummary = cfg.demo
      ? "demo: 4 simulated capabilities"
      : `registered: ${engines.length}, online: ${online}`;
    lastInfo = {
      ...info,
      url: `http://${cfg.host}:${info.port}`,
      dataDir: cfg.dataDir,
      enginesSummary,
    };
    return lastInfo;
  }

  async function stop() {
    if (state.heartbeat) clearInterval(state.heartbeat);
    if (state.refreshTimer) clearInterval(state.refreshTimer);
    state.heartbeat = null;
    state.refreshTimer = null;
    for (const res of state.clients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    state.clients.clear();
    const wasListening = state.started && server.listening;
    state.started = false;
    if (wasListening) await new Promise((resolve) => server.close(() => resolve()));
    try {
      store.close();
    } catch {
      // ignore
    }
    closedResolve(0);
  }

  return {
    server,
    store,
    artifacts,
    start,
    stop,
    closed,
    info: () => lastInfo,
    _state: state,
  };
}

module.exports = {
  createJackfield,
  validatePipeline,
  validateRunInputs,
  runSummary,
  VERSION,
  SECURITY_HEADERS,
  MAX_SSE_CLIENTS,
};
