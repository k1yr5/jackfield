"use strict";

// Tests for the image engine adapters: src/engines/a1111.js and src/engines/comfyui.js
// (docs/SPEC.md §6.2). Each suite runs against a local mock HTTP server on 127.0.0.1.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const a1111 = require("../src/engines/a1111.js");
const comfy = require("../src/engines/comfyui.js");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 1, 2, 3, 4]);
const WEBP = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "binary");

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

// ---------------------------------------------------------------------------
// helpers

function sendJson(res, status, body, headers) {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(
    status,
    Object.assign({ "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }, headers || {})
  );
  res.end(payload);
}

function sendBytes(res, status, buffer, headers) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, Object.assign({ "Content-Length": buffer.length }, headers || {}));
  res.end(buffer);
}

function startMock(t, handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString("utf8");
        req.rawBody = raw;
        req.jsonBody = null;
        if (raw) {
          try {
            req.jsonBody = JSON.parse(raw);
          } catch {
            req.jsonBody = null;
          }
        }
        req.parsedUrl = new URL(req.url, "http://127.0.0.1");
        await handler(req, res);
      } catch (err) {
        if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
        if (!res.writableEnded) res.end("mock failure: " + (err && err.message));
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const base = "http://127.0.0.1:" + server.address().port;
      resolve({ server, base, engine: { url: base } });
    });
    t.after(
      () =>
        new Promise((done) => {
          if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          server.close(() => done());
        })
    );
  });
}

async function closedPortUrl() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return "http://127.0.0.1:" + port;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// AUTOMATIC1111: listModels

describe("a1111.listModels", () => {
  test("returns models sorted by id, using title || model_name", async (t) => {
    const seen = [];
    const { engine } = await startMock(t, (req, res) => {
      seen.push({ method: req.method, path: req.parsedUrl.pathname });
      sendJson(res, 200, [
        { title: "realisticVision", model_name: "realisticVision_v51.safetensors [abc123]" },
        { model_name: "anything-v5.safetensors [def456]" },
        { title: "DreamShaper", model_name: "dreamshaper_8.safetensors [879db5]" },
        { title: "   ", model_name: "blank-title.safetensors" },
        { title: "", model_name: "" },
        null,
      ]);
    });

    const out = await a1111.listModels(engine);
    assert.deepEqual(out, {
      models: [
        { id: "anything-v5.safetensors [def456]", name: "anything-v5.safetensors [def456]" },
        { id: "blank-title.safetensors", name: "blank-title.safetensors" },
        { id: "DreamShaper", name: "DreamShaper" },
        { id: "realisticVision", name: "realisticVision" },
      ],
    });
    for (const m of out.models) assert.equal(m.id, m.name);
    assert.deepEqual(seen, [{ method: "GET", path: "/sdapi/v1/sd-models" }]);
  });

  test("keeps an existing base path and tolerates a trailing slash", async (t) => {
    const paths = [];
    const { base } = await startMock(t, (req, res) => {
      paths.push(req.parsedUrl.pathname);
      sendJson(res, 200, [{ title: "Alpha", model_name: "alpha.safetensors" }]);
    });
    const out = await a1111.listModels({ url: base + "/gateway/a1111/" });
    assert.deepEqual(out, { models: [{ id: "Alpha", name: "Alpha" }] });
    assert.deepEqual(paths, ["/gateway/a1111/sdapi/v1/sd-models"]);
  });

  test("accepts an empty model list", async (t) => {
    const { engine } = await startMock(t, (req, res) => sendJson(res, 200, []));
    assert.deepEqual(await a1111.listModels(engine), { models: [] });
  });

  test("lists a checkpoint once when several entries share the same id", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      sendJson(res, 200, [
        { title: "Bench Mix", model_name: "bench_v1.safetensors" },
        { title: "Bench Mix", model_name: "bench_v2.safetensors" },
        { title: "zero", model_name: "zero.safetensors" },
        { title: "two", model_name: "two.safetensors" },
      ]);
    });
    assert.deepEqual(await a1111.listModels(engine), {
      models: [
        { id: "Bench Mix", name: "Bench Mix" },
        { id: "two", name: "two" },
        { id: "zero", name: "zero" },
      ],
    });
  });

  test("reports HTTP errors with a short readable message", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      sendJson(res, 500, { error: "Model directory unavailable" });
    });
    await assert.rejects(
      a1111.listModels(engine),
      (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /HTTP 500/);
        assert.match(err.message, /Model directory unavailable/);
        assert.ok(err.message.length < 200);
        return true;
      }
    );
  });

  test("does not dump an HTML error page into the message", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      res.writeHead(502, { "Content-Type": "text/html" });
      res.end("<html><body><h1>Bad Gateway</h1><p>secret upstream details</p></body></html>");
    });
    await assert.rejects(
      a1111.listModels(engine),
      (err) => /HTTP 502/.test(err.message) && !/secret upstream|<html/i.test(err.message)
    );
  });

  test("rejects non-array model lists", async (t) => {
    const { engine } = await startMock(t, (req, res) => sendJson(res, 200, { models: [] }));
    await assert.rejects(a1111.listModels(engine), /unexpected model list/i);
  });

  test("reports unreachable engines concisely", async () => {
    const url = await closedPortUrl();
    await assert.rejects(a1111.listModels({ url }), /Could not reach AUTOMATIC1111/);
    await assert.rejects(a1111.listModels({ url: "" }), /URL is missing/);
  });
});

// ---------------------------------------------------------------------------
// AUTOMATIC1111: generate

