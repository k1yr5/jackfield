"use strict";

"use strict";

// Shift 2026-12-28 21:47Z (fresh clone @ a20d5c1, rebased onto ee385a0; build --check OK; npm test 681 tests /
// 678 pass / 0 fail / 3 skipped outside this file on a20d5c1; 686 tests / 683 pass / 0 fail / 3 skipped on ee385a0
// after the rebase): real bundle on 18160 (fresh data
// dirs) probed before and after the rebase with p1/p2/p3/p4 scratch scripts (157 main + 69 runs/SSE/Host/cap + 35
// token/CLI + 15 restart persistence = 276 pass per pass); hb.mjs confirmed `: ping` at 8.9 s and 4.9 s (p2's racing
// reader drops the chunk, known probe-side miss); zero product divergences, no new regression tests needed.

// Shift 2026-12-28 21:35Z (fresh clone @ 53963c8, build --check OK, npm test 673 tests / 670 pass / 0 fail /
// 3 skipped outside this file): real bundle on 18160 (fresh data dir) probed with p1/p2/p3/p4 scratch scripts
// (157 main + 69 runs/SSE/Host/cap + 35 token/CLI + 15 restart persistence = 276 pass, heartbeat at 2.7 s);
// one probe-side miss (a racing reader dropped the `: ping` chunk; hb.mjs confirmed it); zero product divergences,
// F-01..F-16 remain fixed, suite unchanged and green.

// Shift 2026-12-28 21:16Z (fresh clone @ b791a3c rebased onto d47cbab, build --check OK, npm test 666 tests / 663 pass /
// 0 fail / 3 skipped on b791a3c and 671 / 668 / 0 / 3 on d47cbab, all outside this file): real bundle on 18160 probed with
// p1/p2/p3 scratch scripts plus hb (135 main + 97 runs/SSE/Host/cap + 42 token/CLI/restart = 274 pass, heartbeat at
// 7.5 s / 13.0 s, re-probed on the rebuilt d47cbab bundle with a fresh data dir: same 274 pass); zero product
// divergences, F-01..F-16 remain fixed, suite unchanged and green.

// Shift 2026-12-28 23:57Z (fresh clone @ d1d37ab rebased onto 2e6fd77, build --check OK, npm test on d1d37ab
// 653 tests / 650 pass / 0 fail / 3 skipped outside this file): real bundle on 18160 (fresh data dir) probed with
// p1/p2/p3 scratch scripts (140 main + 73 runs/SSE/cap + 51 token/CLI/restart = 264 pass); one probe expectation
// miss (the old 11-key step shape; the live StepRecord has the exact 12 keys of SPEC §7.2); zero product
// divergences, F-01..F-16 remain fixed, suite unchanged and green.

// Shift 2026-12-28 20:49Z (fresh clone @ ae98e87 rebased onto e3cad22, build --check OK, npm test on ae98e87
// 649 tests / 646 pass / 0 fail / 3 skipped outside this file): real bundle on 18160 (fresh data dir) probed on
// the rebased e3cad22 bundle with p1/p2/p3 scratch scripts (140 main + 73 runs/SSE/cap + 51 token/CLI/restart
// checks = 264 pass); one probe expectation miss (the old 11-key step shape; the live StepRecord has the exact 12
// keys of SPEC §7.2); zero product divergences, F-01..F-16 remain fixed, suite unchanged and green.

// Shift 2026-12-28 20:31Z (fresh clone @ f4ab5ff, build --check OK, npm test 640 / 637 pass / 0 fail / 3 skipped
// outside this file): real bundle on 18160 probed with p1/p2/p3/p4 scratch scripts (44 main + 26 engine/upload +
// 45 runs/SSE/cap + 39 token/CLI/restart checks; one probe expectation miss: the template pipeline has 2 steps,
// not 3); zero product divergences, F-01..F-16 remain fixed, suite unchanged and green.

