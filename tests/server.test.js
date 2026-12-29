"use strict";

// HTTP API contract tests for src/server.js (docs/SPEC.md §8), run against a demo
// server on an ephemeral port with a fresh temporary data directory.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const {
  hasServer,
  runnerLoaded,
  skipWithoutRunner,
  loadServerModule,
  startServer,
  makeTempDir,
  safeRm,
  request,
  get,
  post,
  put,
  patch,
  del,
  rawRequest,
  postRaw,
  pollRun,
  openSse,
  fillInputs,
  requiresUpload,
  makeWav,
  sleep,
  waitFor,
} = require("./helpers.js");

const serverReady = hasServer();
const skip = serverReady ? false : "src/server.js (createJackfield) is not available yet";

const PIPELINE_ID_RE = /^pip_[0-9a-f]{10}$/;
const ENGINE_ID_RE = /^eng_[0-9a-f]{10}$/;
const RUN_ID_RE = /^run_[0-9a-f]{10}$/;
const ARTIFACT_ID_RE = /^art_[0-9a-f]{10}$/;
const DEMO_MODELS = ["demo-text-1", "demo-whisper-1", "demo-speech-1", "demo-canvas-1"];
const QUESTION = "What makes a quiet workbench pleasant to use every day?";

function samplePipeline(over = {}) {
  return {
    name: "Echo bench",
    description: "A template wired straight into an output step.",
    inputs: [{ key: "topic", label: "Topic", type: "text", required: true }],
    steps: [
      { id: "note", type: "template", template: "Note: {{inputs.topic}}" },
      { id: "result", type: "output", value: "{{prev}}" },
    ],
    ...over,
  };
}

function quickLlmPipeline(over = {}) {
  return {
    name: "Quick question",
    description: "One language-model step.",
    inputs: [{ key: "question", label: "Question", type: "text", required: true }],
    steps: [{ id: "answer", type: "llm", prompt: "{{inputs.question}}" }],
    ...over,
  };
}

