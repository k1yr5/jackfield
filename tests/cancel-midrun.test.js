"use strict";

// Cancelling a run mid-step against a slow engine: the cancel route answers 200 while the
// step is still in flight, the run settles as cancelled once the engine replies, every
// remaining step is marked cancelled, the late audio reply is discarded (no artifact, no
// output), and the SSE stream broadcasts the same cancelled run the API returns.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createJackfield } = require("../src/server.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wavBytes() {
  const n = 160;
  const b = Buffer.alloc(44 + n);
  b.write("RIFF", 0, "ascii");
  b.writeUInt32LE(36 + n, 4);
  b.write("WAVEfmt ", 8, "ascii");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "ascii");
  b.writeUInt32LE(n, 40);
  return b;
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (c) => { data += c; });
    req.on("end", () => resolve(data));
  });
}

// Fake TTS engine: model list answers at once; the first speech request is held until the
// test releases it, so the run is provably mid-step when the cancel arrives.
function startSlowTts() {
  let releaseFirst = null;
  let markStarted = null;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const state = { speakCount: 0, modelRequests: 0 };
  const server = http.createServer(async (req, res) => {
    const url = (req.url || "").split("?")[0];
    if (req.method === "GET" && url === "/v1/models") {
      state.modelRequests += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "slow-tts" }] }));
      return;
    }
    if (req.method === "POST" && url === "/v1/audio/speech") {
      await readBody(req);
      state.speakCount += 1;
      if (state.speakCount === 1) {
        const wav = wavBytes();
        releaseFirst = () => {
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(200, { "content-type": "audio/wav", "content-length": wav.length });
          res.end(wav);
        };
        markStarted();
        // If the test never releases, answer eventually so the server can still close.
        setTimeout(() => releaseFirst && releaseFirst(), 15000).unref();
      } else {
        const wav = wavBytes();
        res.writeHead(200, { "content-type": "audio/wav", "content-length": wav.length });
        res.end(wav);
      }
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      server,
      state,
      started,
      release: () => releaseFirst && releaseFirst(),
      url: `http://127.0.0.1:${server.address().port}`,
    }));
  });
}

async function postJson(base, p, body) {
  const res = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test("cancelling a run mid-step settles as cancelled, skips later steps and saves no artifact", { timeout: 30000 }, async () => {
  const fake = await startSlowTts();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jf-cancel-midrun-"));
  const app = createJackfield({ demo: false, port: 0, host: "127.0.0.1", dataDir: dir, token: null });
  const sseAbort = new AbortController();
  try {
    const info = await app.start();
    const base = `http://127.0.0.1:${info.port}`;

    const eng = await postJson(base, "/api/engines", {
      kind: "tts",
      name: "Slow TTS",
      url: fake.url,
      config: { defaultModel: "slow-tts", timeoutMs: 20000 },
    });
    assert.equal(eng.status, 201, JSON.stringify(eng.json));
    assert.equal(eng.json.status.online, true, `fake tts engine should be online: ${JSON.stringify(eng.json.status)}`);

    const pipe = await postJson(base, "/api/pipelines", {
      name: "Cancel mid-step",
      inputs: [{ key: "say", label: "Say", type: "text", required: true }],
      steps: [
        { id: "first", type: "tts", engine: "tts", text: "{{inputs.say}}" },
        { id: "second", type: "tts", engine: "tts", text: "{{steps.first.text}}" },
        { id: "out", type: "output", value: "{{steps.second.text}}" },
      ],
    });
    assert.equal(pipe.status, 201, JSON.stringify(pipe.json));

    // Collect SSE events while the run is started, cancelled and settled.
    const sseRes = await fetch(base + "/api/stream", { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    const decoder = new TextDecoder();
    let sseText = "";
    const pump = (async () => {
      try {
        for await (const chunk of sseRes.body) sseText += decoder.decode(chunk, { stream: true });
      } catch { /* aborted at cleanup */ }
    })();
    pump.catch(() => {});

    const runStart = await postJson(base, "/api/runs", { pipelineId: pipe.json.pipeline.id, inputs: { say: "hello there" } });
    assert.equal(runStart.status, 202, JSON.stringify(runStart.json));
    const id = runStart.json.run.id;

    // Wait until the first speech request has actually reached the engine.
    await Promise.race([
      fake.started,
      sleep(5000).then(() => { throw new Error("the TTS engine never received the first request"); }),
    ]);

    const cancel = await postJson(base, `/api/runs/${id}/cancel`, {});
    assert.equal(cancel.status, 200, JSON.stringify(cancel.json));
    assert.equal(cancel.json.run.id, id);
    assert.ok(["running", "cancelled"].includes(cancel.json.run.status), `unexpected status after cancel: ${cancel.json.run.status}`);

    // Let the engine answer late: the runner must discard that reply and settle as cancelled.
    fake.release();

    let run = null;
    for (let i = 0; i < 100; i++) {
      run = (await (await fetch(`${base}/api/runs/${id}`)).json()).run;
      if (run.status !== "queued" && run.status !== "running") break;
      await sleep(50);
    }
    assert.equal(run.status, "cancelled", `expected cancelled, got ${run.status}: ${JSON.stringify(run).slice(0, 400)}`);
    assert.equal(run.error, null);
    assert.equal(typeof run.endedAt, "string");
    assert.equal(run.output, null, "a cancelled run keeps no output");
    assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled", "cancelled"]);
    for (const s of run.steps) {
      assert.equal(s.output, null, `step ${s.id} must not keep output`);
      assert.equal(s.error, null, `step ${s.id} must not carry an error`);
    }

    // The late engine reply was discarded: the second TTS step never ran and no artifact was saved.
    assert.equal(fake.state.speakCount, 1, "the step after the cancelled one must not reach the engine");
    const artDir = path.join(dir, "artifacts");
    const saved = fs.existsSync(artDir) ? fs.readdirSync(artDir).filter((f) => !f.startsWith(".")) : [];
    assert.deepEqual(saved, [], "cancelled steps must not leave artifacts behind");
    assert.equal(JSON.stringify(run).includes("art_"), false, "run detail must not reference an artifact");

    // The final SSE run event matches the cancelled run returned by the API.
    let finalEvent = null;
    for (let i = 0; i < 40 && !finalEvent; i++) {
      for (const block of sseText.split(/\r?\n\r?\n/)) {
        if (!/^event:\s*run\s*$/m.test(block)) continue;
        const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
        let parsed = null;
        try { parsed = JSON.parse(data); } catch { continue; }
        const r = parsed && parsed.run ? parsed.run : parsed;
        if (r && r.id === id && r.status === "cancelled") finalEvent = r;
      }
      if (!finalEvent) await sleep(25);
    }
    assert.ok(finalEvent, "SSE stream should deliver the cancelled run");
    assert.deepEqual(finalEvent, run, "SSE cancelled event should equal GET /api/runs/:id");
  } finally {
    sseAbort.abort();
    fake.release();
    try { await app.stop(); } catch { /* already stopped */ }
    await new Promise((done) => {
      if (typeof fake.server.closeAllConnections === "function") fake.server.closeAllConnections();
      fake.server.close(() => done());
    });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});
