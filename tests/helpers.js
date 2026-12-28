"use strict";

// Shared helpers for the jackfield server, integration and bundle tests.
// Uses only Node built-ins (zero npm dependencies).

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SERVER_PATH = path.join(ROOT, "src", "server.js");
const BUNDLE_PATH = path.join(ROOT, "jackfield.js");

function loadServerModule() {
  if (!fs.existsSync(SERVER_PATH)) return null;
  const mod = require(SERVER_PATH);
  if (!mod || typeof mod.createJackfield !== "function") return null;
  return mod;
}

function hasServer() {
  return loadServerModule() !== null;
}

// True when the modules the runner needs are present on disk.
function missingRunnerModules() {
  return ["runner.js", "template.js", "demo.js"].filter((f) => !fs.existsSync(path.join(ROOT, "src", f)));
}

function hasRunner() {
  return hasServer() && missingRunnerModules().length === 0;
}

// True when a started server actually loaded its runner. Tests that need to execute
// pipelines call t.skip(...) when this is false so a partial checkout stays green.
function runnerLoaded(srv) {
  return Boolean(srv && srv.app && srv.app._state && srv.app._state.runner);
}

function skipWithoutRunner(t, srv) {
  if (runnerLoaded(srv)) return false;
  const missing = missingRunnerModules();
  const why = missing.length ? `missing src/${missing.join(", src/")}` : "the server did not load its runner";
  t.skip(`pipeline runner is not available yet (${why})`);
  return true;
}

function hasBundle() {
  return fs.existsSync(BUNDLE_PATH);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeTempDir(prefix = "jackfield-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function safeRm(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  } catch {
    // Best effort: a lingering database handle on Windows must not fail a test.
  }
}

function findServer(app) {
  if (!app) return null;
  if (app.server && typeof app.server.address === "function") return app.server;
  if (typeof app.address === "function" && typeof app.listen === "function") return app;
  return null;
}

// Start a demo server on an ephemeral port with a fresh data directory.
// createJackfield() returns an app object ({ start, stop, store, ... }); start() binds
// the port and refreshes engine status, stop() closes the server and the store.
// Returns { base, port, app, server, dataDir, close() }.
async function startServer(overrides = {}) {
  const mod = loadServerModule();
  if (!mod) throw new Error("src/server.js (createJackfield) is not available yet");
  const { keepData, ...config } = overrides;
  const dataDir = config.dataDir || makeTempDir("jackfield-data-");
  const app = await mod.createJackfield({
    demo: true,
    port: 0,
    host: "127.0.0.1",
    dataDir,
    token: null,
    ...config,
  });
  const server = findServer(app);
  let port = 0;
  if (app && typeof app.start === "function") {
    const info = await app.start();
    if (info && info.port) port = Number(info.port);
    else if (app.info && app.info() && app.info().port) port = Number(app.info().port);
  }
  if (!port && server && !server.listening) {
    if (server._handle) {
      // listen() was already called and is still binding.
      await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
    } else {
      try {
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
      } catch {
        // It may have started listening in the meantime; fall through to the port lookup.
      }
    }
  }
  if (!port && server && typeof server.address === "function") {
    const addr = server.address();
    if (addr && typeof addr === "object" && addr.port) port = addr.port;
  }
  if (!port && app && Number.isInteger(app.port) && app.port > 0) port = app.port;
  if (!port && app) {
    const u = app.url || app.base || app.baseUrl;
    if (typeof u === "string") {
      try {
        port = Number(new URL(u).port);
      } catch {
        port = 0;
      }
    }
  }
  if (!port) {
    try {
      if (app && typeof app.stop === "function") await app.stop();
    } catch {
      // ignore
    }
    safeRm(dataDir);
    throw new Error("startServer: could not determine the listening port");
  }
  const base = `http://127.0.0.1:${port}`;
  let closing = null;
  async function close() {
    if (closing) return closing;
    closing = (async () => {
      try {
        if (app && typeof app.stop === "function") {
          await Promise.race([Promise.resolve().then(() => app.stop()), sleep(4000)]);
        } else if (app && typeof app.close === "function") {
          await Promise.race([Promise.resolve().then(() => app.close()), sleep(4000)]);
        } else if (server) {
          await Promise.race([new Promise((resolve) => server.close(() => resolve())), sleep(4000)]);
        }
      } catch {
        // ignore close errors
      }
      if (server) {
        try {
          if (typeof server.closeAllConnections === "function") server.closeAllConnections();
        } catch {
          // ignore
        }
        try {
          if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
        } catch {
          // ignore
        }
      }
      if (!keepData) safeRm(dataDir);
    })();
    return closing;
  }
  return { base, port, app, server, dataDir, close };
}

