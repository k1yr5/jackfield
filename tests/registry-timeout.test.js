"use strict";

// Regression tests for refreshEngine timeout forwarding: refreshEngine resolved a timeout
// budget (`timeoutMs` option -> engine.config.timeoutMs -> 4000 ms) but never handed it to
// the adapter's listModels(), so a stalled engine ignored the caller's budget (and the
// 700 ms discoverLocal probe budget) and could be reported online long after the deadline.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const registry = require("../src/engines/registry.js");

const DELAY_MS = 2000;

function serve(t, handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        Promise.resolve(handler(req, res)).catch(() => {
          if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
          if (!res.writableEnded) res.end("mock failure");
        });
      });
    });
    t.after(
      () =>
        new Promise((done) => {
          if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          server.close(() => done());
        })
    );
    server.listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + server.address().port));
  });
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

// Replies with a valid model list after DELAY_MS unless the client already hung up.
function slowJson(t, path, body) {
  return serve(t, (req, res) => {
    if (req.url.split("?")[0] !== path) return sendJson(res, 404, { error: "not found" });
    const timer = setTimeout(() => {
      if (!res.writableEnded) sendJson(res, 200, body);
    }, DELAY_MS);
    res.on("close", () => clearTimeout(timer));
  });
}

function quickJson(t, path, body) {
  return serve(t, (req, res) => {
    if (req.url.split("?")[0] !== path) return sendJson(res, 404, { error: "not found" });
    sendJson(res, 200, body);
  });
}

describe("registry refreshEngine timeout forwarding", () => {
  test("ollama: an explicit timeoutMs aborts a stalled model list instead of waiting for it", async (t) => {
    const url = await slowJson(t, "/api/tags", { models: [{ name: "slow:latest" }] });
    const started = Date.now();
    const status = await registry.refreshEngine({ id: "eng_o", kind: "ollama", url, config: {} }, { timeoutMs: 120 });
    const elapsed = Date.now() - started;
    assert.equal(status.online, false);
    assert.deepEqual(status.models, []);
    assert.match(status.error, /did not answer within|timed out|timeout/i);
    assert.ok(elapsed < DELAY_MS / 2, `expected an early answer, took ${elapsed} ms`);
  });

  test("openai: an explicit timeoutMs aborts a stalled model list instead of waiting for it", async (t) => {
    const url = await slowJson(t, "/v1/models", { data: [{ id: "slow-model" }] });
    const started = Date.now();
    const status = await registry.refreshEngine({ id: "eng_x", kind: "openai", url, config: {} }, { timeoutMs: 120 });
    const elapsed = Date.now() - started;
    assert.equal(status.online, false);
    assert.deepEqual(status.models, []);
    assert.match(status.error, /did not answer within|timed out|timeout/i);
    assert.ok(elapsed < DELAY_MS / 2, `expected an early answer, took ${elapsed} ms`);
  });

  test("engine.config.timeoutMs is the budget when no explicit timeoutMs is given", async (t) => {
    const url = await slowJson(t, "/api/tags", { models: [{ name: "slow:latest" }] });
    const started = Date.now();
    const status = await registry.refreshEngine({ id: "eng_c", kind: "ollama", url, config: { timeoutMs: 120 } });
    const elapsed = Date.now() - started;
    assert.equal(status.online, false);
    assert.match(status.error, /did not answer within|timed out|timeout/i);
    assert.ok(elapsed < DELAY_MS / 2, `expected an early answer, took ${elapsed} ms`);
  });

  test("an explicit timeoutMs wins over a longer engine.config.timeoutMs", async (t) => {
    const url = await slowJson(t, "/api/tags", { models: [{ name: "slow:latest" }] });
    const started = Date.now();
    const status = await registry.refreshEngine(
      { id: "eng_e", kind: "ollama", url, config: { timeoutMs: 60000 } },
      { timeoutMs: 120 }
    );
    const elapsed = Date.now() - started;
    assert.equal(status.online, false);
    assert.ok(elapsed < DELAY_MS / 2, `expected an early answer, took ${elapsed} ms`);
  });

  test("stt: the timeout budget reaches the audio adapter's third options argument", async (t) => {
    const url = await slowJson(t, "/v1/models", { data: [{ id: "whisper-1" }] });
    const started = Date.now();
    const status = await registry.refreshEngine({ id: "eng_s", kind: "stt", url, config: {} }, { timeoutMs: 120 });
    const elapsed = Date.now() - started;
    assert.equal(status.online, false);
    assert.match(status.error, /did not answer within|timed out|timeout/i);
    assert.ok(elapsed < DELAY_MS / 2, `expected an early answer, took ${elapsed} ms`);
  });

  test("an engine that answers inside the budget is still reported online with its models", async (t) => {
    const ollama = await quickJson(t, "/api/tags", { models: [{ name: "fast:latest" }] });
    const openai = await quickJson(t, "/v1/models", { data: [{ id: "fast-model" }] });
    const a = await registry.refreshEngine({ id: "eng_a", kind: "ollama", url: ollama, config: {} }, { timeoutMs: 500 });
    const b = await registry.refreshEngine({ id: "eng_b", kind: "openai", url: openai, config: {} }, { timeoutMs: 500 });
    assert.equal(a.online, true);
    assert.deepEqual(a.models.map((m) => m.id), ["fast:latest"]);
    assert.equal(b.online, true);
    assert.deepEqual(b.models.map((m) => m.id), ["fast-model"]);
  });
});