describe("jackfield server (demo mode)", { skip }, () => {
  let srv;
  const ctx = {};

  before(async () => {
    srv = await startServer();
    const res = await post(srv.base, "/api/pipelines", quickLlmPipeline());
    assert.equal(res.status, 201, `could not create quick pipeline: ${res.text}`);
    ctx.quickPipeline = res.json.pipeline;
  });

  after(async () => {
    if (srv) await srv.close();
  });

  // ---------- health & state ----------

  test("GET /api/healthz returns the service identity", async () => {
    const res = await get(srv.base, "/api/healthz");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /application\/json/);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.name, "jackfield");
    assert.equal(typeof res.json.version, "string");
    assert.ok(res.json.version.length > 0);
  });

  test("GET /api/state describes demo mode, the seeded engine, starters and runs", async () => {
    const res = await get(srv.base, "/api/state");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /application\/json/);
    const s = res.json;
    assert.equal(typeof s.meta, "object");
    assert.equal(s.meta.mode, "demo");
    assert.equal(s.meta.demo, true);
    assert.equal(s.meta.name, "jackfield");
    assert.equal(typeof s.meta.version, "string");

    assert.ok(Array.isArray(s.engines), "engines must be an array");
    const demo = s.engines.find((e) => e.kind === "demo");
    assert.ok(demo, "state should include the seeded demo engine");
    assert.equal(demo.enabled, true);
    assert.ok(demo.status && typeof demo.status === "object");
    assert.equal(demo.status.online, true, "demo engine must be online");
    assert.ok(Array.isArray(demo.status.models), "demo engine status.models must be an array");
    assert.ok(demo.status.models.length >= 4, `expected 4+ demo models, got ${demo.status.models.length}`);
    const modelIds = demo.status.models.map((m) => m && m.id).filter(Boolean);
    for (const m of DEMO_MODELS) assert.ok(modelIds.includes(m), `demo engine is missing model ${m}`);
    assert.equal(typeof demo.status.checkedAt, "string");
    assert.equal(demo.name, "Demo engines", "the seeded demo engine keeps its starter name");
    assert.equal(demo.url, "", "demo engines never carry a URL");
    assert.deepEqual(demo.config, { defaultModel: "" }, "the seeded demo engine config matches the contract");
    assert.deepEqual(
      Object.keys(demo).sort(),
      ["config", "enabled", "id", "kind", "name", "status", "url"],
      "engine views expose exactly the EngineWithStatus keys"
    );
    assert.deepEqual(
      Object.keys(demo.status).sort(),
      ["checkedAt", "error", "models", "online"],
      "engine status exposes exactly online, models, checkedAt and error"
    );
    assert.ok(!res.text.includes("dataDir") && !res.text.includes(srv.dataDir), "state must not leak the data directory path");

    assert.ok(Array.isArray(s.pipelines), "pipelines must be an array");
    assert.ok(s.pipelines.length >= 5, `expected at least 5 starter pipelines, got ${s.pipelines.length}`);
    assert.ok(Array.isArray(s.runs), "runs must be an array");
    ctx.starters = s.pipelines;
  });

  // ---------- pipelines CRUD ----------

  test("pipelines: create, read, update, duplicate, delete", async () => {
    const created = await post(srv.base, "/api/pipelines", samplePipeline({ builtin: true }));
    assert.equal(created.status, 201, created.text);
    const p = created.json.pipeline;
    assert.match(p.id, PIPELINE_ID_RE);
    assert.equal(p.name, "Echo bench");
    assert.equal(p.description, "A template wired straight into an output step.");
    assert.equal(p.builtin, false, "builtin must be server-controlled and ignored from clients");
    assert.equal(p.inputs.length, 1);
    assert.equal(p.inputs[0].key, "topic");
    assert.equal(p.inputs[0].type, "text");
    assert.equal(p.inputs[0].required, true);
    assert.equal(p.steps.length, 2);
    assert.equal(p.steps[0].id, "note");
    assert.equal(p.steps[0].type, "template");
    assert.equal(p.steps[1].id, "result");
    assert.equal(p.steps[1].type, "output");
    assert.equal(typeof p.createdAt, "string");
    assert.equal(typeof p.updatedAt, "string");
    assert.ok(!Number.isNaN(Date.parse(p.createdAt)));

    const fetched = await get(srv.base, `/api/pipelines/${p.id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.pipeline.id, p.id);

    const list = await get(srv.base, "/api/pipelines");
    assert.equal(list.status, 200);
    assert.ok(list.json.pipelines.some((x) => x.id === p.id));

    const updated = await put(srv.base, `/api/pipelines/${p.id}`, {
      name: "Echo bench v2",
      description: "Now with a second template step.",
      inputs: [{ key: "topic", label: "Topic", type: "text", required: true, placeholder: "Type here" }],
      steps: [
        { id: "note", type: "template", template: "Note: {{inputs.topic}}" },
        { id: "sign", type: "template", template: "— bench" },
        { id: "result", type: "output", value: "{{prev}}" },
      ],
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.json.pipeline.id, p.id);
    assert.equal(updated.json.pipeline.name, "Echo bench v2");
    assert.equal(updated.json.pipeline.steps.length, 3);
    const reread = await get(srv.base, `/api/pipelines/${p.id}`);
    assert.equal(reread.json.pipeline.name, "Echo bench v2");
    assert.equal(reread.json.pipeline.steps.length, 3);

    const dup = await post(srv.base, `/api/pipelines/${p.id}/duplicate`, {});
    assert.equal(dup.status, 201, dup.text);
    assert.match(dup.json.pipeline.id, PIPELINE_ID_RE);
    assert.notEqual(dup.json.pipeline.id, p.id);
    assert.equal(dup.json.pipeline.steps.length, 3);
    assert.equal(dup.json.pipeline.builtin, false);

    const removed = await del(srv.base, `/api/pipelines/${p.id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.json.ok, true);
    const gone = await get(srv.base, `/api/pipelines/${p.id}`);
    assert.equal(gone.status, 404);
    assert.equal(typeof gone.json.error, "string");
    const removedAgain = await del(srv.base, `/api/pipelines/${p.id}`);
    assert.equal(removedAgain.status, 404);
    await del(srv.base, `/api/pipelines/${dup.json.pipeline.id}`);

    const unknown = await get(srv.base, "/api/pipelines/pip_0000000000");
    assert.equal(unknown.status, 404);
    assert.equal(typeof unknown.json.error, "string");
    const unknownPut = await put(srv.base, "/api/pipelines/pip_0000000000", samplePipeline());
    assert.equal(unknownPut.status, 404);
    const unknownDup = await post(srv.base, "/api/pipelines/pip_0000000000/duplicate", {});
    assert.equal(unknownDup.status, 404);
    assert.equal(typeof unknownDup.json.error, "string");
  });

  test("pipelines: PUT merges partial updates and unknown fields are dropped at every level", async () => {
    const created = await post(srv.base, "/api/pipelines", {
      ...samplePipeline({ name: "Partial bench" }),
      id: "pip_00000000ff",
      owner: "mallory",
      createdAt: "1999-01-01T00:00:00.000Z",
    });
    assert.equal(created.status, 201, created.text);
    const p = created.json.pipeline;
    try {
      assert.notEqual(p.id, "pip_00000000ff", "client-supplied ids are ignored");
      assert.equal(p.owner, undefined);
      assert.notEqual(p.createdAt, "1999-01-01T00:00:00.000Z");

      const full = await post(srv.base, "/api/pipelines", {
        name: "Shapes bench",
        description: "",
        inputs: [{ key: "topic", label: "Topic", type: "text", required: true, junk: "x", onclick: "alert(1)" }],
        steps: [
          { id: "note", type: "template", template: "{{inputs.topic}}", prompt: "ignored", width: 4096, junk: true, onclick: "alert(1)" },
          { id: "result", type: "output", value: "{{prev}}", script: "<script>" },
        ],
        junk: { nested: true },
      });
      assert.equal(full.status, 201, full.text);
      const shaped = full.json.pipeline;
      assert.deepEqual(Object.keys(shaped.inputs[0]).sort(), ["default", "key", "label", "placeholder", "required", "type"]);
      assert.deepEqual(Object.keys(shaped.steps[0]).sort(), ["engine", "id", "model", "template", "title", "type"]);
      assert.deepEqual(Object.keys(shaped.steps[1]).sort(), ["engine", "id", "model", "title", "type", "value"]);
      assert.equal(shaped.junk, undefined);
      await del(srv.base, `/api/pipelines/${shaped.id}`);

      // PUT with only a name keeps inputs, steps and description.
      const renamed = await put(srv.base, `/api/pipelines/${p.id}`, { name: "Partial bench renamed", builtin: true, junk: 1 });
      assert.equal(renamed.status, 200, renamed.text);
      assert.equal(renamed.json.pipeline.name, "Partial bench renamed");
      assert.equal(renamed.json.pipeline.builtin, false);
      assert.deepEqual(renamed.json.pipeline.steps, p.steps);
      assert.deepEqual(renamed.json.pipeline.inputs, p.inputs);
      assert.equal(renamed.json.pipeline.description, p.description);
      assert.equal(renamed.json.pipeline.createdAt, p.createdAt);
      assert.equal(renamed.json.pipeline.junk, undefined);

      // PUT with steps only keeps the stored name.
      const restep = await put(srv.base, `/api/pipelines/${p.id}`, {
        steps: [
          { id: "note", type: "template", template: "Hi {{inputs.topic}}" },
          { id: "result", type: "output", value: "{{prev}}" },
        ],
      });
      assert.equal(restep.status, 200, restep.text);
      assert.equal(restep.json.pipeline.name, "Partial bench renamed");
      assert.equal(restep.json.pipeline.steps[0].template, "Hi {{inputs.topic}}");
    } finally {
      await del(srv.base, `/api/pipelines/${p.id}`);
    }
  });

  test("pipelines: validation rejects bad input with 400", async () => {
    const cases = [
      ["bad step type", samplePipeline({ steps: [{ id: "a", type: "laser", prompt: "x" }] })],
      [
        "duplicate step id",
        samplePipeline({
          steps: [
            { id: "a", type: "template", template: "x" },
            { id: "a", type: "output", value: "{{prev}}" },
          ],
        }),
      ],
      ["bad input key", samplePipeline({ inputs: [{ key: "Topic-1", label: "Topic", type: "text", required: true }] })],
      ["bad step id", samplePipeline({ steps: [{ id: "Step 1", type: "template", template: "x" }] })],
      ["empty steps", samplePipeline({ steps: [] })],
      ["empty name", samplePipeline({ name: "" })],
      [
        "prompt over 8000 chars",
        samplePipeline({ steps: [{ id: "a", type: "llm", prompt: "x".repeat(8001) }] }),
      ],
      [
        "negative temperature",
        samplePipeline({ steps: [{ id: "a", type: "llm", prompt: "hi", temperature: -0.1 }] }),
      ],
      [
        "temperature above 2",
        samplePipeline({ steps: [{ id: "a", type: "llm", prompt: "hi", temperature: 2.5 }] }),
      ],
      [
        "width out of range",
        samplePipeline({ steps: [{ id: "a", type: "image", prompt: "hi", width: 32 }] }),
      ],
      [
        "template step over 8000 chars",
        samplePipeline({ steps: [{ id: "a", type: "template", template: "y".repeat(8001) }] }),
      ],
      [
        "engine kind that cannot serve the step type",
        samplePipeline({ steps: [{ id: "a", type: "llm", prompt: "hi", engine: "tts" }] }),
        /engine/i,
      ],
      [
        "maxTokens not a whole number",
        samplePipeline({ steps: [{ id: "a", type: "llm", prompt: "hi", maxTokens: 100.5 }] }),
        /maxTokens/i,
      ],
      [
        "temperature not a number",
        samplePipeline({ steps: [{ id: "a", type: "llm", prompt: "hi", temperature: "warm" }] }),
        /temperature/i,
      ],
      [
        "image steps over 150",
        samplePipeline({ steps: [{ id: "a", type: "image", prompt: "hi", steps: 151 }] }),
        /steps/i,
      ],
      [
        "seed over 2147483647",
        samplePipeline({ steps: [{ id: "a", type: "image", prompt: "hi", seed: 2147483648 }] }),
        /seed/i,
      ],
      [
        "voice over 80 chars",
        samplePipeline({ steps: [{ id: "a", type: "tts", text: "hi", voice: "v".repeat(81) }] }),
        /voice/i,
      ],
      [
        "model over 80 chars",
        samplePipeline({ steps: [{ id: "a", type: "llm", prompt: "hi", model: "m".repeat(81) }] }),
        /model/i,
      ],
    ];
    for (const [label, body, pattern] of cases) {
      const res = await post(srv.base, "/api/pipelines", body);
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${res.text.slice(0, 200)}`);
      assert.equal(typeof res.json.error, "string", `${label}: error must be a JSON {error}`);
      assert.ok(res.json.error.length > 0);
      if (pattern) assert.match(res.json.error, pattern, `${label}: unexpected message "${res.json.error}"`);
    }

    // Boundaries that must be accepted.
    const okTemp = await post(
      srv.base,
      "/api/pipelines",
      samplePipeline({ name: "Boundary ok", steps: [{ id: "a", type: "llm", prompt: "x".repeat(8000), temperature: 2 }] })
    );
    assert.equal(okTemp.status, 201, `8000-char prompt and temperature 2 should be accepted: ${okTemp.text.slice(0, 200)}`);
    await del(srv.base, `/api/pipelines/${okTemp.json.pipeline.id}`);

    // Invalid update is rejected and leaves the stored pipeline untouched.
    const created = await post(srv.base, "/api/pipelines", samplePipeline({ name: "Keep me" }));
    assert.equal(created.status, 201);
    const id = created.json.pipeline.id;
    const bad = await put(srv.base, `/api/pipelines/${id}`, samplePipeline({ name: "Broken", steps: [{ id: "a", type: "nope" }] }));
    assert.equal(bad.status, 400);
    const still = await get(srv.base, `/api/pipelines/${id}`);
    assert.equal(still.json.pipeline.name, "Keep me");
    await del(srv.base, `/api/pipelines/${id}`);

    // Oversized JSON body is refused before validation.
    const huge = JSON.stringify(samplePipeline({ description: "z".repeat(600 * 1024) }));
    const big = await postRaw(srv.port, "/api/pipelines", huge, { "content-type": "application/json" });
    assert.equal(big.status, 413, `expected 413 for a 600 KB JSON body, got ${big.status}`);
  });

  test("mutating endpoints reject invalid request bodies with JSON errors", async () => {
    const before = await get(srv.base, "/api/pipelines");
    const countBefore = before.json.pipelines.length;

    const invalidJson = await request(srv.base, "POST", "/api/pipelines", {
      body: "{not json",
      headers: { "content-type": "application/json" },
    });
    assert.equal(invalidJson.status, 400, invalidJson.text.slice(0, 160));
    assert.match(invalidJson.headers.get("content-type") || "", /application\/json/);
    assert.equal(typeof invalidJson.json.error, "string");

    const wrongType = await request(srv.base, "POST", "/api/pipelines", {
      body: JSON.stringify(samplePipeline()),
      headers: { "content-type": "text/plain" },
    });
    assert.equal(wrongType.status, 415, wrongType.text.slice(0, 160));
    assert.equal(typeof wrongType.json.error, "string");

    const empty = await request(srv.base, "POST", "/api/pipelines", {});
    assert.equal(empty.status, 400, "an empty body is not a pipeline");
    assert.equal(typeof empty.json.error, "string");

    const arrayBody = await request(srv.base, "POST", "/api/pipelines", {
      body: JSON.stringify([samplePipeline()]),
      headers: { "content-type": "application/json" },
    });
    assert.equal(arrayBody.status, 400, "a JSON array is not a pipeline object");
    assert.equal(typeof arrayBody.json.error, "string");

    const nullBody = await request(srv.base, "POST", "/api/pipelines", {
      body: "null",
      headers: { "content-type": "application/json" },
    });
    assert.equal(nullBody.status, 400);

    const after = await get(srv.base, "/api/pipelines");
    assert.equal(after.json.pipelines.length, countBefore, "rejected bodies must not create pipelines");
  });

  test("JSON routes refuse missing or blank bodies with 400 and leave stored state untouched", async () => {
    const pipelinesBefore = (await get(srv.base, "/api/pipelines")).json.pipelines;
    const enginesBefore = (await get(srv.base, "/api/engines")).json.engines;
    const runsBefore = (await get(srv.base, "/api/runs?limit=100")).json.runs;
    const starter = pipelinesBefore[0];
    const demo = enginesBefore.find((e) => e.kind === "demo");
    assert.ok(starter && demo, "expected a seeded starter pipeline and demo engine");

    const routes = [
      ["POST", "/api/pipelines"],
      ["PUT", `/api/pipelines/${starter.id}`],
      ["POST", "/api/engines"],
      ["PATCH", `/api/engines/${demo.id}`],
      ["POST", "/api/runs"],
    ];
    for (const [method, pathname] of routes) {
      // No body at all, with or without a JSON content type.
      for (const headers of [{ "content-type": "application/json" }, {}]) {
        const res = await request(srv.base, method, pathname, { headers });
        assert.equal(res.status, 400, `${method} ${pathname} without a body should be 400, got ${res.status}: ${res.text.slice(0, 160)}`);
        assert.match(res.headers.get("content-type") || "", /application\/json/);
        assert.equal(typeof res.json.error, "string");
        assert.ok(res.json.error.length > 0);
      }
      // A whitespace-only body is not valid JSON.
      const blank = await request(srv.base, method, pathname, {
        body: "   \n",
        headers: { "content-type": "application/json" },
      });
      assert.equal(blank.status, 400, `${method} ${pathname} with a blank body should be 400, got ${blank.status}`);
      assert.equal(typeof blank.json.error, "string");
    }

    assert.deepEqual((await get(srv.base, "/api/pipelines")).json.pipelines, pipelinesBefore, "pipelines must be unchanged");
    assert.deepEqual((await get(srv.base, "/api/engines")).json.engines, enginesBefore, "engines must be unchanged");
    const runsAfter = (await get(srv.base, "/api/runs?limit=100")).json.runs;
    assert.deepEqual(runsAfter.map((r) => r.id), runsBefore.map((r) => r.id), "no run should have been started");
  });

  test("JSON bodies require the exact application/json media type (parameters allowed)", async () => {
    const send = (contentType) =>
      request(srv.base, "POST", "/api/pipelines", {
        body: JSON.stringify(samplePipeline()),
        headers: { "content-type": contentType },
      });

    // Parameters and case differences are still application/json.
    for (const okType of ["application/json; charset=utf-8", "Application/JSON; Charset=UTF-8"]) {
      const accepted = await send(okType);
      assert.equal(accepted.status, 201, `${okType} should be accepted: ${accepted.text.slice(0, 200)}`);
      const removed = await del(srv.base, `/api/pipelines/${accepted.json.pipeline.id}`);
      assert.equal(removed.status, 200);
    }

    const before = await get(srv.base, "/api/pipelines");
    for (const badType of [
      "text/application/json",
      "application/jsonx",
      "application/problem+json",
      "application/json-patch+json",
      "text/plain",
    ]) {
      const res = await send(badType);
      assert.equal(res.status, 415, `${badType} must be refused with 415, got ${res.status}`);
      assert.match(res.headers.get("content-type") || "", /application\/json/);
      assert.equal(typeof res.json.error, "string");
    }
    const after = await get(srv.base, "/api/pipelines");
    assert.equal(after.json.pipelines.length, before.json.pipelines.length, "refused media types must not create pipelines");
  });

  test("JSON bodies are capped at exactly 512 KB: one byte more is 413, the limit itself still parses", { timeout: 20000 }, async () => {
    const LIMIT = 512 * 1024;
    const before = await get(srv.base, "/api/pipelines");
    const jsonHeaders = { host: `127.0.0.1:${srv.port}`, "content-type": "application/json" };

    // A syntactically valid pipeline whose only flaw is an over-long description. Build the
    // padding so the serialized body lands on an exact byte count.
    const makeBody = (totalBytes) => {
      const skeleton = (pad) => JSON.stringify(samplePipeline({ description: pad }));
      const overhead = Buffer.byteLength(skeleton(""), "utf8");
      const pad = "x".repeat(totalBytes - overhead);
      const body = skeleton(pad);
      assert.equal(Buffer.byteLength(body, "utf8"), totalBytes, "body builder must hit the exact byte count");
      return body;
    };

    // Exactly at the limit: readRawBody accepts it, so the request reaches validation (400).
    const atLimit = await postRaw(srv.port, "/api/pipelines", makeBody(LIMIT), jsonHeaders);
    assert.equal(atLimit.status, 400, `a body of exactly 512 KB should be parsed and fail validation, got ${atLimit.status}: ${atLimit.text.slice(0, 200)}`);
    assert.match(atLimit.headers["content-type"] || "", /application\/json/);
    assert.match(atLimit.text, /description/i, "the 400 should come from the description length rule, not from the body cap");

    // One byte over: refused before parsing, with a JSON error and no state change.
    const overLimit = await postRaw(srv.port, "/api/pipelines", makeBody(LIMIT + 1), jsonHeaders);
    assert.equal(overLimit.status, 413, `a body of 512 KB + 1 byte should be 413, got ${overLimit.status}: ${overLimit.text.slice(0, 200)}`);
    assert.match(overLimit.headers["content-type"] || "", /application\/json/);
    assert.equal(typeof JSON.parse(overLimit.text).error, "string");
    assert.match(JSON.parse(overLimit.text).error, /too large/i);

    // The same cap applies to other JSON routes: PUT on an existing pipeline and POST /api/runs.
    const target = before.json.pipelines[0];
    const putRes = await request(srv.base, "PUT", `/api/pipelines/${target.id}`, {
      body: JSON.stringify({ description: "z".repeat(LIMIT) }),
      headers: { "content-type": "application/json" },
    });
    assert.equal(putRes.status, 413, `PUT with a >512 KB body should be 413, got ${putRes.status}`);
    assert.equal(typeof putRes.json.error, "string");
    const runHuge = await request(srv.base, "POST", "/api/runs", {
      body: JSON.stringify({ pipelineId: target.id, inputs: { question: "q".repeat(LIMIT) } }),
      headers: { "content-type": "application/json" },
    });
    assert.equal(runHuge.status, 413, `POST /api/runs with a >512 KB body should be 413, got ${runHuge.status}`);

    const after = await get(srv.base, "/api/pipelines");
    assert.equal(after.json.pipelines.length, before.json.pipelines.length, "oversized bodies must not create pipelines");
    const unchanged = await get(srv.base, `/api/pipelines/${target.id}`);
    assert.deepEqual(unchanged.json.pipeline, target, "the 413 PUT must leave the stored pipeline untouched");
    const runsAfter = await get(srv.base, "/api/runs");
    assert.ok(!runsAfter.json.runs.some((r) => r.inputPreview && r.inputPreview.startsWith("qqqq")), "the 413 run request must not start a run");
  });

  test("pipelines: unknown input type is rejected with 400", async () => {
    const res = await post(
      srv.base,
      "/api/pipelines",
      samplePipeline({ inputs: [{ key: "topic", label: "Topic", type: "video", required: true }] })
    );
    assert.equal(res.status, 400, `expected 400, got ${res.status} ${res.text.slice(0, 200)}`);
    assert.equal(typeof res.json.error, "string");
    assert.match(res.json.error, /type/i, "the error should point at the input type");
    const notCreated = await get(srv.base, "/api/pipelines");
    assert.ok(!notCreated.json.pipelines.some((p) => p.name === "Echo bench" && p.inputs.some((i) => i.type === "video")));
  });

  test("pipelines: limits from the contract are enforced across name, inputs and steps", async () => {
    const base = {
      name: "Limits bench",
      description: "",
      inputs: [{ key: "topic", label: "Topic", type: "text", required: true }],
      steps: [
        { id: "note", type: "template", template: "{{inputs.topic}}" },
        { id: "result", type: "output", value: "{{prev}}" },
      ],
    };
    const cases = [
      ["name over 80 chars", { ...base, name: "n".repeat(81) }, /name/i],
      ["description over 300 chars", { ...base, description: "d".repeat(301) }, /description/i],
      [
        "more than 8 inputs",
        { ...base, inputs: Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, label: `L${i}`, type: "text", required: false })) },
        /8 inputs|at most 8/i,
      ],
      [
        "duplicate input key",
        {
          ...base,
          inputs: [
            { key: "topic", label: "First", type: "text", required: true },
            { key: "topic", label: "Second", type: "text", required: false },
          ],
        },
        /topic|twice|duplicate/i,
      ],
      ["input label over 40 chars", { ...base, inputs: [{ key: "topic", label: "L".repeat(41), type: "text", required: true }] }, /label/i],
      [
        "input default over 4000 chars",
        { ...base, inputs: [{ key: "topic", label: "Topic", type: "text", required: false, default: "x".repeat(4001) }] },
        /default/i,
      ],
      [
        "more than 16 steps",
        { ...base, steps: Array.from({ length: 17 }, (_, i) => ({ id: `s${i}`, type: "template", template: "x" })) },
        /16 steps|between 1 and 16/i,
      ],
      ["step title over 60 chars", { ...base, steps: [{ id: "a", type: "template", template: "x", title: "t".repeat(61) }, { id: "out", type: "output", value: "{{prev}}" }] }, /title/i],
      ["maxTokens below 16", { ...base, steps: [{ id: "a", type: "llm", prompt: "hi", maxTokens: 15 }] }, /maxTokens/i],
      ["seed below -1", { ...base, steps: [{ id: "a", type: "image", prompt: "hi", seed: -2 }] }, /seed/i],
      ["workflowJson over 60000 chars", { ...base, steps: [{ id: "a", type: "image", prompt: "hi", workflowJson: "w".repeat(60001) }] }, /workflowJson/i],
      ["negative prompt over 4000 chars", { ...base, steps: [{ id: "a", type: "image", prompt: "hi", negative: "x".repeat(4001) }] }, /negative/i],
      ["unknown engine kind on a step", { ...base, steps: [{ id: "a", type: "llm", prompt: "hi", engine: "toaster" }] }, /engine/i],
      ["template-only pipeline with no working step", { ...base, steps: [{ id: "a", type: "template", template: "x" }] }, /working step|at least one/i],
      ["steps missing", { ...base, steps: undefined }, /step/i],
    ];
    for (const [label, body, pattern] of cases) {
      const res = await post(srv.base, "/api/pipelines", body);
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${res.text.slice(0, 200)}`);
      assert.equal(typeof res.json.error, "string", `${label}: error must be a JSON {error}`);
      assert.match(res.json.error, pattern, `${label}: unexpected message "${res.json.error}"`);
    }

    // Step-level limits that are valid: seed -1, maxTokens 16, 8 inputs, 16 steps.
    const ok = await post(srv.base, "/api/pipelines", {
      ...base,
      name: "Limits ok",
      inputs: Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, label: `L${i}`, type: "text", required: false })),
      steps: [
        { id: "a", type: "llm", prompt: "{{inputs.k0}}", maxTokens: 16, engine: "demo" },
        ...Array.from({ length: 14 }, (_, i) => ({ id: `t${i}`, type: "template", template: "x" })),
        { id: "out", type: "output", value: "{{prev}}" },
      ],
    });
    assert.equal(ok.status, 201, `boundary values should be accepted: ${ok.text.slice(0, 200)}`);
    await del(srv.base, `/api/pipelines/${ok.json.pipeline.id}`);
  });

  test("pipelines: remaining per-field caps and non-list shapes are rejected with 400", async () => {
    const base = {
      name: "Field caps bench",
      description: "",
      inputs: [{ key: "topic", label: "Topic", type: "text", required: true }],
      steps: [
        { id: "note", type: "template", template: "{{inputs.topic}}" },
        { id: "result", type: "output", value: "{{prev}}" },
      ],
    };
    const cases = [
      ["inputs is not a list", { ...base, inputs: "topic" }, /inputs.*list/i],
      ["input entry is not an object", { ...base, inputs: ["topic"] }, /key/i],
      ["placeholder over 120 chars", { ...base, inputs: [{ key: "topic", label: "Topic", type: "text", required: true, placeholder: "p".repeat(121) }] }, /placeholder/i],
      ["steps is not a list", { ...base, steps: "note" }, /steps.*list/i],
      ["step entry is not an object", { ...base, steps: ["note"] }, /step 1.*object/i],
      ["system prompt over 8000 chars", { ...base, steps: [{ id: "a", type: "llm", prompt: "hi", system: "s".repeat(8001) }, { id: "out", type: "output" }] }, /system/i],
      ["maxTokens over 32768", { ...base, steps: [{ id: "a", type: "llm", prompt: "hi", maxTokens: 32769 }] }, /maxTokens/i],
      ["image height below 64", { ...base, steps: [{ id: "a", type: "image", prompt: "hi", height: 63 }] }, /height/i],
      ["image height over 4096", { ...base, steps: [{ id: "a", type: "image", prompt: "hi", height: 4097 }] }, /height/i],
      ["image width over 4096", { ...base, steps: [{ id: "a", type: "image", prompt: "hi", width: 4097 }] }, /width/i],
      ["stt audio reference over 400 chars", { ...base, steps: [{ id: "a", type: "stt", audio: "a".repeat(401) }] }, /audio/i],
      ["tts text over 8000 chars", { ...base, steps: [{ id: "a", type: "tts", text: "t".repeat(8001) }] }, /text/i],
      ["output value over 8000 chars", { ...base, steps: [{ id: "out", type: "output", value: "v".repeat(8001) }] }, /value/i],
    ];
    for (const [label, body, pattern] of cases) {
      const res = await post(srv.base, "/api/pipelines", body);
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${res.text.slice(0, 200)}`);
      assert.equal(typeof res.json.error, "string", `${label}: error must be a JSON {error}`);
      assert.match(res.json.error, pattern, `${label}: unexpected message "${res.json.error}"`);
    }

    // Upper boundaries that must still be accepted.
    const ok = await post(srv.base, "/api/pipelines", {
      ...base,
      name: "Field caps ok",
      inputs: [{ key: "topic", label: "Topic", type: "text", required: true, placeholder: "p".repeat(120) }],
      steps: [
        { id: "a", type: "llm", prompt: "hi", system: "s".repeat(8000), maxTokens: 32768 },
        { id: "pic", type: "image", prompt: "hi", width: 4096, height: 4096, seed: 2147483647 },
        { id: "out", type: "output", value: "v".repeat(8000) },
      ],
    });
    assert.equal(ok.status, 201, `boundary values should be accepted: ${ok.text.slice(0, 200)}`);
    await del(srv.base, `/api/pipelines/${ok.json.pipeline.id}`);
  });

  test("POST /api/runs validates input values: text length, type and media kind", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const textPipe = ctx.quickPipeline;
    const tooLong = await post(srv.base, "/api/runs", { pipelineId: textPipe.id, inputs: { question: "x".repeat(20001) } });
    assert.equal(tooLong.status, 400, tooLong.text.slice(0, 160));
    assert.equal(typeof tooLong.json.error, "string");
    const notText = await post(srv.base, "/api/runs", { pipelineId: textPipe.id, inputs: { question: 123 } });
    assert.equal(notText.status, 400, notText.text.slice(0, 160));

    const created = await post(srv.base, "/api/pipelines", {
      name: "Picture note",
      description: "Takes one uploaded image and writes a short note.",
      inputs: [{ key: "picture", label: "Picture", type: "image", required: true }],
      steps: [
        { id: "note", type: "template", template: "A picture arrived." },
        { id: "result", type: "output", value: "{{prev}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const pipe = created.json.pipeline;
    try {
      const missing = await post(srv.base, "/api/runs", { pipelineId: pipe.id, inputs: {} });
      assert.equal(missing.status, 400);
      assert.ok(missing.json.error.includes("Picture"), `error should name the input label: ${missing.json.error}`);

      const wav = makeWav(0.1);
      const wavUp = await request(srv.base, "POST", "/api/uploads?name=not-a-picture.wav", {
        body: wav,
        headers: { "content-type": "audio/wav" },
      });
      assert.equal(wavUp.status, 201, wavUp.text);
      const wrongKind = await post(srv.base, "/api/runs", { pipelineId: pipe.id, inputs: { picture: wavUp.json.artifact.id } });
      assert.equal(wrongKind.status, 400, "an audio upload must not satisfy an image input");
      assert.ok(wrongKind.json.error.includes("Picture"), `error should name the input label: ${wrongKind.json.error}`);

      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("bench-png-bytes")]);
      const pngUp = await request(srv.base, "POST", "/api/uploads?name=bench.png", { body: png, headers: { "content-type": "image/png" } });
      assert.equal(pngUp.status, 201, pngUp.text);
      const accepted = await post(srv.base, "/api/runs", { pipelineId: pipe.id, inputs: { picture: pngUp.json.artifact.id } });
      assert.equal(accepted.status, 202, accepted.text);
      const run = await pollRun(srv.base, accepted.json.run.id, { timeout: 10000 });
      assert.equal(run.status, "succeeded", `run failed: ${run.error}`);
      assert.equal(run.output.kind, "text");
      assert.equal(run.output.text, "A picture arrived.");
    } finally {
      await del(srv.base, `/api/pipelines/${pipe.id}`);
    }
  });

  // ---------- engines CRUD ----------

  test("engines: add demo and ollama, patch, refresh, delete, 404s", async () => {
    const initial = await get(srv.base, "/api/engines");
    assert.equal(initial.status, 200);
    assert.ok(Array.isArray(initial.json.engines));
    assert.ok(initial.json.engines.some((e) => e.kind === "demo"));

    const addedDemo = await post(srv.base, "/api/engines", { kind: "demo", name: "Second demo" });
    assert.equal(addedDemo.status, 201, addedDemo.text);
    const demo = addedDemo.json.engine;
    assert.match(demo.id, ENGINE_ID_RE);
    assert.equal(demo.kind, "demo");
    assert.equal(demo.name, "Second demo");
    assert.equal(demo.enabled, true);
    assert.equal(typeof demo.config, "object");
    assert.equal(addedDemo.json.status.online, true);
    assert.ok(addedDemo.json.status.models.length >= 4);

    // Closed loopback port: registration succeeds, status reports offline.
    const addedOllama = await post(srv.base, "/api/engines", {
      kind: "ollama",
      name: "Bench Ollama",
      url: "http://127.0.0.1:1/",
      config: { defaultModel: "llama3.2" },
    });
    assert.equal(addedOllama.status, 201, addedOllama.text);
    const ollama = addedOllama.json.engine;
    assert.match(ollama.id, ENGINE_ID_RE);
    assert.equal(ollama.kind, "ollama");
    assert.equal(ollama.url, "http://127.0.0.1:1", "trailing slash should be stripped");
    assert.deepEqual(ollama.config, { defaultModel: "llama3.2" });
    assert.equal(addedOllama.json.status.online, false);
    assert.equal(typeof addedOllama.json.status.error, "string");

    const patched = await patch(srv.base, `/api/engines/${ollama.id}`, { name: "Renamed Ollama", enabled: false });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.json.engine.name, "Renamed Ollama");
    assert.equal(patched.json.engine.enabled, false);
    assert.equal(patched.json.engine.url, "http://127.0.0.1:1");

    const refreshed = await post(srv.base, `/api/engines/${demo.id}/refresh`, {});
    assert.equal(refreshed.status, 200, refreshed.text);
    assert.equal(refreshed.json.engine.id, demo.id);
    assert.equal(refreshed.json.status.online, true);
    assert.ok(refreshed.json.status.models.length >= 4);

    const refreshedOllama = await post(srv.base, `/api/engines/${ollama.id}/refresh`, {});
    assert.equal(refreshedOllama.status, 200, refreshedOllama.text);
    assert.equal(refreshedOllama.json.status.online, false);

    // Invalid registrations.
    for (const [label, body] of [
      ["unknown kind", { kind: "toaster", name: "Nope" }],
      ["bad url scheme", { kind: "ollama", name: "Bad URL", url: "ftp://127.0.0.1:11434" }],
      ["missing url for a real kind", { kind: "openai", name: "No URL", url: "" }],
    ]) {
      const res = await post(srv.base, "/api/engines", body);
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${res.text.slice(0, 160)}`);
      assert.equal(typeof res.json.error, "string");
    }

    // Demo engines never carry a URL: anything sent for `url` is discarded, not stored.
    const demoNames = await post(srv.base, "/api/engines", { kind: "demo", name: "Demo without url", url: "not a url" });
    assert.equal(demoNames.status, 201, demoNames.text);
    assert.equal(demoNames.json.engine.url, "", "demo engine url must be normalised to an empty string");
    await del(srv.base, `/api/engines/${demoNames.json.engine.id}`);

    const patchMissing = await patch(srv.base, "/api/engines/eng_0000000000", { name: "Ghost" });
    assert.equal(patchMissing.status, 404);
    const refreshMissing = await post(srv.base, "/api/engines/eng_0000000000/refresh", {});
    assert.equal(refreshMissing.status, 404);
    const deleteMissing = await del(srv.base, "/api/engines/eng_0000000000");
    assert.equal(deleteMissing.status, 404);

    const removed = await del(srv.base, `/api/engines/${ollama.id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.json.ok, true);
    const after = await get(srv.base, "/api/engines");
    assert.ok(!after.json.engines.some((e) => e.id === ollama.id));
    const removedAgain = await del(srv.base, `/api/engines/${ollama.id}`);
    assert.equal(removedAgain.status, 404);

    await del(srv.base, `/api/engines/${demo.id}`);
  });

  test("engines: PATCH validates changes and keeps the stored engine intact on 400", async () => {
    const added = await post(srv.base, "/api/engines", { kind: "ollama", name: "Patch target", url: "http://127.0.0.1:1" });
    assert.equal(added.status, 201, added.text);
    const engine = added.json.engine;
    try {
      const badPatches = [
        ["bad url scheme", { url: "ftp://127.0.0.1:1" }, /url/i],
        ["kind change", { kind: "openai" }, /kind/i],
        ["empty name", { name: "" }, /name/i],
        ["name over 60 chars", { name: "n".repeat(61) }, /name/i],
        ["config not an object", { config: ["nope"] }, /config/i],
        ["enabled not a boolean", { enabled: "false" }, /enabled/i],
        ["enabled numeric", { enabled: 1 }, /enabled/i],
        ["timeoutMs out of range", { config: { timeoutMs: 5 } }, /timeoutMs/i],
        ["defaultModel not text", { config: { defaultModel: 42 } }, /defaultModel/i],
      ];
      for (const [label, body, pattern] of badPatches) {
        const res = await patch(srv.base, `/api/engines/${engine.id}`, body);
        assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${res.text.slice(0, 160)}`);
        assert.equal(typeof res.json.error, "string");
        assert.match(res.json.error, pattern, `${label}: unexpected message "${res.json.error}"`);
      }

      const unchanged = await get(srv.base, "/api/engines");
      const stored = unchanged.json.engines.find((e) => e.id === engine.id);
      assert.ok(stored, "engine should still exist after rejected patches");
      assert.equal(stored.name, "Patch target");
      assert.equal(stored.url, "http://127.0.0.1:1");
      assert.equal(stored.kind, "ollama");
      assert.deepEqual(stored.config, {});

      const emptyPatch = await patch(srv.base, `/api/engines/${engine.id}`, {});
      assert.equal(emptyPatch.status, 200, emptyPatch.text);
      assert.equal(emptyPatch.json.engine.name, "Patch target");
      assert.equal(emptyPatch.json.engine.url, "http://127.0.0.1:1");

      const repointed = await patch(srv.base, `/api/engines/${engine.id}`, {
        url: "http://127.0.0.1:2/",
        config: { defaultModel: "qwen2.5" },
      });
      assert.equal(repointed.status, 200, repointed.text);
      assert.equal(repointed.json.engine.url, "http://127.0.0.1:2", "trailing slash should be stripped on PATCH too");
      assert.deepEqual(repointed.json.engine.config, { defaultModel: "qwen2.5" });
      assert.equal(repointed.json.status.online, false);
      assert.equal(typeof repointed.json.status.error, "string");
    } finally {
      await del(srv.base, `/api/engines/${engine.id}`);
    }
  });

  test("GET /api/engines/:id refreshes and returns a single engine; unknown id is 404", async () => {
    const list = await get(srv.base, "/api/engines");
    const demo = list.json.engines.find((e) => e.kind === "demo");
    assert.ok(demo, "seeded demo engine missing");
    const one = await get(srv.base, `/api/engines/${demo.id}`);
    assert.equal(one.status, 200, one.text.slice(0, 160));
    assert.equal(one.json.engine.id, demo.id);
    assert.equal(one.json.engine.kind, "demo");
    assert.equal(one.json.engine.status.online, true);
    assert.ok(one.json.engine.status.models.length >= 4);
    assert.equal(typeof one.json.engine.status.checkedAt, "string");

    const missing = await get(srv.base, "/api/engines/eng_0000000000");
    assert.equal(missing.status, 404);
    assert.equal(typeof missing.json.error, "string");
  });

  test("POST /api/engines/discover returns {found, probed}", async () => {
    const res = await post(srv.base, "/api/engines/discover", { add: false });
    assert.equal(res.status, 200, res.text);
    assert.ok(Array.isArray(res.json.found), "found must be an array");
    assert.ok(res.json.probed !== undefined, "probed must be present");
    assert.ok(Array.isArray(res.json.probed) || typeof res.json.probed === "number");
    for (const f of res.json.found) {
      assert.equal(typeof f.kind, "string");
      assert.equal(typeof f.url, "string");
      assert.equal(typeof f.name, "string");
      assert.equal(typeof f.registered, "boolean");
    }
    // Demo mode never contacts real engines.
    assert.deepEqual(res.json.found, [], "no real engine should be discovered in the test environment");

    // The JSON body is optional for discovery.
    const bodyless = await request(srv.base, "POST", "/api/engines/discover");
    assert.equal(bodyless.status, 200, `body-less discover should work: ${bodyless.text.slice(0, 160)}`);
    assert.ok(Array.isArray(bodyless.json.found));
    assert.ok(bodyless.json.probed !== undefined);
  });

  // ---------- uploads & artifacts ----------

  test("uploads: audio/wav bytes become an artifact with sha256; mime and size limits enforced", async () => {
    const wav = makeWav(0.2);
    const sha = crypto.createHash("sha256").update(wav).digest("hex");
    const res = await request(srv.base, "POST", "/api/uploads?name=voice-memo.wav", {
      body: wav,
      headers: { "content-type": "audio/wav" },
    });
    assert.equal(res.status, 201, res.text);
    const art = res.json.artifact;
    assert.match(art.id, ARTIFACT_ID_RE);
    assert.equal(art.kind, "upload");
    assert.equal(art.mime, "audio/wav");
    assert.equal(art.name, "voice-memo.wav");
    assert.equal(art.bytes, wav.length);
    assert.equal(art.sha256, sha);
    assert.equal(typeof art.url, "string");
    assert.ok(art.url.includes(art.id), "artifact url should point at the artifact");

    const inline = await get(srv.base, `/api/artifacts/${art.id}`);
    assert.equal(inline.status, 200);
    assert.equal((inline.headers.get("content-type") || "").split(";")[0].trim(), "audio/wav");
    assert.equal(inline.headers.get("content-length"), String(wav.length));
    assert.match(inline.headers.get("cache-control") || "", /private/);
    assert.match(inline.headers.get("cache-control") || "", /max-age=3600/);
    assert.match(inline.headers.get("content-disposition") || "", /^inline;\s*filename="voice-memo\.wav"/);
    assert.ok(inline.buf.equals(wav), "artifact bytes should round-trip unchanged");
    // Stored files are user-supplied bytes: they must be served under a locked-down CSP.
    const artCsp = inline.headers.get("content-security-policy") || "";
    assert.match(artCsp, /default-src\s+'none'/, `artifact CSP should deny everything by default, got: ${artCsp}`);
    assert.match(artCsp, /sandbox/, `artifact CSP should sandbox the response, got: ${artCsp}`);
    assert.equal(inline.headers.get("x-content-type-options"), "nosniff");

    const attachment = await get(srv.base, `/api/artifacts/${art.id}?download=1`);
    assert.equal(attachment.status, 200);
    assert.match(attachment.headers.get("content-disposition") || "", /^attachment;\s*filename="voice-memo\.wav"/);

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("not-a-real-png-but-an-upload")]);
    const img = await request(srv.base, "POST", "/api/uploads?name=sketch.png", { body: png, headers: { "content-type": "image/png" } });
    assert.equal(img.status, 201, img.text);
    assert.equal(img.json.artifact.mime, "image/png");
    assert.equal(img.json.artifact.kind, "upload");

    const badMime = await request(srv.base, "POST", "/api/uploads?name=notes.txt", {
      body: Buffer.from("plain text is not an allowed upload"),
      headers: { "content-type": "text/plain" },
    });
    assert.equal(badMime.status, 415, badMime.text);
    assert.equal(typeof badMime.json.error, "string");

    const jsonMime = await request(srv.base, "POST", "/api/uploads?name=evil.json", {
      body: Buffer.from("{}"),
      headers: { "content-type": "application/json" },
    });
    assert.equal(jsonMime.status, 415);

    const emptyUpload = await request(srv.base, "POST", "/api/uploads?name=empty.wav", {
      body: Buffer.alloc(0),
      headers: { "content-type": "audio/wav" },
    });
    assert.equal(emptyUpload.status, 400, `an empty upload should be 400, got ${emptyUpload.status}`);
    assert.equal(typeof emptyUpload.json.error, "string");

    const missing = await get(srv.base, "/api/artifacts/art_0000000000");
    assert.equal(missing.status, 404);
    assert.equal(typeof missing.json.error, "string");

    // Over the 20 MB upload cap.
    const oversize = await postRaw(srv.port, "/api/uploads?name=big.wav", Buffer.alloc(20 * 1024 * 1024 + 1, 3), {
      "content-type": "audio/wav",
    });
    assert.equal(oversize.status, 413, `expected 413 for a 20 MB + 1 byte upload, got ${oversize.status}`);
  });

  test("uploads: hostile and unicode file names are neutralised in metadata and Content-Disposition", { timeout: 20000 }, async () => {
    const wav = makeWav(0.1);
    const cases = [
      { raw: '../../evil"quote;x=1.wav', file: 'evilquotex=1.wav', ascii: 'evilquotex=1.wav' },
      { raw: "caf\u00e9\r\nmemo.wav", file: "caf\u00e9memo.wav", ascii: "caf_memo.wav" },
      { raw: "a".repeat(200) + ".wav", file: "a".repeat(76) + ".wav", ascii: "a".repeat(76) + ".wav" },
      { raw: "   ", file: "upload.wav", ascii: "upload.wav" },
      { raw: "..\\..\\win\\CON.wav", file: "_CON.wav", ascii: "_CON.wav" },
    ];
    for (const { raw, file, ascii } of cases) {
      const res = await request(srv.base, "POST", `/api/uploads?name=${encodeURIComponent(raw)}`, {
        body: wav,
        headers: { "content-type": "audio/wav" },
      });
      assert.equal(res.status, 201, `${JSON.stringify(raw)}: ${res.text.slice(0, 160)}`);
      const art = res.json.artifact;
      assert.equal(art.name, file, `${JSON.stringify(raw)} should be stored as ${JSON.stringify(file)}`);
      assert.ok(Array.from(art.name).length <= 80, "stored names stay within 80 code points");
      assert.ok(!/[\\/"\x00-\x1f\x7f]/.test(art.name), `stored name must not carry separators, quotes or control characters: ${JSON.stringify(art.name)}`);
      assert.ok(!art.name.includes(".."), "stored name must not contain traversal dots");
      assert.ok(!res.text.includes("..\\") && !res.text.includes("../../"), "upload response must not reflect traversal paths");

      const served = await get(srv.base, `/api/artifacts/${art.id}`);
      assert.equal(served.status, 200);
      const disposition = served.headers.get("content-disposition") || "";
      assert.ok(served.buf.equals(wav), "artifact bytes should round-trip unchanged");
      // ASCII names keep the short form; names with other characters also carry filename* (RFC 5987).
      const nonAscii = /[^\x20-\x7e]/.test(file);
      const star = nonAscii ? `; filename*=UTF-8''${encodeURIComponent(file)}` : "";
      assert.equal(disposition, `inline; filename="${ascii}"${star}`, `unexpected disposition for ${JSON.stringify(file)}`);
      assert.ok(Array.from(ascii).length <= 80);
      const download = await get(srv.base, `/api/artifacts/${art.id}?download=1`);
      assert.equal(download.headers.get("content-disposition"), `attachment; filename="${ascii}"${star}`);
    }
  });

  // ---------- run flow ----------

  test("POST /api/runs on a seeded llm starter → 202 queued → succeeded with demo text", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    assert.ok(ctx.starters, "state was not loaded");
    const llm =
      ctx.starters.find((p) => (p.steps[0] || {}).type === "llm" && !requiresUpload(p) && p.steps.every((s) => s.type !== "stt")) ||
      ctx.starters.find((p) => (p.steps[0] || {}).type === "llm");
    assert.ok(
      llm,
      `expected a seeded pipeline that starts with an llm step; starters: ${ctx.starters.map((p) => p.id + ":" + p.steps.map((s) => s.type).join(">")).join(", ")}`
    );
    ctx.llmPipeline = llm;
    const inputs = fillInputs(llm, QUESTION);
    const res = await post(srv.base, "/api/runs", { pipelineId: llm.id, inputs });
    assert.equal(res.status, 202, res.text);
    const queued = res.json.run;
    assert.match(queued.id, RUN_ID_RE);
    assert.equal(queued.status, "queued");
    assert.equal(queued.pipelineId, llm.id);
    assert.equal(queued.pipelineName, llm.name);
    assert.equal(queued.steps.length, llm.steps.length);
    assert.ok(queued.steps.every((s) => s.status === "pending"));
    ctx.llmInputs = inputs;
    ctx.llmRunId = queued.id;

    const run = await pollRun(srv.base, queued.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `run failed: ${run.error}`);
    assert.equal(run.error, null);
    assert.equal(run.id, queued.id);
    assert.equal(typeof run.output, "object");
    assert.equal(run.output.kind, "text");
    assert.equal(typeof run.output.text, "string");
    assert.ok(run.output.text.trim().length > 0, "expected non-empty text output");
    assert.equal(run.steps[0].status, "done");
    assert.equal(run.steps[0].type, "llm");
    assert.equal(run.steps[0].engine, "demo");
    assert.equal(typeof run.steps[0].model, "string");
    assert.ok(run.steps[0].model.length > 0);
    assert.equal(typeof run.steps[0].durationMs, "number");
    assert.ok(run.steps[0].startedAt && run.steps[0].endedAt);
    assert.ok(run.startedAt && run.endedAt);
    assert.equal(typeof run.durationMs, "number");
    assert.ok(run.steps.every((s) => s.status === "done"));
  });

  test("run on a seeded image starter → output.kind image with SVG artifact", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    assert.ok(ctx.starters, "state was not loaded");
    const img =
      ctx.starters.find((p) => p.steps.some((s) => s.type === "image") && !requiresUpload(p) && p.steps.every((s) => s.type !== "stt" && s.type !== "tts")) ||
      ctx.starters.find((p) => p.steps.some((s) => s.type === "image") && !requiresUpload(p));
    assert.ok(
      img,
      `expected a seeded text-to-image pipeline; starters: ${ctx.starters.map((p) => p.id + ":" + p.steps.map((s) => s.type).join(">")).join(", ")}`
    );
    const inputs = fillInputs(img, "A calm wooden workbench with chunky patch cables looping between jack sockets");
    const res = await post(srv.base, "/api/runs", { pipelineId: img.id, inputs });
    assert.equal(res.status, 202, res.text);
    const run = await pollRun(srv.base, res.json.run.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `image run failed: ${run.error}`);
    assert.equal(run.output.kind, "image");
    assert.match(run.output.artifactId, ARTIFACT_ID_RE);
    assert.match(run.output.mime, /^image\/svg\+xml/);
    assert.equal(typeof run.output.name, "string");
    const imageStep = run.steps.find((s) => s.type === "image");
    assert.ok(imageStep && imageStep.status === "done");
    assert.equal(imageStep.engine, "demo");

    const art = await get(srv.base, `/api/artifacts/${run.output.artifactId}`);
    assert.equal(art.status, 200);
    assert.match(art.headers.get("content-type") || "", /^image\/svg\+xml/);
    assert.match(art.headers.get("content-disposition") || "", /^inline;/);
    assert.ok(art.text.includes("<svg"), "image artifact should be SVG markup");
    assert.match(art.text, /<svg[^>]*viewBox=/i);
    ctx.imageRunId = run.id;
    ctx.imageArtifactId = run.output.artifactId;
  });

  test("run on a seeded tts starter → tts step writes a RIFF/WAVE audio artifact", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    assert.ok(ctx.starters, "state was not loaded");
    const tts =
      ctx.starters.find((p) => p.steps.some((s) => s.type === "tts") && !requiresUpload(p)) ||
      ctx.starters.find((p) => p.steps.some((s) => s.type === "tts"));
    assert.ok(
      tts,
      `expected a seeded text-to-speech pipeline without required uploads; starters: ${ctx.starters.map((p) => p.id + ":" + p.steps.map((s) => s.type).join(">")).join(", ")}`
    );
    const inputs = fillInputs(tts, "Patch the kettle to the morning jack and let the bench warm up.");
    const res = await post(srv.base, "/api/runs", { pipelineId: tts.id, inputs });
    assert.equal(res.status, 202, res.text);
    const run = await pollRun(srv.base, res.json.run.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `tts run failed: ${run.error}`);
    const ttsStep = run.steps.find((s) => s.type === "tts");
    assert.ok(ttsStep && ttsStep.status === "done", "tts step should be done");
    assert.equal(ttsStep.engine, "demo");
    const audioOut = ttsStep.output;
    assert.ok(audioOut && typeof audioOut === "object", "tts step should carry an output object");
    assert.equal(audioOut.kind, "audio");
    assert.match(audioOut.artifactId, ARTIFACT_ID_RE);
    assert.equal(audioOut.mime, "audio/wav");
    // The seeded starter ends in a text output step (the draft reply); the audio
    // artifact hangs off the tts step itself.
    assert.equal(run.output.kind, "text");
    assert.ok(run.output.text.trim().length > 0, "the starter's text output should not be empty");

    const art = await get(srv.base, `/api/artifacts/${audioOut.artifactId}`);
    assert.equal(art.status, 200);
    assert.equal((art.headers.get("content-type") || "").split(";")[0].trim(), "audio/wav");
    assert.ok(art.buf.length > 44, "WAV artifact should carry audio data");
    assert.equal(art.buf.toString("ascii", 0, 4), "RIFF");
    assert.equal(art.buf.toString("ascii", 8, 12), "WAVE");
    ctx.ttsRunId = run.id;
    ctx.ttsArtifactId = audioOut.artifactId;
  });

  test("run on a seeded stt starter with an uploaded WAV → transcript feeds the summary", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    assert.ok(ctx.starters, "state was not loaded");
    const stt =
      ctx.starters.find((p) => p.steps.some((s) => s.type === "stt") && requiresUpload(p)) ||
      ctx.starters.find((p) => p.steps.some((s) => s.type === "stt"));
    assert.ok(
      stt,
      `expected a seeded speech-to-text pipeline; starters: ${ctx.starters.map((p) => p.id + ":" + p.steps.map((s) => s.type).join(">")).join(", ")}`
    );
    const audioInput = (stt.inputs || []).find((i) => i.type === "audio");
    assert.ok(audioInput, "the stt starter should take an audio input");

    const wav = makeWav(0.25);
    const upload = await request(srv.base, "POST", "/api/uploads?name=voice-memo.wav", {
      body: wav,
      headers: { "content-type": "audio/wav" },
    });
    assert.equal(upload.status, 201, upload.text);
    const uploaded = upload.json.artifact;

    const res = await post(srv.base, "/api/runs", {
      pipelineId: stt.id,
      inputs: { [audioInput.key]: uploaded.id },
    });
    assert.equal(res.status, 202, res.text);
    const run = await pollRun(srv.base, res.json.run.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `stt run failed: ${run.error}`);
    assert.equal(run.error, null);
    assert.deepEqual(run.inputs, { [audioInput.key]: uploaded.id });

    const sttStep = run.steps.find((s) => s.type === "stt");
    assert.ok(sttStep && sttStep.status === "done", "stt step should be done");
    assert.equal(sttStep.engine, "demo");
    assert.equal(sttStep.model, "demo-whisper-1");
    assert.ok(sttStep.output && typeof sttStep.output === "object", "stt step should carry an output object");
    const transcript = sttStep.output.text;
    assert.equal(typeof transcript, "string");
    assert.ok(transcript.includes("Voice memo"), `transcript should be derived from the upload name: ${transcript.slice(0, 200)}`);

    const llmStep = run.steps.find((s) => s.type === "llm");
    assert.ok(llmStep && llmStep.status === "done", "summary step should be done");
    assert.equal(llmStep.engine, "demo");
    assert.equal(run.output.kind, "text");
    assert.ok(run.output.text.trim().length > 0, "the summary output should not be empty");

    const art = await get(srv.base, `/api/artifacts/${uploaded.id}`);
    assert.equal(art.status, 200, "the uploaded audio should remain readable after the run");
    assert.ok(art.buf.equals(wav), "the upload bytes should be unchanged by transcription");

    const list = await get(srv.base, `/api/runs?pipelineId=${stt.id}`);
    assert.equal(list.status, 200);
    const summary = list.json.runs.find((r) => r.id === run.id);
    assert.ok(summary, "the stt run should appear in the runs list");
    assert.ok(summary.inputPreview.includes("voice-memo.wav"), `inputPreview should name the uploaded file: ${summary.inputPreview}`);
    assert.ok(summary.inputPreview.length <= 80);
    assert.equal(summary.outputKind, "text");
    ctx.sttRunId = run.id;
  });

  test("run on a tts pipeline ending in its audio step → output.kind audio", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const created = await post(srv.base, "/api/pipelines", {
      name: "Speak and hand back the audio",
      description: "Template text goes to a tts step; the run output is the audio artifact itself.",
      inputs: [{ key: "line", label: "Line", type: "text", required: true }],
      steps: [
        { id: "line", type: "template", template: "{{inputs.line}}" },
        { id: "voice", type: "tts", text: "{{prev.text}}" },
        { id: "result", type: "output", value: "{{steps.voice}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    try {
      const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { line: "Two short rings, then the kettle." } });
      assert.equal(started.status, 202, started.text);
      const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
      assert.equal(run.status, "succeeded", `tts pipeline failed: ${run.error}`);
      assert.equal(run.output.kind, "audio");
      assert.match(run.output.artifactId, ARTIFACT_ID_RE);
      assert.equal(run.output.mime, "audio/wav");
      const art = await get(srv.base, `/api/artifacts/${run.output.artifactId}`);
      assert.equal(art.status, 200);
      assert.equal(art.buf.toString("ascii", 0, 4), "RIFF");
      assert.equal(art.buf.toString("ascii", 8, 12), "WAVE");
    } finally {
      await del(srv.base, `/api/pipelines/${pipeline.id}`);
    }
  });

  test("runs: required input, unknown pipeline, unknown run, cancel and delete", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const withRequired = ctx.starters.find((p) => (p.inputs || []).some((i) => i.required));
    assert.ok(withRequired, "expected a seeded pipeline with a required input");
    const required = withRequired.inputs.find((i) => i.required);

    const missing = await post(srv.base, "/api/runs", { pipelineId: withRequired.id, inputs: {} });
    assert.equal(missing.status, 400, missing.text);
    assert.equal(typeof missing.json.error, "string");
    assert.ok(
      missing.json.error.includes(required.label),
      `400 message should name the missing input label "${required.label}": ${missing.json.error}`
    );

    if (required.type === "text") {
      const blank = await post(srv.base, "/api/runs", { pipelineId: withRequired.id, inputs: { [required.key]: "   " } });
      assert.equal(blank.status, 400, "whitespace-only text should count as missing");
    } else {
      const wrongKind = await post(srv.base, "/api/runs", { pipelineId: withRequired.id, inputs: { [required.key]: "art_0000000000" } });
      assert.equal(wrongKind.status, 400, "unknown upload id for a media input must be rejected");
    }

    const unknownPipeline = await post(srv.base, "/api/runs", { pipelineId: "pip_0000000000", inputs: {} });
    assert.equal(unknownPipeline.status, 404);
    assert.equal(typeof unknownPipeline.json.error, "string");

    const noPipeline = await post(srv.base, "/api/runs", { inputs: {} });
    assert.equal(noPipeline.status, 404, "a missing pipelineId names no known pipeline");

    const cancelUnknown = await post(srv.base, "/api/runs/run_0000000000/cancel", {});
    assert.equal(cancelUnknown.status, 404);
    const getUnknown = await get(srv.base, "/api/runs/run_0000000000");
    assert.equal(getUnknown.status, 404);
    const deleteUnknown = await del(srv.base, "/api/runs/run_0000000000");
    assert.equal(deleteUnknown.status, 404);

    // A finished run cannot be cancelled.
    assert.ok(ctx.llmRunId, "llm run was not started");
    const cancelDone = await post(srv.base, `/api/runs/${ctx.llmRunId}/cancel`, {});
    assert.equal(cancelDone.status, 409, cancelDone.text);
  });

  test("cancelling a freshly started long pipeline settles as cancelled (or 409 once finished)", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const steps = [];
    for (let i = 0; i < 15; i++) {
      steps.push({ id: `say_${i}`, type: "llm", prompt: i === 0 ? "{{inputs.question}}" : "{{prev}}" });
    }
    steps.push({ id: "final", type: "output", value: "{{prev}}" });
    const created = await post(srv.base, "/api/pipelines", {
      name: "Long chain",
      inputs: [{ key: "question", label: "Question", type: "text", required: true }],
      steps,
    });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    try {
      const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question: QUESTION } });
      assert.equal(started.status, 202, started.text);
      const cancel = await post(srv.base, `/api/runs/${started.json.run.id}/cancel`, {});
      const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
      assert.ok(["cancelled", "succeeded"].includes(run.status), `unexpected run status ${run.status}`);

      if (cancel.status === 409) {
        // The chain already finished before the cancel arrived; a cancel is only valid while queued/running.
        assert.equal(run.status, "succeeded");
        assert.equal(cancel.json && typeof cancel.json.error, "string");
        assert.ok(run.steps.every((s) => s.status === "done"));
      } else {
        assert.equal(cancel.status, 200, cancel.text);
        assert.equal(cancel.json.run.id, run.id);
        assert.equal(run.status, "cancelled");
        assert.equal(run.error, null);
        assert.equal(typeof run.endedAt, "string");
        assert.equal(run.output, null, "a cancelled run has no output");
        const statuses = run.steps.map((s) => s.status);
        for (const s of statuses) assert.ok(["done", "cancelled"].includes(s), `unexpected step status ${s}`);
        assert.ok(statuses.includes("cancelled"), "at least one step should be marked cancelled");
        // Once a step is cancelled, every later step is cancelled too.
        const firstCancelled = statuses.indexOf("cancelled");
        assert.ok(
          statuses.slice(firstCancelled).every((s) => s === "cancelled"),
          `steps after the first cancelled one must all be cancelled: ${statuses.join(",")}`
        );
        // A cancelled run cannot be cancelled again.
        const again = await post(srv.base, `/api/runs/${run.id}/cancel`, {});
        assert.equal(again.status, 409, "cancelling a cancelled run should be 409");
      }
    } finally {
      await del(srv.base, `/api/pipelines/${pipeline.id}`);
    }
  });

  test("runs list returns summaries, newest first, filterable; delete removes run and artifacts", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    assert.ok(ctx.llmRunId && ctx.imageRunId, "runs were not started");
    const list = await get(srv.base, "/api/runs");
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.json.runs));
    const summary = list.json.runs.find((r) => r.id === ctx.llmRunId);
    assert.ok(summary, "llm run should be listed");
    assert.equal(summary.pipelineId, ctx.llmPipeline.id);
    assert.equal(summary.pipelineName, ctx.llmPipeline.name);
    assert.equal(summary.status, "succeeded");
    assert.equal(typeof summary.createdAt, "string");
    assert.equal(summary.outputKind, "text");
    assert.equal(typeof summary.outputPreview, "string");
    assert.ok(summary.outputPreview.length > 0 && summary.outputPreview.length <= 80);
    assert.equal(typeof summary.inputPreview, "string");
    assert.ok(summary.inputPreview.length > 0 && summary.inputPreview.length <= 80);
    assert.equal(summary.steps, undefined, "summaries should not carry the full step list");
    const imageSummary = list.json.runs.find((r) => r.id === ctx.imageRunId);
    assert.ok(imageSummary);
    assert.equal(imageSummary.outputKind, "image");

    // Newest first.
    const times = list.json.runs.map((r) => Date.parse(r.createdAt));
    for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] >= times[i], "runs should be newest first");

    const limited = await get(srv.base, "/api/runs?limit=1");
    assert.equal(limited.status, 200);
    assert.equal(limited.json.runs.length, 1);

    const badLimit = await get(srv.base, "/api/runs?limit=abc");
    assert.equal(badLimit.status, 400, badLimit.text.slice(0, 160));
    assert.equal(typeof badLimit.json.error, "string");
    const clampedHigh = await get(srv.base, "/api/runs?limit=1000");
    assert.equal(clampedHigh.status, 200);
    assert.ok(clampedHigh.json.runs.length >= 1 && clampedHigh.json.runs.length <= 100, "limit is capped at 100");
    const clampedLow = await get(srv.base, "/api/runs?limit=0");
    assert.equal(clampedLow.status, 200);
    assert.equal(clampedLow.json.runs.length, 1, "limit below 1 is clamped to 1");

    const filtered = await get(srv.base, `/api/runs?pipelineId=${ctx.llmPipeline.id}`);
    assert.equal(filtered.status, 200);
    assert.ok(filtered.json.runs.length >= 1);
    assert.ok(filtered.json.runs.every((r) => r.pipelineId === ctx.llmPipeline.id));

    // The artifact's bytes really live on disk under <dataDir>/artifacts before the delete.
    const filesFor = (id) => {
      const out = [];
      const walk = (dir) => {
        let entries;
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.includes(id)) out.push(full);
        }
      };
      walk(srv.dataDir);
      return out;
    };
    const storedBefore = filesFor(ctx.imageArtifactId);
    assert.equal(storedBefore.length, 1, `expected one stored file for ${ctx.imageArtifactId}, found ${storedBefore.length}`);
    assert.ok(storedBefore[0].startsWith(path.join(srv.dataDir, "artifacts") + path.sep), "stored file should live under <dataDir>/artifacts");

    // Deleting a run with an image artifact removes the artifact too.
    const delImage = await del(srv.base, `/api/runs/${ctx.imageRunId}`);
    assert.equal(delImage.status, 200, delImage.text);
    assert.equal(delImage.json.ok, true);
    assert.equal((await get(srv.base, `/api/runs/${ctx.imageRunId}`)).status, 404);
    const artGone = await get(srv.base, `/api/artifacts/${ctx.imageArtifactId}`);
    assert.equal(artGone.status, 404, "artifact of a deleted run should be removed");
    assert.equal(fs.existsSync(storedBefore[0]), false, "artifact bytes should be unlinked from disk with the run");
    assert.deepEqual(filesFor(ctx.imageArtifactId), [], "no stored file should remain for a deleted run's artifact");

    const delLlm = await del(srv.base, `/api/runs/${ctx.llmRunId}`);
    assert.equal(delLlm.status, 200);
    assert.equal((await get(srv.base, `/api/runs/${ctx.llmRunId}`)).status, 404);
    assert.equal((await del(srv.base, `/api/runs/${ctx.llmRunId}`)).status, 404);
    const after = await get(srv.base, "/api/runs");
    assert.ok(!after.json.runs.some((r) => r.id === ctx.llmRunId));
    ctx.llmRunId = null;
    ctx.imageRunId = null;
  });

  test("GET /api/state lists persisted runs as summaries, not full run objects", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const res = await get(srv.base, "/api/state");
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.runs));
    assert.ok(res.json.runs.length >= 1, "finished runs should show up in state");
    assert.ok(res.json.runs.length <= 20, "state should cap the run list at 20");
    for (const r of res.json.runs) {
      assert.equal(typeof r.id, "string");
      assert.equal(typeof r.pipelineId, "string");
      assert.equal(typeof r.pipelineName, "string");
      assert.equal(typeof r.status, "string");
      assert.equal(typeof r.inputPreview, "string");
      assert.ok(r.inputPreview.length <= 80);
      assert.ok(r.outputKind === null || typeof r.outputKind === "string");
      assert.equal(typeof r.outputPreview, "string");
      assert.ok(r.outputPreview.length <= 80);
      assert.equal(r.steps, undefined, "state.runs entries must be RunSummary objects");
      assert.equal(r.inputs, undefined);
    }
    const times = res.json.runs.map((r) => Date.parse(r.createdAt));
    for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] >= times[i], "state.runs should be newest first");
  });

  test("run summaries: inputPreview collapses the first text input, outputPreview is text or the artifact name", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const textPipe = await post(srv.base, "/api/pipelines", {
      name: "Summary text bench",
      inputs: [
        { key: "first", label: "First", type: "text", required: true },
        { key: "second", label: "Second", type: "text", required: false },
      ],
      steps: [
        { id: "echo", type: "template", template: "{{inputs.first}} / {{inputs.second}}" },
        { id: "out", type: "output", value: "{{prev}}" },
      ],
    });
    assert.equal(textPipe.status, 201, textPipe.text);
    const textId = textPipe.json.pipeline.id;
    const imagePipe = await post(srv.base, "/api/pipelines", {
      name: "Summary poster bench",
      inputs: [{ key: "idea", label: "Idea", type: "text", required: true }],
      steps: [
        { id: "poster", type: "image", prompt: "Poster of {{inputs.idea}}", width: 256, height: 256 },
        { id: "out", type: "output", value: "{{steps.poster}}" },
      ],
    });
    assert.equal(imagePipe.status, 201, imagePipe.text);
    const imageId = imagePipe.json.pipeline.id;
    try {
      // Text output: previews collapse runs of whitespace and stop at 80 characters.
      const longFirst = "  first line\n\nsecond   line\twith   spaces " + "z".repeat(120);
      const startedText = await post(srv.base, "/api/runs", {
        pipelineId: textId,
        inputs: { first: longFirst, second: "a shorter second input that should not be previewed" },
      });
      assert.equal(startedText.status, 202, startedText.text);
      const textRun = await pollRun(srv.base, startedText.json.run.id, { timeout: 10000 });
      assert.equal(textRun.status, "succeeded", `text run failed: ${textRun.error}`);
      const listed = await get(srv.base, `/api/runs?pipelineId=${textId}`);
      assert.equal(listed.status, 200);
      const textSummary = listed.json.runs.find((r) => r.id === textRun.id);
      assert.ok(textSummary, "new run should be listed under its pipeline");
      assert.equal(textSummary.inputPreview, longFirst.replace(/\s+/g, " ").trim().slice(0, 80));
      assert.equal(textSummary.inputPreview.length, 80);
      assert.ok(!/[\n\r\t]/.test(textSummary.inputPreview), "inputPreview must be a single line");
      assert.ok(!textSummary.inputPreview.includes("shorter second"), "only the first text input is previewed");
      assert.equal(textSummary.outputKind, "text");
      assert.equal(textSummary.outputPreview, textRun.output.text.replace(/\s+/g, " ").trim().slice(0, 80));
      assert.ok(textSummary.outputPreview.length > 0 && textSummary.outputPreview.length <= 80);
      assert.ok(!/[\n\r\t]/.test(textSummary.outputPreview), "outputPreview must be a single line");
      await del(srv.base, `/api/runs/${textRun.id}`);

      // Image output: outputPreview is the artifact name, not a JSON blob.
      const startedImage = await post(srv.base, "/api/runs", { pipelineId: imageId, inputs: { idea: "  glowing\n\nworkbench   poster " } });
      assert.equal(startedImage.status, 202, startedImage.text);
      const imageRun = await pollRun(srv.base, startedImage.json.run.id, { timeout: 10000 });
      assert.equal(imageRun.status, "succeeded", `image run failed: ${imageRun.error}`);
      assert.equal(imageRun.output.kind, "image");
      const imageList = await get(srv.base, `/api/runs?pipelineId=${imageId}`);
      assert.equal(imageList.status, 200);
      assert.equal(imageList.json.runs.length, 1, "pipelineId filter should return only this pipeline's runs");
      const imageSummary = imageList.json.runs[0];
      assert.equal(imageSummary.id, imageRun.id);
      assert.equal(imageSummary.inputPreview, "glowing workbench poster");
      assert.equal(imageSummary.outputKind, "image");
      assert.equal(imageSummary.outputPreview, imageRun.output.name);
      assert.ok(imageSummary.outputPreview.length > 0 && imageSummary.outputPreview.length <= 80);
      assert.equal(imageSummary.outputPreview, path.basename(imageRun.output.name));
      await del(srv.base, `/api/runs/${imageRun.id}`);

      const emptyList = await get(srv.base, `/api/runs?pipelineId=pip_0000000000`);
      assert.equal(emptyList.status, 200);
      assert.deepEqual(emptyList.json.runs, [], "an unknown pipelineId filter returns an empty list");
    } finally {
      await del(srv.base, `/api/pipelines/${textId}`);
      await del(srv.base, `/api/pipelines/${imageId}`);
    }
  });

  // ---------- SSE ----------

  test("GET /api/stream sends hello, then run events for a new run", async (t) => {
    const sse = await openSse(srv.base);
    try {
      assert.equal(sse.res.status, 200);
      assert.match(sse.res.headers.get("content-type") || "", /text\/event-stream/);
      assert.match(sse.res.headers.get("cache-control") || "", /no-cache|no-store/);
      const hello = await sse.waitForEvent((e) => e.event === "hello", { timeout: 3000, label: "hello event" });
      assert.equal(hello.data.mode, "demo");
      assert.equal(typeof hello.data.version, "string");
      if (!runnerLoaded(srv)) {
        t.skip("run events need the pipeline runner, which is not on main yet");
        return;
      }

      const res = await post(srv.base, "/api/runs", { pipelineId: ctx.quickPipeline.id, inputs: { question: "Say something short about patch cables." } });
      assert.equal(res.status, 202, res.text);
      const runId = res.json.run.id;
      const done = await sse.waitForEvent((e) => e.event === "run" && e.data && e.data.id === runId && e.data.status === "succeeded", {
        timeout: 5000,
        label: "run succeeded event",
      });
      assert.equal(done.data.output.kind, "text");
      assert.deepEqual(done.data.steps.map((s) => s.status), ["done"]);

      const indexes = sse.events.map((e, i) => ({ e, i })).filter(({ e }) => e.event === "run" && e.data && e.data.id === runId);
      assert.ok(indexes.length >= 2, `expected several run events, saw ${indexes.length}`);
      const helloIndex = sse.events.findIndex((e) => e.event === "hello");
      assert.ok(helloIndex === 0, "hello should be the first SSE event");
      assert.ok(indexes[0].i > helloIndex);
      const statuses = indexes.map(({ e }) => e.data.status);
      assert.ok(statuses.includes("running") || statuses.includes("queued"), `expected an in-flight update, saw ${statuses.join(",")}`);
      assert.equal(statuses[statuses.length - 1], "succeeded");
    } finally {
      await sse.close();
    }
  });

  test("GET /api/stream caps live clients at 24 → 503 with Retry-After: 5, then recovers", { timeout: 30000 }, async () => {
    const MAX = 24;
    const opened = [];
    let probe = null;
    try {
      for (let i = 0; i < MAX; i++) {
        const conn = await openSse(srv.base);
        opened.push(conn);
        assert.equal(conn.res.status, 200, `connection ${i + 1} of ${MAX} should be accepted, got ${conn.res.status}`);
      }
      const hello = await opened[0].waitForEvent((e) => e.event === "hello", { timeout: 3000, label: "hello event" });
      assert.equal(hello.data.mode, "demo");

      const over = await get(srv.base, "/api/stream");
      assert.equal(over.status, 503, `the 25th live connection should get 503, got ${over.status}`);
      assert.match(over.headers.get("content-type") || "", /application\/json/);
      assert.equal(typeof over.json.error, "string");
      assert.equal(over.headers.get("retry-after"), "5", "503 should carry Retry-After: 5");

      // Ordinary API requests still work while the live stream is full.
      assert.equal((await get(srv.base, "/api/healthz")).status, 200);
    } finally {
      await Promise.all(opened.map((c) => c.close().catch(() => {})));
    }
    // Once clients disconnect, slots free up again.
    await sleep(150);
    const started = Date.now();
    let recovered = false;
    while (Date.now() - started < 5000 && !recovered) {
      const conn = await openSse(srv.base);
      if (conn.res.status === 200) {
        probe = conn;
        recovered = true;
      } else {
        await conn.close().catch(() => {});
        await sleep(60);
      }
    }
    if (probe) await probe.close().catch(() => {});
    assert.ok(recovered, "a new live connection should be accepted after earlier clients closed");
  });

  // ---------- static, security headers, routing errors ----------

  test("GET / and /assets/* serve content with the right content types", async () => {
    const root = await get(srv.base, "/");
    assert.equal(root.status, 200);
    assert.match(root.headers.get("content-type") || "", /^text\/html/);

    const css = await get(srv.base, "/assets/app.css");
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") || "", /^text\/css/);
    assert.match(css.headers.get("cache-control") || "", /no-cache/);

    const js = await get(srv.base, "/assets/app.js");
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") || "", /javascript/);
    assert.match(js.headers.get("cache-control") || "", /no-cache/);

    const icon = await get(srv.base, "/assets/icon.svg");
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get("content-type") || "", /^image\/svg\+xml/);
    assert.match(icon.headers.get("cache-control") || "", /no-cache/);

    const favicon = await get(srv.base, "/favicon.ico");
    assert.equal(favicon.status, 204);
  });

  test("security headers (nosniff, CSP, frame/referrer policy) on / and /api/*", async () => {
    for (const p of ["/", "/api/healthz", "/api/state", "/api/pipelines", "/api/nope", "/assets/app.css"]) {
      const res = await get(srv.base, p);
      const h = res.headers;
      assert.equal(h.get("x-content-type-options"), "nosniff", `${p}: x-content-type-options`);
      assert.equal(h.get("x-powered-by"), null, `${p}: must not advertise x-powered-by`);
      const csp = h.get("content-security-policy") || "";
      assert.ok(csp.length > 0, `${p}: Content-Security-Policy missing`);
      assert.match(csp, /default-src\s+'self'/, `${p}: CSP should restrict default-src to 'self' (got: ${csp})`);
      assert.match(csp, /frame-ancestors\s+'none'/, `${p}: CSP should set frame-ancestors 'none' (got: ${csp})`);
      assert.ok(!/unsafe-eval/.test(csp), `${p}: CSP must not allow unsafe-eval`);
      assert.ok(h.get("x-frame-options") || /frame-ancestors/.test(csp), `${p}: clickjacking protection missing`);
      assert.ok(h.get("referrer-policy"), `${p}: referrer-policy missing`);
    }
  });

  test("unknown routes and wrong methods return JSON errors with the right status", async () => {
    const unknownApi = await get(srv.base, "/api/does-not-exist");
    assert.equal(unknownApi.status, 404);
    assert.match(unknownApi.headers.get("content-type") || "", /application\/json/);
    assert.equal(typeof unknownApi.json.error, "string");

    const unknownPage = await get(srv.base, "/not-a-real-page");
    assert.equal(unknownPage.status, 404);
    assert.match(unknownPage.headers.get("content-type") || "", /text\/plain/);

    const postHealth = await post(srv.base, "/api/healthz", {});
    assert.equal(postHealth.status, 405);
    assert.match(postHealth.headers.get("content-type") || "", /application\/json/);
    assert.equal(typeof postHealth.json.error, "string");
    assert.match(postHealth.headers.get("allow") || "", /GET/);

    const deleteState = await del(srv.base, "/api/state");
    assert.equal(deleteState.status, 405);
    assert.match(deleteState.headers.get("allow") || "", /GET/);

    const putRuns = await put(srv.base, "/api/runs", {});
    assert.equal(putRuns.status, 405);
    assert.match(putRuns.headers.get("allow") || "", /GET/);
    assert.match(putRuns.headers.get("allow") || "", /POST/);

    const deletePipelines = await del(srv.base, "/api/pipelines");
    assert.equal(deletePipelines.status, 405);
    assert.match(deletePipelines.headers.get("allow") || "", /GET/);
    assert.match(deletePipelines.headers.get("allow") || "", /POST/);

    const postStream = await post(srv.base, "/api/stream", {});
    assert.equal(postStream.status, 405);
    assert.match(postStream.headers.get("allow") || "", /GET/);

    const postArtifact = await post(srv.base, "/api/artifacts/art_0000000000", {});
    assert.equal(postArtifact.status, 405);
    assert.match(postArtifact.headers.get("allow") || "", /GET/);

    const putUploads = await put(srv.base, "/api/uploads", {});
    assert.equal(putUploads.status, 405);
    assert.match(putUploads.headers.get("allow") || "", /POST/);
  });

  // ---------- Host header guard (token-less mode) ----------

  test("Host header guard rejects foreign hosts in token-less mode", async () => {
    const evilApi = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: "evil.example" } });
    assert.equal(evilApi.status, 403, `foreign Host on /api/healthz should be 403, got ${evilApi.status}`);
    const evilRoot = await rawRequest(srv.port, { method: "GET", path: "/", headers: { Host: "evil.example:4340" } });
    assert.equal(evilRoot.status, 403, `foreign Host on / should be 403, got ${evilRoot.status}`);
    const evilState = await rawRequest(srv.port, { method: "GET", path: "/api/state", headers: { Host: "evil.example" } });
    assert.equal(evilState.status, 403);

    const localhost = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: `localhost:${srv.port}` } });
    assert.equal(localhost.status, 200);
    const loopback = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: `127.0.0.1:${srv.port}` } });
    assert.equal(loopback.status, 200);
    const sub = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: `bench.localhost:${srv.port}` } });
    assert.equal(sub.status, 200, "*.localhost should be accepted");
    const otherLoopback = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: `127.0.0.2:${srv.port}` } });
    assert.equal(otherLoopback.status, 200, "127.x.x.x should be accepted");
    const ipv6 = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: `[::1]:${srv.port}` } });
    assert.equal(ipv6.status, 200, "[::1] should be accepted");
    const evilPost = await rawRequest(srv.port, {
      method: "POST",
      path: "/api/pipelines",
      headers: { Host: "evil.example", "content-type": "application/json", "content-length": 2 },
      body: "{}",
    });
    assert.equal(evilPost.status, 403, "foreign Host must be refused before any route runs");
  });

  test("Host guard accepts the machine hostname and mixed-case loopback, rejects lookalike hosts", async () => {
    const health = (host) => rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: host } });

    // This machine's own hostname is part of the allow-list (SPEC §8).
    const machine = await health(`${os.hostname()}:${srv.port}`);
    assert.equal(machine.status, 200, `Host: ${os.hostname()} should be accepted for a local browser, got ${machine.status}`);
    const machineBare = await health(os.hostname());
    assert.equal(machineBare.status, 200, "the hostname without a port should be accepted too");
    for (const ok of [`LOCALHOST:${srv.port}`, "LocalHost", `[::1]`, `127.0.0.1`, `sub.bench.localhost:${srv.port}`, `127.255.255.1:${srv.port}`]) {
      const res = await health(ok);
      assert.equal(res.status, 200, `Host: ${ok} should be accepted, got ${res.status}`);
    }

    // Lookalikes that merely contain an allowed name must not slip through.
    for (const bad of [
      `localhost.evil.example`,
      `evil-localhost`,
      `localhostevil`,
      `127.0.0.1.evil.example`,
      `evil.127.0.0.1`,
      `evil.localhost.example`,
      `127.0.0.1.nip.io`,
      `127.0.0.1.localhost.evil.example`,
      `0x7f.0.0.1`,
      `127.1`,
      `localhost.`,
      `evil.example, localhost`,
    ]) {
      const res = await health(bad);
      assert.equal(res.status, 403, `Host: ${bad} must be refused with 403, got ${res.status}`);
    }

    // The guard applies to static files, artifacts and SSE too, not just /api JSON routes.
    const root = await rawRequest(srv.port, { method: "GET", path: "/", headers: { Host: "evil.example" } });
    assert.equal(root.status, 403);
    const stream = await rawRequest(srv.port, { method: "GET", path: "/api/stream", headers: { Host: "evil.example", accept: "text/event-stream" } });
    assert.equal(stream.status, 403, "a cross-origin EventSource must not be able to open the SSE stream");
  });

  test("Host guard refuses a bracketed IPv6 literal with trailing junk", async () => {
    for (const bad of [`[::1].evil.example`, `[::1]evil`, `[::1]:${srv.port}junk`, `[::1]evil.example:${srv.port}`]) {
      const res = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: bad } });
      assert.equal(res.status, 403, `Host: ${bad} must be refused with 403, got ${res.status}`);
    }
  });

  test("Host guard requires well-formed DNS labels under .localhost", async () => {
    for (const bad of ["sub.-.localhost", "a..localhost", "-.localhost", ".localhost", "sub-.localhost"]) {
      const res = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: `${bad}:${srv.port}` } });
      assert.equal(res.status, 403, `Host: ${bad} must be refused with 403, got ${res.status}`);
    }
  });

  test("Host guard refuses userinfo or non-numeric ports in Host", async () => {
    for (const bad of [`localhost:${srv.port}@evil.example`, "localhost:abc", `127.0.0.1:${srv.port}@evil.example`, `localhost:${srv.port}:80`]) {
      const res = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: bad } });
      assert.equal(res.status, 403, `Host: ${bad} must be refused with 403, got ${res.status}`);
    }
  });

  // ---------- failure path & remaining route contracts ----------

  test("a failing step marks the run failed, skips the rest and never leaks a stack", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const created = await post(
      srv.base,
      "/api/pipelines",
      samplePipeline({
        name: "Silent bench",
        description: "Speech with nothing to read fails cleanly.",
        inputs: [],
        steps: [
          { id: "blank", type: "template", template: "   " },
          { id: "speak", type: "tts", text: "{{prev}}" },
          { id: "result", type: "output", value: "{{prev}}" },
        ],
      })
    );
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    const sse = await openSse(srv.base);
    try {
      await sse.waitForEvent((e) => e.event === "hello", { timeout: 3000, label: "hello event" });
      const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: {} });
      assert.equal(started.status, 202, started.text);
      assert.equal(started.json.run.status, "queued");
      const runId = started.json.run.id;
      assert.match(runId, RUN_ID_RE);

      const run = await pollRun(srv.base, runId, { timeout: 10000 });
      assert.equal(run.status, "failed", `expected the run to fail, got ${run.status}`);
      assert.equal(typeof run.error, "string");
      assert.ok(run.error.length > 0 && run.error.length <= 400, `error must be short and present: ${run.error}`);
      assert.ok(!/\n\s+at\s/.test(run.error), "error must not carry a stack trace");
      assert.deepEqual(run.steps.map((s) => s.status), ["done", "failed", "skipped"]);
      assert.equal(run.steps[0].output.text, "   ");
      assert.equal(run.steps[1].type, "tts");
      assert.equal(typeof run.steps[1].error, "string");
      assert.ok(run.steps[1].error.length > 0 && run.steps[1].error.length <= 400);
      assert.equal(run.steps[1].output, null, "a failed step must not report output");
      assert.equal(run.steps[2].output, null);
      assert.ok(run.steps[2].startedAt === null || typeof run.steps[2].startedAt === "string", "a skipped step may carry a timestamp or none");
      assert.equal(run.output, null, "a failed run has no output");
      assert.equal(typeof run.durationMs, "number");
      assert.equal(typeof run.endedAt, "string");
      assert.equal(run.steps[1].endedAt !== null, true);

      // The failed run is persisted and listed as a summary with no output.
      const fetched = await get(srv.base, `/api/runs/${runId}`);
      assert.equal(fetched.status, 200);
      assert.equal(fetched.json.run.status, "failed");
      assert.equal(fetched.json.run.error, run.error);
      const listed = await get(srv.base, `/api/runs?pipelineId=${pipeline.id}`);
      assert.equal(listed.status, 200);
      const summary = listed.json.runs.find((r) => r.id === runId);
      assert.ok(summary, "failed run should be listed");
      assert.equal(summary.status, "failed");
      assert.equal(summary.outputKind, null);
      assert.equal(summary.outputPreview, "");
      assert.equal(typeof summary.durationMs, "number");
      assert.equal(summary.steps, undefined);

      // SSE carried the failed transition.
      const failedEvent = await sse.waitForEvent(
        (e) => e.event === "run" && e.data && e.data.id === runId && e.data.status === "failed",
        { timeout: 5000, label: "run failed SSE event" }
      );
      assert.equal(failedEvent.data.error, run.error);
      assert.deepEqual(failedEvent.data.steps.map((s) => s.status), ["done", "failed", "skipped"]);

      // A failed run cannot be cancelled afterwards.
      const cancel = await post(srv.base, `/api/runs/${runId}/cancel`, {});
      assert.equal(cancel.status, 409, cancel.text);
    } finally {
      await sse.close();
      const removed = await del(srv.base, `/api/pipelines/${pipeline.id}`);
      assert.equal(removed.status, 200);
    }
  });

  test("HEAD /api/stream answers 200 with an empty body; item routes enforce 405 + Allow", async (t) => {
    const head = await request(srv.base, "HEAD", "/api/stream");
    assert.equal(head.status, 200, `HEAD /api/stream should be 200, got ${head.status}`);
    assert.match(head.headers.get("content-type") || "", /text\/event-stream/);
    assert.equal(head.buf.length, 0, "HEAD must not send a body");

    const cases = [
      ["GET", "/api/engines/discover", /POST/],
      ["PATCH", "/api/engines/discover", /POST/],
      ["DELETE", "/api/engines/discover", /POST/],
      ["PUT", "/api/engines/eng_0000000000", /GET/],
      ["POST", "/api/engines/eng_0000000000", /PATCH/],
      ["GET", "/api/engines/eng_0000000000/refresh", /POST/],
      ["DELETE", "/api/pipelines/pip_0000000000/duplicate", /POST/],
      ["GET", "/api/runs/run_0000000000/cancel", /POST/],
      ["POST", "/api/runs/run_0000000000/cancel/extra", null],
    ];
    for (const [method, pathname, allowPattern] of cases) {
      const res = await request(srv.base, method, pathname, method === "GET" || method === "DELETE" ? {} : { body: {} });
      if (allowPattern) {
        assert.equal(res.status, 405, `${method} ${pathname}: expected 405, got ${res.status} ${res.text.slice(0, 120)}`);
        assert.match(res.headers.get("content-type") || "", /application\/json/);
        assert.equal(typeof res.json.error, "string");
        assert.match(res.headers.get("allow") || "", allowPattern, `${method} ${pathname}: unexpected Allow header`);
      } else {
        assert.equal(res.status, 404, `${method} ${pathname}: expected 404, got ${res.status}`);
        assert.equal(typeof res.json.error, "string");
      }
    }

    t.after(async () => {
      if (ctx.extraRunId) await del(srv.base, `/api/runs/${ctx.extraRunId}`);
    });
    const started = await post(srv.base, "/api/runs", {
      pipelineId: ctx.quickPipeline.id,
      inputs: fillInputs(ctx.quickPipeline, QUESTION),
    });
    assert.equal(started.status, 202, started.text);
    ctx.extraRunId = started.json.run.id;
    const done = await pollRun(srv.base, ctx.extraRunId, { timeout: 10000 });
    assert.equal(done.status, "succeeded", `run failed: ${done.error}`);
    const wrongMethod = await post(srv.base, `/api/runs/${ctx.extraRunId}`, {});
    assert.equal(wrongMethod.status, 405, `POST on an existing run should be 405, got ${wrongMethod.status}`);
    assert.match(wrongMethod.headers.get("allow") || "", /GET/);
    assert.match(wrongMethod.headers.get("allow") || "", /DELETE/);
    assert.match(wrongMethod.headers.get("content-type") || "", /application\/json/);
    const putCancel = await put(srv.base, `/api/runs/${ctx.extraRunId}/cancel`, {});
    assert.equal(putCancel.status, 405, "cancel only accepts POST");
    assert.match(putCancel.headers.get("allow") || "", /POST/);
  });

  test("POST /api/engines rejects bad kind, scheme, name and oversized workflowJson with 400", async () => {
    const cases = [
      ["unknown kind", { kind: "not-a-kind" }, /kind/i],
      ["non-http url", { kind: "ollama", url: "ftp://127.0.0.1:11434" }, /url|http/i],
      ["name over 60 chars", { kind: "ollama", name: "n".repeat(61) }, /name/i],
      ["workflowJson over 60000 chars", { kind: "comfyui", config: { workflowJson: "w".repeat(60001) } }, /workflowJson/i],
    ];
    const before = (await get(srv.base, "/api/engines")).json.engines.map((e) => e.id);
    for (const [label, body, pattern] of cases) {
      const res = await post(srv.base, "/api/engines", body);
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${res.text.slice(0, 160)}`);
      assert.equal(typeof res.json.error, "string", `${label}: expected a JSON error`);
      assert.match(res.json.error, pattern, `${label}: unexpected message "${res.json.error}"`);
    }
    const after = (await get(srv.base, "/api/engines")).json.engines.map((e) => e.id);
    assert.deepEqual(after, before, "rejected engines must not be stored");
  });

  test("GET /api/state keeps the data directory private and reports the package version", async () => {
    const pkg = require("../package.json");
    const res = await get(srv.base, "/api/state");
    assert.equal(res.status, 200);
    const meta = res.json.meta;
    assert.equal(meta.name, "jackfield");
    assert.equal(meta.version, pkg.version);
    assert.equal(meta.mode, "demo");
    assert.equal(meta.demo, true);
    assert.equal(meta.dataDir, undefined, "meta must not expose the data directory");
    assert.ok(!res.text.includes(srv.dataDir), "state must not leak the absolute dataDir path");
    assert.ok(!res.text.includes(srv.dataDir.replace(/\\/g, "\\\\")), "state must not leak the escaped dataDir path");
  });

  test("HTTP server hardening matches the contract limits", () => {
    assert.ok(srv.server, "startServer should expose the underlying http.Server");
    assert.equal(srv.server.maxConnections, 256, "SPEC §8: server.maxConnections = 256");
    assert.equal(srv.server.headersTimeout, 20000, "SPEC §8: headersTimeout = 20 s");
    assert.equal(srv.server.requestTimeout, 30000, "SPEC §8: requestTimeout = 30 s");
  });

  test("malformed percent-encoded item ids return 404 JSON, never 500", async () => {
    const BAD = "%E0%A4%A";
    const host = `127.0.0.1:${srv.port}`;
    const jsonHeaders = { Host: host, "content-type": "application/json", "content-length": 2 };
    const routes = [
      ["GET", `/api/pipelines/${BAD}`, null],
      ["PUT", `/api/pipelines/${BAD}`, "{}"],
      ["DELETE", `/api/pipelines/${BAD}`, null],
      ["POST", `/api/pipelines/${BAD}/duplicate`, "{}"],
      ["GET", `/api/engines/${BAD}`, null],
      ["PATCH", `/api/engines/${BAD}`, "{}"],
      ["DELETE", `/api/engines/${BAD}`, null],
      ["POST", `/api/engines/${BAD}/refresh`, "{}"],
      ["GET", `/api/runs/${BAD}`, null],
      ["POST", `/api/runs/${BAD}/cancel`, "{}"],
      ["DELETE", `/api/runs/${BAD}`, null],
      ["GET", `/api/artifacts/${BAD}`, null],
    ];
    for (const [method, pathname, body] of routes) {
      const res = await rawRequest(srv.port, {
        method,
        path: pathname,
        headers: body === null ? { Host: host } : jsonHeaders,
        body: body === null ? undefined : body,
      });
      assert.equal(res.status, 404, `${method} ${pathname}: expected 404, got ${res.status} ${res.text.slice(0, 120)}`);
      assert.match(res.headers["content-type"] || "", /application\/json/, `${method} ${pathname}: expected a JSON error`);
      let parsed = null;
      try {
        parsed = JSON.parse(res.text);
      } catch {
        parsed = null;
      }
      assert.ok(parsed && typeof parsed.error === "string" && parsed.error.length > 0, `${method} ${pathname}: expected {error}, got ${res.text.slice(0, 120)}`);
    }

    // A well-formed unknown id on the same routes still answers the same 404 shape.
    const normal = await rawRequest(srv.port, { method: "GET", path: "/api/pipelines/pip_0000000000", headers: { Host: host } });
    assert.equal(normal.status, 404);
    assert.equal(typeof JSON.parse(normal.text).error, "string");
  });

  test("uploads accept every allowed image type and audio subtype, and reject other image types", async () => {
    const allowed = [
      ["image/jpeg", "photo.jpg"],
      ["image/webp", "sketch.webp"],
      ["image/gif", "loop.gif"],
      ["image/svg+xml", "badge.svg"],
      ["audio/mpeg", "memo.mp3"],
      ["audio/ogg", "memo.ogg"],
    ];
    for (const [mime, name] of allowed) {
      const bytes = Buffer.from(`jackfield upload fixture for ${mime}\n`);
      const sha = crypto.createHash("sha256").update(bytes).digest("hex");
      const res = await request(srv.base, "POST", `/api/uploads?name=${encodeURIComponent(name)}`, {
        body: bytes,
        headers: { "content-type": mime },
      });
      assert.equal(res.status, 201, `${mime}: ${res.text.slice(0, 200)}`);
      const art = res.json.artifact;
      assert.match(art.id, ARTIFACT_ID_RE);
      assert.equal(art.kind, "upload", `${mime}: kind`);
      assert.equal(art.mime, mime, `${mime}: stored mime`);
      assert.equal(art.name, name, `${mime}: stored name`);
      assert.equal(art.bytes, bytes.length, `${mime}: byte count`);
      assert.equal(art.sha256, sha, `${mime}: sha256`);

      const inline = await get(srv.base, `/api/artifacts/${art.id}`);
      assert.equal(inline.status, 200, `${mime}: artifact should be readable`);
      assert.equal((inline.headers.get("content-type") || "").split(";")[0].trim(), mime, `${mime}: served content-type`);
      assert.ok(inline.buf.equals(bytes), `${mime}: bytes should round-trip`);
    }

    for (const [mime, name] of [
      ["image/bmp", "bitmap.bmp"],
      ["image/tiff", "scan.tiff"],
      ["application/pdf", "notes.pdf"],
    ]) {
      const res = await request(srv.base, "POST", `/api/uploads?name=${name}`, {
        body: Buffer.from("not an allowed upload type"),
        headers: { "content-type": mime },
      });
      assert.equal(res.status, 415, `${mime}: expected 415, got ${res.status} ${res.text.slice(0, 120)}`);
      assert.equal(typeof res.json.error, "string");
    }
  });

  test("overlapping runs finish independently and each streams its own updates", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const created = await post(srv.base, "/api/pipelines", {
      name: "Three questions at once",
      description: "One language-model step that can be started several times in parallel.",
      inputs: [{ key: "question", label: "Question", type: "text", required: true }],
      steps: [
        { id: "lead", type: "template", template: "Bench question: {{inputs.question}}" },
        { id: "answer", type: "llm", prompt: "{{prev.text}}" },
        { id: "result", type: "output", value: "{{steps.lead.text}}\n\n{{prev.text}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    const sse = await openSse(srv.base);
    try {
      await sse.waitForEvent((e) => e.event === "hello", { timeout: 3000, label: "hello event" });

      const questions = ["first lantern", "second lantern", "third lantern"];
      const started = await Promise.all(
        questions.map((q) => post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question: q } }))
      );
      for (const res of started) {
        assert.equal(res.status, 202, res.text);
        assert.equal(res.json.run.status, "queued");
      }
      const ids = started.map((res) => res.json.run.id);
      assert.equal(new Set(ids).size, ids.length, "each concurrent run needs its own id");

      const runs = await Promise.all(ids.map((id) => pollRun(srv.base, id, { timeout: 10000 })));
      runs.forEach((run, i) => {
        assert.equal(run.status, "succeeded", `run ${i} failed: ${run.error}`);
        assert.equal(run.id, ids[i]);
        assert.deepEqual(run.steps.map((s) => s.status), ["done", "done", "done"]);
        assert.equal(run.steps[1].engine, "demo");
        assert.equal(run.output.kind, "text");
        assert.ok(run.output.text.includes(`Bench question: ${questions[i]}`), `run ${i} should echo its own question only`);
        for (let j = 0; j < questions.length; j++) {
          if (j !== i) assert.ok(!run.output.text.includes(questions[j]), `run ${i} leaked text from run ${j}`);
        }
      });

      // Interleaved execution must not mix up inputs or steps in the stored history either.
      for (let i = 0; i < ids.length; i++) {
        const stored = await get(srv.base, `/api/runs/${ids[i]}`);
        assert.equal(stored.status, 200);
        assert.equal(stored.json.run.inputs.question, questions[i]);
        assert.ok(stored.json.run.output.text.includes(`Bench question: ${questions[i]}`));
        await sse.waitForEvent(
          (e) => e.event === "run" && e.data && e.data.id === ids[i] && e.data.status === "succeeded",
          { timeout: 5000, label: `run ${i} succeeded event` }
        );
      }
    } finally {
      await sse.close();
      await del(srv.base, `/api/pipelines/${pipeline.id}`);
    }
  });

  test("deleting a pipeline keeps its run history; repeated duplicates get unique names", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const created = await post(srv.base, "/api/pipelines", {
      name: "Short-lived bench",
      description: "Runs once, then the pipeline definition is removed.",
      inputs: [{ key: "topic", label: "Topic", type: "text", required: true }],
      steps: [
        { id: "note", type: "template", template: "Archived note: {{inputs.topic}}" },
        { id: "result", type: "output", value: "{{prev}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { topic: "kept in history" } });
    assert.equal(started.status, 202, started.text);
    const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `run failed: ${run.error}`);

    const removed = await del(srv.base, `/api/pipelines/${pipeline.id}`);
    assert.equal(removed.status, 200);
    assert.equal((await get(srv.base, `/api/pipelines/${pipeline.id}`)).status, 404);

    const history = await get(srv.base, `/api/runs/${run.id}`);
    assert.equal(history.status, 200, "a finished run should outlive its pipeline definition");
    assert.equal(history.json.run.pipelineId, pipeline.id);
    assert.equal(history.json.run.pipelineName, "Short-lived bench");
    assert.equal(history.json.run.output.kind, "text");
    assert.equal(history.json.run.output.text, "Archived note: kept in history");

    const list = await get(srv.base, "/api/runs");
    const summary = list.json.runs.find((r) => r.id === run.id);
    assert.ok(summary, "the run should still be listed after its pipeline is deleted");
    assert.equal(summary.pipelineName, "Short-lived bench");
    const state = await get(srv.base, "/api/state");
    assert.ok(state.json.runs.some((r) => r.id === run.id), "state.runs should still include the run");
    assert.ok(!state.json.pipelines.some((p) => p.id === pipeline.id));

    // Duplicating the same starter twice in a row must not produce two identical names.
    const allPipelines = (await get(srv.base, "/api/pipelines")).json.pipelines;
    const source = allPipelines.find((p) => p.builtin) || allPipelines[0];
    assert.ok(source, "expected at least one pipeline to duplicate");
    const first = await post(srv.base, `/api/pipelines/${source.id}/duplicate`, {});
    const second = await post(srv.base, `/api/pipelines/${source.id}/duplicate`, {});
    assert.equal(first.status, 201, first.text);
    assert.equal(second.status, 201, second.text);
    try {
      const p1 = first.json.pipeline;
      const p2 = second.json.pipeline;
      assert.notEqual(p1.id, p2.id);
      assert.notEqual(p1.name, p2.name, "duplicate names should be made unique");
      assert.notEqual(p1.name, source.name);
      assert.equal(p1.builtin, false);
      assert.equal(p2.builtin, false);
      assert.deepEqual(p1.steps.map((s) => s.type), source.steps.map((s) => s.type), "the copy keeps the step wiring");
      assert.deepEqual((p1.inputs || []).map((i) => i.key), (source.inputs || []).map((i) => i.key));
      const names = (await get(srv.base, "/api/pipelines")).json.pipelines.map((p) => p.name);
      assert.equal(new Set(names).size, names.length, `pipeline names should stay unique: ${names.join(" | ")}`);
    } finally {
      await del(srv.base, `/api/pipelines/${first.json.pipeline.id}`);
      await del(srv.base, `/api/pipelines/${second.json.pipeline.id}`);
      await del(srv.base, `/api/runs/${run.id}`);
    }
  });

  // ---------- static method guard, chunked uploads, lifecycle ----------

  test("static routes reject non-GET methods with 405 JSON and Allow: GET, HEAD", async () => {
    const cases = [
      ["POST", "/", {}],
      ["PUT", "/assets/app.css", "body{}"],
      ["DELETE", "/assets/icon.svg", undefined],
      ["PATCH", "/favicon.ico", {}],
    ];
    for (const [method, pathname, body] of cases) {
      const res = await request(srv.base, method, pathname, { body });
      assert.equal(res.status, 405, `${method} ${pathname} should be 405`);
      assert.match(res.headers.get("content-type") || "", /application\/json/, `${method} ${pathname}: JSON error expected`);
      assert.equal(typeof res.json.error, "string");
      const allow = res.headers.get("allow") || "";
      assert.match(allow, /GET/, `${method} ${pathname}: Allow should list GET`);
      assert.match(allow, /HEAD/, `${method} ${pathname}: Allow should list HEAD`);
    }
    // The guard must not have disturbed normal reads.
    const home = await get(srv.base, "/");
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type") || "", /^text\/html/);
  });

  test("an oversized chunked upload without Content-Length is rejected with 413", { timeout: 25000 }, async () => {
    const result = await new Promise((resolve, reject) => {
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
          port: srv.port,
          path: "/api/uploads?name=chunked.wav",
          method: "POST",
          // No content-length: node sends Transfer-Encoding: chunked.
          headers: { "content-type": "audio/wav" },
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const buf = Buffer.concat(chunks);
            const text = buf.toString("utf8");
            let json = null;
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
            response = { status: res.statusCode, headers: res.headers, text, json };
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
      req.setTimeout(20000, () => req.destroy(new Error("chunked upload: timeout")));
      const chunk = Buffer.alloc(64 * 1024, 0x41);
      const limit = 21 * 1024 * 1024;
      let sent = 0;
      const pump = () => {
        while (sent < limit) {
          if (response) return;
          sent += chunk.length;
          if (!req.write(chunk)) {
            req.once("drain", pump);
            return;
          }
        }
        try {
          req.end();
        } catch {
          // server may already have answered
        }
      };
      pump();
    });
    assert.equal(result.status, 413, `expected 413 for an oversized chunked upload, got ${result.status}: ${result.text.slice(0, 200)}`);
    assert.match(result.headers["content-type"] || "", /application\/json/);
    assert.equal(typeof result.json.error, "string");
    // The server stays healthy and keeps serving after the rejected upload.
    const health = await get(srv.base, "/api/healthz");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
  });

  test("stt steps default audio to {{prev}} and keep language; oversized language is rejected", async () => {
    const created = await post(srv.base, "/api/pipelines", {
      name: "Memo default wiring",
      inputs: [{ key: "memo", label: "Memo", type: "audio", required: true }],
      steps: [
        { id: "hear", type: "stt", audio: "   " },
        { id: "say", type: "stt", audio: "{{inputs.memo}}", language: "en-US" },
        { id: "out", type: "output", value: "{{prev}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    try {
      const [first, second] = pipeline.steps;
      assert.equal(first.audio, "{{prev}}", "blank audio should fall back to the previous step");
      assert.equal(first.language, "");
      assert.equal(second.audio, "{{inputs.memo}}");
      assert.equal(second.language, "en-US");
    } finally {
      await del(srv.base, `/api/pipelines/${pipeline.id}`);
    }

    const tooLong = await post(srv.base, "/api/pipelines", {
      name: "Long language",
      steps: [{ id: "hear", type: "stt", language: "x".repeat(81) }],
    });
    assert.equal(tooLong.status, 400);
    assert.match(tooLong.json.error, /language/i);
  });

  test("stopping the app with an open SSE client ends the stream cleanly", { timeout: 25000 }, async () => {
    const other = await startServer();
    const controller = new AbortController();
    let stopped = null;
    try {
      const res = await fetch(other.base + "/api/stream", {
        headers: { accept: "text/event-stream" },
        signal: controller.signal,
      });
      assert.equal(res.status, 200);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let seen = "";
      while (!seen.includes("event: hello")) {
        const { value, done } = await reader.read();
        assert.ok(!done, "stream ended before the hello event");
        seen += decoder.decode(value, { stream: true });
      }
      const ended = (async () => {
        try {
          for (;;) {
            const { done } = await reader.read();
            if (done) return "eof";
          }
        } catch (err) {
          return "error:" + (err && err.name ? err.name : "unknown");
        }
      })();
      stopped = other.close();
      const outcome = await Promise.race([ended, stopped.then(() => sleep(3000)).then(() => "timeout")]);
      assert.notEqual(outcome, "timeout", "the SSE stream should close shortly after the app stops");
    } finally {
      controller.abort();
      if (!stopped) await other.close();
      else await stopped;
    }
  });

  test("start() rejects with EADDRINUSE when the port is taken and stop() still releases the app", { timeout: 20000 }, async () => {
    const net = require("node:net");
    const blocker = net.createServer();
    await new Promise((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(0, "127.0.0.1", resolve);
    });
    const takenPort = blocker.address().port;
    const dataDir = makeTempDir("jackfield-port-");
    let app = null;
    try {
      app = await loadServerModule().createJackfield({ demo: true, port: takenPort, host: "127.0.0.1", dataDir, token: null });
      await assert.rejects(
        () => app.start(),
        (err) => Boolean(err && (err.code === "EADDRINUSE" || /EADDRINUSE/.test(String(err.message)))),
        "starting on a taken port should fail with EADDRINUSE"
      );
      await app.stop();
      // stop() must release what start() acquired: the port and the data directory lock.
      await new Promise((resolve) => blocker.close(resolve));
      const probe = net.createServer();
      await new Promise((resolve, reject) => {
        probe.once("error", reject);
        probe.listen(takenPort, "127.0.0.1", resolve);
      });
      await new Promise((resolve) => probe.close(resolve));
    } finally {
      try {
        if (blocker.listening) await new Promise((resolve) => blocker.close(resolve));
      } catch {
        // already closed
      }
      if (app) {
        try {
          await app.stop();
        } catch {
          // ignore
        }
      }
      safeRm(dataDir);
    }
  });

  test("run inputs: optional text falls back to its default, non-object inputs count as empty, unknown keys are dropped", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const created = await post(srv.base, "/api/pipelines", {
      name: "Inputs bench",
      description: "Exercises every optional-input rule at run time.",
      inputs: [
        { key: "question", label: "Question", type: "text", required: true },
        { key: "style", label: "Style", type: "text", required: false, default: "calm and plain" },
        { key: "notes", label: "Notes", type: "text", required: false },
        { key: "clip", label: "Clip", type: "audio", required: false },
      ],
      steps: [
        { id: "note", type: "template", template: "{{inputs.question}} / {{inputs.style}} / {{inputs.notes}} / {{inputs.clip}}" },
        { id: "result", type: "output", value: "{{prev}}" },
      ],
    });
    assert.equal(created.status, 201, created.text.slice(0, 240));
    const pipe = created.json.pipeline;
    try {
      // Missing `inputs` or a non-object `inputs` (array, string) is the same as no inputs at all.
      for (const [label, body] of [
        ["no inputs key", { pipelineId: pipe.id }],
        ["inputs is null", { pipelineId: pipe.id, inputs: null }],
        ["inputs is an array", { pipelineId: pipe.id, inputs: ["question"] }],
        ["inputs is a string", { pipelineId: pipe.id, inputs: "question=hi" }],
      ]) {
        const res = await post(srv.base, "/api/runs", body);
        assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${res.text.slice(0, 200)}`);
        assert.ok(res.json.error.includes("Question"), `${label}: error should name the required label, got "${res.json.error}"`);
      }

      const blank = await post(srv.base, "/api/runs", { pipelineId: pipe.id, inputs: { question: "   \t\n " } });
      assert.equal(blank.status, 400, "a whitespace-only required text must be treated as empty");
      assert.ok(blank.json.error.includes("Question"));

      const badStyle = await post(srv.base, "/api/runs", { pipelineId: pipe.id, inputs: { question: "hi", style: ["calm"] } });
      assert.equal(badStyle.status, 400, "an optional text input still has to be a string when provided");
      assert.ok(badStyle.json.error.includes("Style"), badStyle.text.slice(0, 200));

      // Optional media inputs are only skipped when empty; a non-empty value must be a real upload id.
      const badClip = await post(srv.base, "/api/runs", { pipelineId: pipe.id, inputs: { question: "hi", clip: "art_0000000000" } });
      assert.equal(badClip.status, 400, "an optional audio input must be an existing upload when provided");
      assert.ok(badClip.json.error.includes("Clip"), badClip.text.slice(0, 200));

      // A real audio upload satisfies the optional clip input, and its id reaches the template.
      const wavUp = await request(srv.base, "POST", "/api/uploads?name=answer.wav", {
        body: makeWav(0.1),
        headers: { "content-type": "audio/wav" },
      });
      assert.equal(wavUp.status, 201, wavUp.text.slice(0, 200));
      const clipId = wavUp.json.artifact.id;
      const withClip = await post(srv.base, "/api/runs", { pipelineId: pipe.id, inputs: { question: "hi", clip: clipId } });
      assert.equal(withClip.status, 202, withClip.text.slice(0, 240));
      const clipRun = await pollRun(srv.base, withClip.json.run.id, { timeout: 10000 });
      assert.equal(clipRun.status, "succeeded", `run failed: ${clipRun.error}`);
      assert.equal(clipRun.inputs.clip, clipId);
      assert.equal(clipRun.output.text, `hi / calm and plain /  / ${clipId}`);

      const accepted = await post(srv.base, "/api/runs", {
        pipelineId: pipe.id,
        inputs: { question: "hi", style: "", unknown_key: "must be dropped" },
      });
      assert.equal(accepted.status, 202, accepted.text.slice(0, 240));
      const run = await pollRun(srv.base, accepted.json.run.id, { timeout: 10000 });
      assert.equal(run.status, "succeeded", `run failed: ${run.error}`);
      assert.deepEqual(run.inputs, { question: "hi", style: "calm and plain", notes: "", clip: "" });
      assert.equal(run.output.kind, "text");
      assert.equal(run.output.text, "hi / calm and plain /  / ");
    } finally {
      await del(srv.base, `/api/pipelines/${pipe.id}`);
    }
  });

  test("demo discovery is explicit, add:true adds nothing and discovery only answers POST", async () => {
    const before = await get(srv.base, "/api/engines");
    const countBefore = before.json.engines.length;

    const res = await post(srv.base, "/api/engines/discover", { add: true });
    assert.equal(res.status, 200, res.text.slice(0, 200));
    assert.deepEqual(res.json.found, [], "demo mode never reports local engines");
    assert.equal(res.json.demo, true, "demo discovery should say so explicitly");
    assert.equal(typeof res.json.probed, "number", "demo discovery reports how many candidates were skipped");
    assert.ok(res.json.probed >= 1);
    assert.equal(typeof res.json.notice, "string");
    assert.ok(res.json.notice.length > 0, "demo discovery should carry a short notice");

    const after = await get(srv.base, "/api/engines");
    assert.equal(after.json.engines.length, countBefore, "add:true must not register anything in demo mode");

    const getDiscover = await get(srv.base, "/api/engines/discover");
    assert.equal(getDiscover.status, 405);
    assert.equal(getDiscover.headers.get("allow"), "POST");
    assert.equal(typeof getDiscover.json.error, "string");

    const bodyless = await request(srv.base, "POST", "/api/engines/discover");
    assert.equal(bodyless.status, 200, bodyless.text.slice(0, 160));
    assert.equal(bodyless.json.probed, res.json.probed);
  });

  test("known item routes pin their allowed methods: PATCH pipelines, refresh, cancel, OPTIONS and HEAD", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const pipe = ctx.quickPipeline;
    const demo = (await get(srv.base, "/api/engines")).json.engines.find((e) => e.kind === "demo");

    const patchPipe = await patch(srv.base, `/api/pipelines/${pipe.id}`, { name: "Nope" });
    assert.equal(patchPipe.status, 405, `PATCH on a pipeline should be 405, got ${patchPipe.status}`);
    const pipeAllow = (patchPipe.headers.get("allow") || "").split(",").map((s) => s.trim()).sort();
    assert.deepEqual(pipeAllow, ["DELETE", "GET", "PUT"], `unexpected Allow for /api/pipelines/:id: ${pipeAllow.join(", ")}`);
    assert.equal(typeof patchPipe.json.error, "string");

    const postPipe = await post(srv.base, `/api/pipelines/${pipe.id}`, {});
    assert.equal(postPipe.status, 405);
    assert.match(postPipe.headers.get("allow") || "", /PUT/);

    // The stored pipeline is untouched by the refused PATCH.
    const still = await get(srv.base, `/api/pipelines/${pipe.id}`);
    assert.equal(still.json.pipeline.name, pipe.name);

    const getRefresh = await get(srv.base, `/api/engines/${demo.id}/refresh`);
    assert.equal(getRefresh.status, 405);
    assert.equal(getRefresh.headers.get("allow"), "POST");

    const getCancel = await get(srv.base, "/api/runs/run_0000000000/cancel");
    assert.equal(getCancel.status, 405, "cancel only answers POST even for unknown run ids");
    assert.equal(getCancel.headers.get("allow"), "POST");

    const optionsState = await request(srv.base, "OPTIONS", "/api/state");
    assert.equal(optionsState.status, 405, "OPTIONS on a known route is a method error, not a 404");
    assert.equal(optionsState.headers.get("allow"), "GET");
    assert.match(optionsState.headers.get("content-type") || "", /application\/json/);

    const headHealth = await request(srv.base, "HEAD", "/api/healthz");
    assert.equal(headHealth.status, 405, "healthz is GET-only per the contract");
    assert.equal(headHealth.headers.get("allow"), "GET");
    assert.equal(headHealth.buf.length, 0, "HEAD responses carry no body");

    const optionsUnknown = await request(srv.base, "OPTIONS", "/api/does-not-exist");
    assert.equal(optionsUnknown.status, 404);
    assert.equal(typeof optionsUnknown.json.error, "string");

    const postUnknownItem = await post(srv.base, "/api/artifacts/art_0000000000/nope", {});
    assert.equal(postUnknownItem.status, 404, "an unknown sub-route is still a 404, not a 405");
  });

  test("static aliases: /index.html mirrors /, HEAD sends headers only, uploads fall back to X-Filename or 'upload'", async () => {
    const root = await get(srv.base, "/");
    assert.equal(root.status, 200);
    const index = await get(srv.base, "/index.html");
    assert.equal(index.status, 200, index.text.slice(0, 160));
    assert.equal(index.text, root.text, "/index.html should serve the same document as /");
    assert.match(index.headers.get("content-type") || "", /^text\/html/);
    assert.equal(index.headers.get("cache-control"), "no-cache");
    assert.ok(index.buf.length > 0);

    const headRoot = await request(srv.base, "HEAD", "/");
    assert.equal(headRoot.status, 200);
    assert.equal(headRoot.buf.length, 0, "HEAD / must not send a body");
    assert.equal(headRoot.headers.get("content-length"), String(root.buf.length), "HEAD / keeps the GET Content-Length");
    assert.match(headRoot.headers.get("content-type") || "", /^text\/html/);

    const css = await get(srv.base, "/assets/app.css");
    assert.equal(css.status, 200, css.text.slice(0, 160));
    assert.match(css.headers.get("content-type") || "", /^text\/css/);
    assert.equal(css.headers.get("cache-control"), "no-cache");
    const headCss = await request(srv.base, "HEAD", "/assets/app.css");
    assert.equal(headCss.status, 200);
    assert.equal(headCss.buf.length, 0, "HEAD on an asset must not send the file body");
    assert.match(headCss.headers.get("content-type") || "", /^text\/css/);
    assert.equal(headCss.headers.get("cache-control"), "no-cache");

    const icon = await get(srv.base, "/assets/icon.svg");
    assert.equal(icon.status, 200, icon.text.slice(0, 160));
    assert.match(icon.headers.get("content-type") || "", /^image\/svg\+xml/);

    const favicon = await get(srv.base, "/favicon.ico");
    assert.equal(favicon.status, 204);
    assert.equal(favicon.buf.length, 0);

    const wav = makeWav(0.1);
    const viaHeader = await request(srv.base, "POST", "/api/uploads", {
      body: wav,
      headers: { "content-type": "audio/wav", "x-filename": "field-recording.wav" },
    });
    assert.equal(viaHeader.status, 201, viaHeader.text.slice(0, 200));
    assert.equal(viaHeader.json.artifact.name, "field-recording.wav", "X-Filename names the upload when ?name= is absent");
    assert.equal(viaHeader.json.artifact.mime, "audio/wav");
    const fetched = await get(srv.base, `/api/artifacts/${viaHeader.json.artifact.id}`);
    assert.equal(fetched.status, 200);
    assert.ok(fetched.buf.equals(wav));

    const unnamed = await request(srv.base, "POST", "/api/uploads", {
      body: wav,
      headers: { "content-type": "audio/wav" },
    });
    assert.equal(unnamed.status, 201, unnamed.text.slice(0, 200));
    assert.equal(unnamed.json.artifact.name, "upload", "an unnamed upload falls back to the name upload");
    assert.equal(unnamed.json.artifact.kind, "upload");
  });

  test("an upload that declares more than 20 MB is refused with 413 before any body is sent", { timeout: 20000 }, async () => {
    const declared = 20 * 1024 * 1024 + 1;
    const artifactsDir = path.join(srv.dataDir, "artifacts");
    const before = fs.existsSync(artifactsDir) ? fs.readdirSync(artifactsDir).sort() : [];
    const res = await rawRequest(srv.port, {
      method: "POST",
      path: "/api/uploads?name=declared-huge.wav",
      headers: { host: `127.0.0.1:${srv.port}`, "content-type": "audio/wav", "content-length": String(declared) },
    });
    assert.equal(res.status, 413, `expected 413 from the declared Content-Length alone, got ${res.status}: ${res.text.slice(0, 200)}`);
    const body = JSON.parse(res.text);
    assert.match(body.error, /20 MB/);
    const after = fs.existsSync(artifactsDir) ? fs.readdirSync(artifactsDir).sort() : [];
    assert.deepEqual(after, before, "a refused upload must not leave a file behind");
  });

  test("GET /api/stream sends a ': ping' heartbeat after 15 s and still delivers run events afterwards", { timeout: 30000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const sse = await openSse(srv.base);
    try {
      assert.equal(sse.res.status, 200);
      const hello = await sse.waitForEvent((e) => e.event === "hello", { timeout: 3000, label: "hello event" });
      assert.equal(hello.data.mode, "demo");
      assert.ok(sse.raw().startsWith(": connected to jackfield"), `stream should open with a comment line, got ${JSON.stringify(sse.raw().slice(0, 80))}`);

      const before = Date.now();
      // Heartbeat is a comment line, not an event: parseSseBlock ignores it and raw() keeps it.
      await waitFor(() => sse.raw().includes(": ping"), { timeout: 17000, interval: 100, label: "SSE ': ping' heartbeat" });
      const waited = Date.now() - before;
      assert.ok(waited <= 17000, `heartbeat should arrive within one 15 s interval, waited ${waited} ms`);
      assert.ok(
        sse.events.every((e) => e.event !== "message"),
        "a heartbeat comment must not be parsed as an event"
      );

      // The same connection is still alive and receives the full run lifecycle after the idle period.
      const started = await post(srv.base, "/api/runs", {
        pipelineId: ctx.quickPipeline.id,
        inputs: { question: "Is the bench still listening after the heartbeat?" },
      });
      assert.equal(started.status, 202, started.text);
      const runId = started.json.run.id;
      const done = await pollRun(srv.base, runId, { timeout: 10000 });
      assert.equal(done.status, "succeeded", `run failed: ${done.error}`);
      const finalEvent = await sse.waitForEvent(
        (e) => e.event === "run" && e.data && e.data.id === runId && e.data.status === "succeeded",
        { timeout: 5000, label: "run succeeded event after heartbeat" }
      );
      assert.equal(finalEvent.data.output.kind, "text");
      assert.ok(finalEvent.data.output.text.trim().length > 0);
    } finally {
      await sse.close();
    }
  });

  test("refusals and malformed request targets still carry the security headers", async () => {
    const host = `127.0.0.1:${srv.port}`;
    const deniedApi = await rawRequest(srv.port, { method: "GET", path: "/api/state", headers: { Host: "evil.example" } });
    assert.equal(deniedApi.status, 403);
    const deniedPage = await rawRequest(srv.port, { method: "GET", path: "/", headers: { Host: "evil.example" } });
    assert.equal(deniedPage.status, 403);
    const wrongMethod = await post(srv.base, "/api/healthz", {});
    assert.equal(wrongMethod.status, 405);
    const hget = (res, name) => (res.headers.get ? res.headers.get(name) : res.headers[name]);
    for (const [label, res] of [["403 api", deniedApi], ["403 page", deniedPage], ["405", wrongMethod]]) {
      assert.equal(hget(res, "x-content-type-options"), "nosniff", `${label}: nosniff`);
      assert.equal(hget(res, "x-frame-options"), "DENY", `${label}: x-frame-options`);
      assert.ok(hget(res, "referrer-policy"), `${label}: referrer-policy`);
      const csp = hget(res, "content-security-policy") || "";
      assert.match(csp, /default-src\s+'self'/, `${label}: CSP should restrict default-src to 'self'`);
      assert.match(csp, /frame-ancestors\s+'none'/, `${label}: CSP should set frame-ancestors 'none'`);
    }

    // Request targets that do not parse as URLs are answered with a plain 400, not a crash.
    for (const target of ["//[", "//", "http://[::1"]) {
      const res = await rawRequest(srv.port, { method: "GET", path: target, headers: { Host: host } });
      assert.equal(res.status, 400, `target ${JSON.stringify(target)} should be 400, got ${res.status}`);
      assert.match(res.headers["content-type"] || "", /^text\/plain/);
      assert.equal(res.text, "Bad request.");
      assert.equal(res.headers["x-content-type-options"], "nosniff");
      assert.ok(res.headers["content-security-policy"], "even a 400 keeps the CSP header");
    }
    // A malformed percent-encoded path segment is simply an unknown id.
    const oddApi = await rawRequest(srv.port, { method: "GET", path: "/api/%", headers: { Host: host } });
    assert.equal(oddApi.status, 404);
    assert.match(oddApi.headers["content-type"] || "", /application\/json/);
    const oddPage = await rawRequest(srv.port, { method: "GET", path: "/%E0%A4%A", headers: { Host: host } });
    assert.equal(oddPage.status, 404);
    assert.match(oddPage.headers["content-type"] || "", /^text\/plain/);
  });

  test("duplicating a pipeline still yields a unique, bounded name once every numbered suffix is taken", async () => {
    const store = srv.app.store;
    const created = await post(srv.base, "/api/pipelines", samplePipeline({ name: "Crowded bench" }));
    assert.equal(created.status, 201, created.text);
    const sourceId = created.json.pipeline.id;
    const taken = new Set();
    const extraIds = [];
    try {
      // "Crowded bench copy" plus " 2" .. " 99" are the names the numbered suffix walk tries first.
      for (let n = 1; n <= 99; n++) {
        const name = n === 1 ? "Crowded bench copy" : `Crowded bench copy ${n}`;
        taken.add(name);
        const p = store.addPipeline({
          name,
          description: "",
          inputs: [],
          steps: [{ id: "note", type: "template", template: "x" }],
          builtin: false,
        });
        extraIds.push(p.id);
      }
      // A template-only pipeline is still rejected on the normal create path.
      const templateOnly = await post(srv.base, "/api/pipelines", { name: "Only a template", steps: [{ id: "note", type: "template", template: "x" }] });
      assert.equal(templateOnly.status, 400, "a pipeline without a working step must be rejected");
      assert.match(templateOnly.json.error, /working step/i);

      const dup = await post(srv.base, `/api/pipelines/${sourceId}/duplicate`, {});
      assert.equal(dup.status, 201, dup.text);
      const copy = dup.json.pipeline;
      extraIds.push(copy.id);
      assert.equal(copy.builtin, false);
      assert.equal(copy.id === sourceId, false);
      assert.ok(copy.name.length <= 80, `duplicate name must stay within 80 characters, got ${copy.name.length}`);
      assert.ok(!taken.has(copy.name), `duplicate name "${copy.name}" collides with an existing pipeline`);
      assert.match(copy.name, /^Crowded bench copy [0-9a-f]{4}$/);
      const list = await get(srv.base, "/api/pipelines");
      const names = list.json.pipelines.map((p) => p.name);
      assert.equal(new Set(names).size, names.length, "pipeline names must remain unique");
    } finally {
      for (const id of extraIds) store.deletePipeline(id);
      store.deletePipeline(sourceId);
    }
  });
});