function headerGet(headers, name) {
  const wanted = String(name).toLowerCase();
  for (const key of Object.keys(headers || {})) {
    if (key.toLowerCase() === wanted) return headers[key];
  }
  return undefined;
}

// Perform an HTTP request against base. JSON bodies are serialized, strings and
// Buffers are sent raw. Redirects are never followed so 303s can be asserted.
async function request(base, method, pathname, options = {}) {
  const { body, headers = {}, redirect = "manual" } = options;
  const h = { ...headers };
  let payload;
  if (body !== undefined && body !== null) {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      payload = body;
      if (!headerGet(h, "content-type")) h["content-type"] = "application/octet-stream";
    } else if (typeof body === "string") {
      payload = body;
      if (!headerGet(h, "content-type")) h["content-type"] = "application/json";
    } else {
      payload = JSON.stringify(body);
      if (!headerGet(h, "content-type")) h["content-type"] = "application/json";
    }
  }
  const res = await fetch(base + pathname, { method, headers: h, body: payload, redirect });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString("utf8");
  let json = null;
  const ct = res.headers.get("content-type") || "";
  if (/\bjson\b/i.test(ct)) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, headers: res.headers, buf, text, json };
}

const get = (base, pathname, options) => request(base, "GET", pathname, options);
const post = (base, pathname, body, options) => request(base, "POST", pathname, { ...options, body: body === undefined ? {} : body });
const put = (base, pathname, body, options) => request(base, "PUT", pathname, { ...options, body: body === undefined ? {} : body });
const patch = (base, pathname, body, options) => request(base, "PATCH", pathname, { ...options, body: body === undefined ? {} : body });
const del = (base, pathname, options) => request(base, "DELETE", pathname, options);

// Raw node:http request so forbidden fetch headers such as Host can be set.
function rawRequest(port, options = {}) {
  const { method = "GET", path: reqPath = "/", headers = {}, body } = options;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: reqPath, headers, setHost: false },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, buf, text: buf.toString("utf8") });
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(10000, () => req.destroy(new Error("rawRequest: timeout")));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// Raw node:http POST that tolerates the server answering (e.g. 413) before the whole
// body has been written. Used for large-body limit tests.
function postRaw(port, pathname, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  return new Promise((resolve, reject) => {
    let response = null;
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: "POST",
        headers: { ...headers, "content-length": buf.length },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const out = Buffer.concat(chunks);
          response = { status: res.statusCode, headers: res.headers, buf: out, text: out.toString("utf8") };
          finish(response);
        });
        res.on("error", () => {
          if (response) finish(response);
        });
      }
    );
    req.on("error", (err) => {
      if (response) finish(response);
      else if (!settled) {
        settled = true;
        reject(err);
      }
    });
    req.setTimeout(15000, () => req.destroy(new Error("postRaw: timeout")));
    const step = 64 * 1024;
    let offset = 0;
    const pump = () => {
      while (offset < buf.length) {
        if (response) return;
        const slice = buf.subarray(offset, Math.min(offset + step, buf.length));
        offset += slice.length;
        if (!req.write(slice)) {
          req.once("drain", pump);
          return;
        }
      }
      try {
        req.end();
      } catch {
        // socket already closed by an early response
      }
    };
    pump();
  });
}