describe("a1111.generate", () => {
  test("posts txt2img parameters and decodes images[0] into a Buffer", async (t) => {
    const calls = [];
    const { engine } = await startMock(t, (req, res) => {
      calls.push({
        method: req.method,
        path: req.parsedUrl.pathname,
        contentType: req.headers["content-type"],
        body: req.jsonBody,
      });
      sendJson(res, 200, {
        images: [PNG.toString("base64")],
        parameters: { prompt: "a red patch cable" },
        info: '{"prompt":"a red patch cable","all_metadata":"do not leak"}',
      });
    });

    const out = await a1111.generate({
      engine,
      prompt: "a red patch cable on a workbench",
      negative: "blurry, text",
      width: 640,
      height: 384,
      seed: 123456,
      steps: 12,
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].path, "/sdapi/v1/txt2img");
    assert.match(calls[0].contentType, /^application\/json/);
    assert.deepEqual(calls[0].body, {
      prompt: "a red patch cable on a workbench",
      negative_prompt: "blurry, text",
      width: 640,
      height: 384,
      steps: 12,
      seed: 123456,
    });
    assert.deepEqual(out, { image: PNG, mime: "image/png", width: 640, height: 384, seed: 123456 });
    assert.equal(Buffer.isBuffer(out.image), true);
    assert.equal(Object.prototype.hasOwnProperty.call(out, "info"), false);
  });

  test("defaults negative_prompt to an empty string and fills numeric defaults", async (t) => {
    let body = null;
    const { engine } = await startMock(t, (req, res) => {
      body = req.jsonBody;
      sendJson(res, 200, { images: [PNG.toString("base64")], info: "{}" });
    });
    const out = await a1111.generate({ engine, prompt: "quiet bench" });
    assert.deepEqual(body, {
      prompt: "quiet bench",
      negative_prompt: "",
      width: 768,
      height: 512,
      steps: 20,
      seed: -1,
    });
    assert.deepEqual(out, { image: PNG, mime: "image/png", width: 768, height: 512, seed: -1 });
  });

  test("treats null, blank and non-numeric options as missing instead of zero", async (t) => {
    let body = null;
    const { engine } = await startMock(t, (req, res) => {
      body = req.jsonBody;
      sendJson(res, 200, { images: [PNG.toString("base64")] });
    });
    const out = await a1111.generate({
      engine,
      prompt: "quiet bench",
      negative: null,
      width: null,
      height: "   ",
      steps: "",
      seed: undefined,
      timeoutMs: "not-a-number",
    });
    assert.deepEqual(body, {
      prompt: "quiet bench",
      negative_prompt: "",
      width: 768,
      height: 512,
      steps: 20,
      seed: -1,
    });
    assert.deepEqual(out, { image: PNG, mime: "image/png", width: 768, height: 512, seed: -1 });
  });

  test("keeps an existing base path and tolerates whitespace-wrapped base64", async (t) => {
    let path = null;
    const { base } = await startMock(t, (req, res) => {
      path = req.parsedUrl.pathname;
      const wrapped = PNG.toString("base64").replace(/(.{8})/g, "$1\n");
      sendJson(res, 200, { images: [wrapped] });
    });
    const out = await a1111.generate({
      engine: { url: base + "/proxy/forge/" },
      prompt: "p",
      negative: "",
      width: 512,
      height: 512,
      seed: 1,
      steps: 4,
    });
    assert.equal(path, "/proxy/forge/sdapi/v1/txt2img");
    assert.deepEqual(out.image, PNG);
  });

  test("accepts a data URL prefix in images[0]", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      sendJson(res, 200, { images: ["data:image/png;base64," + PNG.toString("base64")] });
    });
    const out = await a1111.generate({ engine, prompt: "p" });
    assert.deepEqual(out.image, PNG);
    assert.equal(out.mime, "image/png");
  });

  test("rejects missing, empty or non-string images", async (t) => {
    const payloads = [{}, { images: [] }, { images: [""] }, { images: ["   "] }, { images: [null] }, { images: [123] }, { images: "abc" }, null];
    for (const payload of payloads) {
      const { engine } = await startMock(t, (req, res) => sendJson(res, 200, payload));
      await assert.rejects(
        a1111.generate({ engine, prompt: "p" }),
        /returned no images/i,
        JSON.stringify(payload)
      );
    }
  });

  test("rejects bad base64 with a clear error", async (t) => {
    const badValues = ["not base64!!!", "abc", "ab=c", "AB==", "aGVsbG8", "%%%%", "aGVsbG8==="];
    for (const value of badValues) {
      const { engine } = await startMock(t, (req, res) => sendJson(res, 200, { images: [value] }));
      await assert.rejects(
        a1111.generate({ engine, prompt: "p" }),
        (err) => err instanceof Error && /base64/i.test(err.message),
        value
      );
    }
  });

  test("surfaces upstream HTTP errors without the response body dump", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      sendJson(res, 500, { error: "CUDA out of memory", traceback: "very long stack" });
    });
    await assert.rejects(
      a1111.generate({ engine, prompt: "p" }),
      (err) => /HTTP 500/.test(err.message) && /CUDA out of memory/.test(err.message) && !/traceback|very long stack/.test(err.message)
    );
  });

  test("times out a slow txt2img request with a small timeoutMs", async (t) => {
    const { engine } = await startMock(t, async (req, res) => {
      // The slow image lands after 2.5 s; the 70 ms budget must reject long before it.
      // The 2 s ceiling leaves room for a busy event loop while still failing if the timeout is ignored.
      await delay(2500);
      sendJson(res, 200, { images: [PNG.toString("base64")] });
    });
    const started = Date.now();
    await assert.rejects(
      a1111.generate({ engine, prompt: "p", timeoutMs: 70 }),
      /AUTOMATIC1111 timed out after 70 ms/
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2000, "timed out promptly, took " + elapsed + " ms");
  });

  test("refuses redirects from txt2img instead of re-posting to the target", async (t) => {
    let targetHits = 0;
    const { engine } = await startMock(t, (req, res) => {
      if (req.parsedUrl.pathname === "/sdapi/v1/txt2img") {
        res.writeHead(307, { Location: "/elsewhere" });
        res.end();
        return;
      }
      targetHits++;
      sendJson(res, 200, { images: [PNG.toString("base64")] });
    });
    await assert.rejects(
      a1111.generate({ engine, prompt: "p", timeoutMs: 2000 }),
      /Could not reach AUTOMATIC1111/
    );
    assert.equal(targetHits, 0, "redirect target was never contacted");
  });

  test("reports connection failures concisely", async () => {
    const url = await closedPortUrl();
    await assert.rejects(a1111.generate({ engine: { url }, prompt: "p" }), /Could not reach AUTOMATIC1111/);
  });
});