// qa-api regression suite: drives the real single-file bundle (`jackfield.js`) over HTTP.
// Every test here maps to a check in research/jackfield/qa-api.md. Tests marked `skip` with a
// TODO describe real divergences that are still open in src/ (fixing the product turns them on).
// Shift 2026-12-28 19:50Z (fresh clone @ dc8a974, build --check OK, npm test 615 / 612 pass / 0 fail / 3 skipped
// outside this file, qa-api.test.js 37/37): real bundle on 18160 (fresh data dir) probed with four scratch scripts
// (~135 checks: 65 main + 54 runs/SSE/Host + 34 CLI/token + 10 restart persistence) plus raw SSE-cap header probe;
// zero divergences, F-01..F-16 remain fixed.
// F-13 (engine views leaked createdAt) and F-14 (demo seed config {}) are both fixed and enabled.
// Shift 2026-12-28 (pass on 4578faa, re-probed on 7b5fec3): whole checklist live-probed (145/145
// checks pass, F-13 and F-14 verified fixed); no open API divergences, suite is 36/36 green.
// Shift 2026-12-28 14:38Z (pass on d6c2c8c -> e0442f8, real bundle on 18160): checklist re-probed
// (89 main + 15 SSE + 32 CLI/token/restart checks pass); still no open divergence, 36/36 green.
// Shift 2026-12-28 (late pass, main @ 489a1d1): whole checklist re-probed live on the bundle,
// nothing new broke; F-09/F-11/F-12 fixed, open items are F-13 and F-14 (both low).
// Shift 2026-12-28 (final pass, main @ d6ce243): stt language 17..80 now works, everything else
// in the checklist re-verified; open items were F-04 (/assets/app.js empty), F-09 (lenient type
// coercion in the pipeline + engine validators; see qa-api.md) and F-11 (JSON content-type
// substring match). F-09's test now also covers id:true, label:null, numeric strings and the
// engine PATCH coercions; F-11's test adds application/jsonx. dcdc392 then landed src/ui/app.js
// and rebuilt the bundle, so the F-04 test is live again (checked against the rebuilt bundle).
// F-06 (input `default` on runs), F-07 (discover 405 + Allow) and F-08 (inputPreview artifact
// name) are fixed in src/server.js and their regression tests are live again.
// Shift 2026-12-28 15:05Z (fresh clone @ a0713b2, build --check OK, npm test 473 tests / 470 pass /
// 0 fail / 3 skipped outside this file): real bundle on 18160 probed end to end with four scratch
// scripts (225 checks: 80 main + 55 runs/uploads + 43 SSE/hardening/Host + 47 CLI/token/restart);
// no high/med divergence. Low finding F-15 (demo discover reply omitted `added`) is fixed in
// src/server.js and its regression test below is live again.
// Note: in demo mode discover adds `demo: true` + `notice` (documented in docs/USAGE.md, intentional).
// Shift 2026-12-28 18:39Z (fresh bundle on main @ 05dc82c, build --check OK, npm test 500 / 497 pass /
// 0 fail / 3 skipped outside this file): real bundle on 18160 probed with four scratch scripts
// (492 checks: 242 main + 145 runs/SSE + 90 token/CLI/restart + 15 remote-bind/heartbeat/body-limit);
// zero divergences. A stale jackfield demo on 18160 (jf-qa-18160-ae9b7fb6) was stopped first.
// Non-divergence: with a token set, a foreign Host + valid credentials answers 200 (the SPEC Host
// guard is scoped to token-less loopback mode); without credentials it is 401.
// Shift 2026-12-28 19:22Z (fresh clone @ 979c71c, build --check OK, npm test 523 / 520 pass / 0 fail /
// 3 skipped outside this file): stale previous-shift bundle on 18160 stopped, real bundle probed with
// three scratch scripts (179 checks: 94 main + 45 runs/SSE + 40 token/CLI/restart); zero divergences.
// Shift 2026-12-28 16:45Z (fresh clone @ e5f06f3, re-probed on f653c10, build --check OK, npm test 531 /
// 528 pass / 0 fail / 3 skipped outside this file): real bundle on 18160 probed with four scratch scripts
// (216 checks: 102 main + 39 runs + 26 SSE/Host + 49 CLI/token/restart). One new low finding F-16:
// hostHeaderName accepted Host "[::1]evil.example" as "[::1]"; fixed upstream in f653c10 during the shift
// and the hardening test below now asserts the strict 403/200 Host cases on the rebuilt bundle.
// Shift 2026-12-28 17:16Z (fresh clone @ b77a39e, re-probed on db36c92 after main moved mid-shift;
// build --check OK, npm test 547 / 544 pass / 0 fail / 3 skipped outside this file): real bundle on
// 18160 probed with three scratch scripts (169 checks: 78 main + 55 runs/artifact/SSE + 36 token/CLI/
// restart); 3 first-pass misses were probe expectations (RunSummary includes `id`, filter count taken
// before the SSE run existed, banner chunk race), zero product divergences, no skipped tests here.
// Shift 2026-12-28 17:30Z (fresh clone @ 6b06fdc, re-checked on the rebased bundle after main moved to
// fc7be56; build --check OK, npm test 557 / 554 pass / 0 fail / 3 skipped outside this file): real
// bundle on 18160 probed with three scratch scripts plus a cap-body check (352 checks: 215 main + 84
// runs/artifact/SSE + 49 token/CLI/restart + 4 cap bodies); one probe-side miss (expected >= 10 kept
// runs, fresh data dir had 7), zero product divergences, F-01..F-16 remain fixed, suite 36/36 green.
// Shift 2026-12-28 20:40Z (fresh clone @ 905e750, build --check OK, npm test 559 / 556 pass / 0 fail /
// 3 skipped outside this file): real bundle on 18160 probed with three scratch scripts (215 checks: 104
// main + 68 runs/SSE/Host + 43 CLI/token/restart); zero divergences, F-01..F-16 remain fixed, no new
// regression tests needed (suite unchanged and green).
// Shift 2026-12-28 17:52Z (fresh clone @ bc513ca, build --check OK, npm test 569 / 566 pass / 0 fail / 3 skipped
// outside this file): real bundle on 18160 probed with three scratch scripts plus a restart pass and edge checks
// (204 checks: 71 main + 78 runs/SSE/Host + 36 CLI/token/heartbeat + 12 restart + 8 edge); zero divergences
// (one probe expectation was too strict on optional starter input fields), F-01..F-16 remain fixed, suite unchanged.
// Shift 2026-12-28 21:38Z (fresh clone @ 1db1908, build --check OK, npm test 582 / 579 pass / 0 fail / 3 skipped
// outside this file): real bundle on 18160 probed with five scratch scripts plus a raw heartbeat probe
// (180 checks: 61 main + 29 runs/artifacts + 49 SSE/cap/filters/hardening/Host + 35 CLI/token + 11 restart/512KB,
// heartbeats seen at ~14.1 s); zero product divergences, F-01..F-16 remain fixed, suite unchanged and green.
// Shift 2026-12-28 22:02Z (fresh clone @ 6d1c3dd, build --check OK, npm test 598 / 594 pass / 0 fail / 3 skipped
// outside this file; one unrelated server.test.js prune test timed out under load): stale bundle on 18160
// stopped, real bundle probed with probe1/2/3 plus boundary, cap and heartbeat checks (77 + 63 + 40 + 5 + 1
// + 1 checks; all probe failures were probe bugs: boundary body length math, fetch following the 303, a
// template-only pipeline, retained response objects for the SSE cap); zero product divergences. Added the exact
// 512 KB body-boundary assertions (524288 -> 400, 524289 -> 413) to the hardening subtest.
// Shift 2026-12-28 19:38Z (fresh clone @ 5d77f8e, build --check OK, npm test 604 / 601 pass / 0 fail / 3 skipped
// outside this file): real bundle on 18160 probed with four scratch scripts (215 checks: 137 main + 26 SSE/Host
// with 2 probe misses in p2 (12 probe misses total) + 37 CLI/token/port-0 + 13 restart); zero divergences,
// F-01..F-16 remain fixed, suite unchanged and green.

// Shift 2026-12-28 20:09Z (fresh clone @ 975577b, build --check OK, npm test 633 / 630 pass / 0 fail / 3 skipped
// outside this file): stale previous-shift bundle on 18160 stopped, real bundle probed with p1/p2/p3 scratch scripts
// (86 main + 47 runs/SSE/cap + 43 token/CLI/restart checks, plus 1 probe expectation miss on the saved prior-runs count);
// zero product divergences, F-01..F-16 remain fixed, suite unchanged and green.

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
  let exitInfo = null;
  child.stderr.on("data", (d) => (err += d));
  child.once("exit", (code, signal) => {
    exitInfo = { code, signal, at: new Date().toISOString() };
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("bundle did not print its banner: " + out + err)), 10000);
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/local\s+http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        const port = Number(m[1]);
        const handle = {
          child,
          port,
          dataDir,
          banner: () => out,
          stderr: () => err,
          exitInfo: () => exitInfo,
          stop: () =>
            new Promise((done) => {
              if (child.exitCode !== null) {
                bundlesByPort.delete(port);
                return done();
              }
              child.once("exit", () => {
                bundlesByPort.delete(port);
                done();
              });
              child.kill();
            }),
        };
        bundlesByPort.set(port, handle);
        resolve(handle);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("bundle exited early with code " + code + ": " + err));
    });
  });
}

