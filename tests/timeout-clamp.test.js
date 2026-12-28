"use strict";

// Regression tests for the image adapters' timeout resolution (SR-017 residual):
// a1111.resolveTimeout / comfyui.resolveTimeout now use the same ceiling as http.js
// (2147483647 ms) and floor to a whole millisecond, so the local deadline and the
// timeout error text always match the timer the request layer actually uses.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const a1111 = require("../src/engines/a1111.js");
const comfy = require("../src/engines/comfyui.js");
const { MAX_TIMEOUT_MS } = require("../src/engines/http.js");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 1, 2, 3, 4]);

const COMFY_TEMPLATE = [
  "{",
  '  "3": { "class_type": "KSampler", "inputs": {',
  '    "seed": {{SEED}}, "steps": {{STEPS}}, "width": {{WIDTH}}, "height": {{HEIGHT}},',
  '    "positive": ["6", 0], "negative": ["7", 0] } },',
  '  "6": { "class_type": "CLIPTextEncode", "inputs": { "text": "{{PROMPT}}" } },',
  '  "7": { "class_type": "CLIPTextEncode", "inputs": { "text": "{{NEGATIVE}}" } },',
  '  "9": { "class_type": "SaveImage", "inputs": { "images": ["8", 0], "filename_prefix": "jackfield" } }',
  "}",
].join("\n");

function serve(t, handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        Promise.resolve(handler(req, res, Buffer.concat(chunks))).catch(() => {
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
    server.listen(0, "127.0.0.1", () => resolve({ server, url: "http://127.0.0.1:" + server.address().port }));
  });
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

describe("image adapter timeout clamp (SR-017 residual)", () => {
  test("MAX_TIMEOUT_MS is the 32-bit signed timer ceiling shared with http.js", () => {
    assert.equal(MAX_TIMEOUT_MS, 2147483647);
  });

  test("a1111: a huge timeoutMs still reaches a slow engine instead of reporting it offline", async (t) => {
    const { url } = await serve(t, async (req, res) => {
      await new Promise((r) => setTimeout(r, 60));
      sendJson(res, 200, { images: [PNG.toString("base64")], info: "{}" });
    });
    for (const timeoutMs of [1e12, Infinity, 2147483648, "9007199254740991", 1e300]) {
      const out = await a1111.generate({ engine: { url }, prompt: "p", timeoutMs });
      assert.equal(out.image.equals(PNG), true, "timeoutMs=" + String(timeoutMs));
      assert.equal(out.mime, "image/png");
    }
  });

  test("a1111: a fractional timeoutMs is floored and reported as the whole value used", async (t) => {
    const { url } = await serve(t, async (req, res) => {
      await new Promise((r) => setTimeout(r, 600));
      if (!res.writableEnded) sendJson(res, 200, { images: [PNG.toString("base64")] });
    });
    await assert.rejects(
      () => a1111.generate({ engine: { url }, prompt: "p", timeoutMs: "120.9" }),
      (err) => err instanceof Error && /after 120 ms$/.test(err.message) && !/offline|Could not reach|Is it running/i.test(err.message)
    );
  });

  test("comfyui: a huge timeoutMs completes a full prompt -> history -> view round trip", async (t) => {
    const { url } = await serve(t, async (req, res, body) => {
      if (req.method === "POST" && req.url === "/prompt") {
        await new Promise((r) => setTimeout(r, 40));
        return sendJson(res, 200, { prompt_id: "pid-1" });
      }
      if (req.method === "GET" && req.url.startsWith("/history/pid-1")) {
        return sendJson(res, 200, { "pid-1": { outputs: { "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } } } });
      }
      if (req.method === "GET" && req.url.startsWith("/view?")) {
        res.writeHead(200, { "Content-Type": "image/png", "Content-Length": PNG.length });
        return res.end(PNG);
      }
      return sendJson(res, 404, { error: "unexpected " + req.method + " " + req.url + " (" + body.length + " bytes)" });
    });
    for (const timeoutMs of [1e12, 2147483648, "9007199254740991"]) {
      const out = await comfy.generate({ engine: { url }, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs });
      assert.equal(out.image.equals(PNG), true, "timeoutMs=" + String(timeoutMs));
      assert.equal(out.mime, "image/png");
    }
  });

  test("comfyui: a fractional timeoutMs is floored and reported as the whole value used", async (t) => {
    const { url } = await serve(t, async (req, res) => {
      if (req.method === "POST" && req.url === "/prompt") return sendJson(res, 200, { prompt_id: "pid-2" });
      if (req.method === "GET" && req.url.startsWith("/history/")) return sendJson(res, 200, {});
      return sendJson(res, 404, {});
    });
    await assert.rejects(
      () => comfy.generate({ engine: { url }, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: "140.7" }),
      (err) => err instanceof Error && /after 140 ms$/.test(err.message)
    );
  });
});