// Run history pruning: keep the newest 300 runs and drop older finished ones with their artifacts.
describe("run history retention", { skip }, () => {
  test("starting a run beyond 300 stored runs prunes the oldest finished runs and their artifacts", { timeout: 25000 }, async (t) => {
    const other = await startServer();
    try {
      if (skipWithoutRunner(t, other)) return;
      const store = other.app.store;
      const artifacts = other.app.artifacts;
      assert.ok(store && typeof store.addRun === "function", "the app should expose its store");
      assert.ok(artifacts && typeof artifacts.saveBuffer === "function", "the app should expose its artifact store");
      const pipeline = store.listPipelines()[0];
      assert.ok(pipeline, "expected a seeded pipeline");
      for (const r of store.listRuns({ limit: 100 })) store.deleteRun(r.id);

      const start = Date.now() - 3600 * 1000;
      const seeded = [];
      for (let i = 0; i < 302; i++) {
        const id = `run_${i.toString(16).padStart(10, "0")}`;
        store.addRun({
          id,
          pipelineId: pipeline.id,
          pipelineName: pipeline.name,
          status: "succeeded",
          inputs: { n: i },
          steps: [],
          output: { kind: "text", text: `seeded run ${i}` },
          createdAt: new Date(start + i * 1000).toISOString(),
          startedAt: new Date(start + i * 1000).toISOString(),
          endedAt: new Date(start + i * 1000 + 500).toISOString(),
          durationMs: 500,
        });
        seeded.push(id);
      }
      // Give the two oldest runs an artifact each: pruning must remove those too.
      const oldestArtifact = artifacts.saveBuffer({
        buffer: Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"/>", "utf8"),
        mime: "image/svg+xml",
        kind: "image",
        name: "oldest.svg",
        runId: seeded[0],
        stepId: "s1",
      });
      const keptArtifact = artifacts.saveBuffer({
        buffer: Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"/>", "utf8"),
        mime: "image/svg+xml",
        kind: "image",
        name: "kept.svg",
        runId: seeded[301],
        stepId: "s1",
      });

      const started = await post(other.base, "/api/runs", { pipelineId: pipeline.id, inputs: fillInputs(pipeline) });
      assert.equal(started.status, 202, started.text.slice(0, 300));
      const fresh = await pollRun(other.base, started.json.run.id, { timeout: 10000 });
      assert.equal(fresh.status, "succeeded", `fresh run failed: ${fresh.error}`);

      // 302 seeded + 1 fresh = 303 → the 3 oldest seeded runs are dropped.
      for (const gone of seeded.slice(0, 3)) {
        const res = await get(other.base, `/api/runs/${gone}`);
        assert.equal(res.status, 404, `run ${gone} should have been pruned`);
        assert.equal(store.getRun(gone), null);
      }
      const survivor = await get(other.base, `/api/runs/${seeded[3]}`);
      assert.equal(survivor.status, 200, "runs inside the newest 300 must survive pruning");
      const freshRes = await get(other.base, `/api/runs/${fresh.id}`);
      assert.equal(freshRes.status, 200);

      const remaining = store.listRuns({ limit: 500 });
      assert.equal(remaining.length, 300, "history should be capped at 300 runs");
      assert.equal(remaining[0].id, fresh.id, "the fresh run is the newest entry");
      assert.equal(remaining[299].id, seeded[3], "the oldest surviving run is the 4th seeded one");
      assert.ok(remaining.some((r) => r.id === seeded[301]));

      const goneArt = await get(other.base, `/api/artifacts/${oldestArtifact.id}`);
      assert.equal(goneArt.status, 404, "artifacts of pruned runs must be removed");
      assert.equal(store.getArtifact(oldestArtifact.id), null);
      const keptArt = await get(other.base, `/api/artifacts/${keptArtifact.id}`);
      assert.equal(keptArt.status, 200, "artifacts of surviving runs must stay");
      assert.match(keptArt.headers.get("content-type") || "", /^image\/svg\+xml/);
      assert.ok(keptArt.text.includes("<svg"));
    } finally {
      await other.close();
    }
  });
});