// Poll fn until it returns something truthy. Returns the truthy value.
async function waitFor(fn, { timeout = 10000, interval = 40, label = "condition" } = {}) {
  const started = Date.now();
  let lastErr = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${label}` + (lastErr ? ` (last error: ${lastErr.message})` : ""));
}

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);

// Poll GET /api/runs/:id until it reaches a terminal status.
async function pollRun(base, runId, { timeout = 10000, headers } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    const res = await get(base, `/api/runs/${runId}`, { headers });
    if (res.status !== 200 || !res.json || !res.json.run) {
      throw new Error(`GET /api/runs/${runId} returned ${res.status}: ${res.text.slice(0, 200)}`);
    }
    last = res.json.run;
    if (TERMINAL.has(last.status)) return last;
    await sleep(40);
  }
  throw new Error(`Run ${runId} did not finish within ${timeout} ms (last status: ${last && last.status})`);
}

function parseSseBlock(block) {
  // Comment-only blocks (": connected", ": ping" heartbeats) carry no event and are ignored.
  let event = null;
  const dataLines = [];
  for (const rawLine of block.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (line === "") continue;
    if (line.startsWith(":")) continue;
    const idx = line.indexOf(":");
    const field = idx === -1 ? line : line.slice(0, idx);
    let value = idx === -1 ? "" : line.slice(idx + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") dataLines.push(value);
  }
  if (event === null && dataLines.length === 0) return null;
  const dataText = dataLines.join("\n");
  let data = dataText;
  if (dataText) {
    try {
      data = JSON.parse(dataText);
    } catch {
      data = dataText;
    }
  }
  return { event: event || "message", data, raw: block };
}

// Open GET /api/stream with fetch and collect parsed SSE events as they arrive.
async function openSse(base, { headers = {}, signal } = {}) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const res = await fetch(base + "/api/stream", {
    headers: { accept: "text/event-stream", ...headers },
    signal: controller.signal,
  });
  const events = [];
  let rawText = "";
  let buffer = "";
  let streamError = null;
  const reader = res.body ? res.body.getReader() : null;
  const pump = (async () => {
    if (!reader) return;
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        rawText += chunk;
        buffer += chunk.replace(/\r\n/g, "\n");
        let idx;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const ev = parseSseBlock(block);
          if (ev) events.push(ev);
        }
      }
    } catch (err) {
      if (err && err.name !== "AbortError") streamError = err;
    }
  })();
  async function waitForEvent(predicate, { timeout = 5000, label = "SSE event" } = {}) {
    try {
      return await waitFor(() => events.find(predicate), { timeout, interval: 25, label });
    } catch (err) {
      const seen = events.map((e) => e.event + (e.data && e.data.status ? `:${e.data.status}` : "")).join(", ");
      throw new Error(`${err.message}; saw [${seen}] raw=${JSON.stringify(rawText.slice(0, 400))}` + (streamError ? ` streamError=${streamError.message}` : ""));
    }
  }
  async function close() {
    try {
      controller.abort();
    } catch {
      // ignore
    }
    try {
      if (reader) await Promise.race([reader.cancel().catch(() => {}), sleep(300)]);
    } catch {
      // ignore
    }
    await Promise.race([pump.catch(() => {}), sleep(300)]);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
  return { res, events, waitForEvent, close, raw: () => rawText, error: () => streamError };
}

// ---------- pipeline helpers ----------

function requiresUpload(pipeline) {
  return (pipeline.inputs || []).some((i) => i.required && (i.type === "audio" || i.type === "image"));
}

// Fill every text input with the given text (or the input's own default).
function fillInputs(pipeline, text = "A quiet workbench hums while patch cables carry a question across the bench.") {
  const inputs = {};
  for (const input of pipeline.inputs || []) {
    if (input.type === "audio" || input.type === "image") continue;
    inputs[input.key] = typeof input.default === "string" && input.default.length > 0 ? input.default : text;
  }
  return inputs;
}

// Write a small deterministic WAV buffer (16-bit mono PCM) for upload tests.
function makeWav(seconds = 0.25, sampleRate = 8000, freq = 440) {
  const samples = Math.max(1, Math.floor(seconds * sampleRate));
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.3 * 32767);
    buf.writeInt16LE(v, 44 + i * 2);
  }
  return buf;
}

module.exports = {
  ROOT,
  SERVER_PATH,
  BUNDLE_PATH,
  loadServerModule,
  hasServer,
  hasRunner,
  missingRunnerModules,
  runnerLoaded,
  skipWithoutRunner,
  hasBundle,
  sleep,
  makeTempDir,
  safeRm,
  startServer,
  request,
  get,
  post,
  put,
  patch,
  del,
  rawRequest,
  postRaw,
  waitFor,
  pollRun,
  openSse,
  parseSseBlock,
  requiresUpload,
  fillInputs,
  makeWav,
};
