"use strict";

// Lifecycle regressions: a store or runtime instance can be started again after stop().

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createStore } = require("../src/store.js");
const { createJackfield } = require("../src/server.js");

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("store reopen() reopens the same object after close() and keeps file data", () => {
  const dir = tempDir("jf-store-reopen-");
  try {
    const store = createStore({ dbPath: path.join(dir, "jackfield.db") });
    try {
      store.setSetting("probe", "kept");
      const added = store.addPipeline({ name: "Kept", inputs: [], steps: [{ id: "out", type: "output", value: "hi" }] });
      assert.equal(store.reopen(), false, "reopen() is a no-op while the store is open");
      assert.equal(store._db.isOpen, true);

      store.close();
      store.close(); // repeated close stays harmless
      assert.equal(store.reopen(), true);
      assert.equal(store._db.isOpen, true);
      assert.equal(store.getSetting("probe"), "kept");
      assert.equal(store.getPipeline(added.id).name, "Kept");
      assert.equal(store.reopen(), false, "second reopen() is a no-op once open");
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime start() after stop() reopens the store and serves requests and runs again", { timeout: 30000 }, async () => {
  const dir = tempDir("jf-runtime-restart-");
  const app = createJackfield({ demo: true, port: 0, host: "127.0.0.1", dataDir: dir, token: null });
  try {
    const first = await app.start();
    let res = await fetch(`http://127.0.0.1:${first.port}/api/healthz`);
    assert.equal(res.status, 200);
    await assert.rejects(() => app.start(), /already started/);
    await app.stop();

    const second = await app.start();
    assert.ok(second.port > 0);
    const base = `http://127.0.0.1:${second.port}`;
    res = await fetch(`${base}/api/healthz`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);

    res = await fetch(`${base}/api/state`);
    assert.equal(res.status, 200);
    const state = await res.json();
    assert.equal(state.meta.mode, "demo");
    assert.ok(state.pipelines.length >= 1);
    assert.ok(state.engines.length >= 1);

    const pipeline = state.pipelines.find((p) => (p.inputs || []).length > 0 && p.inputs.every((i) => i.type === "text"));
    assert.ok(pipeline, "a text-input starter pipeline is seeded");
    const inputs = {};
    for (const inp of pipeline.inputs) if (inp.required) inputs[inp.key] = "Does a restart keep the bench running?";
    res = await fetch(`${base}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pipelineId: pipeline.id, inputs }),
    });
    assert.equal(res.status, 202);
    const runId = (await res.json()).run.id;
    let final = null;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      res = await fetch(`${base}/api/runs/${runId}`);
      assert.equal(res.status, 200);
      final = (await res.json()).run;
      if (["succeeded", "failed", "cancelled"].includes(final.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(final && final.status, "succeeded");
    assert.ok(final.output && final.output.kind === "text" && final.output.text.length > 0);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
