"use strict";

// Unit tests for src/store.js (docs/SPEC.md §5). Every test uses a throwaway SQLite file in os.tmpdir().

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createStore, newId } = require("../src/store.js");

// Opens stores against a temp DB; every handle is closed and the directory removed afterwards.
function tempStore(t, { nested = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-store-"));
  const dbPath = path.join(nested ? path.join(dir, "data", "nested") : dir, "jackfield.db");
  const handles = [];
  const open = () => {
    const store = createStore({ dbPath });
    handles.push(store);
    return store;
  };
  t.after(() => {
    for (const store of handles) store.close(); // close() tolerates repeated calls
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath, open, store: open() };
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function assertIso(value) {
  assert.equal(typeof value, "string");
  assert.match(value, ISO);
  assert.equal(new Date(value).toISOString(), value);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// ---------------------------------------------------------------------------
// ids

test("newId: prefix + 10 random lowercase hex chars, unique", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const id = newId("eng_");
    assert.match(id, /^eng_[0-9a-f]{10}$/);
    assert.equal(seen.has(id), false);
    seen.add(id);
  }
  assert.match(newId("run_"), /^run_[0-9a-f]{10}$/);
});

// ---------------------------------------------------------------------------
// engines

test("engines: add, get, list, generated ids and defaults", (t) => {
  const { store } = tempStore(t);
  const added = store.addEngine({ kind: "ollama", name: "Local Ollama", url: "http://127.0.0.1:11434" });
  assert.match(added.id, /^eng_[0-9a-f]{10}$/);
  assert.equal(added.kind, "ollama");
  assert.equal(added.name, "Local Ollama");
  assert.equal(added.url, "http://127.0.0.1:11434");
  assert.equal(added.enabled, true);
  assert.equal(typeof added.enabled, "boolean");
  assert.deepEqual(added.config, {});
  assertIso(added.createdAt);
  assert.deepEqual(store.getEngine(added.id), added);

  // name falls back to kind, url to "", config to {}, enabled defaults on
  const minimal = store.addEngine({ kind: "demo" });
  assert.match(minimal.id, /^eng_[0-9a-f]{10}$/);
  assert.notEqual(minimal.id, added.id);
  assert.equal(minimal.kind, "demo");
  assert.equal(minimal.name, "demo");
  assert.equal(minimal.url, "");
  assert.equal(minimal.enabled, true);
  assert.deepEqual(minimal.config, {});

  // explicit id is honoured; listing keeps insertion order even within one millisecond
  const explicit = store.addEngine({ id: "eng_fixed0001", kind: "openai", name: "OpenAI-compatible" });
  assert.equal(explicit.id, "eng_fixed0001");
  assert.deepEqual(store.listEngines().map((e) => e.id), [added.id, minimal.id, "eng_fixed0001"]);
  assert.deepEqual(store.getEngine("eng_fixed0001"), explicit);
});

test("engines: enabled boolean and config JSON round-trip", (t) => {
  const { store } = tempStore(t);
  const config = {
    defaultModel: "llama3.2:3b",
    temperature: 0.25,
    maxTokens: 2048,
    streaming: false,
    apiKey: "",
    headers: { "X-Custom": 'a"b\\c\nd' },
    stop: ["\n\n", "END"],
    nested: { list: [1, 2.5, -3, null, true, { deep: "value" }] },
  };
  const disabled = store.addEngine({ kind: "openai", name: "Disabled", url: "http://127.0.0.1:8080", enabled: false, config });
  assert.equal(disabled.enabled, false);
  assert.deepEqual(disabled.config, config);
  // stored as JSON text and an integer flag, returned parsed / as a boolean
  const raw = store._db.prepare("SELECT enabled, config FROM engines WHERE id = ?").get(disabled.id);
  assert.equal(raw.enabled, 0);
  assert.equal(typeof raw.config, "string");
  assert.deepEqual(JSON.parse(raw.config), config);

  const enabled = store.addEngine({ kind: "tts", enabled: true, config: {} });
  assert.equal(enabled.enabled, true);
  assert.deepEqual(enabled.config, {});

  // partial update preserves untouched fields and flips enabled
  const on = store.updateEngine(disabled.id, { enabled: true });
  assert.equal(on.enabled, true);
  assert.equal(typeof on.enabled, "boolean");
  assert.equal(on.name, "Disabled");
  assert.equal(on.url, "http://127.0.0.1:8080");
  assert.deepEqual(on.config, config);
  assert.equal(store._db.prepare("SELECT enabled FROM engines WHERE id = ?").get(disabled.id).enabled, 1);

  const off = store.updateEngine(disabled.id, { enabled: false });
  assert.equal(off.enabled, false);
  assert.equal(store._db.prepare("SELECT enabled FROM engines WHERE id = ?").get(disabled.id).enabled, 0);
  assert.equal(off.config.apiKey, "");

  // config replacement + name/url patch
  const replaced = store.updateEngine(disabled.id, { name: "Renamed", url: "http://localhost:9000", config: { defaultModel: "qwen2.5" } });
  assert.equal(replaced.name, "Renamed");
  assert.equal(replaced.url, "http://localhost:9000");
  assert.equal(replaced.enabled, false, "enabled survives a patch that does not mention it");
  assert.deepEqual(replaced.config, { defaultModel: "qwen2.5" });

  // empty patch leaves everything intact; kind is not a patchable field
  assert.deepEqual(store.updateEngine(disabled.id, {}), replaced);
  assert.equal(store.updateEngine(disabled.id, { kind: "demo" }).kind, "openai");
});

test("engines: delete, missing ids and duplicate id throws", (t) => {
  const { store } = tempStore(t);
  assert.equal(store.getEngine("eng_doesnotexist"), null);
  assert.equal(store.updateEngine("eng_doesnotexist", { name: "x" }), null);
  assert.equal(store.deleteEngine("eng_doesnotexist"), false);

  const e = store.addEngine({ kind: "stt", name: "Whisper", url: "http://127.0.0.1:8178" });
  assert.equal(store.deleteEngine(e.id), true);
  assert.equal(store.deleteEngine(e.id), false, "deleting an already removed engine returns false");
  assert.equal(store.getEngine(e.id), null);
  assert.deepEqual(store.listEngines(), []);

  const dup = store.addEngine({ id: "eng_dup", kind: "demo", name: "One" });
  assert.throws(() => store.addEngine({ id: dup.id, kind: "demo", name: "Two" }), /UNIQUE|constraint/i);
  assert.equal(store.getEngine(dup.id).name, "One", "failed insert leaves the original row untouched");
  assert.equal(store.listEngines().length, 1);
});

// ---------------------------------------------------------------------------
// pipelines

test("pipelines: add, get, defaults and inputs/steps JSON round-trip", (t) => {
  const { store, open } = tempStore(t);
  const inputs = [
    { key: "question", label: "Your question", type: "text", required: true, placeholder: "Ask…", default: "Why is the sky blue?" },
    { key: "memo", label: "Memo", type: "audio", required: false },
  ];
  const steps = [
    { id: "answer", type: "llm", title: "Ask", engine: "", model: "", system: "Be brief.", prompt: "{{inputs.question}}", temperature: 0.7, maxTokens: 1024 },
    { id: "voice", type: "tts", title: "Say it", engine: "", model: "", text: "{{prev}}", voice: "" },
    { id: "out", type: "output", title: "Output", value: "{{prev}}" },
  ];
  const p = store.addPipeline({ name: "Ask", description: "One question in", inputs, steps });
  assert.match(p.id, /^pip_[0-9a-f]{10}$/);
  assert.equal(p.name, "Ask");
  assert.equal(p.description, "One question in");
  assert.equal(p.builtin, false);
  assert.equal(typeof p.builtin, "boolean");
  assert.deepEqual(p.inputs, inputs);
  assert.deepEqual(p.steps, steps);
  assertIso(p.createdAt);
  assertIso(p.updatedAt);
  assert.equal(p.updatedAt, p.createdAt);
  assert.deepEqual(store.getPipeline(p.id), p);
  // JSON columns are stored as JSON text
  const raw = store._db.prepare("SELECT inputs, steps, builtin FROM pipelines WHERE id = ?").get(p.id);
  assert.equal(raw.inputs, JSON.stringify(inputs));
  assert.equal(raw.steps, JSON.stringify(steps));
  assert.equal(raw.builtin, 0);

  // defaults
  const bare = store.addPipeline({ name: "Bare" });
  assert.equal(bare.description, "");
  assert.deepEqual(bare.inputs, []);
  assert.deepEqual(bare.steps, []);
  assert.equal(bare.builtin, false);
  const unnamed = store.addPipeline({});
  assert.equal(unnamed.name, "Untitled pipeline");

  // builtin flag is boolean and explicit ids are honoured
  const builtin = store.addPipeline({ id: "pip_builtin01", name: "Starter", inputs: [], steps: [{ id: "out", type: "output", value: "hi" }], builtin: true });
  assert.equal(builtin.builtin, true);
  assert.equal(typeof builtin.builtin, "boolean");
  assert.equal(store._db.prepare("SELECT builtin FROM pipelines WHERE id = ?").get("pip_builtin01").builtin, 1);

  // non-array inputs/steps are normalized to empty arrays
  const odd = store.addPipeline({ name: "Odd", inputs: { not: "an array" }, steps: "nope" });
  assert.deepEqual(odd.inputs, []);
  assert.deepEqual(odd.steps, []);

  // duplicate explicit id throws
  assert.throws(() => store.addPipeline({ id: p.id, name: "Clone", steps: [] }), /UNIQUE|constraint/i);

  // steps and inputs still parse after a close + reopen
  store.close();
  const again = open();
  assert.deepEqual(again.getPipeline(p.id), p);
  assert.deepEqual(again.getPipeline(p.id).steps, steps);
});

test("pipelines: update patches fields and always advances updatedAt", (t) => {
  const { store } = tempStore(t);
  const inputs = [{ key: "topic", label: "Topic", type: "text", required: true }];
  const steps = [{ id: "out", type: "output", title: "Out", value: "{{inputs.topic}}" }];
  const p = store.addPipeline({ name: "Original", description: "first", inputs, steps });

  // immediately after create (usually the same millisecond) updatedAt must still move forward
  const renamed = store.updatePipeline(p.id, { name: "Renamed" });
  assert.equal(renamed.name, "Renamed");
  assert.equal(renamed.description, "first", "description preserved by a partial patch");
  assert.deepEqual(renamed.inputs, inputs);
  assert.deepEqual(renamed.steps, steps);
  assert.equal(renamed.builtin, false);
  assert.equal(renamed.createdAt, p.createdAt);
  assertIso(renamed.updatedAt);
  assert.ok(Date.parse(renamed.updatedAt) > Date.parse(p.updatedAt), "updatedAt must be strictly newer than createdAt");

  // repeated back-to-back updates keep advancing
  let prev = renamed;
  for (let i = 0; i < 25; i++) {
    const next = store.updatePipeline(p.id, { description: "edit " + i });
    assert.ok(Date.parse(next.updatedAt) > Date.parse(prev.updatedAt), "update " + i + " did not advance updatedAt");
    assert.equal(next.name, "Renamed");
    prev = next;
  }

  // full replacement of arrays and builtin flag
  const newInputs = [{ key: "idea", label: "Idea", type: "text", required: false }];
  const newSteps = [
    { id: "draw", type: "image", title: "Draw", engine: "", model: "", prompt: "{{inputs.idea}}", width: 640, height: 480, steps: 12, seed: 7 },
    { id: "out", type: "output", title: "Out", value: "{{prev}}" },
  ];
  const full = store.updatePipeline(p.id, { name: "Picture", description: "second", builtin: true, inputs: newInputs, steps: newSteps });
  assert.equal(full.name, "Picture");
  assert.equal(full.description, "second");
  assert.equal(full.builtin, true);
  assert.deepEqual(full.inputs, newInputs);
  assert.deepEqual(full.steps, newSteps);
  assert.equal(full.createdAt, p.createdAt);
  assert.ok(Date.parse(full.updatedAt) > Date.parse(prev.updatedAt));

  // missing rows: null, never a throw
  assert.equal(store.updatePipeline("pip_missing", { name: "x" }), null);
  assert.equal(store.getPipeline("pip_missing"), null);
});

test("pipelines: delete returns true once then false; runs are not cascaded", (t) => {
  const { store } = tempStore(t);
  const a = store.addPipeline({ name: "A", steps: [] });
  const b = store.addPipeline({ name: "B", steps: [] });
  assert.equal(store.deletePipeline("pip_nope"), false);
  assert.equal(store.deletePipeline(a.id), true);
  assert.equal(store.deletePipeline(a.id), false);
  assert.equal(store.getPipeline(a.id), null);
  assert.deepEqual(store.listPipelines().map((x) => x.id), [b.id]);

  // history rows stay independent of the pipeline definition
  const r = store.addRun({ pipelineId: b.id, pipelineName: "B" });
  assert.equal(store.deletePipeline(b.id), true);
  assert.deepEqual(store.getRun(r.id), r);
});

test("pipelines: list orders builtins first, then most recently updated", (t) => {
  const { store } = tempStore(t);
  const starters = [
    { name: "Starter A", steps: [{ id: "out", type: "output", value: "a" }] },
    { name: "Starter B", steps: [{ id: "out", type: "output", value: "b" }] },
    { name: "Starter C", steps: [{ id: "out", type: "output", value: "c" }] },
  ];
  store.seedIfEmpty(starters);
  const [a, b, c] = store.listPipelines();
  assert.deepEqual([a.name, b.name, c.name], ["Starter A", "Starter B", "Starter C"]);

  // user pipelines created back-to-back (possibly inside one millisecond) list newest first
  const u1 = store.addPipeline({ name: "User 1", steps: [] });
  store.addPipeline({ name: "User 2", steps: [] });
  assert.deepEqual(store.listPipelines().map((p) => p.name), ["Starter A", "Starter B", "Starter C", "User 2", "User 1"]);

  // updating a builtin moves it to the front of the builtin block, never below user pipelines
  const bumpedB = store.updatePipeline(b.id, { description: "touched" });
  assert.equal(bumpedB.updatedAt, store.getPipeline(b.id).updatedAt);
  assert.deepEqual(store.listPipelines().map((p) => p.name), ["Starter B", "Starter A", "Starter C", "User 2", "User 1"]);

  // updating the older user pipeline moves it above the newer one, even in the same millisecond
  store.updatePipeline(u1.id, { description: "edited" });
  assert.deepEqual(store.listPipelines().map((p) => p.name), ["Starter B", "Starter A", "Starter C", "User 1", "User 2"]);

  // a new builtin joins the builtin block at the front once the clock has moved on
  sleepSync(10);
  store.addPipeline({ name: "Starter D", builtin: true, steps: [] });
  const list = store.listPipelines();
  assert.deepEqual(list.map((p) => p.name), ["Starter D", "Starter B", "Starter A", "Starter C", "User 1", "User 2"]);
  const firstNonBuiltin = list.findIndex((p) => !p.builtin);
  assert.equal(firstNonBuiltin, 4);
  for (let i = 0; i < firstNonBuiltin; i++) assert.equal(list[i].builtin, true);
  for (let i = firstNonBuiltin; i < list.length; i++) assert.equal(list[i].builtin, false);
});

test("pipelines: seedIfEmpty only seeds when the table is empty", (t) => {
  const { store } = tempStore(t);
  const starters = [
    {
      name: "First starter",
      description: "one",
      inputs: [{ key: "question", label: "Question", type: "text", required: true }],
      steps: [
        { id: "answer", type: "llm", prompt: "{{inputs.question}}" },
        { id: "out", type: "output", value: "{{prev}}" },
      ],
    },
    { name: "Second starter", description: "two", inputs: [], steps: [{ id: "out", type: "output", value: "hello" }] },
    { name: "Third starter", steps: [{ id: "out", type: "output", value: "bye" }] },
  ];
  assert.equal(store.seedIfEmpty([]), 0);
  assert.deepEqual(store.listPipelines(), []);

  assert.equal(store.seedIfEmpty(starters), 3);
  const seeded = store.listPipelines();
  assert.equal(seeded.length, 3);
  // authored order is kept even though the starters are written together
  assert.deepEqual(seeded.map((p) => p.name), ["First starter", "Second starter", "Third starter"]);
  for (const p of seeded) {
    assert.equal(p.builtin, true);
    assert.equal(typeof p.builtin, "boolean");
    assert.match(p.id, /^pip_[0-9a-f]{10}$/);
    assertIso(p.createdAt);
    assertIso(p.updatedAt);
  }
  assert.deepEqual(seeded[0].inputs, starters[0].inputs);
  assert.deepEqual(seeded[0].steps, starters[0].steps);
  assert.equal(seeded[1].description, "two");
  assert.equal(seeded[2].description, "", "missing starter description defaults to empty");

  // second call is a no-op even with different starters
  assert.equal(store.seedIfEmpty([{ name: "Intruder", steps: [] }]), 0);
  assert.deepEqual(store.listPipelines().map((p) => p.id), seeded.map((p) => p.id));

  // a single remaining pipeline still counts as non-empty (even a user-created one)
  store.deletePipeline(seeded[1].id);
  assert.equal(store.seedIfEmpty(starters), 0);
  assert.equal(store.listPipelines().length, 2);
  for (const p of seeded) store.deletePipeline(p.id);
  store.addPipeline({ name: "User pipeline", steps: [] });
  assert.equal(store.seedIfEmpty(starters), 0);
  assert.deepEqual(store.listPipelines().map((p) => p.name), ["User pipeline"]);

  // once every pipeline is gone, seeding works again
  store.deletePipeline(store.listPipelines()[0].id);
  assert.equal(store.listPipelines().length, 0);
  assert.equal(store.seedIfEmpty(starters), 3);
  assert.deepEqual(store.listPipelines().map((p) => p.name), ["First starter", "Second starter", "Third starter"]);
});

test("pipelines: seedIfEmpty is all-or-nothing when a starter cannot be stored", (t) => {
  const { store } = tempStore(t);
  const circular = { id: "x" };
  circular.self = circular;
  const bad = [
    { name: "Good starter", steps: [{ id: "out", type: "output", value: "ok" }] },
    { name: "Broken starter", steps: [circular] },
  ];
  assert.throws(() => store.seedIfEmpty(bad), TypeError);
  assert.deepEqual(store.listPipelines(), [], "a failed seed must roll back earlier starters");

  // the table is still empty, so a later seed attempt succeeds
  assert.equal(store.seedIfEmpty([{ name: "Retry starter", steps: [] }]), 1);
  assert.deepEqual(store.listPipelines().map((p) => p.name), ["Retry starter"]);
});

// ---------------------------------------------------------------------------
// runs

test("runs: addRun stores defaults, generated ids, JSON columns and optional fields", (t) => {
  const { store } = tempStore(t);
  const steps = [
    {
      id: "answer",
      type: "llm",
      title: "Ask",
      status: "done",
      engine: "demo",
      model: "demo-text-1",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      durationMs: 1000,
      error: null,
      output: { text: "hi" },
    },
  ];
  const run = store.addRun({ pipelineId: "pip_1", pipelineName: "Ask", inputs: { question: "hi" }, steps });
  assert.match(run.id, /^run_[0-9a-f]{10}$/);
  assert.equal(run.pipelineId, "pip_1");
  assert.equal(run.pipelineName, "Ask");
  assert.equal(run.status, "queued");
  assert.deepEqual(run.inputs, { question: "hi" });
  assert.deepEqual(run.steps, steps);
  assert.equal(run.output, null);
  assert.equal(run.error, null);
  assertIso(run.createdAt);
  assert.equal(run.startedAt, null);
  assert.equal(run.endedAt, null);
  assert.equal(run.durationMs, null);
  assert.deepEqual(store.getRun(run.id), run);

  const raw = store._db.prepare("SELECT inputs, steps, output, error FROM runs WHERE id = ?").get(run.id);
  assert.equal(raw.inputs, JSON.stringify({ question: "hi" }));
  assert.equal(raw.steps, JSON.stringify(steps));
  assert.equal(raw.output, null);
  assert.equal(raw.error, null);

  // minimal run: everything optional falls back to empty values
  const bare = store.addRun({});
  assert.match(bare.id, /^run_[0-9a-f]{10}$/);
  assert.notEqual(bare.id, run.id);
  assert.equal(bare.pipelineId, "");
  assert.equal(bare.pipelineName, "");
  assert.equal(bare.status, "queued");
  assert.deepEqual(bare.inputs, {});
  assert.deepEqual(bare.steps, []);
  assert.equal(bare.output, null);
  assert.equal(bare.error, null);
  assertIso(bare.createdAt);

  // explicit fields, including durationMs 0
  const explicit = store.addRun({
    id: "run_fixed0001",
    pipelineId: "pip_2",
    pipelineName: "Other",
    status: "succeeded",
    inputs: { n: 0 },
    steps: [],
    output: { kind: "text", text: "" },
    error: null,
    createdAt: "2026-01-02T03:04:05.678Z",
    startedAt: "2026-01-02T03:04:05.700Z",
    endedAt: "2026-01-02T03:04:06.900Z",
    durationMs: 0,
  });
  assert.equal(explicit.id, "run_fixed0001");
  assert.equal(explicit.status, "succeeded");
  assert.deepEqual(explicit.output, { kind: "text", text: "" });
  assert.equal(explicit.createdAt, "2026-01-02T03:04:05.678Z");
  assert.equal(explicit.startedAt, "2026-01-02T03:04:05.700Z");
  assert.equal(explicit.endedAt, "2026-01-02T03:04:06.900Z");
  assert.equal(explicit.durationMs, 0, "durationMs 0 must not collapse to null");
  assert.equal(store.getRun("run_fixed0001").durationMs, 0);

  // non-object inputs / non-array steps are normalized
  const odd = store.addRun({ pipelineId: "pip_3", inputs: "nope", steps: { not: "an array" } });
  assert.deepEqual(odd.inputs, {});
  assert.deepEqual(odd.steps, []);

  assert.throws(() => store.addRun({ id: run.id }), /UNIQUE|constraint/i);
});

test("runs: updateRun merges fields partially and round-trips JSON columns", (t) => {
  const { store, open } = tempStore(t);
  const initialSteps = [{ id: "answer", type: "llm", title: "Ask", status: "pending", output: null }];
  const run = store.addRun({ pipelineId: "pip_1", pipelineName: "Ask", inputs: { question: "hi" }, steps: initialSteps });

  // status + startedAt only: everything else survives
  const running = store.updateRun(run.id, { status: "running", startedAt: "2026-01-01T00:00:01.000Z" });
  assert.deepEqual(running, { ...run, status: "running", startedAt: "2026-01-01T00:00:01.000Z" });

  // steps replace wholesale; inputs/output/error/timestamps untouched
  const doneSteps = [
    {
      id: "answer",
      type: "llm",
      title: "Ask",
      status: "done",
      startedAt: "2026-01-01T00:00:01.000Z",
      endedAt: "2026-01-01T00:00:01.250Z",
      durationMs: 250,
      error: null,
      output: { text: "hello" },
    },
    { id: "out", type: "output", title: "Out", status: "done", output: { kind: "text", text: "hello" } },
  ];
  const withSteps = store.updateRun(run.id, { steps: doneSteps, durationMs: 0 });
  assert.deepEqual(withSteps.steps, doneSteps);
  assert.equal(withSteps.durationMs, 0, "durationMs 0 is preserved");
  assert.equal(withSteps.status, "running");
  assert.deepEqual(withSteps.inputs, { question: "hi" });
  assert.equal(withSteps.startedAt, "2026-01-01T00:00:01.000Z");
  assert.equal(withSteps.endedAt, null);
  assert.equal(withSteps.output, null);
  assert.equal(withSteps.pipelineId, "pip_1");
  assert.equal(withSteps.createdAt, run.createdAt);

  // output + ending fields
  const output = { kind: "text", text: "hello" };
  const finished = store.updateRun(run.id, { status: "succeeded", output, endedAt: "2026-01-01T00:00:02.000Z", durationMs: 1000 });
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(finished.output, output);
  assert.equal(finished.endedAt, "2026-01-01T00:00:02.000Z");
  assert.equal(finished.durationMs, 1000);
  assert.deepEqual(finished.steps, doneSteps, "steps survive a patch that does not mention them");
  assert.equal(finished.error, null);

  // JSON columns are stored as JSON text, not as [object Object]
  const raw = store._db.prepare("SELECT inputs, steps, output, duration_ms FROM runs WHERE id = ?").get(run.id);
  assert.equal(typeof raw.inputs, "string");
  assert.equal(typeof raw.steps, "string");
  assert.equal(typeof raw.output, "string");
  assert.equal(raw.inputs, JSON.stringify(finished.inputs));
  assert.equal(raw.output, JSON.stringify(output));
  assert.deepEqual(JSON.parse(raw.steps), doneSteps);
  assert.equal(raw.duration_ms, 1000);

  // error set + error explicitly cleared to null; output untouched by an error-only patch
  const failed = store.updateRun(run.id, { status: "failed", error: "Engine is offline." });
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "Engine is offline.");
  assert.deepEqual(failed.output, output);
  const cleared = store.updateRun(run.id, { error: null });
  assert.equal(cleared.error, null);
  assert.deepEqual(cleared.output, output);

  // inputs replace wholesale; other fields survive
  const newInputs = { question: "again", count: 2 };
  const reinput = store.updateRun(run.id, { inputs: newInputs });
  assert.deepEqual(reinput.inputs, newInputs);
  assert.equal(reinput.status, "failed");
  assert.equal(reinput.endedAt, "2026-01-01T00:00:02.000Z");

  // falsy non-null outputs (false, 0, "") round-trip instead of collapsing to null
  for (const value of [false, 0, "", "plain text"]) {
    const u = store.updateRun(run.id, { output: value });
    assert.equal(u.output, value);
    assert.equal(store.getRun(run.id).output, value);
    assert.equal(store._db.prepare("SELECT output FROM runs WHERE id = ?").get(run.id).output, JSON.stringify(value));
  }
  assert.equal(store.updateRun(run.id, { output: null }).output, null);
  assert.equal(store.getRun(run.id).output, null);

  // pipelineName patch works; identity columns are immutable through updateRun
  const renamed = store.updateRun(run.id, { pipelineName: "Renamed", pipelineId: "pip_other", createdAt: "1999-01-01T00:00:00.000Z", id: "run_hijack" });
  assert.equal(renamed.pipelineName, "Renamed");
  assert.equal(renamed.pipelineId, "pip_1");
  assert.equal(renamed.createdAt, run.createdAt);
  assert.equal(renamed.id, run.id);
  assert.equal(store.getRun("run_hijack"), null);

  // empty patch changes nothing; raw JSON text survives a close + reopen
  assert.deepEqual(store.updateRun(run.id, {}), renamed);
  const rawBefore = store._db.prepare("SELECT steps, inputs FROM runs WHERE id = ?").get(run.id);
  store.close();
  const again = open();
  assert.deepEqual(again.getRun(run.id), renamed);
  const rawAfter = again._db.prepare("SELECT steps, inputs FROM runs WHERE id = ?").get(run.id);
  assert.equal(rawAfter.steps, rawBefore.steps);
  assert.equal(rawAfter.inputs, rawBefore.inputs);

  // missing run id → null
  assert.equal(again.updateRun("run_missing", { status: "running" }), null);
});

test("runs: listRuns is newest first with limit and pipelineId filtering", (t) => {
  const { store } = tempStore(t);
  const mk = (id, pipelineId, createdAt) => store.addRun({ id, pipelineId, pipelineName: "P " + pipelineId, createdAt });
  const r1 = mk("run_0001", "pip_a", "2026-01-01T00:00:01.000Z");
  const r2 = mk("run_0002", "pip_b", "2026-01-01T00:00:02.000Z");
  const r3 = mk("run_0003", "pip_a", "2026-01-01T00:00:03.000Z");
  const r4 = mk("run_0004", "pip_b", "2026-01-01T00:00:04.000Z");
  const r5 = mk("run_0005", "pip_a", "2026-01-01T00:00:05.000Z");

  assert.deepEqual(store.listRuns().map((r) => r.id), [r5.id, r4.id, r3.id, r2.id, r1.id]);
  assert.deepEqual(store.listRuns({}).map((r) => r.id), [r5.id, r4.id, r3.id, r2.id, r1.id]);
  assert.deepEqual(store.listRuns({ limit: 2 }).map((r) => r.id), [r5.id, r4.id]);
  assert.deepEqual(store.listRuns({ limit: 1 }).map((r) => r.id), [r5.id]);
  assert.deepEqual(store.listRuns({ limit: 100 }).map((r) => r.id), [r5.id, r4.id, r3.id, r2.id, r1.id]);

  // pipelineId filter
  assert.deepEqual(store.listRuns({ pipelineId: "pip_a" }).map((r) => r.id), [r5.id, r3.id, r1.id]);
  assert.deepEqual(store.listRuns({ pipelineId: "pip_b" }).map((r) => r.id), [r4.id, r2.id]);
  assert.deepEqual(store.listRuns({ pipelineId: "pip_a", limit: 2 }).map((r) => r.id), [r5.id, r3.id]);
  assert.deepEqual(store.listRuns({ pipelineId: "pip_unknown" }), []);

  // full rows come back, not summaries
  assert.deepEqual(store.listRuns({ pipelineId: "pip_a", limit: 1 })[0], r5);
});

test("runs: listRuns normalizes limits and keeps newest-first order within one millisecond", (t) => {
  const { store } = tempStore(t);
  for (let i = 0; i < 8; i++) store.addRun({ pipelineId: "pip_same_ms", inputs: { i } });

  // all eight were created back-to-back, mostly inside the same millisecond: newest insertion first
  const listed = store.listRuns({ limit: 10, pipelineId: "pip_same_ms" });
  assert.deepEqual(listed.map((r) => r.inputs.i), [7, 6, 5, 4, 3, 2, 1, 0]);

  // fractional / numeric-string limits are truncated instead of making SQLite throw "datatype mismatch"
  assert.deepEqual(store.listRuns({ limit: 2.9, pipelineId: "pip_same_ms" }).map((r) => r.inputs.i), [7, 6]);
  assert.deepEqual(store.listRuns({ limit: "3.7", pipelineId: "pip_same_ms" }).map((r) => r.inputs.i), [7, 6, 5]);
  assert.deepEqual(store.listRuns({ limit: "2", pipelineId: "pip_same_ms" }).map((r) => r.inputs.i), [7, 6]);
  // clamped to 1..500
  assert.deepEqual(store.listRuns({ limit: 0, pipelineId: "pip_same_ms" }).map((r) => r.inputs.i), [7]);
  assert.deepEqual(store.listRuns({ limit: -5, pipelineId: "pip_same_ms" }).map((r) => r.inputs.i), [7]);
  assert.equal(store.listRuns({ limit: 1e9 }).length, 8);
  // non-numeric limits fall back to the default of 50
  for (const limit of [null, "", "abc", NaN, undefined]) {
    assert.equal(store.listRuns({ limit }).length, 8);
  }
  for (let i = 0; i < 60; i++) store.addRun({ pipelineId: "pip_many" });
  assert.equal(store.listRuns().length, 50, "default limit is 50");
  assert.equal(store.listRuns({ limit: null }).length, 50);
  assert.equal(store.listRuns({ limit: "abc" }).length, 50);
  assert.equal(store.listRuns({ limit: 1000 }).length, 68);
  // values Number() would coerce (booleans, arrays, objects) are not limits: fall back to 50
  for (const limit of [true, false, [5], { valueOf: () => 1 }, "  ", "1e2abc"]) {
    assert.equal(store.listRuns({ limit }).length, 50, "limit " + String(limit) + " falls back to default");
  }
  assert.equal(store.listRuns({ limit: " 2 " }).length, 2, "numeric strings may be padded with whitespace");
});

test("runs: deleteRun returns true then false; unknown run getters return null", (t) => {
  const { store } = tempStore(t);
  assert.equal(store.getRun("run_missing"), null);
  assert.equal(store.deleteRun("run_missing"), false);
  const r = store.addRun({ pipelineId: "pip_1" });
  assert.equal(store.deleteRun(r.id), true);
  assert.equal(store.deleteRun(r.id), false);
  assert.equal(store.getRun(r.id), null);
  assert.deepEqual(store.listRuns(), []);
});

// ---------------------------------------------------------------------------
// artifacts

test("artifacts: add, get, optional width/height/durationSec and defaults", (t) => {
  const { store, open } = tempStore(t);
  const img = store.addArtifact({
    runId: "run_1",
    stepId: "draw",
    kind: "image",
    mime: "image/png",
    name: "draw.png",
    path: "artifacts/art_x.png",
    bytes: 2048,
    sha256: "a".repeat(64),
    width: 768,
    height: 512,
  });
  assert.match(img.id, /^art_[0-9a-f]{10}$/);
  assert.equal(img.runId, "run_1");
  assert.equal(img.stepId, "draw");
  assert.equal(img.kind, "image");
  assert.equal(img.mime, "image/png");
  assert.equal(img.name, "draw.png");
  assert.equal(img.path, "artifacts/art_x.png");
  assert.equal(img.bytes, 2048);
  assert.equal(img.sha256, "a".repeat(64));
  assert.equal(img.width, 768);
  assert.equal(img.height, 512);
  assert.equal(img.durationSec, null, "missing durationSec is null");
  assertIso(img.createdAt);
  assert.deepEqual(store.getArtifact(img.id), img);

  const audio = store.addArtifact({
    id: "art_audio0001",
    runId: "run_1",
    stepId: "speak",
    kind: "audio",
    mime: "audio/wav",
    name: "speak.wav",
    path: "artifacts/art_audio0001.wav",
    bytes: 44100,
    sha256: "b".repeat(64),
    durationSec: 2.5,
  });
  assert.equal(audio.id, "art_audio0001");
  assert.equal(audio.durationSec, 2.5);
  assert.equal(audio.width, null, "missing width is null");
  assert.equal(audio.height, null, "missing height is null");

  // zero values are kept, not turned into null
  const flat = store.addArtifact({ id: "art_zero", kind: "image", mime: "image/svg+xml", path: "x.svg", width: 0, height: 0, durationSec: 0, bytes: 0 });
  assert.equal(flat.width, 0);
  assert.equal(flat.height, 0);
  assert.equal(flat.durationSec, 0);
  assert.equal(flat.bytes, 0);

  // defaults for optional fields
  const bare = store.addArtifact({ path: "/tmp/file.bin" });
  assert.match(bare.id, /^art_[0-9a-f]{10}$/);
  assert.equal(bare.runId, null);
  assert.equal(bare.stepId, null);
  assert.equal(bare.kind, "file");
  assert.equal(bare.mime, "application/octet-stream");
  assert.equal(bare.name, "");
  assert.equal(bare.path, "/tmp/file.bin");
  assert.equal(bare.bytes, 0);
  assert.equal(bare.sha256, "");
  assert.equal(bare.width, null);
  assert.equal(bare.height, null);
  assert.equal(bare.durationSec, null);
  assertIso(bare.createdAt);

  // non-numeric bytes fall back to 0; explicit id + createdAt honoured
  const odd = store.addArtifact({ id: "art_odd", kind: "upload", mime: "text/plain", path: "p", bytes: "not a number", createdAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(odd.bytes, 0);
  assert.equal(odd.createdAt, "2026-01-01T00:00:00.000Z");

  assert.throws(() => store.addArtifact({ id: img.id, kind: "image", mime: "image/png", path: "dup" }), /UNIQUE|constraint/i);

  // numeric columns come back as numbers after reopen
  store.close();
  const again = open();
  assert.deepEqual(again.getArtifact(img.id), img);
  assert.deepEqual(again.getArtifact(audio.id), audio);
  assert.equal(typeof again.getArtifact(audio.id).durationSec, "number");
  assert.equal(typeof again.getArtifact(img.id).width, "number");
});

test("artifacts: listByRun filters by run and orders by createdAt then insertion order", (t) => {
  const { store } = tempStore(t);
  const a1 = store.addArtifact({ runId: "run_a", stepId: "s1", kind: "image", mime: "image/png", path: "1.png" });
  const a2 = store.addArtifact({ runId: "run_a", stepId: "s2", kind: "audio", mime: "audio/wav", path: "2.wav", durationSec: 1.5 });
  const b1 = store.addArtifact({ runId: "run_b", stepId: "s1", kind: "image", mime: "image/png", path: "3.png" });
  const upload = store.addArtifact({ kind: "upload", mime: "image/png", path: "4.png" });
  const late = store.addArtifact({ runId: "run_a", kind: "image", mime: "image/png", path: "5.png", createdAt: "2999-01-01T00:00:00.000Z" });
  const early = store.addArtifact({ runId: "run_a", kind: "image", mime: "image/png", path: "6.png", createdAt: "2000-01-01T00:00:00.000Z" });

  // a1 + a2 were created back-to-back: insertion order (also for same-millisecond ties)
  const listed = store.listArtifactsByRun("run_a");
  assert.deepEqual(listed.map((a) => a.id), [early.id, a1.id, a2.id, late.id]);
  assert.deepEqual(listed.find((a) => a.id === a2.id), a2);
  assert.deepEqual(store.listArtifactsByRun("run_b").map((a) => a.id), [b1.id]);
  assert.deepEqual(store.listArtifactsByRun("run_missing"), []);
  // uploads without a run id are never returned for a run filter
  assert.equal(store.getArtifact(upload.id).runId, null);
  assert.equal(listed.some((a) => a.id === upload.id), false);
  assert.deepEqual(store.listArtifactsByRun("null"), [], "the string 'null' does not match NULL run ids");
});

test("artifacts: delete returns true then false; unknown ids return null", (t) => {
  const { store } = tempStore(t);
  assert.equal(store.getArtifact("art_missing"), null);
  assert.equal(store.deleteArtifact("art_missing"), false);
  const a = store.addArtifact({ runId: "run_1", kind: "image", mime: "image/png", path: "a.png" });
  const b = store.addArtifact({ runId: "run_1", kind: "image", mime: "image/png", path: "b.png" });
  assert.equal(store.deleteArtifact(a.id), true);
  assert.equal(store.deleteArtifact(a.id), false);
  assert.equal(store.getArtifact(a.id), null);
  assert.deepEqual(store.listArtifactsByRun("run_1").map((x) => x.id), [b.id]);
});

// ---------------------------------------------------------------------------
// settings

test("settings: get/set/overwrite, missing keys and stringification", (t) => {
  const { store, open } = tempStore(t);
  assert.equal(store.getSetting("missing"), null);
  assert.equal(store.setSetting("theme", "light"), true);
  assert.equal(store.getSetting("theme"), "light");
  assert.equal(store.setSetting("theme", "dark"), true);
  assert.equal(store.getSetting("theme"), "dark");
  assert.equal(store.setSetting("theme", "putty"), true);
  assert.equal(store.getSetting("theme"), "putty");
  assert.equal(store._db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = ?").get("theme").n, 1, "overwrite keeps a single row");

  // empty string is stored and returned as "", distinct from a missing key's null
  assert.equal(store.setSetting("prefix", ""), true);
  assert.equal(store.getSetting("prefix"), "");
  // non-string values are stringified; "null" as text is distinct from missing
  assert.equal(store.setSetting("count", 42), true);
  assert.equal(store.getSetting("count"), "42");
  assert.equal(store.setSetting("flag", false), true);
  assert.equal(store.getSetting("flag"), "false");
  assert.equal(store.setSetting("literal", "null"), true);
  assert.equal(store.getSetting("literal"), "null");

  // keys and values with special characters
  const trickyKey = "path\\key \"quoted\" 😀\nsecond line";
  const trickyValue = "C:\\Users\\name\\file.txt 'single' \"double\" 100% \u0000 end";
  assert.equal(store.setSetting(trickyKey, trickyValue), true);
  assert.equal(store.getSetting(trickyKey), trickyValue);

  store.close();
  const again = open();
  assert.equal(again.getSetting("theme"), "putty");
  assert.equal(again.getSetting("prefix"), "");
  assert.equal(again.getSetting("literal"), "null");
  assert.equal(again.getSetting(trickyKey), trickyValue);
  assert.equal(again.getSetting("missing"), null);
});

// ---------------------------------------------------------------------------
// persistence, pragmas and schema idempotency

test("persistence: every table survives close + reopen; parent directories are created", (t) => {
  const { store, open, dbPath } = tempStore(t, { nested: true });
  assert.equal(fs.existsSync(path.dirname(dbPath)), true, "createStore creates missing parent directories");
  assert.equal(store._db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  assert.equal(store._db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  assert.equal(store._db.prepare("PRAGMA busy_timeout").get().timeout, 5000);

  const engine = store.addEngine({ kind: "ollama", name: "Local", url: "http://127.0.0.1:11434", enabled: false, config: { defaultModel: "llama3.2", temperature: 0.4 } });
  const pipeline = store.addPipeline({
    name: "Persisted",
    description: "d",
    inputs: [{ key: "q", label: "Q", type: "text", required: true }],
    steps: [{ id: "out", type: "output", title: "Out", value: "{{inputs.q}}" }],
    builtin: true,
  });
  const updated = store.updatePipeline(pipeline.id, { description: "changed" });
  const run = store.addRun({ pipelineId: pipeline.id, pipelineName: pipeline.name, inputs: { q: "hi" }, steps: [{ id: "out", type: "output", status: "pending", output: null }] });
  const runDone = store.updateRun(run.id, {
    status: "succeeded",
    steps: [{ id: "out", type: "output", status: "done", output: { kind: "text", text: "hi" } }],
    output: { kind: "text", text: "hi" },
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:01.000Z",
    durationMs: 1000,
  });
  const artifact = store.addArtifact({
    runId: run.id,
    stepId: "out",
    kind: "image",
    mime: "image/svg+xml",
    name: "out.svg",
    path: "artifacts/x.svg",
    bytes: 123,
    sha256: "c".repeat(64),
    width: 640,
    height: 480,
  });
  assert.equal(store.setSetting("ui.theme", "putty"), true);

  store.close();
  store.close(); // closing twice is safe
  const again = open();
  assert.deepEqual(again.listEngines(), [engine]);
  assert.deepEqual(again.listPipelines(), [updated]);
  assert.deepEqual(again.listRuns(), [runDone]);
  assert.deepEqual(again.getRun(run.id), runDone);
  assert.deepEqual(again.getArtifact(artifact.id), artifact);
  assert.deepEqual(again.listArtifactsByRun(run.id), [artifact]);
  assert.equal(again.getSetting("ui.theme"), "putty");
  assert.equal(again.getEngine(engine.id).enabled, false);
  assert.equal(again.getEngine(engine.id).config.defaultModel, "llama3.2");
  assert.equal(again.getPipeline(pipeline.id).updatedAt, updated.updatedAt);
  assert.equal(again.getRun(run.id).output.text, "hi");

  // the reopened handle is fully writable and new ids do not collide with old ones
  const engine2 = again.addEngine({ kind: "demo", name: "Demo" });
  assert.notEqual(engine2.id, engine.id);
  assert.equal(again.listEngines().length, 2);

  // data written on the first handle is on disk, not only in memory
  again.close();
  const third = open();
  assert.deepEqual(third.listEngines(), [engine, engine2]);
  assert.deepEqual(third.getPipeline(pipeline.id), updated);
  assert.equal(third.getRun(run.id).output.text, "hi");
});

test("schema: opening the same database again is idempotent, even while another handle is open", (t) => {
  const { store, open, dbPath } = tempStore(t);
  const engine = store.addEngine({ kind: "demo", name: "Demo" });
  const pipeline = store.addPipeline({ name: "Kept", steps: [] });
  const tableNames = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  const expectedTables = ["artifacts", "engines", "pipelines", "runs", "settings"];
  for (const name of expectedTables) assert.ok(tableNames(store._db).includes(name), "missing table " + name);

  // opening the same path again must not throw or wipe data
  const second = createStore({ dbPath });
  try {
    assert.deepEqual(second.listEngines(), [engine]);
    assert.deepEqual(second.listPipelines(), [pipeline]);
    for (const name of expectedTables) assert.ok(tableNames(second._db).includes(name), "missing table " + name);

    // writes through the second handle are visible on the first and survive reopen
    const fromSecond = second.addEngine({ kind: "demo", name: "Second handle" });
    assert.deepEqual(store.getEngine(fromSecond.id), fromSecond);
    const run = second.addRun({ pipelineId: pipeline.id, pipelineName: "Kept" });
    assert.deepEqual(store.getRun(run.id), run);
  } finally {
    second.close();
  }

  store.close();
  const reopened = open();
  assert.equal(reopened.listEngines().length, 2);
  assert.equal(reopened.listRuns().length, 1);
  reopened.close();
  // reopening once more after an explicit close (schema statements run again) is a no-op
  const last = open();
  assert.equal(last.listEngines().length, 2);
  assert.equal(last.listPipelines().length, 1);
});

test("createStore defaults to an in-memory database", () => {
  const store = createStore();
  try {
    const p = store.addPipeline({ name: "Memory", steps: [{ id: "out", type: "output", value: "x" }] });
    assert.deepEqual(store.getPipeline(p.id), p);
    assert.equal(store.getSetting("k"), null);
    assert.equal(store.setSetting("k", "v"), true);
    assert.equal(store.getSetting("k"), "v");
  } finally {
    store.close();
  }
});

// ---------------------------------------------------------------------------
// special characters and large payloads

test("special characters round-trip through every text column", (t) => {
  const { store, open } = tempStore(t);
  const tricky = "Unicode: café naïve 日本語 😀🚀 | quotes: ' \" ` | slashes: \\ / | control: \u0000 \n \r \t | sql: '); DROP TABLE runs; -- | pct: 100% _;";
  const engine = store.addEngine({
    kind: "openai",
    name: tricky,
    url: "http://127.0.0.1:8080/" + encodeURI("x y?q=1&b=2"),
    config: { note: tricky, list: [tricky, { deeper: tricky }] },
  });
  const pipeline = store.addPipeline({
    name: tricky,
    description: tricky,
    inputs: [{ key: "q", label: tricky, type: "text", required: true, placeholder: tricky, default: tricky }],
    steps: [{ id: "s1", type: "template", title: tricky, template: tricky }],
  });
  const run = store.addRun({
    pipelineId: pipeline.id,
    pipelineName: tricky,
    inputs: { q: tricky, nested: { a: [tricky] } },
    steps: [{ id: "s1", type: "template", title: tricky, status: "done", output: { text: tricky } }],
  });
  const runFinal = store.updateRun(run.id, { status: "failed", error: tricky, output: { kind: "text", text: tricky } });
  const artifact = store.addArtifact({
    runId: run.id,
    stepId: "s1",
    kind: "image",
    mime: "image/svg+xml",
    name: tricky,
    path: "artifacts/" + tricky + ".svg",
    bytes: 42,
    sha256: "d".repeat(64),
  });
  assert.equal(store.setSetting(tricky, tricky), true);

  assert.deepEqual(store.getEngine(engine.id), engine);
  assert.deepEqual(store.getPipeline(pipeline.id), pipeline);
  assert.deepEqual(store.getRun(run.id), runFinal);
  assert.deepEqual(store.getArtifact(artifact.id), artifact);
  assert.equal(store.getSetting(tricky), tricky);
  // stored values are intact, not truncated at a NUL byte or a quote
  assert.equal(store.getEngine(engine.id).name.length, tricky.length);
  assert.equal(store.getRun(run.id).error, tricky);
  assert.equal(store.getArtifact(artifact.id).path, "artifacts/" + tricky + ".svg");
  assert.equal(store.getPipeline(pipeline.id).steps[0].template, tricky);

  // and the tables are still intact after all that quoting
  assert.equal(store.listEngines().length, 1);
  assert.equal(store.listPipelines().length, 1);
  assert.equal(store.listRuns().length, 1);
  assert.equal(store.listArtifactsByRun(run.id).length, 1);

  store.close();
  const again = open();
  assert.deepEqual(again.getEngine(engine.id), engine);
  assert.deepEqual(again.getPipeline(pipeline.id), pipeline);
  assert.deepEqual(again.getRun(run.id), runFinal);
  assert.deepEqual(again.getArtifact(artifact.id), artifact);
  assert.equal(again.getSetting(tricky), tricky);
});

test("large JSON: 1 MB step payloads round-trip through pipelines and runs", (t) => {
  const { store, open } = tempStore(t);
  const big = "0123456789abcdef".repeat(65536); // 1,048,576 chars = 1 MiB
  assert.equal(big.length, 1024 * 1024);
  const bigSteps = [
    { id: "answer", type: "llm", title: "Big step", status: "done", output: { text: big } },
    { id: "out", type: "output", title: "Out", status: "done", output: { kind: "text", text: big.slice(0, 1000), meta: { full: big } } },
  ];
  const pipeline = store.addPipeline({
    name: "Large pipeline",
    description: "1 MB steps",
    inputs: [{ key: "seed", label: "Seed", type: "text", required: true, default: big.slice(0, 4000) }],
    steps: bigSteps,
  });
  assert.ok(JSON.stringify(pipeline.steps).length > 1024 * 1024);
  assert.deepEqual(pipeline.steps, bigSteps);
  assert.equal(store.getPipeline(pipeline.id).steps[0].output.text.length, big.length);
  assert.equal(store.getPipeline(pipeline.id).steps[1].output.meta.full, big);

  // updating with > 1 MB of steps stores the full replacement
  const updatedSteps = [{ id: "answer", type: "llm", title: "Big step updated", status: "done", output: { text: big + big.slice(0, 1024) } }];
  const updated = store.updatePipeline(pipeline.id, { steps: updatedSteps });
  assert.equal(updated.steps[0].output.text.length, big.length + 1024);
  assert.ok(store._db.prepare("SELECT length(steps) AS n FROM pipelines WHERE id = ?").get(pipeline.id).n > 1024 * 1024);

  const run = store.addRun({
    pipelineId: pipeline.id,
    pipelineName: "Large pipeline",
    inputs: { transcript: big.slice(0, 200000), items: [big.slice(0, 50000), "tail"] },
    steps: bigSteps,
  });
  assert.equal(run.steps[0].output.text, big);
  assert.equal(run.inputs.items[0].length, 50000);
  assert.equal(run.inputs.transcript, big.slice(0, 200000));

  // > 2 MB of steps plus an object output holding the full 1 MB string
  const finished = store.updateRun(run.id, {
    status: "succeeded",
    steps: updatedSteps,
    output: { kind: "text", text: big.slice(0, 4096), meta: { full: big } },
    durationMs: 1234,
  });
  assert.equal(finished.steps[0].output.text.length, big.length + 1024);
  assert.equal(finished.output.meta.full, big);
  assert.equal(finished.inputs.transcript.length, 200000);

  store.close();
  const again = open();
  const p2 = again.getPipeline(pipeline.id);
  assert.deepEqual(p2.steps, updatedSteps);
  assert.equal(p2.steps[0].output.text, updatedSteps[0].output.text);
  assert.equal(p2.inputs[0].default.length, 4000);
  const r2 = again.getRun(run.id);
  assert.deepEqual(r2, finished);
  assert.equal(r2.output.meta.full, big);
  assert.equal(r2.inputs.items[0].length, 50000);
  assert.equal(again.listPipelines().length, 1);
});

// ---------------------------------------------------------------------------
// normalization of loosely typed input

test("pipelines: seedIfEmpty stamps starters at or before now and keeps authored order", (t) => {
  const { store } = tempStore(t);
  const starters = Array.from({ length: 25 }, (_, i) => ({ name: "Starter " + i, steps: [{ id: "out", type: "output", value: String(i) }] }));
  const before = Date.now();
  assert.equal(store.seedIfEmpty(starters), 25);
  const after = Date.now();
  const seeded = store.listPipelines();
  assert.deepEqual(seeded.map((p) => p.name), starters.map((s) => s.name));
  // authored order survives; the timestamps are strictly decreasing and never in the future
  for (let i = 0; i < seeded.length; i++) {
    const created = Date.parse(seeded[i].createdAt);
    const updated = Date.parse(seeded[i].updatedAt);
    assertIso(seeded[i].createdAt);
    assert.equal(created, updated, "a freshly seeded starter was never updated");
    assert.ok(updated <= after, "starter updatedAt is not in the future");
    assert.ok(updated >= before - 1000, "starter updatedAt is not backdated");
    if (i > 0) assert.ok(updated < Date.parse(seeded[i - 1].updatedAt), "timestamps strictly decrease in authored order");
  }
  // a pipeline added right afterwards sorts after every builtin, and updating a starter still moves it to the top of its group
  const user = store.addPipeline({ name: "User", steps: [] });
  assert.ok(Date.parse(user.updatedAt) >= Date.parse(seeded[0].updatedAt));
  const touched = store.updatePipeline(seeded[24].id, { description: "touched" });
  assert.ok(Date.parse(touched.updatedAt) > Date.parse(seeded[0].updatedAt));
  assert.deepEqual(store.listPipelines().slice(0, 2).map((p) => p.name), ["Starter 24", "Starter 0"]);
  assert.equal(store.listPipelines().at(-1).id, user.id);
});

test("normalization: object JSON columns accept only records; arrays and scalars become {}", (t) => {
  const { store, open } = tempStore(t);

  // engines.config: array, null, string and number all normalize to {} (stored as "{}" text)
  for (const bad of [[], [{ a: 1 }], null, "config", 42, true]) {
    const engine = store.addEngine({ kind: "ollama", name: "Odd config", config: bad });
    assert.deepEqual(engine.config, {}, `addEngine config ${JSON.stringify(bad)}`);
    assert.equal(store._db.prepare("SELECT config FROM engines WHERE id = ?").get(engine.id).config, "{}");
  }
  const engine = store.addEngine({ kind: "ollama", name: "Keep", config: { defaultModel: "m" } });
  for (const bad of [[], null, "nope"]) {
    const patched = store.updateEngine(engine.id, { config: bad });
    assert.deepEqual(patched.config, {});
    assert.equal(store._db.prepare("SELECT config FROM engines WHERE id = ?").get(engine.id).config, "{}");
  }
  // a bad config patch never disturbs the other columns
  assert.equal(store.getEngine(engine.id).name, "Keep");
  assert.equal(store.getEngine(engine.id).kind, "ollama");

  // runs.inputs: same rule for addRun and updateRun; arrays are not valid inputs objects
  const run = store.addRun({ pipelineId: "pip_1", inputs: [{ smuggled: true }] });
  assert.deepEqual(run.inputs, {});
  assert.equal(store._db.prepare("SELECT inputs FROM runs WHERE id = ?").get(run.id).inputs, "{}");
  const good = store.updateRun(run.id, { inputs: { q: "ok" } });
  assert.deepEqual(good.inputs, { q: "ok" });
  for (const bad of [[], null, "text", 7]) {
    const patched = store.updateRun(run.id, { inputs: bad });
    assert.deepEqual(patched.inputs, {});
    assert.equal(store._db.prepare("SELECT inputs FROM runs WHERE id = ?").get(run.id).inputs, "{}");
    assert.equal(patched.status, good.status);
  }
  // nested arrays/objects inside a valid record are preserved untouched
  const nested = { items: [1, 2], deep: { ok: true } };
  assert.deepEqual(store.updateRun(run.id, { inputs: nested }).inputs, nested);

  store.close();
  const again = open();
  assert.deepEqual(again.getEngine(engine.id).config, {});
  assert.deepEqual(again.getRun(run.id).inputs, nested);
});

test("artifacts: optional numeric metrics become null when non-numeric; bytes defaults to 0", (t) => {
  const { store, open } = tempStore(t);
  const base = { runId: "run_1", stepId: "s1", kind: "image", mime: "image/png", name: "a.png", path: "artifacts/a.png", sha256: "e".repeat(64) };

  // empty strings, junk text, NaN and Infinity never turn into 0, NaN or text
  const junk = store.addArtifact({ ...base, bytes: "", width: "", height: "tall", durationSec: "none" });
  assert.equal(junk.bytes, 0);
  assert.equal(junk.width, null);
  assert.equal(junk.height, null);
  assert.equal(junk.durationSec, null);
  const nonFinite = store.addArtifact({ ...base, bytes: "abc", width: NaN, height: Infinity, durationSec: NaN });
  assert.equal(nonFinite.bytes, 0);
  assert.equal(nonFinite.width, null);
  assert.equal(nonFinite.height, null);
  assert.equal(nonFinite.durationSec, null);
  const booleans = store.addArtifact({ ...base, bytes: true, width: true, height: false, durationSec: true });
  assert.equal(booleans.bytes, 0);
  assert.equal(booleans.width, null);
  assert.equal(booleans.height, null);
  assert.equal(booleans.durationSec, null);
  // the SQL columns are really NULL, not the strings "NaN"/"null"
  const raw = store._db.prepare("SELECT bytes, width, height, duration_sec FROM artifacts WHERE id = ?").get(nonFinite.id);
  assert.equal(raw.bytes, 0);
  assert.equal(raw.width, null);
  assert.equal(raw.height, null);
  assert.equal(raw.duration_sec, null);

  // zero and numeric strings are honoured (0 is a valid width/height/duration)
  const zeros = store.addArtifact({ ...base, bytes: 0, width: 0, height: 0, durationSec: 0 });
  assert.equal(zeros.bytes, 0);
  assert.equal(zeros.width, 0);
  assert.equal(zeros.height, 0);
  assert.equal(zeros.durationSec, 0);
  const numeric = store.addArtifact({ ...base, bytes: "4096", width: "1024", height: "768", durationSec: "1.25" });
  assert.equal(numeric.bytes, 4096);
  assert.equal(numeric.width, 1024);
  assert.equal(numeric.height, 768);
  assert.equal(numeric.durationSec, 1.25);
  const absent = store.addArtifact({ ...base });
  assert.equal(absent.bytes, 0);
  assert.equal(absent.width, null);
  assert.equal(absent.height, null);
  assert.equal(absent.durationSec, null);

  store.close();
  const again = open();
  assert.deepEqual(again.getArtifact(numeric.id), numeric);
  assert.deepEqual(again.getArtifact(nonFinite.id), nonFinite);
});

// ---------------------------------------------------------------------------
// strict input validation

test("engines: addEngine requires a non-empty string kind and writes nothing otherwise", (t) => {
  const { store } = tempStore(t);
  for (const bad of [undefined, null, "", "   ", 42, true, {}, ["demo"]]) {
    assert.throws(() => store.addEngine({ kind: bad, name: "Bad" }), TypeError, `kind ${JSON.stringify(bad)}`);
  }
  assert.throws(() => store.addEngine(), TypeError);
  assert.throws(() => store.addEngine(null), TypeError);
  assert.deepEqual(store.listEngines(), [], "rejected engines are never persisted");
  // valid kinds are stored verbatim and a missing name still falls back to the kind
  const ok = store.addEngine({ kind: "demo" });
  assert.equal(ok.kind, "demo");
  assert.equal(ok.name, "demo");
  assert.equal(store.listEngines().length, 1);
});

test("numeric metrics: whitespace strings and non-scalar values become null, never 0 or coerced numbers", (t) => {
  const { store, open } = tempStore(t);
  const base = { runId: "run_1", stepId: "s1", kind: "image", mime: "image/png", name: "a.png", path: "artifacts/a.png", sha256: "f".repeat(64) };
  const spaced = store.addArtifact({ ...base, bytes: "  ", width: "  ", height: "\t", durationSec: "\n" });
  assert.equal(spaced.bytes, 0);
  assert.equal(spaced.width, null);
  assert.equal(spaced.height, null);
  assert.equal(spaced.durationSec, null);
  const shaped = store.addArtifact({ ...base, bytes: [5], width: [1024], height: {}, durationSec: [] });
  assert.equal(shaped.bytes, 0);
  assert.equal(shaped.width, null);
  assert.equal(shaped.height, null);
  assert.equal(shaped.durationSec, null);
  const raw = store._db.prepare("SELECT bytes, width, height, duration_sec FROM artifacts WHERE id = ?").get(shaped.id);
  assert.deepEqual({ ...raw }, { bytes: 0, width: null, height: null, duration_sec: null });
  // padded numeric strings are parsed, and the parsed numbers survive a reopen
  const padded = store.addArtifact({ ...base, bytes: " 4096 ", width: " 1024 ", height: "768\n", durationSec: " 1.5 " });
  assert.equal(padded.bytes, 4096);
  assert.equal(padded.width, 1024);
  assert.equal(padded.height, 768);
  assert.equal(padded.durationSec, 1.5);
  store.close();
  const again = open();
  assert.deepEqual(again.getArtifact(padded.id), padded);
  assert.deepEqual(again.getArtifact(shaped.id), shaped);
});

test("runs: durationMs accepts numbers or numeric strings and maps empty, booleans and junk to null", (t) => {
  const { store } = tempStore(t);
  assert.equal(store.addRun({ pipelineId: "p", durationMs: "" }).durationMs, null);
  assert.equal(store.addRun({ pipelineId: "p", durationMs: "   " }).durationMs, null);
  assert.equal(store.addRun({ pipelineId: "p", durationMs: true }).durationMs, null);
  assert.equal(store.addRun({ pipelineId: "p", durationMs: "soon" }).durationMs, null);
  assert.equal(store.addRun({ pipelineId: "p", durationMs: [12] }).durationMs, null);
  const numeric = store.addRun({ pipelineId: "p", durationMs: " 250 " });
  assert.equal(numeric.durationMs, 250);
  assert.equal(store.addRun({ pipelineId: "p", durationMs: 0 }).durationMs, 0);

  // updates follow the same rule and never disturb the other fields
  const running = store.updateRun(numeric.id, { status: "running", startedAt: "2026-01-01T00:00:00.000Z", durationMs: "" });
  assert.equal(running.durationMs, null);
  assert.equal(running.status, "running");
  assert.equal(running.startedAt, "2026-01-01T00:00:00.000Z");
  assert.equal(store.updateRun(numeric.id, { durationMs: "   " }).durationMs, null);
  assert.equal(store.updateRun(numeric.id, { durationMs: false }).durationMs, null);
  assert.equal(store.updateRun(numeric.id, { durationMs: [9] }).durationMs, null);
  const str = store.updateRun(numeric.id, { durationMs: "750" });
  assert.equal(str.durationMs, 750);
  assert.equal(str.status, "running");
  assert.equal(store.updateRun(numeric.id, { durationMs: 0 }).durationMs, 0);
  assert.equal(store.updateRun(numeric.id, { durationMs: null }).durationMs, null);
  // a patch that omits durationMs keeps the stored value
  const kept = store.updateRun(numeric.id, { durationMs: 42 });
  assert.equal(store.updateRun(kept.id, { status: "succeeded" }).durationMs, 42);
});

test("runs: listRuns treats any non-null pipelineId as a filter, including the empty string", (t) => {
  const { store } = tempStore(t);
  const withA = store.addRun({ id: "run_a", pipelineId: "pip_a", createdAt: "2026-01-01T00:00:01.000Z" });
  const without = store.addRun({ id: "run_none", pipelineId: "", createdAt: "2026-01-01T00:00:02.000Z" });
  const bare = store.addRun({ id: "run_bare", createdAt: "2026-01-01T00:00:03.000Z" });
  assert.equal(without.pipelineId, "");
  assert.equal(bare.pipelineId, "");
  // omitted / null / undefined mean "no filter"
  assert.deepEqual(store.listRuns().map((r) => r.id), [bare.id, without.id, withA.id]);
  assert.deepEqual(store.listRuns({ pipelineId: null }).map((r) => r.id), [bare.id, without.id, withA.id]);
  assert.deepEqual(store.listRuns({ pipelineId: undefined }).map((r) => r.id), [bare.id, without.id, withA.id]);
  // "" selects the runs recorded without a pipeline instead of leaking every run
  assert.deepEqual(store.listRuns({ pipelineId: "" }).map((r) => r.id), [bare.id, without.id]);
  assert.deepEqual(store.listRuns({ pipelineId: "", limit: 1 }).map((r) => r.id), [bare.id]);
  assert.deepEqual(store.listRuns({ pipelineId: "pip_a" }).map((r) => r.id), [withA.id]);
});

test("pipelines: seedIfEmpty keeps its transaction closed on both the skip path and a failed seed", (t) => {
  const { store } = tempStore(t);
  assert.equal(store.seedIfEmpty([{ name: "Only", steps: [] }]), 1);
  const id = store.listPipelines()[0].id;
  // non-empty table: returns 0 immediately, even for non-iterable starters
  assert.equal(store.seedIfEmpty(null), 0);
  assert.equal(store.seedIfEmpty([{ name: "Second", steps: [] }]), 0);
  assert.deepEqual(store.listPipelines().map((p) => p.id), [id]);
  // the skip path committed cleanly, so later writes still work
  assert.equal(store.updatePipeline(id, { description: "still writable" }).description, "still writable");

  // empty table: bad starters throw and roll back, leaving the connection usable
  const empty = createStore();
  try {
    assert.throws(() => empty.seedIfEmpty(null), TypeError);
    assert.equal(empty.seedIfEmpty([{ name: "After failure", steps: [] }]), 1);
    assert.deepEqual(empty.listPipelines().map((p) => p.name), ["After failure"]);
  } finally {
    empty.close();
  }
});

test("multi-connection: live handles see each other's writes and only one handle seeds starters", (t) => {
  const { store: first, open } = tempStore(t);
  const second = open();
  const starters = [
    { name: "Starter A", description: "a", inputs: [{ key: "q", label: "Q", type: "text" }], steps: [{ id: "out", type: "output", value: "{{inputs.q}}" }] },
    { name: "Starter B", description: "b", inputs: [], steps: [] },
  ];
  assert.equal(first.seedIfEmpty(starters), 2);
  // the second live handle waits on the immediate transaction, then sees the table as non-empty
  assert.equal(second.seedIfEmpty(starters), 0);
  assert.deepEqual(second.listPipelines().map((p) => p.name), ["Starter A", "Starter B"]);
  assert.equal(second.listPipelines().length, 2);

  const pipeline = second.listPipelines()[0];
  const run = second.addRun({ pipelineId: pipeline.id, pipelineName: pipeline.name, inputs: { q: "from second" } });
  // a write on one handle is immediately readable on the other (same WAL database)
  assert.deepEqual(first.getRun(run.id), run);
  const done = first.updateRun(run.id, { status: "succeeded", output: { kind: "text", text: "ok" } });
  assert.equal(second.getRun(run.id).status, "succeeded");
  assert.deepEqual(second.getRun(run.id).output, done.output);
  second.setSetting("shared", "yes");
  assert.equal(first.getSetting("shared"), "yes");
  const engine = first.addEngine({ kind: "demo", name: "Shared" });
  assert.deepEqual(second.getEngine(engine.id), engine);
});

// ---------------------------------------------------------------------------
// atomic read-modify-write updates

const CHILD_LOCK_HOLDER = `"use strict";
const fs = require("node:fs");
const { createStore } = require(STORE_MODULE);
const [mode, dbPath, rowId, marker, holdMs, stamp] = process.argv.slice(2);
const store = createStore({ dbPath });
const db = store._db;
db.exec("BEGIN IMMEDIATE");
fs.writeFileSync(marker, "locked");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(holdMs));
if (mode === "run") {
  db.prepare("UPDATE runs SET output = ?, ended_at = ? WHERE id = ?").run(JSON.stringify({ kind: "text", text: "from the other process" }), stamp, rowId);
} else if (mode === "addPipeline") {
  db.prepare("INSERT INTO pipelines (id, name, description, builtin, inputs, steps, created_at, updated_at) VALUES (?, 'From child', '', 1, '[]', '[]', ?, ?)").run(rowId, stamp, stamp);
} else if (mode === "addRun") {
  db.prepare("INSERT INTO runs (id, pipeline_id, pipeline_name, status, inputs, steps, created_at) VALUES (?, 'pip_child', 'Child run', 'queued', '{}', '[]', ?)").run(rowId, stamp);
} else if (mode === "addArtifact") {
  db.prepare("INSERT INTO artifacts (id, run_id, step_id, kind, mime, name, path, bytes, sha256, created_at) VALUES (?, 'run_shared', 's', 'text', 'text/plain', 'child.txt', '/tmp/child.txt', 1, 'h', ?)").run(rowId, stamp);
} else {
  db.prepare("UPDATE pipelines SET description = ?, updated_at = ? WHERE id = ?").run("written by the other process", stamp, rowId);
}
db.exec("COMMIT");
store.close();
`;

function startLockHolder(t, dir, dbPath, { mode, rowId, stamp, holdMs = 400 }) {
  const { spawn } = require("node:child_process");
  const script = path.join(dir, "lock-holder.js");
  const source = CHILD_LOCK_HOLDER.replace("STORE_MODULE", JSON.stringify(path.join(__dirname, "..", "src", "store.js")));
  fs.writeFileSync(script, source);
  const marker = path.join(dir, "locked-" + mode + "-" + Date.now() + "-" + Math.random().toString(16).slice(2));
  const child = spawn(process.execPath, [script, mode, dbPath, rowId, marker, String(holdMs), stamp], { stdio: "ignore" });
  t.after(() => {
    try {
      child.kill();
    } catch {
      // already exited
    }
  });
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(marker)) {
    if (Date.now() > deadline) throw new Error("lock holder did not start in time");
    sleepSync(10);
  }
  return child;
}

test("updates: a patch that cannot be serialized rolls back cleanly and leaves no open transaction", (t) => {
  const { store, open } = tempStore(t);
  const other = open();
  const engine = store.addEngine({ kind: "demo", name: "Eng", config: { a: 1 } });
  const pipeline = store.addPipeline({ name: "Pipe", description: "before", steps: [{ id: "out", type: "output" }] });
  const run = store.addRun({ pipelineId: pipeline.id, pipelineName: "Pipe", status: "queued", inputs: { q: "hi" } });
  const cyclic = {};
  cyclic.self = cyclic;

  assert.throws(() => store.updateEngine(engine.id, { name: "Changed", config: cyclic }), TypeError);
  assert.throws(() => store.updatePipeline(pipeline.id, { name: "Changed", steps: [cyclic] }), TypeError);
  assert.throws(() => store.updateRun(run.id, { status: "succeeded", output: cyclic }), TypeError);
  assert.equal(store._db.isTransaction, false, "failed updates must not leave a transaction open");
  assert.deepEqual(store.getEngine(engine.id), engine);
  assert.deepEqual(store.getPipeline(pipeline.id), pipeline);
  assert.deepEqual(store.getRun(run.id), run);

  // the write lock was released: another connection can write at once, and the same handle still works
  other.updateRun(run.id, { status: "running" });
  assert.equal(store.updateRun(run.id, { durationMs: 12 }).status, "running");
  assert.deepEqual(store.updateEngine(engine.id, { name: "After" }).config, { a: 1 });
  assert.equal(store.updatePipeline(pipeline.id, { name: "After" }).description, "before");
  assert.equal(store._db.isTransaction, false);

  // missing rows: still null, never a transaction left behind
  assert.equal(store.updateEngine("eng_missing", { config: cyclic }), null);
  assert.equal(store.updatePipeline("pip_missing", { steps: [cyclic] }), null);
  assert.equal(store.updateRun("run_missing", { output: cyclic }), null);
  assert.equal(store._db.isTransaction, false);
});

test("multi-process: updateRun and updatePipeline wait for a writer lock and merge onto its committed rows", (t) => {
  const { store, dir, dbPath } = tempStore(t);
  const pipeline = store.addPipeline({ name: "Pipe", description: "before", steps: [{ id: "out", type: "output" }] });
  const run = store.addRun({ pipelineId: pipeline.id, pipelineName: "Pipe", status: "queued", inputs: { q: "hi" } });

  // Another process holds the write lock, sets runs.output + ended_at, and commits after ~400 ms.
  const lock = startLockHolder(t, dir, dbPath, { mode: "run", rowId: run.id, stamp: "2026-01-01T00:00:05.000Z" });
  // This call blocks on BEGIN IMMEDIATE until the other process commits, then reads the fresh row.
  const merged = store.updateRun(run.id, { status: "succeeded" });
  assert.equal(merged.status, "succeeded", "own field applied");
  assert.deepEqual(merged.output, { kind: "text", text: "from the other process" }, "other process output preserved");
  assert.equal(merged.endedAt, "2026-01-01T00:00:05.000Z", "other process endedAt preserved");
  assert.deepEqual(merged.inputs, { q: "hi" });

  // Same for pipelines: the other process's description survives and updatedAt is advanced past its stamp.
  const stamp = "2099-01-01T00:00:00.000Z";
  startLockHolder(t, dir, dbPath, { mode: "pipeline", rowId: pipeline.id, stamp });
  const updated = store.updatePipeline(pipeline.id, { name: "Renamed" });
  assert.equal(updated.name, "Renamed");
  assert.equal(updated.description, "written by the other process");
  assert.equal(updated.updatedAt, "2099-01-01T00:00:00.001Z", "updatedAt moves strictly past the newest stamp in the table");
  assert.deepEqual(updated.steps, [{ id: "out", type: "output" }]);
});

test("multi-process: addPipeline, addRun and addArtifact stamp strictly after rows another process commits first", (t) => {
  const { store, dir, dbPath } = tempStore(t);
  const future = new Date(Date.now() + 60_000).toISOString();

  // Pipelines (builtin rows tie-break by rowid ASC, so only a strictly newer stamp keeps the
  // later add first): the other process holds the write lock and commits a far-future stamp.
  const childPipe = "pip_child_" + Date.now();
  startLockHolder(t, dir, dbPath, { mode: "addPipeline", rowId: childPipe, stamp: "2099-01-01T00:00:00.000Z" });
  const parentPipe = store.addPipeline({ name: "Parent", builtin: true });
  assert.equal(parentPipe.updatedAt, "2099-01-01T00:00:00.001Z", "stamped after the row that committed while we waited");
  let pipes = store.listPipelines();
  assert.equal(pipes[0].id, parentPipe.id, "the later add lists first");
  assert.equal(pipes[1].id, childPipe);
  assert.equal(store.getPipeline(childPipe).name, "From child");

  // Runs: the other process commits a plausible future stamp; the later add must land after it.
  const childRun = "run_child_" + Date.now();
  startLockHolder(t, dir, dbPath, { mode: "addRun", rowId: childRun, stamp: future });
  const parentRun = store.addRun({ pipelineId: "pip_parent", pipelineName: "Parent", status: "queued" });
  assert.equal(parentRun.createdAt, new Date(Date.parse(future) + 1).toISOString());
  let runs = store.listRuns({ limit: 1 });
  assert.equal(runs[0].id, parentRun.id, "listRuns newest-first puts the later add first");
  assert.equal(store.getRun(childRun).status, "queued");

  // Artifacts: the other process commits a future stamp; the later add sorts after it (oldest first).
  const childArt = "art_child_" + Date.now();
  startLockHolder(t, dir, dbPath, { mode: "addArtifact", rowId: childArt, stamp: future });
  const parentArt = store.addArtifact({ runId: "run_shared", stepId: "s", kind: "text", mime: "text/plain", name: "parent.txt", path: "/tmp/parent.txt", bytes: 1, sha256: "h" });
  assert.equal(parentArt.createdAt, new Date(Date.parse(future) + 1).toISOString());
  const arts = store.listArtifactsByRun("run_shared");
  assert.deepEqual(arts.map((a) => a.id), [childArt, parentArt.id], "listArtifactsByRun oldest-first keeps the later add last");
  assert.equal(store._db.isTransaction, false);
});

// ---------------------------------------------------------------------------
// timestamp columns

test("timestamps: run and artifact timestamps are always stored as text, with empty values as null", (t) => {
  const { store } = tempStore(t);

  // Explicit ISO strings are kept verbatim.
  const run = store.addRun({
    pipelineId: "p",
    status: "queued",
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:01.000Z",
    endedAt: "2026-01-01T00:00:02.000Z",
  });
  assert.equal(run.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(run.startedAt, "2026-01-01T00:00:01.000Z");
  assert.equal(run.endedAt, "2026-01-01T00:00:02.000Z");

  // Absent, null and empty optional timestamps are null; numeric values are coerced to text
  // instead of being bound as SQLite INTEGERs inside TEXT columns.
  const bare = store.addRun({ pipelineId: "p", status: "queued", startedAt: null, endedAt: "" });
  assert.equal(bare.startedAt, null);
  assert.equal(bare.endedAt, null);
  const numeric = store.addRun({ pipelineId: "p", status: "queued", createdAt: 1767225600000, startedAt: 42, endedAt: 0 });
  assert.equal(numeric.createdAt, "1767225600000");
  assert.equal(numeric.startedAt, "42");
  assert.equal(numeric.endedAt, "0", "0 is a value, not a missing timestamp");
  assert.equal(typeof numeric.startedAt, "string");
  assert.equal(typeof numeric.endedAt, "string");
  const rawRun = store._db.prepare("SELECT typeof(created_at) AS c, typeof(started_at) AS s, typeof(ended_at) AS e FROM runs WHERE id = ?").get(numeric.id);
  assert.deepEqual({ c: rawRun.c, s: rawRun.s, e: rawRun.e }, { c: "text", s: "text", e: "text" });

  // Updates follow the same rules: empty clears to null, numbers become text, omitted fields stay.
  const updated = store.updateRun(run.id, { startedAt: 99, endedAt: "" });
  assert.equal(updated.startedAt, "99");
  assert.equal(updated.endedAt, null);
  assert.equal(updated.createdAt, "2026-01-01T00:00:00.000Z");
  const cleared = store.updateRun(run.id, { startedAt: null, endedAt: "2026-01-01T00:00:03.000Z" });
  assert.equal(cleared.startedAt, null);
  assert.equal(cleared.endedAt, "2026-01-01T00:00:03.000Z");
  const kept = store.updateRun(run.id, { status: "done" });
  assert.equal(kept.endedAt, "2026-01-01T00:00:03.000Z");
  const rawUpdated = store._db.prepare("SELECT typeof(started_at) AS s, typeof(ended_at) AS e FROM runs WHERE id = ?").get(run.id);
  assert.deepEqual({ s: rawUpdated.s, e: rawUpdated.e }, { s: "null", e: "text" });

  // Artifacts: explicit createdAt kept, numeric createdAt coerced to text, absent defaults to an ISO stamp.
  const art = store.addArtifact({ runId: run.id, stepId: "s", kind: "image", mime: "image/png", name: "a.png", path: "/tmp/a.png", bytes: 3, sha256: "abc", createdAt: 12345 });
  assert.equal(art.createdAt, "12345");
  assert.equal(typeof art.createdAt, "string");
  const auto = store.addArtifact({ runId: run.id, stepId: "s", kind: "image", mime: "image/png", name: "b.png", path: "/tmp/b.png", bytes: 3, sha256: "abc" });
  assertIso(auto.createdAt);
  const rawArt = store._db.prepare("SELECT typeof(created_at) AS c FROM artifacts WHERE id = ?").get(art.id);
  assert.equal(rawArt.c, "text");
});

test("updates: a joined caller-managed transaction commits or rolls back as a whole", (t) => {
  const { store } = tempStore(t);
  const engine = store.addEngine({ kind: "ollama", name: "Local" });

  // When a transaction is already open on the handle, updates join it instead of starting a nested one.
  store._db.exec("BEGIN IMMEDIATE");
  const inside = store.updateEngine(engine.id, { name: "Renamed in txn" });
  assert.equal(inside.name, "Renamed in txn");
  store._db.exec("ROLLBACK");
  assert.equal(store.getEngine(engine.id).name, "Local", "a rolled-back caller transaction also reverts the joined update");
  assert.equal(store._db.isTransaction, false);

  store._db.exec("BEGIN IMMEDIATE");
  store.updateEngine(engine.id, { name: "Committed with txn" });
  store._db.exec("COMMIT");
  assert.equal(store.getEngine(engine.id).name, "Committed with txn");
  // The handle is usable for ordinary write transactions again afterwards.
  assert.equal(store.updateEngine(engine.id, { name: "After" }).name, "After");
  assert.equal(store._db.isTransaction, false);
});

test("pipelines: seedIfEmpty joins a caller-managed transaction and never nests one", (t) => {
  const { store } = tempStore(t);
  const starters = [
    { name: "First starter", inputs: [{ id: "q", type: "text" }], steps: [{ id: "s1", type: "output" }] },
    { name: "Second starter", steps: [] },
  ];

  // Inside a caller transaction the seed joins it: a rollback leaves the table empty...
  store._db.exec("BEGIN IMMEDIATE");
  assert.equal(store.seedIfEmpty(starters), 2);
  assert.equal(store._db.isTransaction, true);
  assert.deepEqual(store.listPipelines().map((p) => p.name), ["First starter", "Second starter"]);
  store._db.exec("ROLLBACK");
  assert.deepEqual(store.listPipelines(), []);
  assert.equal(store._db.isTransaction, false);

  // ...and because the rollback emptied the table, the next seed still populates it.
  store._db.exec("BEGIN IMMEDIATE");
  assert.equal(store.seedIfEmpty(starters), 2);
  store._db.exec("COMMIT");
  assert.equal(store._db.isTransaction, false);
  const seeded = store.listPipelines();
  assert.deepEqual(seeded.map((p) => p.name), ["First starter", "Second starter"]);
  assert.ok(seeded.every((p) => p.builtin === true));
  assert.deepEqual(seeded[0].inputs, [{ id: "q", type: "text" }]);
  assert.deepEqual(seeded[0].steps, [{ id: "s1", type: "output" }]);

  // Inside a transaction on a non-empty table it reports 0 and adds nothing.
  store._db.exec("BEGIN IMMEDIATE");
  assert.equal(store.seedIfEmpty([{ name: "Late starter", steps: [] }]), 0);
  store._db.exec("COMMIT");
  assert.deepEqual(store.listPipelines().map((p) => p.id), seeded.map((p) => p.id));

  // A bad starter inside a caller transaction throws without closing the caller's transaction.
  store._db.exec("BEGIN IMMEDIATE");
  assert.throws(() => store.updatePipeline(seeded[0].id, { steps: [{ id: "x", value: 1n }] }), TypeError);
  assert.equal(store._db.isTransaction, true);
  store._db.exec("ROLLBACK");
  assert.deepEqual(store.getPipeline(seeded[0].id).steps, [{ id: "s1", type: "output" }]);
  assert.equal(store._db.isTransaction, false);
});

test("ordering: adds advance past the newest stamp so same-millisecond writes stay newest-first", (t) => {
  const { store } = tempStore(t);

  // An update that lands just before a new pipeline must not leave the older row above the new one.
  const a = store.addPipeline({ name: "A", builtin: false });
  store.addPipeline({ name: "B", builtin: false });
  const touched = store.updatePipeline(a.id, { name: "A2" });
  const c = store.addPipeline({ name: "C", builtin: false });
  assert.ok(Date.parse(c.updatedAt) > Date.parse(touched.updatedAt), "a new pipeline is stamped after the latest update");
  assert.deepEqual(
    store.listPipelines().filter((p) => !p.builtin).map((p) => p.name),
    ["C", "A2", "B"]
  );

  // Runs created back-to-back carry strictly increasing createdAt and list newest first.
  const runs = [];
  for (let i = 0; i < 40; i++) runs.push(store.addRun({ pipelineId: "p", status: "queued", inputs: { i } }));
  for (let i = 1; i < runs.length; i++) assert.ok(Date.parse(runs[i].createdAt) > Date.parse(runs[i - 1].createdAt), "run stamps strictly increase");
  assert.deepEqual(store.listRuns({ limit: 100 }).map((r) => r.id), runs.map((r) => r.id).reverse());

  // Artifacts of one run keep insertion order with strictly increasing createdAt.
  const arts = [];
  for (let i = 0; i < 40; i++) {
    arts.push(store.addArtifact({ runId: runs[0].id, stepId: "s", kind: "file", mime: "text/plain", name: `f${i}.txt`, path: `/tmp/f${i}.txt`, bytes: 1, sha256: "x" }));
  }
  for (let i = 1; i < arts.length; i++) assert.ok(Date.parse(arts[i].createdAt) > Date.parse(arts[i - 1].createdAt), "artifact stamps strictly increase");
  assert.deepEqual(store.listArtifactsByRun(runs[0].id).map((x) => x.id), arts.map((x) => x.id));
});

// ---------------------------------------------------------------------------
// lifecycle (closed state, close(), reopen(), _db)

test("lifecycle: close() is idempotent, every method throws ERR_INVALID_STATE once closed, reopen() restores the same object in place", (t) => {
  const { store, open } = tempStore(t, { nested: true });
  const engine = store.addEngine({ kind: "ollama", name: "Local", url: "http://127.0.0.1:11434", config: { defaultModel: "llama3" } });
  const pipeline = store.addPipeline({ name: "P", inputs: [{ key: "q", label: "Q", type: "text", required: true }], steps: [{ id: "s1", type: "output" }] });
  const run = store.addRun({ pipelineId: pipeline.id, pipelineName: "P", status: "succeeded", inputs: { q: "hi" }, output: { kind: "text", text: "hi" } });
  const art = store.addArtifact({ runId: run.id, stepId: "s1", kind: "file", mime: "text/plain", name: "a.txt", path: "a.txt", bytes: 2, sha256: "ab" });
  store.setSetting("theme", "light");

  const firstHandle = store._db;
  assert.equal(typeof firstHandle.prepare, "function", "_db exposes the live synchronous handle");

  assert.equal(store.close(), undefined);
  assert.equal(store.close(), undefined, "a second close() is a silent no-op");

  // Every method that touches SQLite surfaces the driver's ERR_INVALID_STATE; none return stale data.
  const afterClose = {
    listEngines: () => store.listEngines(),
    getEngine: () => store.getEngine(engine.id),
    addEngine: () => store.addEngine({ kind: "demo", name: "D" }),
    updateEngine: () => store.updateEngine(engine.id, { name: "x" }),
    deleteEngine: () => store.deleteEngine(engine.id),
    listPipelines: () => store.listPipelines(),
    getPipeline: () => store.getPipeline(pipeline.id),
    addPipeline: () => store.addPipeline({ name: "Q" }),
    updatePipeline: () => store.updatePipeline(pipeline.id, { name: "x" }),
    deletePipeline: () => store.deletePipeline(pipeline.id),
    seedIfEmpty: () => store.seedIfEmpty([]),
    listRuns: () => store.listRuns(),
    getRun: () => store.getRun(run.id),
    addRun: () => store.addRun({ pipelineId: pipeline.id }),
    updateRun: () => store.updateRun(run.id, { status: "failed" }),
    deleteRun: () => store.deleteRun(run.id),
    listArtifactsByRun: () => store.listArtifactsByRun(run.id),
    getArtifact: () => store.getArtifact(art.id),
    addArtifact: () => store.addArtifact({ runId: run.id, kind: "file", mime: "text/plain", path: "b.txt" }),
    deleteArtifact: () => store.deleteArtifact(art.id),
    getSetting: () => store.getSetting("theme"),
    setSetting: () => store.setSetting("theme", "dark"),
  };
  for (const [name, call] of Object.entries(afterClose)) {
    assert.throws(call, (err) => err.code === "ERR_INVALID_STATE" && /not open/i.test(err.message), name + " throws after close()");
  }

  // reopen() reuses the same store object, re-applies the pragmas and keeps every row.
  assert.equal(store.reopen(), true);
  assert.notEqual(store._db, firstHandle, "reopen() swaps in a fresh driver handle");
  assert.equal(store.reopen(), false, "reopen() on an already open store is a no-op");
  assert.equal(store._db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  assert.equal(store._db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  assert.equal(store._db.prepare("PRAGMA busy_timeout").get().timeout, 5000);
  assert.equal(store._db.isTransaction, false);
  assert.deepEqual(store.getEngine(engine.id), engine);
  assert.deepEqual(store.getPipeline(pipeline.id), pipeline);
  assert.deepEqual(store.getRun(run.id), run);
  assert.deepEqual(store.getArtifact(art.id), art);
  assert.equal(store.getSetting("theme"), "light");

  // The reopened handle is fully writable, and another handle on the same file sees those writes.
  const second = store.addEngine({ kind: "stt", name: "Whisper" });
  assert.equal(store.setSetting("theme", "dark"), true);
  const updated = store.updateRun(run.id, { status: "failed", error: "cancelled by user" });
  assert.equal(updated.status, "failed");
  assert.deepEqual(store.listEngines().map((e) => e.id), [engine.id, second.id]);

  const other = open();
  assert.equal(other.reopen(), false, "a separate handle is unaffected by the first store's close()");
  assert.deepEqual(other.getEngine(second.id), second);
  assert.equal(other.getSetting("theme"), "dark");
  assert.deepEqual(other.getRun(run.id), updated);
  assert.deepEqual(other.listArtifactsByRun(run.id).map((a) => a.id), [art.id]);
  assert.deepEqual(store.listArtifactsByRun("run_missing"), []);
  assert.deepEqual(store.listRuns({ pipelineId: "pip_missing" }), []);

  // Closing one handle never disturbs another open handle.
  other.close();
  assert.equal(store.reopen(), false);
  assert.deepEqual(store.getEngine(second.id), second);
  assert.equal(store.getSetting("theme"), "dark");
});

