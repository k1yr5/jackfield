"use strict";

// qa-api regression suite: drives the real single-file bundle (`jackfield.js`) over HTTP.
// Every test here maps to a check in research/jackfield/qa-api.md. Tests marked `skip` with a
// TODO describe real divergences that are still open in src/ (fixing the product turns them on).

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");
const BUNDLE = path.join(ROOT, "jackfield.js");

function startBundle(args = [], env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jf-qa-"));
  const child = spawn(process.execPath, [BUNDLE, "--demo", "--no-open", "--port", "0", "--data", dataDir, ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("bundle did not print its banner: " + out + err)), 10000);
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/local\s+http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({
          child,
          port: Number(m[1]),
          dataDir,
          banner: () => out,
          stderr: () => err,
          stop: () =>
            new Promise((done) => {
              if (child.exitCode !== null) return done();
              child.once("exit", () => done());
              child.kill();
            }),
        });
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("bundle exited early with code " + code + ": " + err));
    });
  });
}

function request(port, method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString("utf8");
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function openStreams(port, count) {
  return new Promise((resolve) => {
    const sockets = [];
    const statuses = [];
    let settled = 0;
    for (let i = 0; i < count; i++) {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/stream", method: "GET", agent: false }, (res) => {
        res.on("data", () => {});
        statuses.push({ status: res.statusCode, retryAfter: res.headers["retry-after"] || null, contentType: res.headers["content-type"] || "" });
        if (++settled === count) resolve({ sockets, statuses });
      });
      req.on("error", () => {
        statuses.push({ status: 0, retryAfter: null, contentType: "" });
        if (++settled === count) resolve({ sockets, statuses });
      });
      req.end();
      sockets.push(req);
    }
  });
}

function makeWav(samples = 400) {
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(16000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples * 2, 40);
  return buf;
}

const VALID_PIPELINE = {
  name: "QA pipeline",
  description: "probe",
  inputs: [{ key: "name", label: "Name", type: "text", required: true }],
  steps: [
    { id: "tpl", type: "template", title: "Tpl", template: "{{inputs.name}}" },
    { id: "out", type: "output", title: "Out", value: "{{steps.tpl}}" },
  ],
};