// ---------------------------------------------------------------------------
// ComfyUI: listModels

describe("comfyui.listModels", () => {
  test("reads checkpoint names from CheckpointLoaderSimple.input.required.ckpt_name[0]", async (t) => {
    const seen = [];
    const { engine } = await startMock(t, (req, res) => {
      seen.push({ method: req.method, path: req.parsedUrl.pathname });
      sendJson(res, 200, {
        CheckpointLoaderSimple: {
          input: {
            required: {
              ckpt_name: [["alpha.safetensors", "beta_v2.ckpt", "  ", 42, "gamma.sft"], { tooltip: "checkpoint" }],
            },
          },
        },
        OtherNode: { input: { required: { ckpt_name: [["ignored.safetensors"]] } } },
      });
    });

    const out = await comfy.listModels(engine);
    assert.deepEqual(out, {
      models: [
        { id: "alpha.safetensors", name: "alpha.safetensors" },
        { id: "beta_v2.ckpt", name: "beta_v2.ckpt" },
        { id: "gamma.sft", name: "gamma.sft" },
      ],
    });
    assert.deepEqual(seen, [{ method: "GET", path: "/object_info/CheckpointLoaderSimple" }]);
  });

  test("keeps an existing base path", async (t) => {
    let path = null;
    const { base } = await startMock(t, (req, res) => {
      path = req.parsedUrl.pathname;
      sendJson(res, 200, {
        CheckpointLoaderSimple: { input: { required: { ckpt_name: [["comfy.safetensors"]] } } },
      });
    });
    const out = await comfy.listModels({ url: base + "/comfy/" });
    assert.deepEqual(out, { models: [{ id: "comfy.safetensors", name: "comfy.safetensors" }] });
    assert.equal(path, "/comfy/object_info/CheckpointLoaderSimple");
  });

  test("returns an empty list when the node or field is missing", async (t) => {
    const payloads = [{}, { CheckpointLoaderSimple: {} }, { CheckpointLoaderSimple: { input: { required: { ckpt_name: [] } } } }, { CheckpointLoaderSimple: { input: { required: { ckpt_name: [[]] } } } }, null];
    for (const payload of payloads) {
      const { engine } = await startMock(t, (req, res) => sendJson(res, 200, payload));
      assert.deepEqual(await comfy.listModels(engine), { models: [] }, JSON.stringify(payload));
    }
  });

  test("is best-effort on HTTP errors, bad JSON and unreachable engines", async (t) => {
    const failing = await startMock(t, (req, res) => sendJson(res, 500, { error: "boom" }));
    assert.deepEqual(await comfy.listModels(failing.engine), { models: [] });

    const garbage = await startMock(t, (req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("not json");
    });
    assert.deepEqual(await comfy.listModels(garbage.engine), { models: [] });

    const url = await closedPortUrl();
    assert.deepEqual(await comfy.listModels({ url }), { models: [] });
    assert.deepEqual(await comfy.listModels({ url: "" }), { models: [] });
  });
});

// ---------------------------------------------------------------------------
// ComfyUI: token substitution