// token mode suite: spans multiple tests
describe("jackfield server (token mode)", { skip }, () => {
  const TOKEN = "s3cret-token-4182";
  let srv;

  before(async () => {
    srv = await startServer({ token: TOKEN });
  });

  after(async () => {
    if (srv) await srv.close();
  });

  test("requests without a valid token are rejected with 401", async () => {
    const state = await get(srv.base, "/api/state");
    assert.equal(state.status, 401, "GET /api/state without token");
    assert.match(state.headers.get("content-type") || "", /application\/json/);
    assert.equal(typeof state.json.error, "string");
    assert.ok(!state.text.includes(TOKEN) && !JSON.stringify(state.headers.get ? [...state.headers.entries()] : []).includes("s3cret"), "401 must not leak the token");

    assert.equal((await get(srv.base, "/")).status, 401, "GET / without token");
    assert.equal((await get(srv.base, "/api/healthz")).status, 401, "GET /api/healthz without token");
    assert.equal((await get(srv.base, "/api/pipelines")).status, 401);
    assert.equal((await get(srv.base, "/assets/app.js")).status, 401);
    const healthz = await post(srv.base, "/api/healthz", {});
    assert.equal(healthz.status, 401, "auth check must run before the 405 check");
  });

  test("X-Jackfield-Token and Authorization: Bearer are accepted; wrong values are 401", async () => {
    const viaHeader = await get(srv.base, "/api/state", { headers: { "x-jackfield-token": TOKEN } });
    assert.equal(viaHeader.status, 200, viaHeader.text.slice(0, 200));
    assert.equal(viaHeader.json.meta.mode, "demo");
    const health = await get(srv.base, "/api/healthz", { headers: { "x-jackfield-token": TOKEN } });
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const viaBearer = await get(srv.base, "/api/state", { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal(viaBearer.status, 200);
    assert.equal(viaBearer.json.meta.mode, "demo");

    const wrongHeader = await get(srv.base, "/api/state", { headers: { "x-jackfield-token": "nope" } });
    assert.equal(wrongHeader.status, 401);
    const wrongBearer = await get(srv.base, "/api/state", { headers: { authorization: "Bearer nope" } });
    assert.equal(wrongBearer.status, 401);
    const emptyBearer = await get(srv.base, "/api/state", { headers: { authorization: "Bearer " } });
    assert.equal(emptyBearer.status, 401);
    const wrongCookie = await get(srv.base, "/api/state", { headers: { cookie: "jf_token=nope" } });
    assert.equal(wrongCookie.status, 401);
  });

  test("?token= exchange sets an HttpOnly SameSite=Strict cookie via 303 and the cookie grants access", async () => {
    const exchange = await get(srv.base, `/?token=${TOKEN}`);
    assert.equal(exchange.status, 303, `expected 303, got ${exchange.status}: ${exchange.text.slice(0, 160)}`);
    const location = exchange.headers.get("location") || "";
    assert.ok(location === "/" || location.startsWith("/?"), `location should be the same URL without the token, got ${location}`);
    assert.ok(!/token=s3cret/.test(location), "redirect target must not contain the token");
    assert.ok(!exchange.text.includes(TOKEN), "303 body must not echo the token");

    const cookies = typeof exchange.headers.getSetCookie === "function" ? exchange.headers.getSetCookie() : [exchange.headers.get("set-cookie") || ""];
    const setCookie = cookies.find((c) => /^jf_token=/.test(c)) || "";
    assert.ok(setCookie, `expected a jf_token Set-Cookie header, got: ${JSON.stringify(cookies)}`);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Path=\//i);
    assert.match(setCookie, /Max-Age=2592000/i);
    const cookiePair = setCookie.split(";")[0];
    const cookieValue = cookiePair.slice("jf_token=".length);
    assert.ok(cookieValue.length >= 16, "cookie value should be an opaque random token, not the shared secret");
    assert.ok(!cookieValue.includes(TOKEN), "cookie value must not be the raw shared secret");

    const viaCookie = await get(srv.base, "/api/state", { headers: { cookie: cookiePair } });
    assert.equal(viaCookie.status, 200, viaCookie.text.slice(0, 200));
    assert.equal(viaCookie.json.meta.mode, "demo");

    // Same exchange works on API URLs and keeps other query parameters.
    const apiExchange = await get(srv.base, `/api/state?limit=5&token=${TOKEN}`);
    assert.equal(apiExchange.status, 303);
    const apiLocation = apiExchange.headers.get("location") || "";
    assert.ok(apiLocation.startsWith("/api/state?"), `unexpected location: ${apiLocation}`);
    assert.ok(apiLocation.includes("limit=5"), `other query parameters should survive the exchange: ${apiLocation}`);
    assert.ok(!apiLocation.includes(TOKEN), "token must be stripped from the redirect target");

    const wrongExchange = await get(srv.base, "/?token=wrong-token");
    assert.equal(wrongExchange.status, 401);
    const wrongCookies = typeof wrongExchange.headers.getSetCookie === "function" ? wrongExchange.headers.getSetCookie() : [];
    assert.ok(!wrongCookies.some((c) => /^jf_token=/.test(c)), "a wrong token must not set a cookie");

    const tampered = await get(srv.base, "/api/state", { headers: { cookie: `${cookiePair}x` } });
    assert.equal(tampered.status, 401);
  });

  test("EventSource-style login: GET /api/stream?token= redirects to /api/stream, sets the cookie, then streams hello and run events", { timeout: 20000 }, async (t) => {
    const exchange = await get(srv.base, `/api/stream?token=${TOKEN}`);
    assert.equal(exchange.status, 303, `expected 303, got ${exchange.status}: ${exchange.text.slice(0, 160)}`);
    assert.equal(exchange.headers.get("location"), "/api/stream", "the redirect must drop the token query and keep the stream path");
    assert.equal(exchange.headers.get("cache-control"), "no-store");
    assert.ok(!exchange.text.includes(TOKEN), "303 body must not echo the token");
    const cookies = typeof exchange.headers.getSetCookie === "function" ? exchange.headers.getSetCookie() : [exchange.headers.get("set-cookie") || ""];
    const setCookie = cookies.find((c) => /^jf_token=/.test(c)) || "";
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Path=\//i);
    assert.match(setCookie, /Max-Age=2592000/i);
    const cookiePair = setCookie.split(";")[0];
    const cookieValue = cookiePair.slice("jf_token=".length);
    assert.ok(cookieValue.length >= 16 && !cookieValue.includes(TOKEN));

    // The bare stream URL without the cookie stays closed.
    const refused = await openSse(srv.base);
    try {
      assert.equal(refused.res.status, 401);
    } finally {
      await refused.close();
    }

    const sse = await openSse(srv.base, { headers: { cookie: cookiePair } });
    try {
      const hello = await sse.waitForEvent((e) => e.event === "hello", { timeout: 3000, label: "hello event after cookie login" });
      assert.equal(hello.data.mode, "demo");
      assert.equal(typeof hello.data.version, "string");

      if (skipWithoutRunner(t, srv)) return;
      const auth = { headers: { cookie: cookiePair } };
      const state = await get(srv.base, "/api/state", auth);
      assert.equal(state.status, 200, state.text.slice(0, 160));
      const llm = state.json.pipelines.find((p) => (p.steps[0] || {}).type === "llm" && !requiresUpload(p) && p.steps.every((s) => s.type !== "stt"));
      assert.ok(llm, "expected a seeded llm starter without uploads");
      const started = await post(srv.base, "/api/runs", { pipelineId: llm.id, inputs: fillInputs(llm, "Stream login check") }, auth);
      assert.equal(started.status, 202, started.text);
      const runId = started.json.run.id;
      try {
        const final = await sse.waitForEvent((e) => e.event === "run" && e.data && e.data.id === runId && e.data.status === "succeeded", {
          timeout: 5000,
          label: "succeeded run event after cookie login",
        });
        assert.equal(final.data.output.kind, "text");
        assert.ok(final.data.output.text.trim().length > 0);
        const seen = sse.events.filter((e) => e.event === "run" && e.data && e.data.id === runId).map((e) => e.data.status);
        assert.ok(seen.length >= 2 && seen[seen.length - 1] === "succeeded", `expected several status updates, saw [${seen.join(", ")}]`);
      } finally {
        await del(srv.base, `/api/runs/${runId}`, auth);
      }
    } finally {
      await sse.close();
    }
  });

  test("the token challenge page is clean, and malformed cookies or bearer variants are refused with 401", async () => {
    const page = await get(srv.base, "/");
    assert.equal(page.status, 401);
    assert.match(page.headers.get("content-type") || "", /^text\/html/);
    assert.match(page.headers.get("content-security-policy") || "", /default-src\s+'none'/);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.ok(!page.headers.get("set-cookie"), "the challenge page must not set a cookie");
    assert.ok(!page.text.includes(TOKEN), "the challenge page must not echo the token");
    assert.match(page.text, /<form[^>]+method="GET"[^>]+action="\/"/);
    assert.match(page.text, /<input[^>]+name="token"[^>]+type="password"/);
    assert.ok(!/That token is not right/.test(page.text), "no error message should show before a token is submitted");
    assert.ok(!/<script/i.test(page.text), "the token page must not need scripts");

    const wrong = await get(srv.base, "/?token=wrong-token");
    assert.equal(wrong.status, 401);
    assert.match(wrong.text, /That token is not right/, "a rejected submission should explain itself");
    assert.ok(!wrong.text.includes("wrong-token"), "the rejected token must not be echoed back");

    for (const cookie of ["jf_token=%E0%A4%A", "jf_token=", "jf_token=%", "other=1; jf_token=%E0%A4%A; x=2", "jf_token"]) {
      const api = await get(srv.base, "/api/state", { headers: { cookie } });
      assert.equal(api.status, 401, `cookie ${JSON.stringify(cookie)} must be refused with 401, got ${api.status}`);
      assert.equal(typeof api.json.error, "string");
      assert.ok(!api.text.includes(TOKEN));
      const html = await get(srv.base, "/", { headers: { cookie } });
      assert.equal(html.status, 401, `cookie ${JSON.stringify(cookie)} on / must be 401, got ${html.status}`);
      assert.match(html.headers.get("content-type") || "", /^text\/html/);
    }

    const lower = await get(srv.base, "/api/healthz", { headers: { authorization: `bearer ${TOKEN}` } });
    assert.equal(lower.status, 200, `a lower-case bearer scheme should be accepted, got ${lower.status}`);
    const wrongCase = await get(srv.base, "/api/healthz", { headers: { authorization: `Bearer ${TOKEN.toUpperCase()}` } });
    assert.equal(wrongCase.status, 401, "the token comparison must stay case-sensitive");
    const bare = await get(srv.base, "/api/healthz", { headers: { authorization: TOKEN } });
    assert.equal(bare.status, 401, "a bare token without the Bearer scheme must not authenticate");
  });

  test("Host header guard is token-less only: with a token, auth decides regardless of Host", async () => {
    const denied = await rawRequest(srv.port, { method: "GET", path: "/api/healthz", headers: { Host: "evil.example" } });
    assert.equal(denied.status, 401, `without a token a foreign Host should still be 401, got ${denied.status}`);
    const allowed = await rawRequest(srv.port, {
      method: "GET",
      path: "/api/healthz",
      headers: { Host: "evil.example", "x-jackfield-token": TOKEN },
    });
    assert.equal(allowed.status, 200, `with a valid token the Host guard must not apply, got ${allowed.status}: ${allowed.text.slice(0, 160)}`);
    const parsed = JSON.parse(allowed.text);
    assert.equal(parsed.ok, true);
  });

  test("query-string token is only accepted on GET/HEAD and refusals never echo it", async () => {
    const authHeaders = { "x-jackfield-token": TOKEN };
    const postWithQuery = await post(
      srv.base,
      `/api/pipelines?token=${TOKEN}`,
      samplePipeline({ name: "Should not exist" }),
    );
    assert.equal(postWithQuery.status, 401, `POST must not authenticate via ?token=, got ${postWithQuery.status}`);
    assert.equal(typeof postWithQuery.json.error, "string");
    assert.ok(!postWithQuery.text.includes(TOKEN), "401 body must not echo the token");
    const refusedCookies = typeof postWithQuery.headers.getSetCookie === "function" ? postWithQuery.headers.getSetCookie() : [];
    assert.ok(!refusedCookies.some((c) => /^jf_token=/.test(c)), "a refused POST must not set the cookie");

    const putWithQuery = await put(srv.base, `/api/pipelines/pip_0000000000?token=${TOKEN}`, samplePipeline());
    assert.equal(putWithQuery.status, 401, "PUT must not authenticate via ?token=");
    const deleteWithQuery = await del(srv.base, `/api/pipelines/pip_0000000000?token=${TOKEN}`);
    assert.equal(deleteWithQuery.status, 401, "DELETE must not authenticate via ?token=");
    const deleteRunWithQuery = await del(srv.base, `/api/runs/run_0000000000?token=${TOKEN}`);
    assert.equal(deleteRunWithQuery.status, 401, "DELETE /api/runs/:id must not authenticate via ?token=");

    const deniedPage = await get(srv.base, "/?token=wrong-token");
    assert.equal(deniedPage.status, 401);
    assert.match(deniedPage.headers.get("content-type") || "", /^text\/html/);
    assert.ok(!deniedPage.text.includes(TOKEN), "401 page must not echo the configured token");
    assert.ok(!deniedPage.text.includes("wrong-token"), "401 page must not echo the submitted token");
    const pageCsp = deniedPage.headers.get("content-security-policy") || "";
    assert.match(pageCsp, /default-src\s+'none'/, "token page CSP should lock the page down");
    assert.equal(deniedPage.headers.get("x-content-type-options"), "nosniff");
    assert.equal(deniedPage.headers.get("cache-control"), "no-store");
    assert.ok(!deniedPage.headers.get("set-cookie"), "a wrong token must not set any cookie");

    // A header-authenticated POST to the same URL works, and the earlier refusals created nothing.
    const allowedPost = await post(srv.base, `/api/pipelines?token=${TOKEN}`, samplePipeline({ name: "Header wins" }), {
      headers: authHeaders,
    });
    assert.equal(allowedPost.status, 201, allowedPost.text);
    const list = await get(srv.base, "/api/pipelines", { headers: authHeaders });
    assert.equal(list.status, 200);
    const names = list.json.pipelines.map((p) => p.name);
    assert.ok(names.includes("Header wins"));
    assert.ok(!names.includes("Should not exist"), "the refused POST must not have created a pipeline");
    assert.equal((await del(srv.base, `/api/pipelines/${allowedPost.json.pipeline.id}`, { headers: authHeaders })).status, 200);
  });

  test("SSE stream needs a valid token, then delivers hello and run events", async () => {
    const denied = await get(srv.base, "/api/stream");
    assert.equal(denied.status, 401, "stream without a token must be 401");
    assert.equal(typeof denied.json.error, "string");
    const deniedSse = await openSse(srv.base);
    try {
      assert.equal(deniedSse.res.status, 401);
    } finally {
      await deniedSse.close();
    }

    const authHeaders = { "x-jackfield-token": TOKEN };
    const created = await post(srv.base, "/api/pipelines", quickLlmPipeline({ name: "Token stream bench" }), { headers: authHeaders });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    const sse = await openSse(srv.base, { headers: authHeaders });
    try {
      assert.equal(sse.res.status, 200);
      assert.match(sse.res.headers.get("content-type") || "", /text\/event-stream/);
      const hello = await sse.waitForEvent((e) => e.event === "hello", { timeout: 3000, label: "hello event" });
      assert.equal(hello.data.mode, "demo");
      assert.equal(typeof hello.data.version, "string");

      const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question: "How quiet is the bench?" } }, { headers: authHeaders });
      assert.equal(started.status, 202, started.text);
      const runId = started.json.run.id;
      const done = await pollRun(srv.base, runId, { timeout: 10000, headers: authHeaders });
      assert.equal(done.status, "succeeded", `run failed: ${done.error}`);
      const finalEvent = await sse.waitForEvent(
        (e) => e.event === "run" && e.data && e.data.id === runId && e.data.status === "succeeded",
        { timeout: 5000, label: "run succeeded SSE event" }
      );
      assert.equal(finalEvent.data.output.kind, "text");
      assert.ok(finalEvent.data.output.text.trim().length > 0);
    } finally {
      await sse.close();
      assert.equal((await del(srv.base, `/api/pipelines/${pipeline.id}`, { headers: authHeaders })).status, 200);
    }
  });
});