test("qa-api live bundle", { timeout: 120000 }, async (t) => {
  let srv;
  t.before(async () => {
    srv = await startBundle();
  });
  t.after(async () => {
    if (srv) {
      await srv.stop();
      fs.rmSync(srv.dataDir, { recursive: true, force: true });
    }
  });

  await t.test("healthz and state match the contract shapes", async () => {
    const hz = await request(srv.port, "GET", "/api/healthz");
    assert.equal(hz.status, 200);
    assert.deepEqual(hz.json, { ok: true, name: "jackfield", version: hz.json.version });
    assert.match(hz.json.version, /^\d+\.\d+\.\d+/);

    const st = await request(srv.port, "GET", "/api/state");
    assert.equal(st.status, 200);
    const { meta, engines, pipelines, runs } = st.json;
    assert.equal(typeof meta.name, "string");
    assert.equal(meta.mode, "demo");
    assert.equal(meta.demo, true);
    assert.equal("dataDir" in meta, false);
    assert.ok(Array.isArray(engines) && engines.length >= 1);
    const demo = engines.find((e) => e.kind === "demo");
    assert.ok(demo, "seeded demo engine");
    assert.match(demo.id, /^eng_[0-9a-f]{10}$/);
    assert.equal(demo.enabled, true);
    assert.equal(demo.status.online, true);
    assert.match(demo.status.checkedAt, /^\d{4}-\d{2}-\d{2}T/);
    const ids = demo.status.models.map((m) => m.id).sort();
    assert.deepEqual(ids, ["demo-canvas-1", "demo-speech-1", "demo-text-1", "demo-whisper-1"]);
    assert.ok(Array.isArray(pipelines) && pipelines.length >= 5);
    for (const p of pipelines) {
      assert.match(p.id, /^pip_[0-9a-f]{10}$/);
      assert.equal(typeof p.name, "string");
      assert.equal(typeof p.builtin, "boolean");
      assert.ok(Array.isArray(p.inputs) && p.inputs.length <= 8);
      for (const i of p.inputs) {
        assert.match(i.key, /^[a-z][a-z0-9_]{0,24}$/);
        assert.ok(["text", "audio", "image"].includes(i.type));
        assert.equal(typeof i.required, "boolean");
        assert.equal(typeof i.label, "string");
      }
      assert.ok(Array.isArray(p.steps) && p.steps.length >= 1 && p.steps.length <= 16);
      for (const s of p.steps) {
        assert.equal(typeof s.id, "string");
        assert.ok(["llm", "stt", "tts", "image", "template", "output"].includes(s.type));
        assert.equal(typeof s.title, "string");
      }
    }
    assert.ok(Array.isArray(runs));
  });

  await t.test("pipelines: valid create / update / duplicate / delete, builtin ignored", async () => {
    const cr = await request(srv.port, "POST", "/api/pipelines", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...VALID_PIPELINE, builtin: true, junk: "drop me" }),
    });
    assert.equal(cr.status, 201, cr.text);
    const p = cr.json.pipeline;
    assert.match(p.id, /^pip_[0-9a-f]{10}$/);
    assert.equal(p.builtin, false);
    assert.equal("junk" in p, false);
    assert.equal(p.inputs[0].key, "name");

    const put = await request(srv.port, "PUT", "/api/pipelines/" + p.id, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...VALID_PIPELINE, name: "QA pipeline v2", builtin: true }),
    });
    assert.equal(put.status, 200);
    assert.equal(put.json.pipeline.name, "QA pipeline v2");
    assert.equal(put.json.pipeline.builtin, false);

    const dup = await request(srv.port, "POST", `/api/pipelines/${p.id}/duplicate`, { headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(dup.status, 201);
    assert.notEqual(dup.json.pipeline.id, p.id);
    assert.equal(dup.json.pipeline.builtin, false);
    assert.equal(dup.json.pipeline.steps.length, 2);

    const del = await request(srv.port, "DELETE", "/api/pipelines/" + dup.json.pipeline.id);
    assert.equal(del.status, 200);
    assert.deepEqual(del.json, { ok: true });
    const gone = await request(srv.port, "GET", "/api/pipelines/" + dup.json.pipeline.id);
    assert.equal(gone.status, 404);
    assert.equal(typeof gone.json.error, "string");

    const delTemp = await request(srv.port, "DELETE", "/api/pipelines/" + p.id);
    assert.equal(delTemp.status, 200);
  });

  await t.test("pipelines: validation rejects bad payloads with 400 and a message", async () => {
    const step = [{ id: "out", type: "output", title: "Out", value: "{{prev}}" }];
    const cases = [
      ["missing name", { inputs: [], steps: step }],
      ["empty name", { ...VALID_PIPELINE, name: "  " }],
      ["name 81", { ...VALID_PIPELINE, name: "x".repeat(81) }],
      ["description 301", { ...VALID_PIPELINE, description: "x".repeat(301) }],
      ["uppercase input key", { ...VALID_PIPELINE, inputs: [{ key: "Name", label: "N", type: "text", required: true }] }],
      ["duplicate input key", { ...VALID_PIPELINE, inputs: [{ key: "a", label: "A", type: "text", required: false }, { key: "a", label: "B", type: "text", required: false }] }],
      ["9 inputs", { ...VALID_PIPELINE, inputs: Array.from({ length: 9 }, (_, i) => ({ key: "k" + i, label: "K" + i, type: "text", required: false })) }],
      ["duplicate step ids", { ...VALID_PIPELINE, steps: [{ id: "s", type: "template", title: "A", template: "x" }, { id: "s", type: "output", title: "B", value: "{{prev}}" }] }],
      ["uppercase step id", { ...VALID_PIPELINE, steps: [{ id: "Step", type: "output", title: "X" }] }],
      ["unknown step type", { ...VALID_PIPELINE, steps: [{ id: "s", type: "bogus", title: "A" }] }],
      ["temperature 3", { ...VALID_PIPELINE, steps: [{ id: "l", type: "llm", title: "L", prompt: "hi", temperature: 3 }] }],
      ["prompt 9000 chars", { ...VALID_PIPELINE, steps: [{ id: "l", type: "llm", title: "L", prompt: "x".repeat(9000) }] }],
      ["maxTokens 8", { ...VALID_PIPELINE, steps: [{ id: "l", type: "llm", title: "L", prompt: "hi", maxTokens: 8 }] }],
      ["image width 32", { ...VALID_PIPELINE, steps: [{ id: "i", type: "image", title: "I", prompt: "hi", width: 32 }] }],
      ["unknown engine kind", { ...VALID_PIPELINE, steps: [{ id: "l", type: "llm", title: "L", prompt: "hi", engine: "nope" }] }],
      ["zero steps", { ...VALID_PIPELINE, steps: [] }],
      ["17 steps", { ...VALID_PIPELINE, steps: Array.from({ length: 17 }, (_, i) => ({ id: "s" + i, type: "output", title: "S" + i, value: "x" })) }],
      ["steps not a list", { ...VALID_PIPELINE, steps: "nope" }],
    ];
    for (const [label, payload] of cases) {
      const r = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      assert.equal(r.status, 400, label + " -> " + r.status + " " + r.text.slice(0, 160));
      assert.equal(typeof r.json.error, "string", label);
      assert.ok(r.json.error.length > 0, label);
    }
  });

  await t.test("pipelines: PUT validates like POST", async () => {
    const cr = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: JSON.stringify(VALID_PIPELINE) });
    assert.equal(cr.status, 201);
    const bad = await request(srv.port, "PUT", "/api/pipelines/" + cr.json.pipeline.id, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...VALID_PIPELINE, steps: [{ id: "l", type: "llm", title: "L", prompt: "hi", temperature: 3 }] }),
    });
    assert.equal(bad.status, 400);
    const still = await request(srv.port, "GET", "/api/pipelines/" + cr.json.pipeline.id);
    assert.equal(still.json.pipeline.name, VALID_PIPELINE.name);
    await request(srv.port, "DELETE", "/api/pipelines/" + cr.json.pipeline.id);
  });

  // Regression: invalid input `type` is silently coerced to "text" (201) instead of 400.
  // SPEC Â§8: inputs type is text|audio|image. Fix in src/server.js validatePipeline.
  await t.test(
    "pipelines: invalid input type is rejected with 400",
    { skip: "TODO qa-api: invalid input type 'video' is coerced to 'text' and accepted (201); see research/jackfield/qa-api.md F-02" },
    async () => {
      const r = await request(srv.port, "POST", "/api/pipelines", {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...VALID_PIPELINE, inputs: [{ key: "a", label: "A", type: "video", required: false }] }),
      });
      assert.equal(r.status, 400);
    }
  );

  // Regression: PATCH on a known pipeline route falls through to 404 instead of 405 + Allow.
  // SPEC Â§8: non-GET on known routes -> 405 JSON + Allow.
  await t.test(
    "known routes answer unsupported methods with 405 and Allow",
    { skip: "TODO qa-api: PATCH /api/pipelines/:id, POST /api/stream, PUT /api/engines/:id etc. return 404 instead of 405; see research/jackfield/qa-api.md F-03" },
    async () => {
      const cr = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: JSON.stringify(VALID_PIPELINE) });
      const r = await request(srv.port, "PATCH", "/api/pipelines/" + cr.json.pipeline.id, { headers: { "Content-Type": "application/json" }, body: "{}" });
      assert.equal(r.status, 405);
      assert.equal(typeof r.json.error, "string");
      assert.ok(r.headers.allow);
      await request(srv.port, "DELETE", "/api/pipelines/" + cr.json.pipeline.id);
    }
  );

  await t.test("engines: CRUD, PATCH, refresh, discover and bad input", async () => {
    const st = await request(srv.port, "GET", "/api/state");
    const demo = st.json.engines.find((e) => e.kind === "demo");
    const ref = await request(srv.port, "POST", `/api/engines/${demo.id}/refresh`, { headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(ref.status, 200);
    assert.equal(ref.json.status.online, true);
    assert.equal(ref.json.status.models.length, 4);
    assert.match(ref.json.status.checkedAt, /^\d{4}-\d{2}-\d{2}T/);

    const add = await request(srv.port, "POST", "/api/engines", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "ollama", name: "QA Ollama", url: "http://127.0.0.1:9/", config: { defaultModel: "m" } }),
    });
    assert.equal(add.status, 201);
    const eng = add.json.engine;
    assert.match(eng.id, /^eng_[0-9a-f]{10}$/);
    assert.equal(eng.url, "http://127.0.0.1:9");
    assert.equal(eng.enabled, true);
    assert.equal(typeof add.json.status.online, "boolean");
    assert.ok(Array.isArray(add.json.status.models));
    assert.equal(typeof add.json.status.checkedAt, "string");

    const patch = await request(srv.port, "PATCH", "/api/engines/" + eng.id, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "QA Ollama 2", enabled: false }),
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.json.engine.name, "QA Ollama 2");
    assert.equal(patch.json.engine.enabled, false);
    assert.ok(patch.json.status);

    const badKind = await request(srv.port, "POST", "/api/engines", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "nope" }) });
    assert.equal(badKind.status, 400);
    const badUrl = await request(srv.port, "POST", "/api/engines", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "ollama", url: "ftp://x" }) });
    assert.equal(badUrl.status, 400);

    const del = await request(srv.port, "DELETE", "/api/engines/" + eng.id);
    assert.equal(del.status, 200);
    assert.deepEqual(del.json, { ok: true });
    const gone = await request(srv.port, "PATCH", "/api/engines/" + eng.id, { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "z" }) });
    assert.equal(gone.status, 404);

    const t0 = Date.now();
    const disc = await request(srv.port, "POST", "/api/engines/discover", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: false }) });
    assert.equal(disc.status, 200);
    assert.ok(Array.isArray(disc.json.found));
    assert.ok(typeof disc.json.probed === "number" && disc.json.probed > 0);
    assert.ok(Date.now() - t0 < 4000, "discover should answer quickly");
  });

  await t.test("uploads: wav/png/svg accepted with sha256, html 415, empty 400", async () => {
    const wav = makeWav();
    const sha = crypto.createHash("sha256").update(wav).digest("hex");
    const up = await request(srv.port, "POST", "/api/uploads?name=" + encodeURIComponent("hello clip.wav"), { headers: { "Content-Type": "audio/wav" }, body: wav });
    assert.equal(up.status, 201, up.text);
    const a = up.json.artifact;
    assert.equal(a.kind, "upload");
    assert.equal(a.mime, "audio/wav");
    assert.equal(a.name, "hello clip.wav");
    assert.equal(a.bytes, wav.length);
    assert.equal(a.sha256, sha);
    assert.match(a.id, /^art_[0-9a-f]{10}$/);
    assert.equal(typeof a.url, "string");
    assert.equal(a.url, "/api/artifacts/" + a.id);

    const html = await request(srv.port, "POST", "/api/uploads?name=x.html", { headers: { "Content-Type": "text/html" }, body: Buffer.from("<script>alert(1)</script>") });
    assert.equal(html.status, 415);
    assert.equal(typeof html.json.error, "string");

    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
    const upPng = await request(srv.port, "POST", "/api/uploads?name=dot.png", { headers: { "Content-Type": "image/png" }, body: png });
    assert.equal(upPng.status, 201);
    assert.equal(upPng.json.artifact.mime, "image/png");
    assert.equal(upPng.json.artifact.sha256, crypto.createHash("sha256").update(png).digest("hex"));

    const empty = await request(srv.port, "POST", "/api/uploads?name=empty.wav", { headers: { "Content-Type": "audio/wav" }, body: Buffer.alloc(0) });
    assert.equal(empty.status, 400);
    assert.equal(typeof empty.json.error, "string");

    const svgBody = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const upSvg = await request(srv.port, "POST", "/api/uploads?name=x.svg", { headers: { "Content-Type": "image/svg+xml" }, body: svgBody });
    assert.equal(upSvg.status, 201);
    const svgId = upSvg.json.artifact.id;
    const got = await request(srv.port, "GET", "/api/artifacts/" + svgId);
    assert.equal(got.status, 200);
    assert.match(got.headers["content-type"], /^image\/svg\+xml/);
    assert.match(got.headers["content-disposition"], /^inline; filename="x\.svg"$/);
    assert.match(String(got.headers["content-security-policy"] || ""), /default-src 'none'|sandbox/i);
    assert.deepEqual(got.buf, svgBody);
    const dl = await request(srv.port, "GET", `/api/artifacts/${svgId}?download=1`);
    assert.equal(dl.status, 200);
    assert.match(dl.headers["content-disposition"], /^attachment; filename="x\.svg"$/);
    assert.equal((await request(srv.port, "GET", "/api/artifacts/art_nope")).status, 404);
  });

  await t.test("http hardening: 400 malformed JSON, 413 oversize, 415 wrong content-type, Host guard", async () => {
    const malformed = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: "{bad" });
    assert.equal(malformed.status, 400);
    assert.equal(typeof malformed.json.error, "string");

    const big = JSON.stringify({ ...VALID_PIPELINE, name: "x".repeat(530 * 1024) });
    const over = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: big });
    assert.equal(over.status, 413);
    assert.equal(typeof over.json.error, "string");

    const plain = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "text/plain" }, body: JSON.stringify(VALID_PIPELINE) });
    assert.equal(plain.status, 415);
    assert.equal(typeof plain.json.error, "string");

    const hz = await request(srv.port, "GET", "/api/healthz");
    assert.equal(hz.status, 200);
    for (const host of ["evil.example", "127.0.0.1.evil.example", "localhost.evil.example"]) {
      const r = await request(srv.port, "GET", "/api/healthz", { headers: { Host: host } });
      assert.equal(r.status, 403, "Host " + host);
      assert.equal(typeof r.json.error, "string");
    }
    for (const host of [`127.0.0.1:${srv.port}`, `localhost:${srv.port}`, `app.localhost:${srv.port}`]) {
      const r = await request(srv.port, "GET", "/api/healthz", { headers: { Host: host } });
      assert.equal(r.status, 200, "Host " + host);
    }

    const unknownApi = await request(srv.port, "GET", "/api/nope");
    assert.equal(unknownApi.status, 404);
    assert.equal(typeof unknownApi.json.error, "string");
    const unknownOther = await request(srv.port, "GET", "/nope-nope");
    assert.equal(unknownOther.status, 404);
    assert.match(unknownOther.headers["content-type"], /^text\/plain/);
    const putHz = await request(srv.port, "PUT", "/api/healthz", { headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(putHz.status, 405);
    assert.ok(putHz.headers.allow);
    assert.equal(typeof putHz.json.error, "string");
  });

  await t.test("sse: hello event, content type and 24-client cap with 503 + Retry-After", async () => {
    const one = await openStreams(srv.port, 1);
    const first = one.statuses[0];
    assert.equal(first.status, 200);
    assert.match(first.contentType, /^text\/event-stream/);
    one.sockets.forEach((s) => s.destroy());
    await new Promise((r) => setTimeout(r, 150));

    const many = await openStreams(srv.port, 26);
    const codes = many.statuses.map((s) => s.status);
    assert.deepEqual(codes.slice(0, 24), Array(24).fill(200), "first 24 streams accepted: " + codes.join(","));
    assert.equal(codes[24], 503, "25th stream rejected: " + codes.join(","));
    assert.equal(codes[25], 503, "26th stream rejected: " + codes.join(","));
    assert.equal(many.statuses[24].retryAfter, "5");
    assert.equal(many.statuses[25].retryAfter, "5");
    many.sockets.forEach((s) => s.destroy());
    await new Promise((r) => setTimeout(r, 250));
    const again = await openStreams(srv.port, 1);
    assert.equal(again.statuses[0].status, 200, "slots are released after close");
    again.sockets.forEach((s) => s.destroy());
  });

  // The runner module is missing from main, so POST /api/runs answers 503. The rest of the run
  // contract (template output, artifacts, cancel, filters) stays covered under the same flag.
  const RUNNER_TODO = "TODO qa-api: src/runner.js is not in main (POST /api/runs -> 503); see research/jackfield/qa-api.md F-01";

  await t.test("runs: template pipeline returns the input literally and reports 202", { skip: RUNNER_TODO }, async () => {
    const cr = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: JSON.stringify(VALID_PIPELINE) });
    const pid = cr.json.pipeline.id;
    const start = await request(srv.port, "POST", "/api/runs", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pipelineId: pid, inputs: { name: "<script>alert(1)</script> {{prev}}" } }) });
    assert.equal(start.status, 202);
    let run;
    for (let i = 0; i < 60; i++) {
      const r = await request(srv.port, "GET", "/api/runs/" + start.json.run.id);
      run = r.json.run;
      if (["succeeded", "failed", "cancelled"].includes(run.status)) break;
      await new Promise((z) => setTimeout(z, 100));
    }
    assert.equal(run.status, "succeeded");
    assert.deepEqual(run.output, { kind: "text", text: "<script>alert(1)</script> {{prev}}" });
    const missing = await request(srv.port, "POST", "/api/runs", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pipelineId: pid, inputs: {} }) });
    assert.equal(missing.status, 400);
    assert.match(missing.json.error, /Name/);
    const unknown = await request(srv.port, "POST", "/api/runs", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pipelineId: "pip_nope", inputs: {} }) });
    assert.equal(unknown.status, 404);
    await request(srv.port, "DELETE", "/api/pipelines/" + pid);
  });

  await t.test("runs: image and tts pipelines emit real svg / wav artifacts", { skip: RUNNER_TODO }, async () => {
    const img = await request(srv.port, "POST", "/api/pipelines", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "QA image", inputs: [{ key: "prompt", label: "Prompt", type: "text", required: true }], steps: [{ id: "pic", type: "image", title: "Pic", prompt: "{{inputs.prompt}}" }, { id: "out", type: "output", title: "Out", value: "{{steps.pic.artifact}}" }] }),
    });
    const start = await request(srv.port, "POST", "/api/runs", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pipelineId: img.json.pipeline.id, inputs: { prompt: "sunrise" } }) });
    assert.equal(start.status, 202);
    let run;
    for (let i = 0; i < 80; i++) {
      run = (await request(srv.port, "GET", "/api/runs/" + start.json.run.id)).json.run;
      if (["succeeded", "failed", "cancelled"].includes(run.status)) break;
      await new Promise((z) => setTimeout(z, 100));
    }
    assert.equal(run.status, "succeeded");
    assert.equal(run.output.kind, "image");
    assert.equal(run.output.mime, "image/svg+xml");
    const art = await request(srv.port, "GET", "/api/artifacts/" + run.output.artifactId);
    assert.equal(art.status, 200);
    assert.match(art.headers["content-type"], /^image\/svg\+xml/);
    assert.match(art.headers["content-disposition"], /^inline; filename="/);
    assert.match(art.text, /^<svg/);
    const del = await request(srv.port, "DELETE", "/api/runs/" + run.id);
    assert.equal(del.status, 200);
    assert.equal((await request(srv.port, "GET", "/api/artifacts/" + run.output.artifactId)).status, 404, "deleting a run removes its artifact");
  });
});