describe("comfyui.substituteWorkflow", () => {
  test("replaces text tokens inside JSON strings and numeric tokens unquoted", () => {
    const text = comfy.substituteWorkflow(COMFY_TEMPLATE, {
      prompt: "a calm workbench",
      negative: "blurry",
      width: 640,
      height: 384,
      seed: 42,
      steps: 15,
    });
    const graph = JSON.parse(text);
    assert.equal(graph["6"].inputs.text, "a calm workbench");
    assert.equal(graph["7"].inputs.text, "blurry");
    assert.equal(graph["3"].inputs.seed, 42);
    assert.equal(graph["3"].inputs.steps, 15);
    assert.equal(graph["3"].inputs.width, 640);
    assert.equal(graph["3"].inputs.height, 384);
    assert.equal(typeof graph["3"].inputs.seed, "number");
    assert.equal(typeof graph["3"].inputs.width, "number");
  });

  test("escapes quotes, backslashes, control characters and unicode in text tokens", () => {
    const prompt = 'He said "wire it" \\ plug\nline\tbreak\r\u0001 \u2603 \u65e5\u672c';
    const negative = "low \"quality\",\nwatermark\\text";
    const graph = JSON.parse(
      comfy.substituteWorkflow(
        '{"p":"{{PROMPT}}","n":"{{NEGATIVE}}","w":{{WIDTH}},"h":{{HEIGHT}},"s":{{SEED}},"t":{{STEPS}}}',
        { prompt, negative, width: 512, height: 256, seed: 7, steps: 3 }
      )
    );
    assert.equal(graph.p, prompt);
    assert.equal(graph.n, negative);
    assert.equal(graph.w, 512);
    assert.equal(graph.h, 256);
    assert.equal(graph.s, 7);
    assert.equal(graph.t, 3);
  });

  test("is single-pass: token-like text inside prompt values is not substituted again", () => {
    const prompt = "literal {{SEED}} and {{PROMPT}} and {{WIDTH}}";
    const graph = JSON.parse(
      comfy.substituteWorkflow('{"p":"{{PROMPT}}","seed":{{SEED}}}', { prompt, seed: 99 })
    );
    assert.equal(graph.p, prompt);
    assert.equal(graph.seed, 99);
  });

  test("documents the rule: quoted numeric tokens stay strings, unquoted become numbers", () => {
    const graph = JSON.parse(
      comfy.substituteWorkflow('{"quoted":"{{SEED}}","plain":{{SEED}}}', { seed: 42 })
    );
    assert.equal(graph.quoted, "42");
    assert.equal(graph.plain, 42);
  });

  test("defaults missing values and coerces numeric strings", () => {
    const graph = JSON.parse(
      comfy.substituteWorkflow('{"p":"{{PROMPT}}","n":"{{NEGATIVE}}","w":{{WIDTH}},"h":{{HEIGHT}},"s":{{SEED}},"t":{{STEPS}}}', {
        width: "300",
        seed: "12.9",
      })
    );
    assert.deepEqual(graph, { p: "", n: "", w: 300, h: 512, s: 12, t: 20 });
  });

  test("treats null, blank and non-numeric values as missing instead of zero", () => {
    const graph = JSON.parse(
      comfy.substituteWorkflow('{"p":"{{PROMPT}}","n":"{{NEGATIVE}}","w":{{WIDTH}},"h":{{HEIGHT}},"s":{{SEED}},"t":{{STEPS}}}', {
        prompt: null,
        negative: undefined,
        width: null,
        height: "",
        seed: "   ",
        steps: "many",
      })
    );
    assert.deepEqual(graph, { p: "", n: "", w: 768, h: 512, s: -1, t: 20 });
  });

  test("ignores a leading UTF-8 byte-order mark", () => {
    const graph = JSON.parse(
      comfy.substituteWorkflow("\uFEFF" + COMFY_TEMPLATE, { prompt: "bench", negative: "blur", width: 512, height: 512, seed: 5, steps: 8 })
    );
    assert.equal(graph["6"].inputs.text, "bench");
    assert.equal(graph["3"].inputs.seed, 5);
  });
});

// ---------------------------------------------------------------------------
// ComfyUI: generate

function comfyPromptResponse(body) {
  return { prompt_id: "pid-1", number: 1, node_errors: body === null ? {} : {} };
}

