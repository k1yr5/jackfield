"use strict";

// Reasoning-only LLM replies whose trace is very large: the step must fail with the fixed,
// actionable message and no part of the trace may reach the run JSON, the run list or SSE.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createJackfield } = require("../src/server.js");

const MARK = "SECRET_REASONING_TRACE_";
const HUGE = 1.5 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (c) => { data += c; });
    req.on("end", () => resolve(data));
  });
}

function startFakeEngine() {
  const trace = MARK + "x".repeat(HUGE);
  const server = http.createServer(async (req, res) => {
    const url = (req.url || "").split("?")[0];
    if (req.method === "GET" && url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "fake-openai" }] }));
      return;
    }
    if (req.method === "GET" && url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "fake-ollama" }] }));
      return;
    }
    if (req.method === "POST" && url === "/v1/chat/completions") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (body.model === "fake-ollama") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ model: body.model, done_reason: "length", message: { role: "assistant", content: "", thinking: trace } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: body.model, choices: [{ finish_reason: "length", message: { role: "assistant", content: "", reasoning_content: trace } }] }));
      return;
    }
    if (req.method === "POST" && url === "/api/chat") {
      const body = JSON.parse((await readBody(req)) || "{}");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: body.model, done_reason: "length", message: { role: "assistant", content: "", thinking: trace } }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function postJson(base, p, body) {
  const res = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("reasoning-only replies with a huge trace fail with the fixed message and leak nothing", { timeout: 60000 }, async () => {
  const fake = await startFakeEngine();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jf-reasoning-trace-"));
  const app = createJackfield({ demo: false, port: 0, host: "127.0.0.1", dataDir: dir, token: null });
  let sseAbort = null;
  try {
    const started = await app.start();
    const base = `http://127.0.0.1:${started.port}`;

    // Register one OpenAI-compatible engine and one Ollama engine; both point at the fake server.
    const engA = await postJson(base, "/api/engines", { kind: "openai", name: "Trace OpenAI", url: fake.url, config: { defaultModel: "fake-openai", timeoutMs: 30000 } });
    assert.equal(engA.status, 201, JSON.stringify(engA.json));
    const engB = await postJson(base, "/api/engines", { kind: "ollama", name: "Trace Ollama", url: fake.url, config: { defaultModel: "fake-ollama", timeoutMs: 30000 } });
    assert.equal(engB.status, 201, JSON.stringify(engB.json));
    assert.equal(engA.json.status.online, true, `fake openai engine should be online: ${JSON.stringify(engA.json.status)}`);
    assert.equal(engB.json.status.online, true, `fake ollama engine should be online: ${JSON.stringify(engB.json.status)}`);

    // One SSE stream collects every byte the server broadcasts while both runs execute.
    const sseAbortCtrl = new AbortController();
    sseAbort = sseAbortCtrl;
    const sseRes = await fetch(base + "/api/stream", { signal: sseAbortCtrl.signal });
    assert.equal(sseRes.status, 200);
    const decoder = new TextDecoder();
    let sseText = "";
    const pump = (async () => {
      try {
        for await (const chunk of sseRes.body) sseText += decoder.decode(chunk, { stream: true });
      } catch { /* aborted at cleanup */ }
    })();

    const cases = [
      { kind: "openai", expected: 'OpenAI-compatible engine spent its whole token budget on reasoning and returned no answer (finish_reason "length"). Raise maxTokens for this step.' },
      { kind: "ollama", expected: 'Ollama spent its whole token budget on thinking and returned no answer (done_reason "length"). Raise maxTokens for this step or set think: false.' },
    ];
    for (const c of cases) {
      const pipe = await postJson(base, "/api/pipelines", {
        name: `Trace ${c.kind}`,
        inputs: [{ key: "note", label: "Note", type: "text", required: true }],
        steps: [
          { id: "ask", type: "llm", engine: c.kind, prompt: "Answer: {{inputs.note}}" },
          { id: "out", type: "output", value: "{{prev.text}}" },
        ],
      });
      assert.equal(pipe.status, 201, JSON.stringify(pipe.json));
      const runStart = await postJson(base, "/api/runs", { pipelineId: pipe.json.pipeline.id, inputs: { note: "hello" } });
      assert.equal(runStart.status, 202, JSON.stringify(runStart.json));
      const id = runStart.json.run.id;
      let run = runStart.json.run;
      for (let i = 0; i < 200 && ["queued", "running"].includes(run.status); i++) {
        await sleep(50);
        run = (await (await fetch(`${base}/api/runs/${id}`)).json()).run;
      }
      assert.equal(run.status, "failed", `run should fail, got ${run.status}`);
      assert.equal(run.error, c.expected);
      assert.equal(run.steps[0].status, "failed");
      assert.equal(run.steps[0].error, c.expected);
      assert.equal(run.steps[1].status, "skipped");
      assert.ok(run.error.length <= 400);
      assert.ok(!JSON.stringify(run).includes(MARK), "run JSON must not carry any part of the reasoning trace");

      const list = await (await fetch(`${base}/api/runs?pipelineId=${pipe.json.pipeline.id}`)).json();
      assert.ok(!JSON.stringify(list).includes(MARK), "run list must not carry any part of the reasoning trace");
    }

    // Give the SSE pump a moment to flush the final run events, then check everything broadcast.
    for (let i = 0; i < 40 && sseText.split("event: run").length < 3; i++) await sleep(50);
    sseAbortCtrl.abort();
    await pump;
    assert.ok(sseText.includes("event: hello"), "SSE hello should have arrived");
    assert.ok(sseText.includes('"status":"failed"'), "SSE should carry the failed runs");
    assert.ok(!sseText.includes(MARK), "SSE stream must not carry any part of the reasoning trace");
    assert.ok(sseText.length < 200000, `SSE payload should stay small, saw ${sseText.length} bytes`);

    const stateText = await (await fetch(`${base}/api/state`)).text();
    assert.ok(!stateText.includes(MARK), "state must not carry any part of the reasoning trace");
  } finally {
    if (sseAbort) sseAbort.abort();
    try { await app.stop(); } catch { /* ignore */ }
    try { fake.server.close(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