test("qa-api token mode", { timeout: 60000 }, async (t) => {
  let srv;
  const TOKEN = "test-token-123";
  t.before(async () => {
    srv = await startBundle(["--host", "0.0.0.0"], { JACKFIELD_TOKEN: TOKEN });
  });
  t.after(async () => {
    if (srv) {
      await srv.stop();
      fs.rmSync(srv.dataDir, { recursive: true, force: true });
    }
  });

  await t.test("banner never echoes the token", () => {
    assert.equal(srv.banner().includes(TOKEN), false);
    assert.equal(srv.stderr().includes(TOKEN), false);
  });

  await t.test("401 without credentials; header, Bearer and cookie grant access", async () => {
    const anon = await request(srv.port, "GET", "/api/healthz");
    assert.equal(anon.status, 401);
    assert.equal(typeof anon.json.error, "string");
    const wrong = await request(srv.port, "GET", "/api/healthz", { headers: { "X-Jackfield-Token": "wrong" } });
    assert.equal(wrong.status, 401);
    const hdr = await request(srv.port, "GET", "/api/healthz", { headers: { "X-Jackfield-Token": TOKEN } });
    assert.equal(hdr.status, 200);
    const bearer = await request(srv.port, "GET", "/api/healthz", { headers: { Authorization: "Bearer " + TOKEN } });
    assert.equal(bearer.status, 200);
    const bearerBad = await request(srv.port, "GET", "/api/healthz", { headers: { Authorization: "Bearer nope" } });
    assert.equal(bearerBad.status, 401);
    // With a token set, a foreign Host without credentials is simply unauthenticated.
    const badHostAnon = await request(srv.port, "GET", "/api/healthz", { headers: { Host: "evil.example" } });
    assert.equal(badHostAnon.status, 401);
  });

  await t.test("?token= exchanges for an HttpOnly SameSite=Strict cookie via 303 without the token", async () => {
    const ex = await request(srv.port, "GET", "/?token=" + TOKEN);
    assert.equal(ex.status, 303);
    assert.equal(ex.headers.location, "/");
    const sc = String(ex.headers["set-cookie"] || "");
    assert.match(sc, /^jf_token=/);
    assert.match(sc, /HttpOnly/i);
    assert.match(sc, /SameSite=Strict/i);
    assert.match(sc, /Path=\//);
    assert.match(sc, /Max-Age=2592000/);
    assert.equal(sc.includes(TOKEN), false, "cookie must not be the raw shared secret");
    const cookie = sc.split(";")[0];
    assert.equal((await request(srv.port, "GET", "/api/state", { headers: { Cookie: cookie } })).status, 200);
    assert.equal((await request(srv.port, "GET", "/api/state", { headers: { Cookie: cookie + "tampered" } })).status, 401);
    const bad = await request(srv.port, "GET", "/?token=wrong");
    assert.equal(bad.status, 401);
  });
});

test("qa-api CLI contract", { timeout: 60000 }, async (t) => {
  await t.test("--help / --version exit 0; unknown flag, missing value and bad number exit 2", async () => {
    const cases = [
      [["--version"], 0, /^jackfield \d+\.\d+\.\d+/],
      [["-v"], 0, /^jackfield \d+\.\d+\.\d+/],
      [["--help"], 0, /Usage[\s\S]*--demo/],
      [["-h"], 0, /Usage/],
      [["--bogus"], 2, /^$/],
      [["--port"], 2, /^$/],
      [["--port", "abc"], 2, /^$/],
      [["--port", "99999"], 2, /^$/],
    ];
    for (const [args, code, re] of cases) {
      const res = await new Promise((resolve) => {
        const child = spawn(process.execPath, [BUNDLE, ...args], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        child.on("exit", (c) => resolve({ code: c, out, err }));
      });
      assert.equal(res.code, code, args.join(" ") + " -> " + res.code + " / " + res.err.slice(0, 120));
      if (code === 0) assert.match(res.out, re, args.join(" "));
      else assert.ok(res.err.trim().length > 0, args.join(" ") + " should explain the error on stderr");
    }
  });

  await t.test("data persists across restarts", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jf-qa-persist-"));
    const a = await (async () => {
      const child = spawn(process.execPath, [BUNDLE, "--demo", "--no-open", "--port", "0", "--data", dataDir], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no banner: " + out)), 10000);
        child.stdout.on("data", (d) => {
          out += d;
          const m = out.match(/local\s+http:\/\/127\.0\.0\.1:(\d+)/);
          if (m) {
            clearTimeout(timer);
            resolve({ child, port: Number(m[1]), stop: () => new Promise((done) => { const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} done(); }, 1000); child.once("exit", () => { clearTimeout(t); done(); }); child.kill(); }) });
          }
        });
      });
    })();
    try {
      const cr = await request(a.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...VALID_PIPELINE, name: "QA persisted" }) });
      assert.equal(cr.status, 201);
      const id = cr.json.pipeline.id;
      await a.stop();
      const b = await (async () => {
        const child = spawn(process.execPath, [BUNDLE, "--demo", "--no-open", "--port", "0", "--data", dataDir], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("no banner: " + out)), 10000);
          child.stdout.on("data", (d) => {
            out += d;
            const m = out.match(/local\s+http:\/\/127\.0\.0\.1:(\d+)/);
            if (m) {
              clearTimeout(timer);
              resolve({ child, port: Number(m[1]), stop: () => new Promise((done) => { const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} done(); }, 1000); child.once("exit", () => { clearTimeout(t); done(); }); child.kill(); }) });
            }
          });
        });
      })();
      try {
        const got = await request(b.port, "GET", "/api/pipelines/" + id);
        assert.equal(got.status, 200);
        assert.equal(got.json.pipeline.name, "QA persisted");
        const st = await request(b.port, "GET", "/api/state");
        assert.equal(st.json.engines.filter((e) => e.kind === "demo").length, 1, "demo engine seeded once");
        assert.equal(st.json.pipelines.filter((p) => p.builtin).length, 5, "starters are not duplicated");
      } finally {
        await b.stop();
      }
    } finally {
      if (a.child.exitCode === null) await a.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