describe("comfyui.generate", () => {
  test("posts the parsed graph, polls history until outputs appear, then downloads the view image", async (t) => {
    const seen = { promptBodies: [], historyCalls: 0, viewQueries: [] };
    const { base } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/proxy/comfy/prompt") {
        seen.promptBodies.push(req.jsonBody);
        sendJson(res, 200, comfyPromptResponse(req.jsonBody));
        return;
      }
      if (req.method === "GET" && url.pathname === "/proxy/comfy/history/pid-1") {
        seen.historyCalls++;
        if (seen.historyCalls < 2) {
          sendJson(res, 200, {});
          return;
        }
        sendJson(res, 200, {
          "pid-1": {
            outputs: {
              "9": { images: [{ filename: "bench.png", subfolder: "out/run 1", type: "output" }] },
            },
            status: { status_str: "success", completed: true, messages: [] },
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/proxy/comfy/view") {
        seen.viewQueries.push(Object.fromEntries(url.searchParams.entries()));
        sendBytes(res, 200, PNG, { "Content-Type": "image/png" });
        return;
      }
      sendJson(res, 404, { error: "unexpected route " + req.method + " " + url.pathname });
    });

    const started = Date.now();
    const out = await comfy.generate({
      engine: { url: base + "/proxy/comfy/" },
      prompt: 'a "quoted" prompt\nwith {{SEED}}',
      negative: "blurry, text",
      width: 640,
      height: 384,
      seed: 77,
      steps: 14,
      workflowJson: COMFY_TEMPLATE,
      timeoutMs: 5000,
    });
    const elapsed = Date.now() - started;

    assert.equal(seen.promptBodies.length, 1);
    const posted = seen.promptBodies[0];
    assert.match(posted.client_id, /^jackfield-[a-z0-9]+$/);
    assert.equal(posted.prompt["6"].inputs.text, 'a "quoted" prompt\nwith {{SEED}}');
    assert.equal(posted.prompt["7"].inputs.text, "blurry, text");
    assert.equal(posted.prompt["3"].inputs.width, 640);
    assert.equal(posted.prompt["3"].inputs.height, 384);
    assert.equal(posted.prompt["3"].inputs.seed, 77);
    assert.equal(posted.prompt["3"].inputs.steps, 14);
    assert.equal(posted.prompt["9"].class_type, "SaveImage");

    assert.equal(seen.historyCalls, 2, "first poll is empty, second returns the image");
    assert.equal(elapsed >= 350, true, "waited for the poll interval, took " + elapsed + " ms");
    assert.equal(elapsed < 4000, true, "polling stayed within timeoutMs, took " + elapsed + " ms");
    assert.deepEqual(seen.viewQueries, [{ filename: "bench.png", subfolder: "out/run 1", type: "output" }]);
    assert.deepEqual(out, { image: PNG, mime: "image/png", width: 640, height: 384, seed: 77 });
    assert.equal(Buffer.isBuffer(out.image), true);
  });

  test("fills default values, uses a fresh client_id per call and falls back to any image type", async (t) => {
    const bodies = [];
    const viewQueries = [];
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/prompt") {
        bodies.push(req.jsonBody);
        sendJson(res, 200, { prompt_id: "job-" + bodies.length });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/history/")) {
        const id = url.pathname.slice("/history/".length);
        sendJson(res, 200, {
          [id]: {
            outputs: { "3": { images: [{ filename: "preview-" + id + ".webp", subfolder: "", type: "temp" }] } },
            status: { status_str: "success", completed: true },
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/view") {
        viewQueries.push(Object.fromEntries(url.searchParams.entries()));
        sendBytes(res, 200, WEBP, { "Content-Type": "image/webp; charset=binary" });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });

    const first = await comfy.generate({ engine, prompt: "one", workflowJson: COMFY_TEMPLATE, timeoutMs: 3000 });
    const second = await comfy.generate({ engine, prompt: "two", workflowJson: COMFY_TEMPLATE, timeoutMs: 3000 });

    const graph = bodies[0].prompt;
    assert.equal(graph["3"].inputs.width, 768);
    assert.equal(graph["3"].inputs.height, 512);
    assert.equal(graph["3"].inputs.steps, 20);
    assert.equal(graph["3"].inputs.seed, -1);
    assert.equal(graph["7"].inputs.text, "");
    assert.notEqual(bodies[0].client_id, bodies[1].client_id);
    assert.match(bodies[1].client_id, /^jackfield-[a-z0-9]+$/);

    assert.deepEqual(viewQueries[0], { filename: "preview-job-1.webp", subfolder: "", type: "temp" });
    assert.deepEqual(first, { image: WEBP, mime: "image/webp", width: 768, height: 512, seed: -1 });
    assert.deepEqual(second, { image: WEBP, mime: "image/webp", width: 768, height: 512, seed: -1 });
  });

  test("prefers the first image with type output over an earlier preview", async (t) => {
    const viewQueries = [];
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-output" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/history/p-output") {
        sendJson(res, 200, {
          "p-output": {
            outputs: {
              "3": {
                images: [
                  { filename: "preview-a.png", subfolder: "", type: "temp" },
                  { filename: "preview-b.png", subfolder: "tmp", type: "temp" },
                ],
              },
              "12": {
                images: [
                  { filename: "not-output.png", subfolder: "", type: "temp" },
                  { filename: "final.png", subfolder: "saved", type: "output" },
                ],
              },
            },
            status: { status_str: "success", completed: true },
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/view") {
        viewQueries.push(Object.fromEntries(url.searchParams.entries()));
        sendBytes(res, 200, PNG, { "Content-Type": "image/png" });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });

    const out = await comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 });
    assert.deepEqual(viewQueries, [{ filename: "final.png", subfolder: "saved", type: "output" }]);
    assert.deepEqual(out.image, PNG);
  });

  test("defaults mime to image/png when the view response has no Content-Type", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-mime" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/history/p-mime") {
        sendJson(res, 200, {
          "p-mime": {
            outputs: { "9": { images: [{ filename: "plain.png", subfolder: "", type: "output" }] } },
            status: { status_str: "success", completed: true },
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/view") {
        sendBytes(res, 200, PNG);
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });

    const out = await comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 });
    assert.equal(out.mime, "image/png");
    assert.deepEqual(out.image, PNG);
  });

  test("never passes through image/svg+xml from the view endpoint", async (t) => {
    const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8");
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-svg" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/history/p-svg") {
        sendJson(res, 200, {
          "p-svg": {
            outputs: { "9": { images: [{ filename: "graphic.svg", subfolder: "", type: "output" }] } },
            status: { status_str: "success", completed: true },
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/view") {
        sendBytes(res, 200, SVG, { "Content-Type": "image/svg+xml" });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });

    const out = await comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 });
    assert.equal(out.mime, "image/png");
    assert.equal(comfy.SAFE_IMAGE_MIMES.has(out.mime), true);
  });

  test("derives mime from the downloaded bytes when the declared type is missing or wrong", async (t) => {
    const declared = [];
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-sniff-" + declared.length });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/history/")) {
        const id = url.pathname.slice("/history/".length);
        sendJson(res, 200, {
          [id]: {
            outputs: { "9": { images: [{ filename: id + ".bin", subfolder: "", type: "output" }] } },
            status: { status_str: "success", completed: true },
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/view") {
        const step = declared.length;
        declared.push(url.searchParams.get("filename"));
        if (step === 0) sendBytes(res, 200, PNG, { "Content-Type": "application/octet-stream" });
        else if (step === 1) sendBytes(res, 200, PNG, { "Content-Type": "image/svg+xml" });
        else sendBytes(res, 200, WEBP, { "Content-Type": "text/html" });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });

    const first = await comfy.generate({ engine, prompt: "a", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 });
    const second = await comfy.generate({ engine, prompt: "b", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 });
    const third = await comfy.generate({ engine, prompt: "c", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 });
    assert.equal(first.mime, "image/png");
    assert.equal(second.mime, "image/png");
    assert.equal(third.mime, "image/webp");
  });

  test("rejects invalid workflow JSON after substitution with the documented message", async () => {
    const engine = { url: "http://127.0.0.1:1" };
    const cases = [
      '{"1": {"inputs": {"text": "{{PROMPT}}"}', // truncated
      '{"1": {"inputs": {"text": {{PROMPT}}}}}', // text token not inside a string
      "{not json}",
    ];
    for (const workflowJson of cases) {
      await assert.rejects(
        comfy.generate({ engine, prompt: "p", workflowJson, timeoutMs: 100 }),
        (err) => err instanceof Error && err.message === "workflowJson is not valid after substitution",
        workflowJson
      );
    }
  });

  test("requires a workflow template and a JSON object graph", async () => {
    const engine = { url: "http://127.0.0.1:1" };
    for (const workflowJson of [undefined, null, "", "   ", 42, {}]) {
      await assert.rejects(
        comfy.generate({ engine, prompt: "p", workflowJson }),
        /workflowJson is required/i,
        String(workflowJson)
      );
    }
    for (const workflowJson of ["[]", '"text"', "null", "42"]) {
      await assert.rejects(
        comfy.generate({ engine, prompt: "p", workflowJson }),
        /workflow object/i,
        workflowJson
      );
    }
  });

  test("rejects a workflow with no SaveImage-style output node before contacting the engine", async (t) => {
    let calls = 0;
    const { engine } = await startMock(t, (req, res) => {
      calls++;
      sendJson(res, 200, { prompt_id: "should-not-happen" });
    });
    const noOutput = JSON.stringify({
      "3": { class_type: "KSampler", inputs: { seed: "{{SEED}}", steps: "{{STEPS}}", width: "{{WIDTH}}", height: "{{HEIGHT}}" } },
      "6": { class_type: "CLIPTextEncode", inputs: { text: "{{PROMPT}}" } },
      "7": { class_type: "CLIPTextEncode", inputs: { text: "{{NEGATIVE}}" } },
    });
    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: noOutput, timeoutMs: 2000 }),
      /no SaveImage-style output node/i
    );
    assert.equal(calls, 0, "no HTTP request is made for a workflow without an output node");
  });

  test("accepts SaveImage-style nodes beyond plain SaveImage", async (t) => {
    let posts = 0;
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/prompt") {
        posts++;
        sendJson(res, 200, { prompt_id: "p-" + posts });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/history/")) {
        const id = url.pathname.slice("/history/".length);
        sendJson(res, 200, {
          [id]: { outputs: { "9": { images: [{ filename: "out.png", subfolder: "", type: "output" }] } } },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/view") {
        sendBytes(res, 200, PNG, { "Content-Type": "image/png" });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });
    for (const classType of ["PreviewImage", "Image Save", "VHS_VideoCombine", "SaveAnimatedWEBP"]) {
      const workflowJson = JSON.stringify({
        "3": { class_type: "KSampler", inputs: { seed: "{{SEED}}" } },
        "9": { class_type: classType, inputs: { images: ["3", 0] } },
      });
      const out = await comfy.generate({ engine, prompt: "p", workflowJson, timeoutMs: 2000 });
      assert.deepEqual(out.image, PNG, classType);
    }
    assert.equal(posts, 4);
  });

  test("surfaces an error status from history with the message from messages", async (t) => {
    let historyCalls = 0;
    let viewCalls = 0;
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-err" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/history/p-err") {
        historyCalls++;
        sendJson(res, 200, {
          "p-err": {
            outputs: {},
            status: {
              status_str: "error",
              completed: false,
              messages: [
                ["execution_start", { prompt_id: "p-err" }],
                ["execution_error", { node_id: "3", node_type: "KSampler", exception_type: "RuntimeError", exception_message: "CUDA out of memory" }],
              ],
            },
          },
        });
        return;
      }
      if (url.pathname === "/view") viewCalls++;
      sendJson(res, 404, { error: "unexpected route" });
    });

    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 3000 }),
      (err) => /ComfyUI workflow failed/.test(err.message) && /CUDA out of memory/.test(err.message) && !/execution_start|traceback/i.test(err.message)
    );
    assert.equal(historyCalls, 1);
    assert.equal(viewCalls, 0);
  });

  test("surfaces an error status from history even without messages", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-silent" });
        return;
      }
      if (url.pathname === "/history/p-silent") {
        sendJson(res, 200, { "p-silent": { outputs: {}, status: { status_str: "error", completed: false, messages: [] } } });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });
    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 3000 }),
      /^Error: ComfyUI workflow failed$/
    );
  });

  test("surfaces an interrupted run from history as a readable failure", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-stop" });
        return;
      }
      if (url.pathname === "/history/p-stop") {
        sendJson(res, 200, {
          "p-stop": {
            outputs: {},
            status: {
              status_str: "error",
              completed: false,
              messages: [["execution_interrupted", { prompt_id: "p-stop", node_id: "3", node_type: "KSampler", executed: [] }]],
            },
          },
        });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });
    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 3000 }),
      (err) => /ComfyUI workflow failed/.test(err.message) && /interrupted during KSampler/.test(err.message)
    );
  });

  test("surfaces an error object returned with HTTP 200 from /prompt", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      sendJson(res, 200, {
        error: { type: "prompt_outputs_failed_validation", message: "Prompt outputs failed validation", details: "", extra_info: {} },
        node_errors: {},
      });
    });
    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 }),
      (err) => /rejected the workflow: Prompt outputs failed validation/.test(err.message) && err.message.length < 200
    );
  });

  test("fills defaults for null and blank numeric options and accepts a BOM-prefixed template", async (t) => {
    let posted = null;
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (req.method === "POST" && url.pathname === "/prompt") {
        posted = req.jsonBody;
        sendJson(res, 200, { prompt_id: "p-bom" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/history/p-bom") {
        sendJson(res, 200, {
          "p-bom": {
            outputs: { "9": { images: [{ filename: "bom.png", subfolder: "", type: "output" }] } },
            status: { status_str: "success", completed: true },
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/view") {
        sendBytes(res, 200, PNG, { "Content-Type": "image/png" });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });

    const out = await comfy.generate({
      engine,
      prompt: "bench",
      negative: null,
      width: null,
      height: "  ",
      seed: undefined,
      steps: "",
      timeoutMs: "soon",
      workflowJson: "\uFEFF" + COMFY_TEMPLATE,
    });
    const graph = posted.prompt;
    assert.equal(graph["3"].inputs.seed, -1);
    assert.equal(graph["3"].inputs.width, 768);
    assert.equal(graph["3"].inputs.height, 512);
    assert.equal(graph["3"].inputs.steps, 20);
    assert.equal(graph["7"].inputs.text, "");
    assert.deepEqual(out, { image: PNG, mime: "image/png", width: 768, height: 512, seed: -1 });
  });

  test("fails clearly when the workflow finishes without producing an image", async (t) => {
    let historyCalls = 0;
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-noimg" });
        return;
      }
      if (url.pathname === "/history/p-noimg") {
        historyCalls++;
        sendJson(res, 200, {
          "p-noimg": { outputs: { "5": { text: ["just text"] } }, status: { status_str: "success", completed: true, messages: [] } },
        });
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });

    const started = Date.now();
    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 4000 }),
      /without producing an image/i
    );
    assert.equal(historyCalls, 1);
    assert.ok(Date.now() - started < 1000, "does not wait for the full timeout");
  });

  test("surfaces HTTP errors from prompt, history and view", async (t) => {
    // /prompt rejects with a JSON error.
    const promptFail = await startMock(t, (req, res) => sendJson(res, 500, { error: "Prompt outputs failed validation" }));
    await assert.rejects(
      comfy.generate({ engine: promptFail.engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 }),
      (err) => /HTTP 500/.test(err.message) && /Prompt outputs failed validation/.test(err.message)
    );

    // /prompt answers without a prompt_id.
    const noId = await startMock(t, (req, res) => sendJson(res, 200, { node_errors: {} }));
    await assert.rejects(
      comfy.generate({ engine: noId.engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 }),
      /did not return a prompt_id/i
    );
    const nodeErrors = await startMock(t, (req, res) =>
      sendJson(res, 200, { node_errors: { "3": { errors: [{ message: "Required input is missing: ckpt_name", details: "ckpt_name" }] } } })
    );
    await assert.rejects(
      comfy.generate({ engine: nodeErrors.engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 }),
      /rejected the workflow: Required input is missing: ckpt_name/i
    );

    // /history rejects with an HTTP error.
    const historyFail = await startMock(t, (req, res) => {
      if (req.parsedUrl.pathname === "/prompt") sendJson(res, 200, { prompt_id: "p-h" });
      else sendJson(res, 503, { error: "Queue unavailable" });
    });
    await assert.rejects(
      comfy.generate({ engine: historyFail.engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 }),
      (err) => /HTTP 503/.test(err.message) && /Queue unavailable/.test(err.message)
    );

    // /view rejects with an HTTP error.
    const viewFail = await startMock(t, (req, res) => {
      const path = req.parsedUrl.pathname;
      if (path === "/prompt") sendJson(res, 200, { prompt_id: "p-v" });
      else if (path === "/history/p-v") {
        sendJson(res, 200, {
          "p-v": { outputs: { "9": { images: [{ filename: "gone.png", subfolder: "", type: "output" }] } } },
        });
      } else sendJson(res, 404, { error: "image not found" });
    });
    await assert.rejects(
      comfy.generate({ engine: viewFail.engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 }),
      (err) => /HTTP 404/.test(err.message) && /image not found/.test(err.message)
    );
  });

  test("times out while polling history with a small timeoutMs", async (t) => {
    let historyCalls = 0;
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-slow" });
        return;
      }
      if (url.pathname === "/history/p-slow") {
        historyCalls++;
        sendJson(res, 200, {});
        return;
      }
      sendJson(res, 404, { error: "unexpected route" });
    });

    const started = Date.now();
    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 140 }),
      /ComfyUI timed out after 140 ms/
    );
    const elapsed = Date.now() - started;
    assert.ok(historyCalls >= 1, "polled history at least once");
    assert.ok(elapsed >= 100, "waited close to timeoutMs, took " + elapsed + " ms");
    assert.ok(elapsed < 1500, "honoured the small timeout, took " + elapsed + " ms");
  });

  test("times out when /prompt itself never answers", async (t) => {
    const { engine } = await startMock(t, (req, res) => {
      if (req.parsedUrl.pathname === "/prompt") return; // leave the response open
      sendJson(res, 404, { error: "unexpected route" });
    });
    const started = Date.now();
    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 60 }),
      /ComfyUI timed out after 60 ms/
    );
    assert.ok(Date.now() - started < 1000, "timed out promptly");
  });

  test("refuses redirects from /prompt and /view instead of following them", async (t) => {
    let targetHits = 0;
    const { engine } = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (url.pathname === "/prompt") {
        res.writeHead(307, { Location: "/elsewhere" });
        res.end();
        return;
      }
      targetHits++;
      sendJson(res, 200, { prompt_id: "p-redirect" });
    });
    await assert.rejects(
      comfy.generate({ engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 }),
      /Could not reach ComfyUI/
    );
    assert.equal(targetHits, 0, "/prompt redirect target was never contacted");

    let viewTargetHits = 0;
    const viewMock = await startMock(t, (req, res) => {
      const url = req.parsedUrl;
      if (url.pathname === "/prompt") {
        sendJson(res, 200, { prompt_id: "p-redirect-view" });
        return;
      }
      if (url.pathname === "/history/p-redirect-view") {
        sendJson(res, 200, {
          "p-redirect-view": {
            outputs: { "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } },
            status: { completed: true, status_str: "success" },
          },
        });
        return;
      }
      if (url.pathname === "/view") {
        res.writeHead(302, { Location: "/elsewhere" });
        res.end();
        return;
      }
      viewTargetHits++;
      sendBytes(res, 200, PNG, { "Content-Type": "image/png" });
    });
    await assert.rejects(
      comfy.generate({ engine: viewMock.engine, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 2000 }),
      /Could not reach ComfyUI/
    );
    assert.equal(viewTargetHits, 0, "/view redirect target was never contacted");
  });

  test("reports unreachable engines concisely", async () => {
    const url = await closedPortUrl();
    await assert.rejects(
      comfy.generate({ engine: { url }, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 1000 }),
      /Could not reach ComfyUI/
    );
    await assert.rejects(
      comfy.generate({ engine: { url: "" }, prompt: "p", workflowJson: COMFY_TEMPLATE, timeoutMs: 1000 }),
      /URL is missing/
    );
  });
});