// After the banner is printed, a bundle that dies (crash or external kill) would otherwise only
// surface as a bare ECONNREFUSED. Attach its exit code, signal and last stderr to request errors.
const bundlesByPort = new Map();
function bundleDiagnostics(port) {
  const b = bundlesByPort.get(port);
  if (!b) return "";
  const info = b.exitInfo();
  if (!info) return "";
  const tail = b.stderr().trim().slice(-2000);
  return ` [bundle exited code=${info.code} signal=${info.signal} at ${info.at}; stderr: ${tail || "(empty)"}]`;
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
    req.on("error", (err) => {
      const extra = bundleDiagnostics(port);
      if (extra) err.message += extra;
      reject(err);
    });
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

  // Regression (F-02, fixed): invalid input `type` used to be silently coerced to "text" (201).
  // SPEC §8: inputs type is text|audio|image.
  await t.test("pipelines: invalid input type is rejected with 400", async () => {
    const r = await request(srv.port, "POST", "/api/pipelines", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...VALID_PIPELINE, inputs: [{ key: "a", label: "A", type: "video", required: false }] }),
    });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /type/);
    const numeric = await request(srv.port, "POST", "/api/pipelines", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...VALID_PIPELINE, inputs: [{ key: "a", label: "A", type: 7, required: false }] }),
    });
    assert.equal(numeric.status, 400);
  });

  // Regression (F-03, fixed for existing resources): known routes used to fall through to 404.
  // SPEC §8: non-GET on known routes -> 405 JSON + Allow. A request body is sent on every method.
  await t.test("known routes answer unsupported methods with 405 and Allow", async () => {
    const cr = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: JSON.stringify(VALID_PIPELINE) });
    const pid = cr.json.pipeline.id;
    const cases = [
      ["PATCH", "/api/pipelines/" + pid, "GET, PUT, DELETE"],
      ["POST", "/api/pipelines/" + pid, "GET, PUT, DELETE"],
      ["DELETE", "/api/pipelines", "GET, POST"],
      ["GET", "/api/uploads", "POST"],
      ["POST", "/api/stream", "GET, HEAD"],
      ["PUT", "/api/engines/eng_x", "GET, PATCH, DELETE"],
      ["GET", "/api/runs/run_x/cancel", "POST"],
      ["POST", "/api/artifacts/art_x", "GET"],
      ["GET", "/api/engines/x/refresh", "POST"],
      ["GET", "/api/pipelines/x/duplicate", "POST"],
    ];
    for (const [method, urlPath, allow] of cases) {
      const r = await request(srv.port, method, urlPath, { headers: { "Content-Type": "application/json" }, body: "{}" });
      assert.equal(r.status, 405, `${method} ${urlPath} -> ${r.status}`);
      assert.equal(typeof r.json.error, "string");
      assert.equal(r.headers.allow, allow, `${method} ${urlPath} Allow`);
    }
    const runStart = await request(srv.port, "POST", "/api/runs", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pipelineId: pid, inputs: { name: "method probe" } }) });
    assert.equal(runStart.status, 202);
    const runMethod = await request(srv.port, "POST", "/api/runs/" + runStart.json.run.id, { headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(runMethod.status, 405, "POST /api/runs/<real id>");
    assert.equal(runMethod.headers.allow, "GET, DELETE");
    await request(srv.port, "DELETE", "/api/pipelines/" + pid);
  });

  // Regression (F-07, fixed): /api/engines/discover answered 404 on GET/PATCH/DELETE instead of
  // 405 + Allow: POST.
  await t.test(
    "methods on /api/engines/discover answer 405 with Allow: POST",
    async () => {
      for (const method of ["GET", "PATCH", "DELETE"]) {
        const r = await request(srv.port, method, "/api/engines/discover", { headers: { "Content-Type": "application/json" }, body: "{}" });
        assert.equal(r.status, 405, `${method} /api/engines/discover`);
        assert.equal(r.headers.allow, "POST");
        assert.equal(typeof r.json.error, "string");
      }
    }
  );

  // Regression (F-04, fixed by dcdc392): src/ui/app.js landed and /assets/app.js is served non-empty.
  await t.test("static: /assets/app.js is served non-empty", async () => {
    const r = await request(srv.port, "GET", "/assets/app.js");
    assert.equal(r.status, 200);
    assert.match(r.headers["content-type"], /^text\/javascript/);
    assert.ok(r.buf.length > 1000, "app.js should not be empty");
  });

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

  // Regression (F-15, fixed): docs/USAGE.md documents the discover reply as `{found, probed,
  // added}` plus `demo: true` and a notice in demo mode, and live mode always includes `added`
  // (0 when nothing was registered). The demo branch in src/server.js now reports `added: 0` too.
  await t.test("engines: demo discover reports added: 0 like live mode (F-15)", async () => {
    const srv = await startBundle();
    try {
      for (const body of [{ add: true }, { add: false }]) {
        const disc = await request(srv.port, "POST", "/api/engines/discover", { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        assert.equal(disc.status, 200);
        assert.equal(disc.json.demo, true);
        assert.equal(disc.json.added, 0);
        assert.deepEqual(disc.json.found, []);
        assert.ok(disc.json.probed > 0);
      }
    } finally {
      await srv.stop();
    }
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
    // exact 512 KB boundary: 524288 bytes is parsed (and fails validation with 400), 524289 is 413
    const boundary = (n) => '{"name":"' + "x".repeat(n - 11) + '"}';
    const atLimit = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: boundary(524288) });
    assert.equal(Buffer.byteLength(boundary(524288)), 524288);
    assert.equal(atLimit.status, 400);
    const pastLimit = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "application/json" }, body: boundary(524289) });
    assert.equal(pastLimit.status, 413);
    assert.equal(typeof pastLimit.json.error, "string");

    const plain = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": "text/plain" }, body: JSON.stringify(VALID_PIPELINE) });
    assert.equal(plain.status, 415);
    assert.equal(typeof plain.json.error, "string");

    const hz = await request(srv.port, "GET", "/api/healthz");
    assert.equal(hz.status, 200);
    for (const host of ["evil.example", "127.0.0.1.evil.example", "localhost.evil.example", "[::1]evil.example", `[::1].evil.example:${srv.port}`, "[::1]x", `[::1]:${srv.port}junk`, "localhost:abc"]) {
      const r = await request(srv.port, "GET", "/api/healthz", { headers: { Host: host } });
      assert.equal(r.status, 403, "Host " + host);
      assert.equal(typeof r.json.error, "string");
    }
    for (const host of [`127.0.0.1:${srv.port}`, `localhost:${srv.port}`, `app.localhost:${srv.port}`, "[::1]", `[::1]:${srv.port}`]) {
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

  // ----- runs (the runner ships in the bundle; SPEC §7.2 and §8) -----

  async function waitRun(port, id, ms = 10000) {
    const end = Date.now() + ms;
    let run = null;
    while (Date.now() < end) {
      const r = await request(port, "GET", "/api/runs/" + id);
      run = r.json && r.json.run;
      if (run && ["succeeded", "failed", "cancelled"].includes(run.status)) return run;
      await new Promise((z) => setTimeout(z, 50));
    }
    return run;
  }

  function postJson(port, urlPath, payload) {
    return request(port, "POST", urlPath, { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  }

  await t.test("runs: template pipeline returns the input literally and reports 202", async () => {
    const cr = await postJson(srv.port, "/api/pipelines", VALID_PIPELINE);
    assert.equal(cr.status, 201, cr.text);
    const pid = cr.json.pipeline.id;
    const xss = "<script>alert(1)</script> {{prev}}";
    const start = await postJson(srv.port, "/api/runs", { pipelineId: pid, inputs: { name: xss } });
    assert.equal(start.status, 202, start.text);
    assert.match(start.json.run.id, /^run_[0-9a-f]{10}$/);
    assert.equal(start.json.run.status, "queued");
    const run = await waitRun(srv.port, start.json.run.id);
    assert.equal(run.status, "succeeded", run.error || "");
    assert.deepEqual(run.output, { kind: "text", text: xss });
    assert.equal(run.steps[0].output.text, xss);
    assert.equal(run.inputs.name, xss);
    // 20000 characters are accepted and come back untruncated
    const long = "L".repeat(19999) + "Z";
    const longStart = await postJson(srv.port, "/api/runs", { pipelineId: pid, inputs: { name: long } });
    assert.equal(longStart.status, 202);
    const longRun = await waitRun(srv.port, longStart.json.run.id);
    assert.equal(longRun.status, "succeeded");
    assert.equal(longRun.output.text, long);
    const tooLong = await postJson(srv.port, "/api/runs", { pipelineId: pid, inputs: { name: "x".repeat(20001) } });
    assert.equal(tooLong.status, 400);
    const missing = await postJson(srv.port, "/api/runs", { pipelineId: pid, inputs: {} });
    assert.equal(missing.status, 400);
    assert.match(missing.json.error, /Name/);
    const blank = await postJson(srv.port, "/api/runs", { pipelineId: pid, inputs: { name: "   " } });
    assert.equal(blank.status, 400);
    const unknown = await postJson(srv.port, "/api/runs", { pipelineId: "pip_nope", inputs: {} });
    assert.equal(unknown.status, 404);
    await request(srv.port, "DELETE", "/api/pipelines/" + pid);
  });

  await t.test("runs: image pipeline emits an inline svg artifact and DELETE removes it", async () => {
    const img = await postJson(srv.port, "/api/pipelines", { name: "QA image", inputs: [{ key: "prompt", label: "Prompt", type: "text", required: true }], steps: [{ id: "pic", type: "image", title: "Pic", prompt: "{{inputs.prompt}}" }, { id: "out", type: "output", title: "Out", value: "{{steps.pic.artifact}}" }] });
    assert.equal(img.status, 201, img.text);
    const start = await postJson(srv.port, "/api/runs", { pipelineId: img.json.pipeline.id, inputs: { prompt: "sunrise" } });
    assert.equal(start.status, 202, start.text);
    const run = await waitRun(srv.port, start.json.run.id);
    assert.equal(run.status, "succeeded", run.error || "");
    assert.equal(run.output.kind, "image");
    assert.equal(run.output.mime, "image/svg+xml");
    assert.match(run.output.artifactId, /^art_[0-9a-f]{10}$/);
    const art = await request(srv.port, "GET", "/api/artifacts/" + run.output.artifactId);
    assert.equal(art.status, 200);
    assert.match(art.headers["content-type"], /^image\/svg\+xml/);
    assert.match(art.headers["content-disposition"], /^inline; filename="pic\.svg"$/);
    assert.match(String(art.headers["content-security-policy"] || ""), /default-src 'none'/);
    assert.match(art.text, /^<svg/);
    assert.equal(Number(art.headers["content-length"]), art.buf.length);
    const summary = (await request(srv.port, "GET", "/api/runs?pipelineId=" + img.json.pipeline.id)).json.runs[0];
    assert.equal(summary.outputKind, "image");
    assert.equal(summary.outputPreview, "pic.svg");
    const del = await request(srv.port, "DELETE", "/api/runs/" + run.id);
    assert.equal(del.status, 200);
    assert.deepEqual(del.json, { ok: true });
    assert.equal((await request(srv.port, "GET", "/api/runs/" + run.id)).status, 404);
    assert.equal((await request(srv.port, "GET", "/api/artifacts/" + run.output.artifactId)).status, 404, "deleting a run removes its artifact");
    await request(srv.port, "DELETE", "/api/pipelines/" + img.json.pipeline.id);
  });

  await t.test("runs: tts pipeline emits a valid RIFF wav; audio inputs reject non-audio upload ids", async () => {
    const tts = await postJson(srv.port, "/api/pipelines", { name: "QA tts", inputs: [{ key: "say", label: "Say", type: "text", required: true }], steps: [{ id: "spk", type: "tts", title: "Speak", text: "{{inputs.say}}" }, { id: "out", type: "output", title: "Out", value: "{{prev}}" }] });
    assert.equal(tts.status, 201, tts.text);
    const start = await postJson(srv.port, "/api/runs", { pipelineId: tts.json.pipeline.id, inputs: { say: "Hello from QA." } });
    assert.equal(start.status, 202, start.text);
    const run = await waitRun(srv.port, start.json.run.id);
    assert.equal(run.status, "succeeded", run.error || "");
    assert.equal(run.output.kind, "audio");
    assert.equal(run.output.mime, "audio/wav");
    assert.equal(run.steps[0].output.text, "Hello from QA.");
    const art = await request(srv.port, "GET", "/api/artifacts/" + run.output.artifactId);
    assert.equal(art.status, 200);
    assert.match(art.headers["content-type"], /^audio\/wav/);
    assert.match(art.headers["content-disposition"], /^inline; filename="spk\.wav"$/);
    assert.equal(art.buf.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(art.buf.subarray(8, 12).toString("ascii"), "WAVE");
    assert.ok(art.buf.length > 44, "wav payload is not empty");
    assert.equal(art.buf.readUInt32LE(4), art.buf.length - 8, "RIFF size field matches the payload");

    const wav = makeWav();
    const upWav = await request(srv.port, "POST", "/api/uploads?name=memo.wav", { headers: { "Content-Type": "audio/wav" }, body: wav });
    assert.equal(upWav.status, 201, upWav.text);
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
    const upPng = await request(srv.port, "POST", "/api/uploads?name=dot.png", { headers: { "Content-Type": "image/png" }, body: png });
    assert.equal(upPng.status, 201, upPng.text);

    const stt = await postJson(srv.port, "/api/pipelines", { name: "QA stt", inputs: [{ key: "memo", label: "Voice memo", type: "audio", required: true }], steps: [{ id: "hear", type: "stt", title: "Transcribe", audio: "{{inputs.memo}}" }, { id: "out", type: "output", title: "Out", value: "{{prev}}" }] });
    assert.equal(stt.status, 201, stt.text);
    const wrong = await postJson(srv.port, "/api/runs", { pipelineId: stt.json.pipeline.id, inputs: { memo: upPng.json.artifact.id } });
    assert.equal(wrong.status, 400, "image upload id for an audio input must be rejected");
    assert.equal(typeof wrong.json.error, "string");
    const wrongRunArtifact = await postJson(srv.port, "/api/runs", { pipelineId: stt.json.pipeline.id, inputs: { memo: run.output.artifactId } });
    assert.equal(wrongRunArtifact.status, 400, "a run artifact that is not an upload must be rejected");
    const missingUpload = await postJson(srv.port, "/api/runs", { pipelineId: stt.json.pipeline.id, inputs: { memo: "art_0000000000" } });
    assert.equal(missingUpload.status, 400);
    const okStart = await postJson(srv.port, "/api/runs", { pipelineId: stt.json.pipeline.id, inputs: { memo: upWav.json.artifact.id } });
    assert.equal(okStart.status, 202, okStart.text);
    const okRun = await waitRun(srv.port, okStart.json.run.id);
    assert.equal(okRun.status, "succeeded", okRun.error || "");
    assert.equal(okRun.output.kind, "text");
    assert.ok(okRun.output.text.length > 0);
    for (const id of [tts.json.pipeline.id, stt.json.pipeline.id]) await request(srv.port, "DELETE", "/api/pipelines/" + id);
  });

  // Regression: a tts step referenced by artifact id from the output step still yields an audio
  // artifact that is served inline with private caching, and DELETE run removes the audio file too.
  await t.test("runs: tts artifact reference survives output step, caches privately and is deleted with its run", async () => {
    const tts = await postJson(srv.port, "/api/pipelines", { name: "QA tts ref", inputs: [{ key: "say", label: "Say", type: "text", required: true }], steps: [{ id: "spk", type: "tts", title: "Speak", text: "{{inputs.say}}" }, { id: "out", type: "output", title: "Out", value: "{{steps.spk.artifact}}" }] });
    assert.equal(tts.status, 201, tts.text);
    const start = await postJson(srv.port, "/api/runs", { pipelineId: tts.json.pipeline.id, inputs: { say: "Ref check <b>plain</b>" } });
    assert.equal(start.status, 202, start.text);
    const run = await waitRun(srv.port, start.json.run.id);
    assert.equal(run.status, "succeeded", run.error || "");
    assert.equal(run.output.kind, "audio");
    assert.equal(run.output.mime, "audio/wav");
    const art = await request(srv.port, "GET", "/api/artifacts/" + run.output.artifactId);
    assert.equal(art.status, 200);
    assert.equal(art.headers["cache-control"], "private, max-age=3600");
    assert.match(art.headers["content-disposition"], /^inline; filename="spk\.wav"$/);
    assert.equal(art.buf.subarray(0, 4).toString("ascii"), "RIFF");
    const del = await request(srv.port, "DELETE", "/api/runs/" + run.id);
    assert.equal(del.status, 200, del.text);
    assert.equal((await request(srv.port, "GET", "/api/artifacts/" + run.output.artifactId)).status, 404, "audio artifact is removed with its run");
    await request(srv.port, "DELETE", "/api/pipelines/" + tts.json.pipeline.id);
  });

  await t.test("runs: cancel right after start is race tolerant; finished runs answer 409; unknown 404", async () => {
    const cr = await postJson(srv.port, "/api/pipelines", { name: "QA cancel", inputs: [{ key: "say", label: "Say", type: "text", required: true }], steps: [{ id: "spk", type: "tts", title: "Speak", text: "{{inputs.say}}" }, { id: "out", type: "output", title: "Out", value: "{{prev}}" }] });
    assert.equal(cr.status, 201, cr.text);
    const pid = cr.json.pipeline.id;
    let lastId = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const start = await postJson(srv.port, "/api/runs", { pipelineId: pid, inputs: { say: "cancel me immediately " + attempt } });
      assert.equal(start.status, 202, start.text);
      lastId = start.json.run.id;
      const c = await postJson(srv.port, "/api/runs/" + lastId + "/cancel", {});
      if (c.status === 409) {
        // the run finished before the cancel arrived: it must be a succeeded run that refused
        assert.equal(typeof c.json.error, "string");
        const finished = await waitRun(srv.port, lastId);
        assert.equal(finished.status, "succeeded", "only a run that already finished may refuse cancellation");
        continue;
      }
      assert.equal(c.status, 200, c.text);
      assert.ok(["queued", "running", "cancelled", "succeeded"].includes(c.json.run.status), "cancel response status " + c.json.run.status);
      const final = await waitRun(srv.port, lastId);
      assert.ok(["cancelled", "succeeded"].includes(final.status), "final status " + final.status);
      if (final.status === "cancelled") {
        assert.ok(final.steps.every((s) => s.status === "cancelled" || s.status === "done"), "cancelled run steps are cancelled/done");
        assert.equal(final.output, null);
      }
    }
    // whatever the race produced, cancelling a finished run afterwards answers 409
    const settled = await waitRun(srv.port, lastId);
    assert.ok(["succeeded", "cancelled"].includes(settled.status));
    const late = await postJson(srv.port, "/api/runs/" + lastId + "/cancel", {});
    assert.equal(late.status, 409);
    assert.equal(typeof late.json.error, "string");
    const unknown = await postJson(srv.port, "/api/runs/run_nope/cancel", {});
    assert.equal(unknown.status, 404);
    await request(srv.port, "DELETE", "/api/pipelines/" + pid);
  });

  await t.test("runs: limit, pipelineId filters and summary shape", async () => {
    const a = await postJson(srv.port, "/api/pipelines", VALID_PIPELINE);
    const b = await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, name: "QA filter B" });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    const pidA = a.json.pipeline.id;
    const pidB = b.json.pipeline.id;
    for (let i = 0; i < 3; i++) assert.equal((await postJson(srv.port, "/api/runs", { pipelineId: pidA, inputs: { name: "alpha " + i } })).status, 202);
    for (let i = 0; i < 2; i++) assert.equal((await postJson(srv.port, "/api/runs", { pipelineId: pidB, inputs: { name: "beta " + i } })).status, 202);
    const all = await request(srv.port, "GET", "/api/runs");
    assert.equal(all.status, 200);
    assert.ok(all.json.runs.length >= 5);
    for (const r of all.json.runs) {
      for (const key of ["id", "pipelineId", "pipelineName", "status", "createdAt", "startedAt", "endedAt", "durationMs", "inputPreview", "outputKind", "outputPreview"]) {
        assert.ok(key in r, "RunSummary key " + key);
      }
      assert.equal("inputs" in r, false);
      assert.equal("steps" in r, false);
    }
    for (let i = 1; i < all.json.runs.length; i++) assert.ok(all.json.runs[i - 1].createdAt >= all.json.runs[i].createdAt, "newest first");
    const two = await request(srv.port, "GET", "/api/runs?limit=2");
    assert.equal(two.json.runs.length, 2);
    assert.deepEqual(two.json.runs.map((r) => r.id), all.json.runs.slice(0, 2).map((r) => r.id));
    const capped = await request(srv.port, "GET", "/api/runs?limit=500");
    assert.equal(capped.status, 200);
    assert.ok(capped.json.runs.length <= 100, "limit is capped at 100");
    assert.equal((await request(srv.port, "GET", "/api/runs?limit=abc")).status, 400);
    const onlyB = await request(srv.port, "GET", "/api/runs?pipelineId=" + pidB);
    assert.equal(onlyB.status, 200);
    assert.ok(onlyB.json.runs.length >= 2);
    assert.ok(onlyB.json.runs.every((r) => r.pipelineId === pidB));
    const onlyA = await request(srv.port, "GET", "/api/runs?pipelineId=" + pidA);
    assert.ok(onlyA.json.runs.length >= 3 && onlyA.json.runs.every((r) => r.pipelineId === pidA));
    const none = await request(srv.port, "GET", "/api/runs?pipelineId=pip_nope");
    assert.equal(none.status, 200);
    assert.deepEqual(none.json.runs, []);
    const combo = await request(srv.port, "GET", `/api/runs?limit=1&pipelineId=${pidB}`);
    assert.equal(combo.json.runs.length, 1);
    assert.equal(combo.json.runs[0].pipelineId, pidB);
    await request(srv.port, "DELETE", "/api/pipelines/" + pidA);
    await request(srv.port, "DELETE", "/api/pipelines/" + pidB);
  });

  // Regression (F-06, fixed): inputs can declare a `default`, and POST /api/runs applies it
  // when an optional text input is omitted or blank.
  // Regression (F-06, fixed): inputs can declare a `default`; POST /api/runs applies it when an
  // optional text input is omitted or blank.
  await t.test(
    "runs: omitted optional text input falls back to its declared default",
    async () => {
      const cr = await postJson(srv.port, "/api/pipelines", { name: "QA default", inputs: [{ key: "tone", label: "Tone", type: "text", required: false, default: "calm" }], steps: [{ id: "tpl", type: "template", title: "T", template: "[{{inputs.tone}}]" }, { id: "out", type: "output", title: "O", value: "{{steps.tpl}}" }] });
      assert.equal(cr.status, 201, cr.text);
      const start = await postJson(srv.port, "/api/runs", { pipelineId: cr.json.pipeline.id, inputs: {} });
      assert.equal(start.status, 202, start.text);
      const run = await waitRun(srv.port, start.json.run.id);
      assert.equal(run.status, "succeeded");
      assert.equal(run.output.text, "[calm]");
      await request(srv.port, "DELETE", "/api/pipelines/" + cr.json.pipeline.id);
    }
  );

  await t.test("sse: hello event and full run events for a new run", async () => {
    const events = [];
    let upstream = null;
    const stream = http.request({ host: "127.0.0.1", port: srv.port, path: "/api/stream", method: "GET", agent: false }, (res) => {
      upstream = res;
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const m = /^event: (.+)$/m.exec(block);
          const d = /^data: (.+)$/m.exec(block);
          if (m) events.push({ event: m[1], data: d ? d[1] : null });
        }
      });
    });
    stream.on("error", () => {});
    stream.end();
    try {
      for (let i = 0; i < 80 && !events.some((e) => e.event === "hello"); i++) await new Promise((z) => setTimeout(z, 25));
      assert.ok(upstream, "stream connected");
      assert.equal(upstream.statusCode, 200);
      assert.match(String(upstream.headers["content-type"]), /^text\/event-stream; charset=utf-8/);
      const hello = events.find((e) => e.event === "hello");
      assert.ok(hello, "hello event arrives on connect");
      const helloData = JSON.parse(hello.data);
      assert.equal(helloData.mode, "demo");
      assert.match(helloData.version, /^\d+\.\d+\.\d+/);

      const cr = await postJson(srv.port, "/api/pipelines", VALID_PIPELINE);
      assert.equal(cr.status, 201);
      const start = await postJson(srv.port, "/api/runs", { pipelineId: cr.json.pipeline.id, inputs: { name: "sse probe" } });
      assert.equal(start.status, 202, start.text);
      const done = await waitRun(srv.port, start.json.run.id);
      assert.equal(done.status, "succeeded");
      const mine = () => events.filter((e) => e.event === "run" && e.data && JSON.parse(e.data).id === done.id).map((e) => JSON.parse(e.data));
      for (let i = 0; i < 80; i++) {
        const seen = mine();
        if (seen.length && ["succeeded", "failed", "cancelled"].includes(seen[seen.length - 1].status)) break;
        await new Promise((z) => setTimeout(z, 25));
      }
      const runEvents = mine();
      assert.ok(runEvents.length >= 3, "queued, intermediate and final run events (saw " + runEvents.length + ")");
      assert.equal(runEvents[0].status, "queued");
      assert.equal(runEvents[runEvents.length - 1].status, "succeeded");
      for (const r of runEvents) {
        assert.ok(Array.isArray(r.steps) && r.steps.length === 2);
        assert.equal(typeof r.inputs, "object");
        assert.ok("output" in r);
      }
      assert.deepEqual(runEvents[runEvents.length - 1], done, "final SSE run event equals GET /api/runs/:id");
      await request(srv.port, "DELETE", "/api/pipelines/" + cr.json.pipeline.id);
    } finally {
      stream.destroy();
    }
  });

  await t.test("runs: starter pipelines all succeed on demo engines", async () => {
    const st = await request(srv.port, "GET", "/api/state");
    const starters = st.json.pipelines.filter((p) => p.builtin);
    assert.equal(starters.length, 5);
    const up = await request(srv.port, "POST", "/api/uploads?name=" + encodeURIComponent("team sync memo.wav"), { headers: { "Content-Type": "audio/wav" }, body: makeWav(800) });
    assert.equal(up.status, 201, up.text);
    const values = {
      question: "Why does SQLite use a write-ahead log?",
      notes: "- ship the patch panel\n- TODO: write docs\nSarah will review the cables by Friday.\nWe need to test the audio jack.",
      memo: up.json.artifact.id,
      message: "Hey, can you send me the Q3 numbers before Monday? Thanks!",
      idea: "A quiet lighthouse on a cliff at dawn",
    };
    for (const p of starters) {
      const inputs = {};
      for (const i of p.inputs) inputs[i.key] = values[i.key] !== undefined ? values[i.key] : "hello";
      const start = await postJson(srv.port, "/api/runs", { pipelineId: p.id, inputs });
      assert.equal(start.status, 202, p.name + ": " + start.text);
      const run = await waitRun(srv.port, start.json.run.id);
      assert.equal(run.status, "succeeded", p.name + ": " + run.error);
      assert.ok(["text", "image", "audio"].includes(run.output.kind), p.name);
      assert.equal(run.steps[run.steps.length - 1].status, "done", p.name);
      assert.equal(run.steps[run.steps.length - 1].type, "output", p.name);
      await request(srv.port, "DELETE", "/api/runs/" + run.id);
    }
  });

  // Runner failure modes: a bad audio reference or an empty prompt fails the step with a short
  // message (no stack), skips the remaining steps, and never crashes the server.
  await t.test("runs: failing steps report a short error, skip the rest, and keep the server up", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
    const upPng = await request(srv.port, "POST", "/api/uploads?name=dot.png", { headers: { "Content-Type": "image/png" }, body: png });
    assert.equal(upPng.status, 201, upPng.text);
    const badStt = await postJson(srv.port, "/api/pipelines", { name: "QA bad stt", inputs: [], steps: [{ id: "hear", type: "stt", title: "Hear", audio: upPng.json.artifact.id }, { id: "out", type: "output", title: "Out", value: "{{prev}}" }] });
    assert.equal(badStt.status, 201, badStt.text);
    const s1 = await postJson(srv.port, "/api/runs", { pipelineId: badStt.json.pipeline.id, inputs: {} });
    assert.equal(s1.status, 202, s1.text);
    const r1 = await waitRun(srv.port, s1.json.run.id);
    assert.equal(r1.status, "failed");
    assert.equal(typeof r1.error, "string");
    assert.ok(r1.error.length > 0 && r1.error.length <= 400);
    assert.equal(/\n\s+at /.test(r1.error), false, "no stack trace in the error");
    assert.deepEqual(r1.steps.map((s) => s.status), ["failed", "skipped"]);
    await request(srv.port, "DELETE", "/api/runs/" + r1.id);
    await request(srv.port, "DELETE", "/api/pipelines/" + badStt.json.pipeline.id);

    const emptyTts = await postJson(srv.port, "/api/pipelines", { name: "QA empty tts", inputs: [], steps: [{ id: "voice", type: "tts", title: "Voice", text: "{{prev}}" }, { id: "out", type: "output", title: "Out", value: "{{prev}}" }] });
    assert.equal(emptyTts.status, 201, emptyTts.text);
    const s2 = await postJson(srv.port, "/api/runs", { pipelineId: emptyTts.json.pipeline.id, inputs: {} });
    assert.equal(s2.status, 202, s2.text);
    const r2 = await waitRun(srv.port, s2.json.run.id);
    assert.equal(r2.status, "failed");
    assert.match(r2.error, /Nothing to read aloud\./);
    assert.deepEqual(r2.steps.map((s) => s.status), ["failed", "skipped"]);

    const emptyImg = await postJson(srv.port, "/api/pipelines", { name: "QA empty img", inputs: [], steps: [{ id: "pic", type: "image", title: "Pic", prompt: "{{prev}}" }, { id: "out", type: "output", title: "Out", value: "{{prev}}" }] });
    assert.equal(emptyImg.status, 201, emptyImg.text);
    const s3 = await postJson(srv.port, "/api/runs", { pipelineId: emptyImg.json.pipeline.id, inputs: {} });
    assert.equal(s3.status, 202, s3.text);
    const r3 = await waitRun(srv.port, s3.json.run.id);
    assert.equal(r3.status, "failed");
    assert.deepEqual(r3.steps.map((s) => s.status), ["failed", "skipped"]);

    for (const r of [r2, r3]) await request(srv.port, "DELETE", "/api/runs/" + r.id);
    for (const p of [emptyTts, emptyImg]) await request(srv.port, "DELETE", "/api/pipelines/" + p.json.pipeline.id);
    assert.equal((await request(srv.port, "GET", "/api/healthz")).status, 200, "server still healthy");
  });

  // Regression (F-08, fixed): RunSummary.inputPreview for an uploaded input is the artifact name
  // instead of the artifact name (SPEC §8: first text input or artifact name, <= 80 chars).
  await t.test(
    "runs: inputPreview for a file input is the artifact name",
    async () => {
      const up = await request(srv.port, "POST", "/api/uploads?name=" + encodeURIComponent("voice memo.wav"), { headers: { "Content-Type": "audio/wav" }, body: makeWav(800) });
      assert.equal(up.status, 201, up.text);
      const stt = await postJson(srv.port, "/api/pipelines", { name: "QA preview", inputs: [{ key: "memo", label: "Memo", type: "audio", required: true }], steps: [{ id: "hear", type: "stt", title: "Hear", audio: "{{inputs.memo}}" }, { id: "out", type: "output", title: "Out", value: "{{prev}}" }] });
      assert.equal(stt.status, 201, stt.text);
      const start = await postJson(srv.port, "/api/runs", { pipelineId: stt.json.pipeline.id, inputs: { memo: up.json.artifact.id } });
      assert.equal(start.status, 202, start.text);
      const run = await waitRun(srv.port, start.json.run.id);
      const list = await request(srv.port, "GET", "/api/runs?pipelineId=" + stt.json.pipeline.id);
      assert.equal(list.json.runs[0].inputPreview, "voice memo.wav");
      await request(srv.port, "DELETE", "/api/runs/" + run.id);
      await request(srv.port, "DELETE", "/api/pipelines/" + stt.json.pipeline.id);
    }
  );

  // Regression (F-13): SPEC §8 defines EngineWithStatus as exactly
  // Regression (F-13, fixed): the store mapper also returns `createdAt`, which used to leak
  // into /api/state, /api/engines and every single-engine response. The public EngineWithStatus
  // view is exactly the SPEC keys.
  await t.test("engines: EngineWithStatus exposes exactly the SPEC keys (no createdAt)", async () => {
    const keys = ["config", "enabled", "id", "kind", "name", "status", "url"];
    const state = await request(srv.port, "GET", "/api/state");
    for (const e of state.json.engines) assert.deepEqual(Object.keys(e).sort(), keys);
    const list = await request(srv.port, "GET", "/api/engines");
    for (const e of list.json.engines) assert.equal("createdAt" in e, false, "GET /api/engines returned createdAt");
    const created = await postJson(srv.port, "/api/engines", { kind: "stt", name: "QA keys" });
    try {
      assert.equal(created.status, 201, created.text);
      assert.deepEqual(Object.keys(created.json.engine).sort(), keys);
      const id = created.json.engine.id;
      const patched = await request(srv.port, "PATCH", "/api/engines/" + id, { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "QA keys renamed" }) });
      assert.equal(patched.status, 200, patched.text);
      assert.deepEqual(Object.keys(patched.json.engine).sort(), keys);
      const got = await request(srv.port, "GET", "/api/engines/" + id);
      assert.equal(got.status, 200, got.text);
      assert.deepEqual(Object.keys(got.json.engine).sort(), keys);
      const refreshed = await request(srv.port, "POST", "/api/engines/" + id + "/refresh");
      assert.equal(refreshed.status, 200, refreshed.text);
      assert.deepEqual(Object.keys(refreshed.json.engine).sort(), keys);
    } finally {
      if (created.json && created.json.engine) await request(srv.port, "DELETE", "/api/engines/" + created.json.engine.id);
    }
  });