describe("token cookie across restarts", { skip }, () => {
  test("the session cookie survives a restart with the same token and is refused after the token changes", { timeout: 30000 }, async () => {
    const firstToken = "bench-token-first-7719";
    let srv = await startServer({ token: firstToken, keepData: true });
    const dataDir = srv.dataDir;
    try {
      const exchange = await get(srv.base, `/?token=${firstToken}`);
      assert.equal(exchange.status, 303, exchange.text.slice(0, 160));
      const cookies = typeof exchange.headers.getSetCookie === "function" ? exchange.headers.getSetCookie() : [exchange.headers.get("set-cookie") || ""];
      const setCookie = cookies.find((c) => /^jf_token=/.test(c)) || "";
      assert.ok(setCookie, "expected a jf_token cookie from the exchange");
      const cookiePair = setCookie.split(";")[0];
      assert.equal((await get(srv.base, "/api/state", { headers: { cookie: cookiePair } })).status, 200);

      await srv.close();
      srv = await startServer({ token: firstToken, dataDir, keepData: true });
      const afterRestart = await get(srv.base, "/api/state", { headers: { cookie: cookiePair } });
      assert.equal(afterRestart.status, 200, "an existing browser session should keep working after a restart with the same token");
      assert.equal(afterRestart.json.meta.mode, "demo");

      await srv.close();
      const nextToken = "bench-token-second-8841";
      srv = await startServer({ token: nextToken, dataDir, keepData: true });
      const stale = await get(srv.base, "/api/state", { headers: { cookie: cookiePair } });
      assert.equal(stale.status, 401, "a cookie minted for the previous token must not authenticate after the token changes");
      assert.ok(!stale.text.includes(firstToken) && !stale.text.includes(nextToken), "the refusal must not echo either token");
      assert.equal((await get(srv.base, "/api/state", { headers: { "x-jackfield-token": nextToken } })).status, 200);
    } finally {
      if (srv) await srv.close();
      safeRm(dataDir);
    }
  });
});

