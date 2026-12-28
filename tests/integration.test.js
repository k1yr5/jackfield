"use strict";

// End-to-end journey through the demo workbench: state → custom pipeline → run with
// live SSE updates → artifact on disk → restart on the same data dir keeps everything.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { hasServer, skipWithoutRunner, startServer, get, post, pollRun, openSse, safeRm } = require("./helpers.js");

const serverReady = hasServer();
const skip = serverReady ? false : "src/server.js (createJackfield) is not available yet";

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  walk(dir);
  return out;
}

describe("jackfield demo journey (integration)", { skip }, () => {
  let srv = null;
  let dataDir = null;
  const ctx = {};

  before(async () => {
    srv = await startServer({ keepData: true });
    dataDir = srv.dataDir;
  });

  after(async () => {
    if (srv) await srv.close();
    safeRm(dataDir);
  });

  test("step 1: state, custom pipeline, run with SSE updates, input echoed in output", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    const stateRes = await get(srv.base, "/api/state");
    assert.equal(stateRes.status, 200);
    const state = stateRes.json;
    assert.equal(state.meta.mode, "demo");
    assert.equal(state.meta.demo, true);
    assert.ok(state.pipelines.length >= 5, "expected the starter pipelines to be seeded");
    assert.ok(state.engines.some((e) => e.kind === "demo" && e.status.online));

    ctx.marker = `lantern-${crypto.randomBytes(4).toString("hex")}`;
    ctx.pipelineBody = {
      name: "Bench notes",
      description: "Template, language model and output wired together.",
      inputs: [{ key: "topic", label: "Topic", type: "text", required: true }],
      steps: [
        { id: "note", type: "template", template: "Bench note: {{inputs.topic}}" },
        { id: "answer", type: "llm", prompt: "Summarize this note in two sentences: {{prev.text}}" },
        { id: "result", type: "output", value: "{{steps.note.text}}\n\n{{prev.text}}" },
      ],
    };

    const sse = await openSse(srv.base);
    try {
      const hello = await sse.waitForEvent((e) => e.event === "hello", { timeout: 3000, label: "hello event" });
      assert.equal(hello.data.mode, "demo");

      const created = await post(srv.base, "/api/pipelines", ctx.pipelineBody);
      assert.equal(created.status, 201, created.text);
      const pipeline = created.json.pipeline;
      assert.match(pipeline.id, /^pip_[0-9a-f]{10}$/);
      assert.equal(pipeline.builtin, false);
      assert.deepEqual(pipeline.steps.map((s) => s.type), ["template", "llm", "output"]);
      ctx.pipeline = pipeline;

      const started = await post(srv.base, "/api/runs", { pipelineId: pipeline.id, inputs: { topic: ctx.marker } });
      assert.equal(started.status, 202, started.text);
      ctx.runId = started.json.run.id;
      assert.equal(started.json.run.status, "queued");

      const run = await pollRun(srv.base, ctx.runId, { timeout: 10000 });
      assert.equal(run.status, "succeeded", `run failed: ${run.error}`);
      assert.equal(run.error, null);
      assert.equal(run.pipelineId, pipeline.id);
      assert.equal(run.pipelineName, "Bench notes");
      assert.deepEqual(run.steps.map((s) => s.status), ["done", "done", "done"]);
      assert.equal(run.steps[0].type, "template");
      assert.equal(run.steps[1].type, "llm");
      assert.equal(run.steps[1].engine, "demo");
      assert.equal(run.steps[2].type, "output");
      assert.equal(run.output.kind, "text");
      assert.equal(typeof run.output.text, "string");
      assert.ok(run.output.text.includes(ctx.marker), `output should echo the input; got: ${run.output.text.slice(0, 300)}`);
      assert.ok(run.output.text.includes(`Bench note: ${ctx.marker}`), "output should include the rendered template step");
      const answer = run.steps[1].output && run.steps[1].output.text;
      assert.ok(typeof answer === "string" && answer.trim().length > 0, "llm step should carry text output");
      assert.ok(run.output.text.includes(answer), "output step should include the model answer");
      ctx.run = run;

      const finalEvent = await sse.waitForEvent(
        (e) => e.event === "run" && e.data && e.data.id === ctx.runId && e.data.status === "succeeded",
        { timeout: 5000, label: "run succeeded SSE event" }
      );
      assert.equal(finalEvent.data.output.kind, "text");
      assert.ok(finalEvent.data.output.text.includes(ctx.marker));

      const runEvents = sse.events.filter((e) => e.event === "run" && e.data && e.data.id === ctx.runId);
      const statuses = runEvents.map((e) => e.data.status);
      assert.ok(statuses.length >= 2, `expected multiple run events, saw [${statuses.join(", ")}]`);
      assert.ok(statuses[0] === "queued" || statuses[0] === "running", `first run event should be queued or running, got ${statuses[0]}`);
      assert.ok(statuses.includes("running"), `expected a running update, saw [${statuses.join(", ")}]`);
      assert.equal(statuses[statuses.length - 1], "succeeded");
      assert.ok(runEvents.some((e) => e.data.status === "running" && e.data.steps.some((s) => s.status === "running" || s.status === "pending")));
      const helloIndex = sse.events.findIndex((e) => e.event === "hello");
      const firstRunIndex = sse.events.findIndex((e) => e.event === "run" && e.data && e.data.id === ctx.runId);
      assert.ok(helloIndex >= 0 && firstRunIndex > helloIndex, "hello must arrive before run events");
    } finally {
      await sse.close();
    }
  });

  test("step 2: image pipeline writes an SVG artifact to <dataDir>/artifacts", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    assert.ok(ctx.pipeline, "step 1 did not complete");
    const created = await post(srv.base, "/api/pipelines", {
      name: "Bench poster",
      description: "Image step piped straight into output.",
      inputs: [{ key: "subject", label: "Subject", type: "text", required: true }],
      steps: [
        { id: "poster", type: "image", prompt: "Risograph poster of {{inputs.subject}}", width: 512, height: 384 },
        { id: "result", type: "output", value: "{{steps.poster}}" },
      ],
    });
    assert.equal(created.status, 201, created.text);
    ctx.posterPipeline = created.json.pipeline;

    const started = await post(srv.base, "/api/runs", {
      pipelineId: ctx.posterPipeline.id,
      inputs: { subject: "a wooden patch panel with chunky cables" },
    });
    assert.equal(started.status, 202, started.text);
    ctx.posterRunId = started.json.run.id;
    const run = await pollRun(srv.base, ctx.posterRunId, { timeout: 10000 });
    assert.equal(run.status, "succeeded", `poster run failed: ${run.error}`);
    assert.equal(run.steps[0].type, "image");
    assert.equal(run.steps[0].status, "done");
    assert.equal(run.steps[0].engine, "demo");
    assert.equal(run.steps[0].output.kind, "image");
    assert.equal(run.output.kind, "image");
    assert.match(run.output.artifactId, /^art_[0-9a-f]{10}$/);
    ctx.artifact = { id: run.output.artifactId, mime: run.output.mime, name: run.output.name };

    const artRes = await get(srv.base, `/api/artifacts/${ctx.artifact.id}`);
    assert.equal(artRes.status, 200);
    assert.match(artRes.headers.get("content-type") || "", /^image\/svg\+xml/);
    assert.ok(artRes.text.includes("<svg"), "artifact should be SVG bytes");
    ctx.artifact.bytes = artRes.buf;

    const artifactsDir = path.join(dataDir, "artifacts");
    assert.ok(fs.existsSync(artifactsDir), `expected an artifacts directory at ${artifactsDir}`);
    const files = listFiles(artifactsDir).filter((f) => fs.statSync(f).size > 0);
    assert.ok(files.length >= 1, `expected at least one stored artifact file in ${artifactsDir}`);
    const match = files.find((f) => {
      try {
        return fs.readFileSync(f).equals(artRes.buf);
      } catch {
        return false;
      }
    });
    assert.ok(
      match,
      `expected the SVG artifact ${ctx.artifact.id} on disk under ${artifactsDir}; found: ${files.map((f) => path.relative(artifactsDir, f)).join(", ")}`
    );
    // The artifact must live inside the data dir, not in the repo.
    const rel = path.relative(dataDir, match);
    assert.ok(!rel.startsWith("..") && !path.isAbsolute(rel), "artifact file must be inside dataDir");
  });

  test("step 3: restarting on the same dataDir keeps pipelines, runs and artifacts", async (t) => {
    if (skipWithoutRunner(t, srv)) return;
    assert.ok(ctx.pipeline && ctx.runId && ctx.posterRunId && ctx.artifact, "earlier steps did not complete");
    const firstPort = srv.port;
    await srv.close();
    srv = null;

    srv = await startServer({ dataDir, keepData: true });
    assert.notEqual(srv.port, 0);

    const stateRes = await get(srv.base, "/api/state");
    assert.equal(stateRes.status, 200);
    const state = stateRes.json;
    assert.equal(state.meta.mode, "demo");
    const pipelineIds = state.pipelines.map((p) => p.id);
    assert.ok(pipelineIds.includes(ctx.pipeline.id), "custom pipeline should survive a restart");
    assert.ok(pipelineIds.includes(ctx.posterPipeline.id), "image pipeline should survive a restart");
    const storedPipeline = state.pipelines.find((p) => p.id === ctx.pipeline.id);
    assert.equal(storedPipeline.name, "Bench notes");
    assert.deepEqual(storedPipeline.steps.map((s) => s.id), ["note", "answer", "result"]);

    const demoEngines = state.engines.filter((e) => e.kind === "demo");
    assert.equal(demoEngines.length, 1, "restart must not seed a duplicate demo engine");
    assert.equal(demoEngines[0].status.online, true);

    const runRes = await get(srv.base, `/api/runs/${ctx.runId}`);
    assert.equal(runRes.status, 200);
    const run = runRes.json.run;
    assert.equal(run.status, "succeeded");
    assert.equal(run.output.kind, "text");
    assert.ok(run.output.text.includes(ctx.marker), "persisted output should still echo the input");
    assert.deepEqual(run.steps.map((s) => s.status), ["done", "done", "done"]);
    assert.equal(run.steps[1].engine, "demo");

    const posterRes = await get(srv.base, `/api/runs/${ctx.posterRunId}`);
    assert.equal(posterRes.status, 200);
    assert.equal(posterRes.json.run.status, "succeeded");
    assert.equal(posterRes.json.run.output.artifactId, ctx.artifact.id);

    const listRes = await get(srv.base, "/api/runs");
    assert.equal(listRes.status, 200);
    const runIds = listRes.json.runs.map((r) => r.id);
    assert.ok(runIds.includes(ctx.runId), "runs list should include the text run after restart");
    assert.ok(runIds.includes(ctx.posterRunId), "runs list should include the image run after restart");
    assert.ok(Array.isArray(state.runs) && state.runs.length >= 2, "state.runs should list persisted runs");

    const artRes = await get(srv.base, `/api/artifacts/${ctx.artifact.id}`);
    assert.equal(artRes.status, 200, "artifact should still be served after restart");
    assert.match(artRes.headers.get("content-type") || "", /^image\/svg\+xml/);
    assert.ok(artRes.buf.equals(ctx.artifact.bytes), "artifact bytes should be identical after restart");

    // The restarted server can run pipelines again with the persisted definitions.
    const again = await post(srv.base, "/api/runs", { pipelineId: ctx.pipeline.id, inputs: { topic: "second shift" } });
    assert.equal(again.status, 202, again.text);
    const againRun = await pollRun(srv.base, again.json.run.id, { timeout: 10000 });
    assert.equal(againRun.status, "succeeded", `run after restart failed: ${againRun.error}`);
    assert.ok(againRun.output.text.includes("second shift"));
    assert.ok(firstPort > 0);
  });
});