// ---------------------------------------------------------------------------
// exported helpers

describe("image adapter helpers", () => {
  test("a1111.decodeBase64Image rejects junk and decodes canonical base64", () => {
    const good = PNG.toString("base64");
    assert.deepEqual(a1111.decodeBase64Image(good), PNG);
    assert.deepEqual(a1111.decodeBase64Image("data:image/png;base64," + good), PNG);
    assert.deepEqual(a1111.decodeBase64Image(good.slice(0, 8) + " \n" + good.slice(8)), PNG);
    for (const bad of ["", "abc", "!!!!", "AB==", null, undefined, 42, {}]) {
      assert.throws(() => a1111.decodeBase64Image(bad), /not valid base64/);
    }
  });

  test("comfyui.pickImage returns null for outputs without usable images", () => {
    assert.equal(comfy.pickImage(null), null);
    assert.equal(comfy.pickImage({}), null);
    assert.equal(comfy.pickImage({ "9": { images: [] } }), null);
    assert.equal(comfy.pickImage({ "9": { images: [{ filename: "" }, { type: "output" }] } }), null);
    const picked = comfy.pickImage({ "1": { images: [{ filename: "t.png", type: "temp" }] }, "2": { images: [{ filename: "o.png", type: "output" }] } });
    assert.equal(picked.filename, "o.png");
  });

  test("comfyui.hasOutputNode recognises output-style class_type values only", () => {
    for (const bad of [null, undefined, [], "text", 42, {}, { "1": null }, { "1": [] }, { "1": { class_type: 42 } }, { "1": { class_type: "KSampler" } }]) {
      assert.equal(comfy.hasOutputNode(bad), false, JSON.stringify(bad));
    }
    for (const classType of ["SaveImage", "PreviewImage", "SaveAnimatedWEBP", "Image Save", "VHS_VideoCombine", "ShowOutput", "save_image"]) {
      assert.equal(comfy.hasOutputNode({ "1": { class_type: "KSampler" }, "2": { class_type: classType } }), true, classType);
    }
  });

  test("comfyui.sniffImageMime recognises raster signatures and rejects everything else", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");
    const gif87 = Buffer.from("GIF87a\x01\x00\x01\x00", "binary");
    const riffNotWebp = Buffer.from("RIFF\x10\x00\x00\x00AVI LIST", "binary");
    assert.equal(comfy.sniffImageMime(PNG), "image/png");
    assert.equal(comfy.sniffImageMime(WEBP), "image/webp");
    assert.equal(comfy.sniffImageMime(jpeg), "image/jpeg");
    assert.equal(comfy.sniffImageMime(gif), "image/gif");
    assert.equal(comfy.sniffImageMime(gif87), "image/gif");
    for (const bad of [Buffer.alloc(0), Buffer.from("<svg></svg>"), Buffer.from("<html>"), riffNotWebp, Buffer.from([0x89, 0x50]), null, undefined, "89 50 4E 47"]) {
      assert.equal(comfy.sniffImageMime(bad), "", String(bad));
    }
  });

  test("comfyui.resolveImageMime prefers sniffed bytes and only trusts allowlisted declared types", () => {
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
    const unknown = Buffer.from("opaque-bytes");
    assert.equal(comfy.resolveImageMime("image/svg+xml", svg), "image/png");
    assert.equal(comfy.resolveImageMime("text/html", unknown), "image/png");
    assert.equal(comfy.resolveImageMime("image/svg+xml", PNG), "image/png");
    assert.equal(comfy.resolveImageMime("image/jpeg", PNG), "image/png");
    assert.equal(comfy.resolveImageMime("image/webp; charset=binary", WEBP), "image/webp");
    assert.equal(comfy.resolveImageMime("", unknown), "image/png");
    assert.equal(comfy.resolveImageMime("image/gif", unknown), "image/gif");
    assert.equal(comfy.resolveImageMime("image/avif", unknown), "image/png");
    assert.deepEqual([...comfy.SAFE_IMAGE_MIMES].sort(), ["image/gif", "image/jpeg", "image/png", "image/webp"]);
  });
});