// live mode suite: a tiny local HTTP stub speaks the Ollama API so the whole path
// server → registry → ollama adapter → runner → HTTP API is exercised without a real model.
describe("jackfield server (live mode with a local Ollama stub)", { skip }, () => {
  let srv;
  let stub = null;
  let stubUrl = "";
  const chatRequests = [];
  const STUB_MODEL = "stub-llama:latest";
  const REPLY_MARKER = "STUB-REPLY-7f3a";
  let stubReply = `${REPLY_MARKER}: the bench is warm and the cables are plugged in.`;
  // When holdChats is true the stub keeps /api/chat requests open until releaseHeldChats()
  // answers them, so a run can be observed (and cancelled) while its engine call is in flight.
  let holdChats = false;
  const heldChats = [];

  function releaseHeldChats(mode = "reply") {
    holdChats = false;
    while (heldChats.length > 0) {
      const held = heldChats.shift();
      if (mode === "fail") held.fail();
      else held.reply();
    }
  }

  function startStub() {
    return new Promise((resolve, reject) => {
      const s = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          const sendJson = (status, obj) => {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(JSON.stringify(obj));
          };
          const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
          if (req.method === "GET" && pathname === "/api/tags") {
            return sendJson(200, { models: [{ name: STUB_MODEL, model: STUB_MODEL, size: 123456789 }] });
          }
          if (req.method === "POST" && pathname === "/api/chat") {
            let body = null;
            try {
              body = JSON.parse(raw);
            } catch {
              body = null;
            }
            chatRequests.push(body);
            const reply = () => sendJson(200, { model: STUB_MODEL, message: { role: "assistant", content: stubReply }, done: true });
            if (holdChats) {
              const held = { body, reply, fail: () => sendJson(500, { error: "stub is unavailable on purpose" }) };
              heldChats.push(held);
              res.on("close", () => {
                const idx = heldChats.indexOf(held);
                if (idx >= 0) heldChats.splice(idx, 1);
              });
              return;
            }
            return reply();
          }
          return sendJson(404, { error: "not found" });
        });
      });
      s.once("error", reject);
      s.listen(0, "127.0.0.1", () => {
        stub = s;
        stubUrl = `http://127.0.0.1:${s.address().port}`;
        resolve(s);
      });
    });
  }

  async function stopStub() {
    holdChats = false;
    releaseHeldChats("fail");
    const s = stub;
    stub = null;
    if (!s) return;
    if (typeof s.closeAllConnections === "function") s.closeAllConnections();
    await new Promise((resolve) => s.close(() => resolve()));
  }

  before(async () => {
    await startStub();
    srv = await startServer({ demo: false });
  });

  after(async () => {
    if (srv) await srv.close();
    await stopStub();
  });

  test("live mode starts without demo engines and runs a pipeline against a registered Ollama engine", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const fresh = await get(srv.base, "/api/state");
    assert.equal(fresh.status, 200);
    assert.equal(fresh.json.meta.mode, "live");
    assert.equal(fresh.json.meta.demo, false);
    assert.deepEqual(fresh.json.engines, [], "live mode must not seed a demo engine");
    assert.ok(fresh.json.pipelines.length >= 5, "starter pipelines are seeded in live mode too");

    const added = await post(srv.base, "/api/engines", { kind: "ollama", name: "Stub Ollama", url: stubUrl });
    assert.equal(added.status, 201, added.text);
    const engine = added.json.engine;
    assert.match(engine.id, ENGINE_ID_RE);
    assert.equal(engine.kind, "ollama");
    assert.equal(added.json.status.online, true, `stub engine should be online: ${added.text.slice(0, 300)}`);
    assert.ok(added.json.status.models.some((m) => m.id === STUB_MODEL), `models should list ${STUB_MODEL}`);
    assert.equal(engine.status.online, true);

    const state = await get(srv.base, "/api/state");
    assert.equal(state.json.meta.mode, "live");
    const card = state.json.engines.find((e) => e.id === engine.id);
    assert.ok(card, "registered engine should appear in state");
    assert.equal(card.status.online, true);

    const created = await post(srv.base, "/api/pipelines", {
      name: "Live stub question",
      inputs: [{ key: "question", label: "Question", type: "text", required: true }],
      steps: [
        { id: "answer", type: "llm", prompt: "Answer briefly: {{inputs.question}}", temperature: 0.2, maxTokens: 64 },
        { id: "result", type: "output", value: "{{prev.text}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;

    chatRequests.length = 0;
    const question = "Does the stub answer through the real HTTP path?";
    const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question } });
    assert.equal(started.status, 202, started.text);
    assert.equal(started.json.run.status, "queued");
    const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `live run failed: ${run.error}`);
    assert.equal(run.error, null);
    assert.deepEqual(run.steps.map((s) => s.status), ["done", "done"]);
    assert.equal(run.steps[0].type, "llm");
    assert.equal(run.steps[0].engine, "ollama", "the llm step should report the engine kind it used");
    assert.equal(run.steps[0].model, STUB_MODEL, "the model should come from the engine's listed models");
    assert.equal(run.output.kind, "text");
    assert.equal(run.output.text, stubReply, "output should be the stub's reply, not demo text");
    assert.ok(!/\bdemo\b/i.test(run.output.text), "live output must not fall back to the demo voice");
    assert.equal(run.steps[1].output.text, stubReply);

    assert.equal(chatRequests.length, 1, "exactly one chat request should have reached the stub");
    const sent = chatRequests[0];
    assert.equal(sent.model, STUB_MODEL);
    assert.equal(sent.stream, false);
    assert.ok(Array.isArray(sent.messages) && sent.messages.length >= 1);
    const user = sent.messages[sent.messages.length - 1];
    assert.equal(user.role, "user");
    assert.equal(user.content, `Answer briefly: ${question}`, "template variables should be rendered before the engine call");
    assert.equal(sent.options.temperature, 0.2);
    assert.equal(sent.options.num_predict, 64);
    assert.equal("think" in sent, false, "config.think is unset, so the documented body must not gain a think field");

    // A changed upstream reply is picked up per run (nothing is cached from the first call).
    stubReply = `${REPLY_MARKER}-second: a fresh answer.`;
    const again = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question: "And once more?" } });
    assert.equal(again.status, 202, again.text);
    const second = await pollRun(srv.base, again.json.run.id, { timeout: 10000 });
    assert.equal(second.status, "succeeded", `second live run failed: ${second.error}`);
    assert.equal(second.output.text, stubReply);
  });

  test("Ollama config.think reaches /api/chat, is normalised, and an unusable value fails before any request", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const engines = (await get(srv.base, "/api/engines")).json.engines;
    const engine = engines.find((e) => e.name === "Stub Ollama");
    assert.ok(engine, "the stub engine from the previous test should still be registered");
    const pipelines = (await get(srv.base, "/api/pipelines")).json.pipelines;
    const pipeline = pipelines.find((p) => p.name === "Live stub question");
    assert.ok(pipeline, "the live pipeline from the previous test should still exist");

    try {
      const enabled = await patch(srv.base, `/api/engines/${engine.id}`, { config: { think: true } });
      assert.equal(enabled.status, 200, enabled.text.slice(0, 240));
      assert.equal(enabled.json.engine.config.think, true);
      assert.equal(enabled.json.engine.kind, "ollama", "patching config keeps the engine kind");
      assert.equal(enabled.json.engine.name, "Stub Ollama", "patching config keeps the engine name");

      chatRequests.length = 0;
      const first = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question: "Think briefly about patch cables." } });
      assert.equal(first.status, 202, first.text.slice(0, 240));
      const firstRun = await pollRun(srv.base, first.json.run.id, { timeout: 10000 });
      assert.equal(firstRun.status, "succeeded", `run with think:true failed: ${firstRun.error}`);
      assert.equal(chatRequests.length, 1);
      assert.equal(chatRequests[0].think, true, "config.think: true should be sent as a top-level think field");

      const level = await patch(srv.base, `/api/engines/${engine.id}`, { config: { think: " HIGH " } });
      assert.equal(level.status, 200, level.text.slice(0, 240));
      chatRequests.length = 0;
      const second = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question: "Think at a level about patch cables." } });
      assert.equal(second.status, 202, second.text.slice(0, 240));
      const secondRun = await pollRun(srv.base, second.json.run.id, { timeout: 10000 });
      assert.equal(secondRun.status, "succeeded", `run with think:" HIGH " failed: ${secondRun.error}`);
      assert.equal(chatRequests.length, 1);
      assert.equal(chatRequests[0].think, "high", "reasoning levels should be trimmed and lowercased");

      chatRequests.length = 0;
      const bad = await patch(srv.base, `/api/engines/${engine.id}`, { config: { think: "sometimes" } });
      if (bad.status === 200) {
        const rejected = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question: "Should never reach the engine." } });
        assert.equal(rejected.status, 202, rejected.text.slice(0, 240));
        const badRun = await pollRun(srv.base, rejected.json.run.id, { timeout: 10000 });
        assert.equal(badRun.status, "failed", "an unusable think value should fail the run");
        assert.match(badRun.error, /think/i, `the failure should name the think option: ${badRun.error}`);
        assert.ok(!/\n\s+at\s/.test(badRun.error), "the failure must not leak a stack trace");
        assert.deepEqual(badRun.steps.map((s) => s.status), ["failed", "skipped"]);
        assert.equal(chatRequests.length, 0, "no /api/chat request may be made with an unusable think value");
      } else {
        assert.equal(bad.status, 400, `an unusable think value should either be refused (400) or fail the run: ${bad.status} ${bad.text.slice(0, 200)}`);
        assert.match(bad.json.error, /think/i);
      }
    } finally {
      await patch(srv.base, `/api/engines/${engine.id}`, { config: {} });
    }
    const cleared = await get(srv.base, `/api/engines/${engine.id}`);
    assert.equal(cleared.status, 200, cleared.text.slice(0, 240));
    assert.equal(cleared.json.engine.config.think, undefined, "clearing config.think should restore the default request body");
  });

  test("an Ollama engine registered with a pasted endpoint suffix still lists models and answers runs", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const added = await post(srv.base, "/api/engines", { kind: "ollama", name: "Stub Ollama (pasted URL)", url: `${stubUrl}/api/generate` });
    assert.equal(added.status, 201, added.text.slice(0, 300));
    const engine = added.json.engine;
    assert.equal(engine.kind, "ollama");
    assert.equal(added.json.status.online, true, `a pasted /api/generate suffix should not break model listing: ${added.text.slice(0, 300)}`);
    assert.ok(added.json.status.models.some((m) => m.id === STUB_MODEL), "models should still come from /api/tags");

    const refreshed = await post(srv.base, `/api/engines/${engine.id}/refresh`, {});
    assert.equal(refreshed.status, 200, refreshed.text.slice(0, 300));
    assert.equal(refreshed.json.status.online, true);
    assert.ok(refreshed.json.status.models.some((m) => m.id === STUB_MODEL));

    // The OpenAI-compatible address Ollama documents is accepted for the same engine too.
    const pastedChat = await patch(srv.base, `/api/engines/${engine.id}`, { url: `${stubUrl}/v1/chat/completions/` });
    assert.equal(pastedChat.status, 200, pastedChat.text.slice(0, 300));
    assert.equal(pastedChat.json.status.online, true, `a pasted /v1/chat/completions suffix should still reach /api/tags: ${pastedChat.text.slice(0, 300)}`);
    await patch(srv.base, `/api/engines/${engine.id}`, { url: `${stubUrl}/api/generate` });

    const created = await post(srv.base, "/api/pipelines", {
      name: "Live pasted-URL question",
      inputs: [{ key: "question", label: "Question", type: "text", required: true }],
      steps: [
        { id: "answer", type: "llm", engine: "ollama", prompt: "Say hi: {{inputs.question}}", temperature: 0.3, maxTokens: 32 },
        { id: "result", type: "output", value: "{{prev.text}}" },
      ],
    });
    assert.equal(created.status, 201, created.text.slice(0, 300));

    chatRequests.length = 0;
    const started = await post(srv.base, "/api/runs", { pipelineId: created.json.pipeline.id, inputs: { question: "Suffix check" } });
    assert.equal(started.status, 202, started.text.slice(0, 300));
    const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `run through a pasted-URL engine failed: ${run.error}`);
    assert.equal(run.error, null);
    assert.equal(run.steps[0].engine, "ollama");
    assert.equal(run.steps[0].model, STUB_MODEL);
    assert.equal(run.output.kind, "text");
    assert.equal(run.output.text, stubReply, "output should come from the stub, never from the demo voice");
    assert.equal(chatRequests.length, 1, "the stub should have received exactly one chat request");
    assert.equal(chatRequests[0].model, STUB_MODEL);
    assert.equal(chatRequests[0].messages[chatRequests[0].messages.length - 1].content, "Say hi: Suffix check");
  });

  test("disabled engines are skipped when the runner picks an engine, and a fully disabled pool fails cleanly", { timeout: 25000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    // A second stub with its own model and reply, so the responding engine is unambiguous.
    const secondChats = [];
    const secondModel = "second-llama:latest";
    const secondReply = "SECOND-STUB-91c2: answered by the enabled spare engine.";
    const second = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const sendJson = (status, obj) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(obj));
        };
        const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
        if (req.method === "GET" && pathname === "/api/tags") {
          return sendJson(200, { models: [{ name: secondModel, model: secondModel }] });
        }
        if (req.method === "POST" && pathname === "/api/chat") {
          let body = null;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            body = null;
          }
          secondChats.push(body);
          return sendJson(200, { model: secondModel, message: { role: "assistant", content: secondReply }, done: true });
        }
        return sendJson(404, { error: "not found" });
      });
    });
    await new Promise((resolve, reject) => {
      second.once("error", reject);
      second.listen(0, "127.0.0.1", resolve);
    });
    const secondUrl = `http://127.0.0.1:${second.address().port}`;

    const engines = (await get(srv.base, "/api/engines")).json.engines;
    const primaryIds = engines.filter((e) => e.kind === "ollama").map((e) => e.id);
    assert.ok(primaryIds.length >= 1, "expected the stub engine registered by earlier tests");
    let spareId = null;
    let pipelineId = null;
    try {
      for (const id of primaryIds) {
        const off = await patch(srv.base, `/api/engines/${id}`, { enabled: false });
        assert.equal(off.status, 200, off.text.slice(0, 200));
        assert.equal(off.json.engine.enabled, false);
      }
      const added = await post(srv.base, "/api/engines", { kind: "ollama", name: "Spare Ollama", url: secondUrl });
      assert.equal(added.status, 201, added.text.slice(0, 240));
      spareId = added.json.engine.id;
      assert.equal(added.json.status.online, true, `spare stub should be online: ${added.text.slice(0, 240)}`);
      assert.ok(added.json.status.models.some((m) => m.id === secondModel));

      const created = await post(srv.base, "/api/pipelines", {
        name: "Live disabled-engine selection",
        inputs: [{ key: "question", label: "Question", type: "text", required: true }],
        steps: [
          { id: "answer", type: "llm", engine: "ollama", prompt: "{{inputs.question}}" },
          { id: "result", type: "output", value: "{{prev.text}}" },
        ],
      });
      assert.equal(created.status, 201, created.text.slice(0, 240));
      pipelineId = created.json.pipeline.id;

      chatRequests.length = 0;
      secondChats.length = 0;
      const started = await post(srv.base, "/api/runs", { pipelineId, inputs: { question: "Which engine answers?" } });
      assert.equal(started.status, 202, started.text.slice(0, 240));
      const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
      assert.equal(run.status, "succeeded", `run should use the one enabled engine: ${run.error}`);
      assert.equal(run.output.kind, "text");
      assert.equal(run.output.text, secondReply, "the enabled spare engine must answer, never a disabled one");
      assert.equal(run.steps[0].engine, "ollama");
      assert.equal(run.steps[0].model, secondModel);
      assert.equal(secondChats.length, 1, "the spare engine should receive exactly one chat request");
      assert.equal(chatRequests.length, 0, "disabled engines must receive no requests");

      // With every engine of the capability disabled, the step fails cleanly and nothing is contacted.
      const off = await patch(srv.base, `/api/engines/${spareId}`, { enabled: false });
      assert.equal(off.status, 200, off.text.slice(0, 200));
      secondChats.length = 0;
      chatRequests.length = 0;
      const blocked = await post(srv.base, "/api/runs", { pipelineId, inputs: { question: "Anyone home?" } });
      assert.equal(blocked.status, 202, blocked.text.slice(0, 240));
      const failed = await pollRun(srv.base, blocked.json.run.id, { timeout: 10000 });
      assert.equal(failed.status, "failed");
      assert.equal(failed.steps[0].status, "failed");
      assert.equal(failed.steps[1].status, "skipped");
      assert.match(failed.error, /No enabled llm engine configured/i);
      assert.ok(!/\n\s+at\s/.test(failed.error), "the failure must not leak a stack trace");
      assert.equal(secondChats.length + chatRequests.length, 0, "no engine may be contacted while every engine is disabled");
    } finally {
      if (pipelineId) await del(srv.base, `/api/pipelines/${pipelineId}`);
      if (spareId) await del(srv.base, `/api/engines/${spareId}`);
      // Re-enable the earlier stub engines that are still present; later tests in this suite rely on them.
      const still = (await get(srv.base, "/api/engines")).json.engines || [];
      for (const id of primaryIds) {
        const e = still.find((x) => x.id === id);
        if (e && !e.enabled) await patch(srv.base, `/api/engines/${id}`, { enabled: true });
      }
      if (typeof second.closeAllConnections === "function") second.closeAllConnections();
      await new Promise((resolve) => second.close(() => resolve()));
    }
  });

  test("POST /api/runs/:id/cancel while an engine call is in flight returns 200 and settles the run as cancelled", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const engines = (await get(srv.base, "/api/engines")).json.engines;
    let engine = engines.find((e) => e.kind === "ollama" && e.url === stubUrl);
    if (!engine) {
      const added = await post(srv.base, "/api/engines", { kind: "ollama", name: "Stub Ollama", url: stubUrl });
      assert.equal(added.status, 201, added.text.slice(0, 300));
      engine = added.json.engine;
    }
    const refreshed = await post(srv.base, `/api/engines/${engine.id}/refresh`, {});
    assert.equal(refreshed.status, 200, refreshed.text.slice(0, 300));
    assert.equal(refreshed.json.status.online, true, "the stub engine should be online before the cancel test");

    const created = await post(srv.base, "/api/pipelines", {
      name: "Held live question",
      inputs: [{ key: "question", label: "Question", type: "text", required: true }],
      steps: [
        { id: "answer", type: "llm", engine: "ollama", prompt: "{{inputs.question}}" },
        { id: "result", type: "output", value: "{{prev.text}}" },
      ],
    });
    assert.equal(created.status, 201, created.text.slice(0, 300));
    const pipelineId = created.json.pipeline.id;

    chatRequests.length = 0;
    heldChats.length = 0;
    const sse = await openSse(srv.base);
    try {
      assert.equal(sse.res.status, 200, "SSE stream should open");
      await sse.waitForEvent((e) => e.event === "hello", { timeout: 5000, label: "SSE hello" });

      holdChats = true;
      const started = await post(srv.base, "/api/runs", { pipelineId, inputs: { question: "Please hold the line." } });
      assert.equal(started.status, 202, started.text.slice(0, 300));
      const runId = started.json.run.id;
      assert.equal(started.json.run.status, "queued");

      // The stub keeps the engine call open, so the run stays "running" until this test cancels it.
      await waitFor(() => heldChats.length === 1, { timeout: 5000, label: "the stub to receive the held chat request" });
      const running = await get(srv.base, `/api/runs/${runId}`);
      assert.equal(running.status, 200);
      assert.equal(running.json.run.status, "running", "the run should be running while its engine call is open");
      assert.equal(running.json.run.steps[0].status, "running");
      assert.equal(running.json.run.output, null);

      const cancel = await post(srv.base, `/api/runs/${runId}/cancel`, {});
      assert.equal(cancel.status, 200, `cancel of a running run should be 200, got ${cancel.status}: ${cancel.text.slice(0, 200)}`);
      assert.equal(cancel.json.run.id, runId);
      assert.equal(typeof cancel.json.run.status, "string");

      // Let the held engine call finish with an error: the user's cancel must win over the late failure.
      releaseHeldChats("fail");
      const settled = await pollRun(srv.base, runId, { timeout: 10000 });
      assert.equal(settled.status, "cancelled", `an in-flight cancel must settle as cancelled, got ${settled.status} (${settled.error})`);
      assert.equal(settled.error, null, "a cancelled run carries no error, even when the engine call failed afterwards");
      assert.equal(settled.output, null, "a cancelled run has no output");
      assert.equal(typeof settled.endedAt, "string");
      assert.ok(settled.steps.every((s) => s.status === "cancelled"), `every step should be cancelled: ${settled.steps.map((s) => s.status).join(",")}`);
      assert.ok(settled.steps[0].durationMs === null || typeof settled.steps[0].durationMs === "number");
      assert.equal(chatRequests.length, 1, "the held chat request reached the stub exactly once");

      const cancelledEvent = await sse.waitForEvent((e) => e.event === "run" && e.data && e.data.id === runId && e.data.status === "cancelled", {
        timeout: 5000,
        label: "SSE run event with status cancelled",
      });
      assert.equal(cancelledEvent.data.output, null);
      assert.equal(cancelledEvent.data.error, null);

      const again = await post(srv.base, `/api/runs/${runId}/cancel`, {});
      assert.equal(again.status, 409, "cancelling a cancelled run should be 409");
      assert.equal(typeof again.json.error, "string");
      assert.equal((await get(srv.base, `/api/runs/${runId}`)).json.run.status, "cancelled");
    } finally {
      holdChats = false;
      releaseHeldChats("fail");
      await sse.close();
      await del(srv.base, `/api/pipelines/${pipelineId}`);
    }
  });

  test("an engine whose server goes away reports offline on refresh and fails runs cleanly", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const engines = (await get(srv.base, "/api/engines")).json.engines;
    const engine = engines.find((e) => e.name === "Stub Ollama");
    assert.ok(engine, "the stub engine from the previous test should still be registered");

    await stopStub();
    const refreshed = await post(srv.base, `/api/engines/${engine.id}/refresh`, {});
    assert.equal(refreshed.status, 200, refreshed.text);
    assert.equal(refreshed.json.status.online, false, "a stopped engine must refresh to offline");
    assert.ok(typeof refreshed.json.status.error === "string" && refreshed.json.status.error.length > 0, "offline status should carry an error message");
    assert.ok(!refreshed.text.includes("ECONNREFUSED"), "internal socket error codes should not leak into the API status");

    const listed = await get(srv.base, "/api/engines");
    const after = listed.json.engines.find((e) => e.id === engine.id);
    assert.equal(after.status.online, false, "GET /api/engines should keep the offline status");

    const pipelines = (await get(srv.base, "/api/pipelines")).json.pipelines;
    const live = pipelines.find((p) => p.name === "Live stub question");
    assert.ok(live, "the live pipeline should still exist");
    const started = await post(srv.base, "/api/runs", { pipelineId: live.id, inputs: { question: "Anyone home?" } });
    assert.equal(started.status, 202, started.text);
    const run = await pollRun(srv.base, started.json.run.id, { timeout: 15000 });
    assert.equal(run.status, "failed", "a run with no reachable engine must fail, never fall back to demo");
    assert.equal(run.steps[0].status, "failed");
    assert.equal(run.steps[1].status, "skipped");
    assert.ok(typeof run.error === "string" && run.error.length > 0 && run.error.length <= 400, "failed run should carry a short error message");
    assert.ok(!/\n\s+at\s/.test(run.error), "run error must not contain a stack trace");
    assert.ok(!/ECONNREFUSED|EADDRNOTAVAIL|node:internal|fetch failed/i.test(run.error), `run error should be a readable message, not a raw socket error: ${run.error}`);
    assert.match(run.error, /Stub Ollama|model/i, "run error should name the engine or the missing model");
  });
});

