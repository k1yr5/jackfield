"use strict";

// Regressions for two long-standing gaps noted by qa-api (shift 2026-12-28 19:52Z):
// PATCH on the seeded demo engine and PUT on a builtin starter pipeline, both only
// reviewed in source until now. Behaviour is unchanged; this pins it.

const test = require("node:test");
const assert = require("node:assert/strict");

const { startServer, hasRunner } = require("./helpers.js");

async function call(base, method, pathname, body) {
  const res = await fetch(base + pathname, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    // leave null
  }
  return { status: res.status, json };
}

test("demo engine PATCH round-trips name, enabled and config; refresh after re-enable is online", { timeout: 30000 }, async (t) => {
  if (!hasRunner()) return t.skip("server/runner modules are not available");
  const srv = await startServer();
  try {
    const state = (await call(srv.base, "GET", "/api/state")).json;
    const demo = state.engines.find((e) => e.kind === "demo");
    assert.ok(demo, "a demo engine is seeded");
    assert.equal(demo.id, state.engines[0].id);
    assert.equal(demo.enabled, true);
    assert.deepEqual(demo.config, { defaultModel: "" });

    let r = await call(srv.base, "PATCH", `/api/engines/${demo.id}`, {
      name: "Demo bench renamed",
      enabled: false,
      config: { defaultModel: "demo-text-1" },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.engine.name, "Demo bench renamed");
    assert.equal(r.json.engine.enabled, false);
    assert.deepEqual(r.json.engine.config, { defaultModel: "demo-text-1" });
    assert.equal(r.json.engine.kind, "demo");
    assert.equal(r.json.engine.url, "");
    assert.ok(r.json.status && typeof r.json.status === "object", "PATCH answers with the engine status too");

    r = await call(srv.base, "POST", `/api/engines/${demo.id}/refresh`);
    assert.equal(r.status, 200);
    assert.equal(r.json.engine.name, "Demo bench renamed");
    assert.equal(r.json.engine.enabled, false);
    assert.deepEqual(r.json.engine.config, { defaultModel: "demo-text-1" });

    r = await call(srv.base, "PATCH", `/api/engines/${demo.id}`, { enabled: true });
    assert.equal(r.status, 200);
    assert.equal(r.json.engine.enabled, true);
    assert.equal(r.json.engine.name, "Demo bench renamed");
    assert.deepEqual(r.json.engine.config, { defaultModel: "demo-text-1" });
    assert.equal(r.json.status.online, true);
    assert.equal(r.json.status.error, null);
    assert.deepEqual(
      (r.json.status.models || []).map((m) => m.id).sort(),
      ["demo-canvas-1", "demo-speech-1", "demo-text-1", "demo-whisper-1"],
      "re-enabled demo engine lists all four demo models"
    );

    r = await call(srv.base, "POST", `/api/engines/${demo.id}/refresh`);
    assert.equal(r.status, 200);
    assert.equal(r.json.status.online, true);
    assert.deepEqual(
      (r.json.status.models || []).map((m) => m.id).sort(),
      ["demo-canvas-1", "demo-speech-1", "demo-text-1", "demo-whisper-1"]
    );

    // Invalid edits are refused and leave the stored engine untouched.
    r = await call(srv.base, "PATCH", `/api/engines/${demo.id}`, { name: "" });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /name/i);
    r = await call(srv.base, "PATCH", `/api/engines/${demo.id}`, { enabled: "yes" });
    assert.equal(r.status, 400);

    const after = (await call(srv.base, "GET", "/api/state")).json;
    assert.equal(after.engines.length, 1);
    assert.equal(after.engines[0].name, "Demo bench renamed");
    assert.equal(after.engines[0].enabled, true);
    assert.deepEqual(after.engines[0].config, { defaultModel: "demo-text-1" });
  } finally {
    await srv.close();
  }
});

test("PUT on a builtin starter keeps builtin true, moves updatedAt and lifts it to the top of the list", { timeout: 30000 }, async (t) => {
  if (!hasRunner()) return t.skip("server/runner modules are not available");
  const srv = await startServer();
  try {
    const before = (await call(srv.base, "GET", "/api/pipelines")).json.pipelines;
    const starters = before.filter((p) => p.builtin);
    assert.equal(starters.length, 5, "five starter pipelines are seeded");
    const target = before[before.length - 1];
    assert.equal(target.builtin, true, "a starter sits at the bottom of the initial list");

    const edited = {
      name: target.name,
      description: target.description + " (edited)",
      inputs: target.inputs,
      steps: target.steps,
      // builtin is server-controlled: a client trying to clear or set it is ignored
      builtin: false,
    };
    let r = await call(srv.base, "PUT", `/api/pipelines/${target.id}`, edited);
    assert.equal(r.status, 200);
    assert.equal(r.json.pipeline.id, target.id);
    assert.equal(r.json.pipeline.builtin, true, "builtin survives a PUT from a client");
    assert.equal(r.json.pipeline.description, target.description + " (edited)");
    assert.equal(r.json.pipeline.createdAt, target.createdAt);
    assert.notEqual(r.json.pipeline.updatedAt, target.updatedAt);
    assert.ok(r.json.pipeline.updatedAt > target.updatedAt, "updatedAt moves forward");

    r = await call(srv.base, "PUT", `/api/pipelines/${target.id}`, { ...edited, builtin: true });
    assert.equal(r.status, 200);
    assert.equal(r.json.pipeline.builtin, true);

    const after = (await call(srv.base, "GET", "/api/pipelines")).json.pipelines;
    assert.equal(after.length, before.length, "no starter is duplicated by an edit");
    assert.equal(after[0].id, target.id, "the edited starter moves to the top of the list");
    assert.equal(after[0].builtin, true);
    assert.deepEqual(
      after.slice(1).map((p) => p.id),
      before.slice(0, -1).map((p) => p.id),
      "the other starters keep their relative order"
    );
    assert.equal(after.filter((p) => p.builtin).length, 5);

    // An edit that would drop validation rules is still refused and stores nothing.
    r = await call(srv.base, "PUT", `/api/pipelines/${target.id}`, { ...edited, steps: [] });
    assert.equal(r.status, 400);
    const stored = (await call(srv.base, "GET", `/api/pipelines/${target.id}`)).json.pipeline;
    assert.equal(stored.builtin, true);
    assert.equal(stored.steps.length, target.steps.length);
  } finally {
    await srv.close();
  }
});