// Regression (F-14, fixed): SPEC §8 / §10 seed the demo engine as {kind:"demo", name:"Demo engines",
// url:"", config:{defaultModel:""}}.
await t.test(
  "engines: seeded demo engine carries the SPEC config {defaultModel: \"\"}",
  async () => {
    for (const route of ["/api/state", "/api/engines"]) {
      const res = await request(srv.port, "GET", route);
      const demo = res.json.engines.find((e) => e.kind === "demo");
      assert.ok(demo, "seeded demo engine on " + route);
      assert.deepEqual(demo.config, { defaultModel: "" }, route + " demo config");
    }
  }
);

// Regression (F-09, fixed): wrong JSON types used to be coerced instead of rejected:
  // {id: null} -> id "null", {id: true} -> id "true", {key: null} -> key "null",
  // {label: null} -> label = key, required: "false" -> required: true, temperature: true -> 1,
  // "2" -> 2, " 1 " -> 1, maxTokens: "100" -> 100, width: "256" -> 256, seed: "5" -> 5,
  // image steps: "5" -> 5; PATCH /api/engines/:id {enabled: "false"} / {"0"} -> true,
  // {name: 7} -> name "7". SPEC §8 lists the field types. Expected: 400 for every variant.
  await t.test(
    "pipelines: wrong JSON types for key/label/required/temperature/maxTokens/width/seed/steps are rejected with 400",
    async () => {
      assert.equal((await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, inputs: [{ key: null, label: "A", type: "text", required: false }] })).status, 400);
      assert.equal((await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, inputs: [{ key: "a", label: null, type: "text", required: false }] })).status, 400);
      assert.equal((await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, steps: [...VALID_PIPELINE.steps, { id: null, type: "output", title: "X", value: "x" }] })).status, 400);
      assert.equal((await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, steps: [{ id: true, type: "output", title: "X", value: "x" }] })).status, 400);
      assert.equal((await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, steps: [{ id: "l", type: "llm", title: "L", prompt: "hi", temperature: true }] })).status, 400);
      assert.equal((await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, steps: [{ id: "l", type: "llm", title: "L", prompt: "hi", temperature: "2" }] })).status, 400);
      assert.equal((await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, steps: [{ id: "l", type: "llm", title: "L", prompt: "hi", maxTokens: "100" }] })).status, 400);
      assert.equal((await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, inputs: [{ key: "a", label: "A", type: "text", required: "false" }] })).status, 400);
      const img = await postJson(srv.port, "/api/pipelines", { ...VALID_PIPELINE, steps: [{ id: "p", type: "image", title: "P", prompt: "hi", width: "256", seed: "5", steps: "5" }] });
      assert.equal(img.status, 400, img.text.slice(0, 120));
      const eng = await postJson(srv.port, "/api/engines", { kind: "stt", name: "QA coerce" });
      assert.equal(eng.status, 201, eng.text);
      try {
        assert.equal((await request(srv.port, "PATCH", "/api/engines/" + eng.json.engine.id, { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: "false" }) })).status, 400);
        assert.equal((await request(srv.port, "PATCH", "/api/engines/" + eng.json.engine.id, { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: "0" }) })).status, 400);
        assert.equal((await request(srv.port, "PATCH", "/api/engines/" + eng.json.engine.id, { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: 7 }) })).status, 400);
      } finally {
        await request(srv.port, "DELETE", "/api/engines/" + eng.json.engine.id);
      }
    }
  );

  // Regression (F-10, fixed): SPEC §8 allows voice/language/model/engine up to 80 characters.
  await t.test(
    "pipelines: stt language accepts up to 80 characters",
    async () => {
      const sttWith = (language) => ({ ...VALID_PIPELINE, steps: [{ id: "hear", type: "stt", title: "Hear", audio: "{{prev}}", language }] });
      for (const language of ["en-US", "x".repeat(17), "x".repeat(80)]) {
        const r = await postJson(srv.port, "/api/pipelines", sttWith(language));
        assert.equal(r.status, 201, `language length ${language.length} -> ${r.status} ${r.text.slice(0, 120)}`);
        await request(srv.port, "DELETE", "/api/pipelines/" + r.json.pipeline.id);
      }
      const tooLong = await postJson(srv.port, "/api/pipelines", sttWith("x".repeat(81)));
      assert.equal(tooLong.status, 400);
    }
  );

  // Regression (F-11, fixed): readJsonBody() parses the media type and accepts only `application/json`
  // (with optional parameters such as charset), so `text/application/json`, `application/json-patch+json`,
  // `application/jsonx` and `text/plain; x=application/json` are all 415. SPEC §8: JSON endpoints take
  // JSON, anything else is 415.
  await t.test(
    "body: non-JSON content types are rejected with 415 even when they contain the substring application/json",
    async () => {
      for (const ct of ["text/application/json", "application/json-patch+json", "application/jsonx", "text/plain; x=application/json", "application/json-patch+json; charset=utf-8"]) {
        const r = await request(srv.port, "POST", "/api/pipelines", { headers: { "Content-Type": ct }, body: JSON.stringify({ ...VALID_PIPELINE, name: "QA ct" }) });
        assert.equal(r.status, 415, `${ct} -> ${r.status} ${r.text.slice(0, 80)}`);
      }
    }
  );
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