describe("live discovery against an Ollama stub on the default port", { skip }, () => {
  const DISCOVER_MODEL = "discover-stub:latest";

  function listenOnDefaultOllamaPort() {
    return new Promise((resolve, reject) => {
      const s = http.createServer((req, res) => {
        const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
        if (req.method === "GET" && pathname === "/api/tags") {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ models: [{ name: DISCOVER_MODEL, model: DISCOVER_MODEL, size: 4096 }] }));
        }
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      });
      s.once("error", reject);
      s.listen(11434, "127.0.0.1", () => resolve(s));
    });
  }

  test("POST /api/engines/discover probes localhost, reports registered, and add:true registers the engine", { timeout: 20000 }, async (t) => {
    let stub;
    try {
      stub = await listenOnDefaultOllamaPort();
    } catch (err) {
      if (err && err.code === "EADDRINUSE") {
        t.skip("port 11434 is already in use on this machine; cannot bind the discovery stub");
        return;
      }
      throw err;
    }
    let srv = null;
    try {
      srv = await startServer({ demo: false });
      const initial = await get(srv.base, "/api/engines");
      assert.equal(initial.status, 200);
      assert.deepEqual(initial.json.engines, [], "live mode starts with no registered engines");

      const dry = await post(srv.base, "/api/engines/discover", { add: false });
      assert.equal(dry.status, 200, dry.text.slice(0, 240));
      assert.equal(typeof dry.json.probed, "number");
      assert.ok(dry.json.probed >= 1, "probed count should be reported");
      assert.equal(dry.json.added, 0, "add:false must not register anything");
      const found = dry.json.found.find((f) => f.kind === "ollama" && f.url === "http://127.0.0.1:11434");
      assert.ok(found, `expected the Ollama stub on 11434 to be discovered; got: ${JSON.stringify(dry.json.found)}`);
      assert.equal(found.registered, false);
      assert.equal(typeof found.name, "string");
      assert.ok(found.models.some((m) => m.id === DISCOVER_MODEL), `discovered models should include ${DISCOVER_MODEL}`);
      assert.deepEqual((await get(srv.base, "/api/engines")).json.engines, [], "a dry-run discovery must not add engines");

      const added = await post(srv.base, "/api/engines/discover", { add: true });
      assert.equal(added.status, 200, added.text.slice(0, 240));
      const again = added.json.found.find((f) => f.kind === "ollama" && f.url === "http://127.0.0.1:11434");
      assert.ok(again, "the stub should still be reported on the add:true pass");
      assert.equal(again.registered, true, "a registered engine should be flagged in the reply");
      assert.ok(added.json.added >= 1, `add:true should register at least the Ollama stub, got added=${added.json.added}`);

      const registered = (await get(srv.base, "/api/engines")).json.engines;
      const ollama = registered.filter((e) => e.kind === "ollama" && e.url === "http://127.0.0.1:11434");
      assert.equal(ollama.length, 1, "the discovered Ollama stub should be registered exactly once");
      assert.match(ollama[0].id, ENGINE_ID_RE);
      assert.equal(ollama[0].enabled, true);
      assert.equal(ollama[0].status.online, true, `the discovered engine should be online: ${JSON.stringify(ollama[0].status)}`);
      assert.ok(ollama[0].status.models.some((m) => m.id === DISCOVER_MODEL));

      const repeat = await post(srv.base, "/api/engines/discover", { add: true });
      assert.equal(repeat.status, 200, repeat.text.slice(0, 240));
      assert.equal(repeat.json.added, 0, "a second add:true pass must not register duplicates");
      const still = (await get(srv.base, "/api/engines")).json.engines;
      assert.equal(still.filter((e) => e.kind === "ollama" && e.url === "http://127.0.0.1:11434").length, 1);
    } finally {
      if (srv) await srv.close();
      if (stub) {
        if (typeof stub.closeAllConnections === "function") stub.closeAllConnections();
        await new Promise((resolve) => stub.close(() => resolve()));
      }
    }
  });
});

describe("pipeline listing order and builtin starters", { skip }, () => {
  let srv;

  before(async () => {
    srv = await startServer();
  });

  after(async () => {
    if (srv) await srv.close();
  });

  test("GET /api/pipelines lists builtin starters first, then custom pipelines by most recent update", async () => {
    const initial = await get(srv.base, "/api/pipelines");
    assert.equal(initial.status, 200);
    const starters = initial.json.pipelines;
    assert.ok(starters.length >= 5, `expected at least 5 starters, got ${starters.length}`);
    assert.ok(starters.every((p) => p.builtin === true), "a fresh data dir should only contain builtin starters");
    const starterIds = starters.map((p) => p.id);
    assert.deepEqual(
      (await get(srv.base, "/api/state")).json.pipelines.map((p) => p.id),
      starterIds,
      "state.pipelines should use the same order as GET /api/pipelines"
    );

    const first = await post(srv.base, "/api/pipelines", samplePipeline({ name: "Order bench A" }));
    assert.equal(first.status, 201, first.text);
    await sleep(20);
    const second = await post(srv.base, "/api/pipelines", samplePipeline({ name: "Order bench B" }));
    assert.equal(second.status, 201, second.text);
    const a = first.json.pipeline;
    const b = second.json.pipeline;
    try {
      let list = (await get(srv.base, "/api/pipelines")).json.pipelines;
      assert.deepEqual(
        list.slice(0, starterIds.length).map((p) => p.id),
        starterIds,
        "builtin starters stay ahead of custom pipelines in their seeded order"
      );
      assert.ok(list.slice(starterIds.length).every((p) => p.builtin === false), "custom pipelines follow the starters");
      assert.deepEqual(
        list.filter((p) => !p.builtin).map((p) => p.id),
        [b.id, a.id],
        "custom pipelines list the most recently created first"
      );

      // Touching the older pipeline moves it back to the front of the custom group.
      await sleep(20);
      const touched = await put(srv.base, `/api/pipelines/${a.id}`, { name: "Order bench A2" });
      assert.equal(touched.status, 200, touched.text);
      list = (await get(srv.base, "/api/pipelines")).json.pipelines;
      assert.deepEqual(
        list.slice(0, starterIds.length).map((p) => p.id),
        starterIds,
        "editing a custom pipeline must not disturb the starter order"
      );
      assert.deepEqual(
        list.filter((p) => !p.builtin).map((p) => p.id),
        [a.id, b.id],
        "the most recently updated custom pipeline should be listed first"
      );

      // The same order is visible through /api/state.
      const stateList = (await get(srv.base, "/api/state")).json.pipelines;
      assert.deepEqual(stateList.map((p) => p.id), list.map((p) => p.id), "state.pipelines order should match the list route");
    } finally {
      await del(srv.base, `/api/pipelines/${a.id}`);
      await del(srv.base, `/api/pipelines/${b.id}`);
    }
  });

  test("editing a builtin starter keeps builtin true and leaves its steps intact", async () => {
    const before = (await get(srv.base, "/api/pipelines")).json.pipelines;
    const starter = before.find((p) => p.builtin === true);
    assert.ok(starter, "expected a builtin starter");
    const originalName = starter.name;
    const updated = await put(srv.base, `/api/pipelines/${starter.id}`, { name: "Renamed starter", builtin: false });
    assert.equal(updated.status, 200, updated.text);
    const edited = updated.json.pipeline;
    try {
      assert.equal(edited.id, starter.id);
      assert.equal(edited.name, "Renamed starter");
      assert.equal(edited.builtin, true, "clients must not be able to clear the builtin flag");
      assert.deepEqual(
        edited.steps.map((s) => [s.id, s.type, s.title, s.template, s.value, s.prompt]),
        starter.steps.map((s) => s.id === undefined ? null : [s.id, s.type, s.title, s.template, s.value, s.prompt]),
        "a name-only update keeps the starter wiring"
      );
      assert.deepEqual(
        edited.inputs.map((i) => i.key),
        starter.inputs.map((i) => i.key),
        "a name-only update keeps the starter inputs"
      );
      assert.equal(edited.createdAt, starter.createdAt);
      assert.notEqual(edited.updatedAt, starter.updatedAt, "an edit should advance updatedAt");

      const after = (await get(srv.base, "/api/pipelines")).json.pipelines;
      const index = after.findIndex((p) => p.id === starter.id);
      const firstCustom = after.findIndex((p) => !p.builtin);
      assert.ok(index >= 0, "edited starter should still be listed");
      assert.ok(firstCustom === -1 || index < firstCustom, "edited starter stays ahead of any custom pipeline");
      const builtinCount = after.filter((p) => p.builtin).length;
      assert.ok(builtinCount >= 5, "starters should still be builtin after one was edited");
      assert.ok(after.slice(0, builtinCount).every((p) => p.builtin), "all builtins precede all custom pipelines");
      assert.ok(after.slice(builtinCount).every((p) => !p.builtin), "no builtin may appear after a custom pipeline");
    } finally {
      const restored = await put(srv.base, `/api/pipelines/${starter.id}`, { name: originalName });
      assert.equal(restored.status, 200, restored.text);
      assert.equal(restored.json.pipeline.name, originalName);
      assert.equal(restored.json.pipeline.builtin, true);
    }
  });
});

describe("prototype-named input keys and step ids", { skip }, () => {
  let srv;

  before(async () => {
    srv = await startServer();
  });

  after(async () => {
    if (srv) await srv.close();
  });

  test("constructor/tostring ids and inputs run as ordinary keys through the whole pipeline", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const created = await post(srv.base, "/api/pipelines", {
      name: "Prototype keys",
      inputs: [
        { key: "constructor", label: "Constructor note", type: "text", required: true },
        { key: "tostring", label: "Extra note", type: "text", required: false, default: "dflt" },
        { key: "valueof", label: "Number word", type: "text", required: false },
      ],
      steps: [
        { id: "constructor", type: "template", title: "First", template: "c={{inputs.constructor}}|t={{inputs.tostring}}|v={{inputs.valueof}}" },
        { id: "tostring", type: "llm", title: "Second", prompt: "Notes on {{prev.text}}" },
        { id: "hasownproperty", type: "template", title: "Third", template: "seen:{{steps.constructor.text}}|{{prev.text}}" },
        { id: "valueof", type: "output", title: "Fourth", value: "{{steps.hasownproperty}}\n--\n{{steps.tostring.text}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    assert.deepEqual(pipeline.inputs.map((i) => i.key), ["constructor", "tostring", "valueof"]);
    assert.deepEqual(pipeline.steps.map((s) => s.id), ["constructor", "tostring", "hasownproperty", "valueof"]);

    const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { constructor: "alpha", valueof: "seven" } });
    assert.equal(started.status, 202, started.text);
    const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `run failed: ${run.error}`);
    assert.equal(run.error, null);
    assert.deepEqual(run.steps.map((s) => s.status), ["done", "done", "done", "done"]);
    assert.deepEqual(run.inputs, { constructor: "alpha", tostring: "dflt", valueof: "seven" });
    assert.equal(run.steps[0].output.text, "c=alpha|t=dflt|v=seven");
    assert.equal(run.steps[1].engine, "demo");
    assert.equal(run.steps[1].model, "demo-text-1");
    const llmText = run.steps[1].output.text;
    assert.equal(typeof llmText, "string");
    assert.ok(llmText.includes("c=alpha|t=dflt|v=seven"), `the llm step should see the earlier step by id; got: ${llmText.slice(0, 120)}`);
    assert.equal(run.steps[2].output.text, `seen:c=alpha|t=dflt|v=seven|${llmText}`);
    assert.equal(run.output.kind, "text");
    assert.equal(run.output.text, `seen:c=alpha|t=dflt|v=seven|${llmText}\n--\n${llmText}`);

    // Persisted and listed like any other run.
    const fetched = await get(srv.base, `/api/runs/${run.id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.run.output.text, run.output.text);
    const listed = await get(srv.base, "/api/runs");
    assert.ok(listed.json.runs.some((r) => r.id === run.id && r.status === "succeeded" && r.outputKind === "text"));

    // The required input is enforced under its own label, not treated as inherited from Object.prototype.
    const missing = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { valueof: "seven" } });
    assert.equal(missing.status, 400, missing.text);
    assert.match(missing.json.error, /Constructor note/);
  });

  test("__proto__ is rejected as an input key or step id, and an own __proto__ run input is ignored", { timeout: 20000 }, async (t) => {
    const badInput = await post(srv.base, "/api/pipelines", samplePipeline({ name: "Bad input key", inputs: [{ key: "__proto__", label: "X", type: "text", required: false }] }));
    assert.equal(badInput.status, 400, badInput.text);
    assert.match(badInput.json.error, /key/i);
    const badStep = await post(srv.base, "/api/pipelines", samplePipeline({ name: "Bad step id", steps: [{ id: "__proto__", type: "output", value: "x" }] }));
    assert.equal(badStep.status, 400, badStep.text);
    assert.match(badStep.json.error, /id/i);

    const created = await post(srv.base, "/api/pipelines", quickLlmPipeline({ name: "Own proto input" }));
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;
    try {
      // A raw JSON body keeps "__proto__" as an own key after parsing, unlike an object literal.
      const raw = JSON.stringify({ pipelineId: pipeline.id, inputs: { question: "hello bench" } }).replace('"inputs":{', '"inputs":{"__proto__":"polluted",');
      const started = await post(srv.base, "/api/runs", raw);
      assert.equal(started.status, 202, started.text);
      assert.equal(Object.prototype.hasOwnProperty.call(started.json.run.inputs, "__proto__"), false, "unknown __proto__ input must be dropped");
      assert.equal({}.polluted, undefined, "request input must never touch Object.prototype");
      const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
      assert.equal(run.status, "succeeded", `run failed: ${run.error}`);
      assert.deepEqual(run.inputs, { question: "hello bench" });
      assert.ok(!JSON.stringify(run).includes("polluted"));
      assert.equal(run.output.kind, "text");
      assert.ok(run.output.text.length > 0);

      // Only an own __proto__ key counts as nothing, so the required input is still missing.
      const onlyProto = JSON.stringify({ pipelineId: pipeline.id, inputs: {} }).replace('"inputs":{}', '"inputs":{"__proto__":"polluted"}');
      const rejected = await post(srv.base, "/api/runs", onlyProto);
      assert.equal(rejected.status, 400, rejected.text);
      assert.match(rejected.json.error, /Question/);
      assert.equal({}.polluted, undefined);
    } finally {
      await del(srv.base, `/api/pipelines/${pipeline.id}`);
    }
  });

  test("templates never resolve Object.prototype members as step or input values", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const created = await post(srv.base, "/api/pipelines", {
      name: "Prototype paths",
      inputs: [{ key: "q", label: "Q", type: "text", required: false }],
      steps: [{ id: "out", type: "output", value: "[{{steps.tostring}}][{{steps.constructor}}][{{steps.valueof}}][{{prev.text}}][{{inputs.constructor}}]" }],
    });
    assert.equal(created.status, 201, created.text);
    const started = await post(srv.base, "/api/runs", { pipelineId: created.json.pipeline.id, inputs: { q: "x" } });
    assert.equal(started.status, 202, started.text);
    const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `run failed: ${run.error}`);
    assert.equal(run.output.kind, "text");
    assert.equal(run.output.text, "[][][][][]");
    assert.ok(!/function|\[object/i.test(run.output.text));
  });
});

describe("output fallback, duplicate lookups and engine kind defaults", { skip }, () => {
  let srv;

  before(async () => {
    srv = await startServer();
  });

  after(async () => {
    if (srv) await srv.close();
  });

  test("run output falls back to the last non-template step; empty output steps yield empty text", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const noOutput = await post(srv.base, "/api/pipelines", {
      name: "No output step",
      inputs: [{ key: "question", label: "Question", type: "text", required: true }],
      steps: [
        { id: "answer", type: "llm", prompt: "{{inputs.question}}" },
        { id: "note", type: "template", template: "Note: {{prev.text}}" },
      ],
    });
    assert.equal(noOutput.status, 201, noOutput.text);
    const emptyOutput = await post(srv.base, "/api/pipelines", {
      name: "Empty output",
      inputs: [{ key: "name", label: "Name", type: "text", required: true }],
      steps: [
        { id: "greet", type: "template", template: "Hello {{inputs.name}}" },
        { id: "result", type: "output", value: "{{steps.missing}}" },
      ],
    });
    assert.equal(emptyOutput.status, 201, emptyOutput.text);
    try {
      const started = await post(srv.base, "/api/runs", { pipelineId: noOutput.json.pipeline.id, inputs: { question: QUESTION } });
      assert.equal(started.status, 202, started.text);
      const run = await pollRun(srv.base, started.json.run.id, { timeout: 10000 });
      assert.equal(run.status, "succeeded", `run failed: ${run.error}`);
      assert.deepEqual(run.steps.map((s) => s.status), ["done", "done"]);
      const llmText = run.steps[0].output.text;
      assert.equal(typeof llmText, "string");
      assert.ok(llmText.length > 0, "llm step should produce text");
      assert.equal(run.steps[1].output.text, `Note: ${llmText}`);
      assert.equal(run.output.kind, "text");
      assert.equal(run.output.text, llmText, "the trailing template step must not become the run output");
      const summary = (await get(srv.base, `/api/runs?pipelineId=${noOutput.json.pipeline.id}`)).json.runs.find((r) => r.id === run.id);
      assert.ok(summary, "the llm-only run should be listed");
      assert.equal(summary.outputKind, "text");
      assert.equal(summary.outputPreview, llmText.replace(/\s+/g, " ").trim().slice(0, 80));

      const startedTpl = await post(srv.base, "/api/runs", { pipelineId: emptyOutput.json.pipeline.id, inputs: { name: "Bench" } });
      assert.equal(startedTpl.status, 202, startedTpl.text);
      const tplRun = await pollRun(srv.base, startedTpl.json.run.id, { timeout: 10000 });
      assert.equal(tplRun.status, "succeeded", `run failed: ${tplRun.error}`);
      assert.equal(tplRun.steps[0].output.text, "Hello Bench");
      assert.deepEqual(tplRun.output, { kind: "text", text: "" }, "an output step that resolves to nothing yields empty text");
      const tplSummary = (await get(srv.base, `/api/runs?pipelineId=${emptyOutput.json.pipeline.id}`)).json.runs.find((r) => r.id === tplRun.id);
      assert.ok(tplSummary, "the empty-output run should be listed");
      assert.equal(tplSummary.outputKind, "text");
      assert.equal(tplSummary.outputPreview, "");

      // A pipeline made only of template steps has nothing that produces a result and is refused.
      const onlyTemplates = await post(srv.base, "/api/pipelines", {
        name: "Templates only",
        inputs: [{ key: "name", label: "Name", type: "text", required: true }],
        steps: [
          { id: "greet", type: "template", template: "Hello {{inputs.name}}" },
          { id: "again", type: "template", template: "{{prev.text}}!" },
        ],
      });
      assert.equal(onlyTemplates.status, 400, onlyTemplates.text);
      assert.match(onlyTemplates.json.error, /at least one working step/i);

      await del(srv.base, `/api/runs/${run.id}`);
      await del(srv.base, `/api/runs/${tplRun.id}`);
    } finally {
      await del(srv.base, `/api/pipelines/${noOutput.json.pipeline.id}`);
      await del(srv.base, `/api/pipelines/${emptyOutput.json.pipeline.id}`);
    }
  });

  test("duplicating an unknown or malformed pipeline id is 404 JSON and creates nothing", async () => {
    const before = (await get(srv.base, "/api/pipelines")).json.pipelines.length;
    for (const id of ["pip_0000000000", "%E0%A4%A"]) {
      const res = await post(srv.base, `/api/pipelines/${id}/duplicate`, {});
      assert.equal(res.status, 404, `${id}: expected 404, got ${res.status} ${res.text.slice(0, 160)}`);
      assert.match(res.headers.get("content-type") || "", /application\/json/);
      assert.equal(typeof res.json.error, "string");
    }
    const afterCount = (await get(srv.base, "/api/pipelines")).json.pipelines.length;
    assert.equal(afterCount, before, "a failed duplicate must not add a pipeline");
  });

  test("engine registrations default to the kind label, empty config and a probed status for every kind", { timeout: 20000 }, async () => {
    const { KINDS } = loadServerModule().registry || require("../src/engines/registry.js");
    const kinds = ["ollama", "openai", "stt", "tts", "comfyui", "a1111"];
    const created = [];
    try {
      for (const kind of kinds) {
        const label = KINDS[kind].label;
        assert.equal(typeof label, "string");
        assert.ok(label.length > 0);
        const res = await post(srv.base, "/api/engines", { kind, url: "http://127.0.0.1:1/" });
        assert.equal(res.status, 201, `${kind}: ${res.text}`);
        const engine = res.json.engine;
        created.push(engine.id);
        assert.match(engine.id, ENGINE_ID_RE);
        assert.equal(engine.kind, kind);
        assert.equal(engine.name, label, `${kind} should default to its kind label`);
        assert.equal(engine.url, "http://127.0.0.1:1", `${kind} url should be trimmed of the trailing slash`);
        assert.equal(engine.enabled, true);
        assert.deepEqual(engine.config, {});
        const status = res.json.status;
        assert.equal(typeof status.online, "boolean");
        assert.ok(Array.isArray(status.models));
        assert.equal(typeof status.checkedAt, "string");
        assert.ok(status.error === null || typeof status.error === "string");
        if (kind === "comfyui") {
          // The ComfyUI model listing is best-effort and reports an empty list when unreachable.
          assert.deepEqual(status.models, []);
        } else {
          assert.equal(status.online, false, `${kind} pointed at a closed port must be offline`);
          assert.equal(status.models.length, 0);
          assert.equal(typeof status.error, "string");
        }
      }

      // Every registered engine is visible in /api/state with its status attached.
      const state = await get(srv.base, "/api/state");
      for (const id of created) {
        const listed = state.json.engines.find((e) => e.id === id);
        assert.ok(listed, `engine ${id} missing from /api/state`);
        assert.equal(typeof listed.status.online, "boolean");
      }

      // Demo engines need neither a name nor a URL and are always online.
      const demo = await post(srv.base, "/api/engines", { kind: "demo" });
      assert.equal(demo.status, 201, demo.text);
      created.push(demo.json.engine.id);
      assert.equal(demo.json.engine.name, "Demo engines");
      assert.equal(demo.json.engine.url, "");
      assert.deepEqual(demo.json.engine.config, {});
      assert.equal(demo.json.status.online, true);
      assert.equal(demo.json.status.error, null);
      assert.ok(demo.json.status.models.length >= 4);

      // Disabling survives a refresh and keeps the engine listed.
      const disabled = await patch(srv.base, `/api/engines/${created[0]}`, { enabled: false });
      assert.equal(disabled.status, 200, disabled.text);
      assert.equal(disabled.json.engine.enabled, false);
      const refreshed = await post(srv.base, `/api/engines/${created[0]}/refresh`, {});
      assert.equal(refreshed.status, 200, refreshed.text);
      assert.equal(refreshed.json.engine.enabled, false);
      const listedAfter = (await get(srv.base, "/api/engines")).json.engines.find((e) => e.id === created[0]);
      assert.ok(listedAfter);
      assert.equal(listedAfter.enabled, false);
    } finally {
      for (const id of created) await del(srv.base, `/api/engines/${id}`);
    }
  });
});

// SPEC §8: GET /api/runs limit defaults to 30, is capped at 100 and floored at 1.
describe("run list limits", { skip }, () => {
  test("GET /api/runs defaults to the 30 newest runs, clamps limit and combines it with pipelineId", { timeout: 20000 }, async () => {
    const srv = await startServer();
    try {
      const store = srv.app.store;
      assert.ok(store && typeof store.addRun === "function", "the app should expose its store");
      const pipelines = store.listPipelines();
      const first = pipelines[0];
      const second = pipelines[1];
      assert.ok(first && second, "expected at least two seeded pipelines");
      for (const r of store.listRuns({ limit: 100 })) store.deleteRun(r.id);

      const baseTime = Date.parse("2026-01-01T00:00:00.000Z");
      const seeded = [];
      for (let i = 0; i < 35; i++) {
        const id = `run_${(0xa000 + i).toString(16).padStart(10, "0")}`;
        const pipeline = i % 2 === 0 ? first : second;
        const stamp = new Date(baseTime + i * 1000).toISOString();
        store.addRun({
          id,
          pipelineId: pipeline.id,
          pipelineName: pipeline.name,
          status: "succeeded",
          inputs: { n: i },
          steps: [],
          output: { kind: "text", text: `seeded run ${i}` },
          createdAt: stamp,
          startedAt: stamp,
          endedAt: new Date(baseTime + i * 1000 + 500).toISOString(),
          durationMs: 500,
        });
        seeded.push({ id, pipelineId: pipeline.id });
      }
      const newestFirst = seeded.map((s) => s.id).reverse();

      const def = await get(srv.base, "/api/runs");
      assert.equal(def.status, 200, def.text.slice(0, 200));
      assert.equal(def.json.runs.length, 30, "the default limit is 30");
      assert.deepEqual(def.json.runs.map((r) => r.id), newestFirst.slice(0, 30), "default list is the 30 newest runs, newest first");
      assert.ok(!def.json.runs.some((r) => r.id === seeded[0].id), "runs older than the 30 newest are left out by default");

      const empty = await get(srv.base, "/api/runs?limit=");
      assert.equal(empty.status, 200);
      assert.equal(empty.json.runs.length, 30, "an empty limit parameter falls back to the default of 30");

      const max = await get(srv.base, "/api/runs?limit=100");
      assert.equal(max.status, 200);
      assert.equal(max.json.runs.length, 35, "limit=100 returns the full 35-run history");
      assert.deepEqual(max.json.runs.map((r) => r.id), newestFirst);

      const floored = await get(srv.base, "/api/runs?limit=-5");
      assert.equal(floored.status, 200);
      assert.equal(floored.json.runs.length, 1, "limit below 1 is clamped to 1");
      assert.equal(floored.json.runs[0].id, newestFirst[0], "clamping keeps the newest run");

      const truncated = await get(srv.base, "/api/runs?limit=2.9");
      assert.equal(truncated.status, 200);
      assert.deepEqual(truncated.json.runs.map((r) => r.id), newestFirst.slice(0, 2), "fractional limits are truncated");

      const filtered = await get(srv.base, `/api/runs?pipelineId=${first.id}&limit=4`);
      assert.equal(filtered.status, 200);
      const expected = newestFirst.filter((id) => seeded.find((s) => s.id === id).pipelineId === first.id).slice(0, 4);
      assert.equal(expected.length, 4);
      assert.deepEqual(filtered.json.runs.map((r) => r.id), expected, "pipelineId filter applies before the limit");
      assert.ok(filtered.json.runs.every((r) => r.pipelineId === first.id));
    } finally {
      await srv.close();
    }
  });
});

describe("jackfield server (live mode with a local OpenAI-compatible stub)", { skip }, () => {
  const STUB_MODEL = "stub-gpt-mini";
  const JSON_SCHEMA_FORMAT = {
    type: "json_schema",
    json_schema: {
      name: "bench_answer",
      strict: true,
      schema: {
        type: "object",
        properties: { reply: { type: "string" } },
        required: ["reply"],
        additionalProperties: false,
      },
    },
  };
  let srv;
  let stub = null;
  let stubUrl = "";
  const chatRequests = [];
  let replyContent = JSON.stringify({ reply: "STUB-JSON-OK: cables seated." });

  function startStub() {
    return new Promise((resolve, reject) => {
      const s = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          const sendJson = (status, obj) => {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(JSON.stringify(obj));
          };
          const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
          if (req.method === "GET" && pathname === "/v1/models") {
            return sendJson(200, { object: "list", data: [{ id: STUB_MODEL, object: "model", owned_by: "stub" }] });
          }
          if (req.method === "POST" && pathname === "/v1/chat/completions") {
            let body = null;
            try {
              body = JSON.parse(raw);
            } catch {
              body = null;
            }
            chatRequests.push({ body, authorization: req.headers.authorization || null });
            return sendJson(200, {
              id: "chatcmpl-stub",
              object: "chat.completion",
              created: 1,
              model: STUB_MODEL,
              choices: [{ index: 0, message: { role: "assistant", content: replyContent }, finish_reason: "stop" }],
            });
          }
          return sendJson(404, { error: { message: "not found" } });
        });
      });
      s.once("error", reject);
      s.listen(0, "127.0.0.1", () => {
        stub = s;
        stubUrl = `http://127.0.0.1:${s.address().port}`;
        resolve(s);
      });
    });
  }

  async function stopStub() {
    const s = stub;
    stub = null;
    if (!s) return;
    if (typeof s.closeAllConnections === "function") s.closeAllConnections();
    await new Promise((resolve) => s.close(() => resolve()));
  }

  before(async () => {
    await startStub();
    srv = await startServer({ demo: false });
  });

  after(async () => {
    if (srv) await srv.close();
    await stopStub();
  });

  async function runOpenAiPipeline(pipeline, question) {
    const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { question } });
    assert.equal(started.status, 202, started.text);
    return pollRun(srv.base, started.json.run.id, { timeout: 10000 });
  }

  test("an OpenAI-compatible engine from POST /api/engines forwards config.responseFormat and its structured reply reaches the output", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const state = await get(srv.base, "/api/state");
    assert.equal(state.json.meta.mode, "live");
    assert.deepEqual(state.json.engines, [], "live mode starts with no engines registered");

    const added = await post(srv.base, "/api/engines", {
      kind: "openai",
      name: "Stub OpenAI",
      url: stubUrl,
      config: { defaultModel: STUB_MODEL, responseFormat: { ...JSON_SCHEMA_FORMAT, type: "JSON_SCHEMA" }, timeoutMs: 5000 },
    });
    assert.equal(added.status, 201, added.text.slice(0, 300));
    const engine = added.json.engine;
    assert.match(engine.id, ENGINE_ID_RE);
    assert.equal(added.json.status.online, true, `stub engine should be online: ${added.text.slice(0, 300)}`);
    assert.ok(added.json.status.models.some((m) => m.id === STUB_MODEL), `models should list ${STUB_MODEL}`);

    const created = await post(srv.base, "/api/pipelines", {
      name: "Live OpenAI structured question",
      inputs: [{ key: "question", label: "Question", type: "text", required: true }],
      steps: [
        { id: "answer", type: "llm", system: "Reply as compact JSON.", prompt: "Answer: {{inputs.question}}", temperature: 0.1, maxTokens: 48 },
        { id: "result", type: "output", value: "{{prev.text}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const pipeline = created.json.pipeline;

    chatRequests.length = 0;
    const question = "Is the schema forwarded end to end?";
    const run = await runOpenAiPipeline(pipeline, question);
    assert.equal(run.status, "succeeded", `live OpenAI run failed: ${run.error}`);
    assert.deepEqual(run.steps.map((s) => s.status), ["done", "done"]);
    assert.equal(run.steps[0].engine, "openai");
    assert.equal(run.steps[0].model, STUB_MODEL, "the configured defaultModel should be used");
    assert.equal(run.output.kind, "text");
    assert.equal(run.output.text, replyContent, "the structured reply should pass through unchanged");
    assert.deepEqual(JSON.parse(run.output.text), { reply: "STUB-JSON-OK: cables seated." });

    assert.equal(chatRequests.length, 1, "exactly one chat completion should have reached the stub");
    const sent = chatRequests[0].body;
    assert.deepEqual(Object.keys(sent), ["model", "messages", "temperature", "max_tokens", "response_format"]);
    assert.equal(sent.model, STUB_MODEL);
    assert.equal(sent.temperature, 0.1);
    assert.equal(sent.max_tokens, 48);
    assert.deepEqual(sent.messages, [
      { role: "system", content: "Reply as compact JSON." },
      { role: "user", content: `Answer: ${question}` },
    ]);
    assert.equal(sent.response_format.type, "json_schema", "the type should be normalised before it is sent upstream");
    assert.deepEqual(sent.response_format.json_schema, JSON_SCHEMA_FORMAT.json_schema);
    assert.equal(chatRequests[0].authorization, null, "no credentials are invented for a local engine");
  });

  test("PATCHing config.responseFormat switches the wire format, drops it when unset, and an unusable value fails the run before any request", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const engines = (await get(srv.base, "/api/engines")).json.engines;
    const engine = engines.find((e) => e.name === "Stub OpenAI");
    assert.ok(engine, "the stub engine from the previous test should still be registered");
    const pipelines = (await get(srv.base, "/api/pipelines")).json.pipelines;
    const pipeline = pipelines.find((p) => p.name === "Live OpenAI structured question");
    assert.ok(pipeline, "the live OpenAI pipeline from the previous test should still exist");

    try {
      const jsonObject = await patch(srv.base, `/api/engines/${engine.id}`, { config: { defaultModel: STUB_MODEL, responseFormat: { type: "json_object" } } });
      assert.equal(jsonObject.status, 200, jsonObject.text.slice(0, 240));
      chatRequests.length = 0;
      replyContent = JSON.stringify({ reply: "second pass" });
      const second = await runOpenAiPipeline(pipeline, "And with json_object?");
      assert.equal(second.status, "succeeded", `json_object run failed: ${second.error}`);
      assert.equal(second.output.text, replyContent);
      assert.equal(chatRequests.length, 1);
      assert.deepEqual(chatRequests[0].body.response_format, { type: "json_object" });

      // Clearing the option through PATCH restores the documented request body (no response_format key).
      const cleared = await patch(srv.base, `/api/engines/${engine.id}`, { config: { defaultModel: STUB_MODEL } });
      assert.equal(cleared.status, 200, cleared.text.slice(0, 240));
      chatRequests.length = 0;
      const third = await runOpenAiPipeline(pipeline, "And without it?");
      assert.equal(third.status, "succeeded", `unformatted run failed: ${third.error}`);
      assert.equal(chatRequests.length, 1);
      assert.deepEqual(Object.keys(chatRequests[0].body), ["model", "messages", "temperature", "max_tokens"]);
      assert.equal("response_format" in chatRequests[0].body, false);

      // An unusable config value is stored as-is by the generic engine validator, but must stop
      // the run with a clear message before the adapter contacts the upstream server.
      const invalid = await patch(srv.base, `/api/engines/${engine.id}`, { config: { defaultModel: STUB_MODEL, responseFormat: { type: "yaml" } } });
      assert.equal(invalid.status, 200, invalid.text.slice(0, 240));
      chatRequests.length = 0;
      const failed = await runOpenAiPipeline(pipeline, "And with a bad format?");
      assert.equal(failed.status, "failed");
      assert.match(failed.error, /responseFormat/i);
      assert.ok(failed.error.length <= 400, "the run error stays a short message");
      assert.ok(!/\n\s+at\s/.test(failed.error), "the run error must not leak a stack trace");
      assert.equal(failed.steps[0].status, "failed");
      assert.equal(failed.steps[1].status, "skipped");
      assert.equal(chatRequests.length, 0, "no chat request should be sent when the option is unusable");
    } finally {
      replyContent = JSON.stringify({ reply: "STUB-JSON-OK: cables seated." });
    }
  });

  test("config.responseFormat keeps extra pass-through keys, a schema under the 70 KB config cap is forwarded as-is, and an oversized config is refused before it is stored", { timeout: 20000 }, async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const engines = (await get(srv.base, "/api/engines")).json.engines;
    const engine = engines.find((e) => e.name === "Stub OpenAI");
    assert.ok(engine, "the stub engine from the earlier tests should still be registered");
    const pipelines = (await get(srv.base, "/api/pipelines")).json.pipelines;
    const pipeline = pipelines.find((p) => p.name === "Live OpenAI structured question");
    assert.ok(pipeline, "the live OpenAI pipeline from the earlier tests should still exist");

    // Extra keys on the option and on json_schema are passed through on purpose; the stored config
    // keeps them too (and stores the type exactly as supplied).
    const padded = { ...JSON_SCHEMA_FORMAT.json_schema, strict: false, description: "p".repeat(60000) };
    const passthrough = {
      type: "JSON_SCHEMA",
      json_schema: { ...padded, extra_note: { keep: [1, 2, 3] } },
      vendor_flag: { keep: true },
    };
    const saved = await patch(srv.base, `/api/engines/${engine.id}`, { config: { defaultModel: STUB_MODEL, timeoutMs: 5000, responseFormat: passthrough } });
    assert.equal(saved.status, 200, saved.text.slice(0, 240));
    assert.deepEqual(saved.json.engine.config.responseFormat, passthrough, "the stored config keeps the option and its extra keys unchanged");
    const storedSize = JSON.stringify(saved.json.engine.config).length;
    assert.ok(storedSize > 60000 && storedSize <= 70000, `the bounded schema should fit the config cap (got ${storedSize})`);

    chatRequests.length = 0;
    replyContent = JSON.stringify({ reply: "pass-through" });
    try {
      const run = await runOpenAiPipeline(pipeline, "Does the whole schema reach the engine?");
      assert.equal(run.status, "succeeded", `pass-through run failed: ${run.error}`);
      assert.equal(run.output.text, replyContent);
      assert.equal(chatRequests.length, 1);
      const sentFormat = chatRequests[0].body.response_format;
      assert.deepEqual(sentFormat, { ...passthrough, type: "json_schema" }, "every key is forwarded as-is; only the type is normalised");
      assert.equal(sentFormat.json_schema.description.length, 60000);
      assert.deepEqual(sentFormat.vendor_flag, { keep: true });
      assert.deepEqual(sentFormat.json_schema.extra_note, { keep: [1, 2, 3] });
    } finally {
      replyContent = JSON.stringify({ reply: "STUB-JSON-OK: cables seated." });
    }

    // Over the 70 KB cap: refused with 400 on PATCH and POST, and nothing is stored or changed.
    const huge = {
      defaultModel: STUB_MODEL,
      timeoutMs: 5000,
      responseFormat: { ...passthrough, json_schema: { ...padded, description: "q".repeat(70000) } },
    };
    assert.ok(JSON.stringify(huge).length > 70000);
    chatRequests.length = 0;
    const refusedPatch = await patch(srv.base, `/api/engines/${engine.id}`, { config: huge });
    assert.equal(refusedPatch.status, 400, refusedPatch.text.slice(0, 240));
    assert.match(refusedPatch.json.error, /70 KB/);
    const afterEngines = (await get(srv.base, "/api/engines")).json.engines;
    assert.equal(afterEngines.length, engines.length, "a refused PATCH must not add an engine");
    assert.deepEqual(afterEngines.find((e) => e.id === engine.id).config.responseFormat, passthrough, "the stored option is untouched by a refused PATCH");

    const refusedPost = await post(srv.base, "/api/engines", { kind: "openai", name: "Oversized config", url: stubUrl, config: huge });
    assert.equal(refusedPost.status, 400, refusedPost.text.slice(0, 240));
    assert.match(refusedPost.json.error, /70 KB/);
    const finalEngines = (await get(srv.base, "/api/engines")).json.engines;
    assert.deepEqual(finalEngines.map((e) => e.id), afterEngines.map((e) => e.id), "a refused POST must not store an engine");
    assert.equal(chatRequests.length, 0, "no chat request should be sent for a refused config");

    // Leave the stub engine on a small documented config.
    const restored = await patch(srv.base, `/api/engines/${engine.id}`, { config: { defaultModel: STUB_MODEL, responseFormat: { type: "json_object" } } });
    assert.equal(restored.status, 200, restored.text.slice(0, 240));
  });
});
