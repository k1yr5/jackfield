"use strict";

// Unit tests for src/runner.js (docs/SPEC.md §7.2) using in-memory fakes for the store,
// artifact storage and engine adapters.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createRunner } = require("../src/runner.js");
const { createDemo } = require("../src/demo.js");

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// ---------- fakes ----------

function createFakeStore({ engines = [], pipelines = [] } = {}) {
  const engineRows = clone(engines);
  const pipelineRows = new Map(pipelines.map((p) => [p.id, clone(p)]));
  const runRows = new Map();
  const updates = [];
  return {
    updates,
    listEngines() {
      return clone(engineRows);
    },
    getPipeline(id) {
      const p = pipelineRows.get(id);
      return p ? clone(p) : null;
    },
    addRun(run) {
      const stored = clone(run);
      runRows.set(stored.id, stored);
      return clone(stored);
    },
    updateRun(id, patch) {
      const current = runRows.get(id);
      if (!current) return null;
      const next = { ...current, ...clone(patch) };
      runRows.set(id, next);
      updates.push({ id, patch: clone(patch) });
      return clone(next);
    },
    getRun(id) {
      const r = runRows.get(id);
      return r ? clone(r) : null;
    },
  };
}

function createFakeArtifacts(initial = {}) {
  const files = new Map(Object.entries(initial));
  const saves = [];
  const removals = [];
  let seq = 0;
  return {
    files,
    saves,
    removals,
    read(id) {
      const found = files.get(id);
      if (!found) return null;
      return { id, buffer: found.buffer, mime: found.mime, name: found.name };
    },
    remove(id) {
      if (!files.has(id)) return false;
      removals.push(id);
      files.delete(id);
      return true;
    },
    saveBuffer(input) {
      seq += 1;
      const id = "art_" + String(seq).padStart(10, "0");
      const name = input.name || "artifact.bin";
      saves.push({ ...input, id });
      files.set(id, { buffer: input.buffer, mime: input.mime, name });
      return {
        id,
        name,
        mime: input.mime,
        kind: input.kind,
        bytes: input.buffer ? input.buffer.length : 0,
        width: input.width ?? null,
        height: input.height ?? null,
        runId: input.runId,
        stepId: input.stepId,
      };
    },
  };
}

const KIND_CAPABILITIES = {
  ollama: ["llm"],
  openai: ["llm"],
  stt: ["stt"],
  tts: ["tts"],
  comfyui: ["image"],
  a1111: ["image"],
  demo: ["llm", "stt", "tts", "image"],
};

const DEMO_DEFAULT_MODELS = { llm: "demo-text-1", stt: "demo-whisper-1", tts: "demo-speech-1", image: "demo-canvas-1" };

function createFakeRegistry({ adapters = {}, models = {} } = {}) {
  const refreshCalls = [];
  return {
    refreshCalls,
    capabilitiesOf(kind) {
      return KIND_CAPABILITIES[kind] || [];
    },
    capabilityOfKind(kind) {
      return (KIND_CAPABILITIES[kind] || [])[0] || null;
    },
    adapterFor(kind) {
      return adapters[kind] || null;
    },
    demoModels(capability) {
      if (capability && DEMO_DEFAULT_MODELS[capability]) return [{ id: DEMO_DEFAULT_MODELS[capability] }];
      return Object.values(DEMO_DEFAULT_MODELS).map((id) => ({ id }));
    },
    demoDefaultModel(capability) {
      return DEMO_DEFAULT_MODELS[capability] || DEMO_DEFAULT_MODELS.llm;
    },
    async refreshEngine(engine) {
      refreshCalls.push(clone(engine));
      const list = models[engine.kind] || models[engine.id] || [];
      return { online: list.length > 0, models: list.map((id) => ({ id })), error: list.length ? null : "offline" };
    },
  };
}

function makeAdapter(methods) {
  const calls = [];
  const adapter = { calls, listModels: async () => ({ models: [] }) };
  for (const [name, impl] of Object.entries(methods)) {
    adapter[name] = async (args) => {
      calls.push(args);
      return impl(args, calls.length);
    };
  }
  return adapter;
}

function makeDemoAdapter(overrides = {}) {
  return {
    calls: { chat: [], transcribe: [], speak: [], generate: [] },
    listModels(capability) {
      const id = DEMO_DEFAULT_MODELS[capability] || DEMO_DEFAULT_MODELS.llm;
      return [{ id, name: "Demo" }];
    },
    async chat(args) {
      this.calls.chat.push(args);
      return { text: "demo reply", model: args.model };
    },
    async transcribe(args) {
      this.calls.transcribe.push(args);
      return { text: "demo transcript", model: args.model };
    },
    async speak(args) {
      this.calls.speak.push(args);
      return { audio: Buffer.from("RIFF-demo-audio"), mime: "audio/wav", model: args.model };
    },
    async generate(args) {
      this.calls.generate.push(args);
      return { image: Buffer.from("<svg></svg>", "utf8"), mime: "image/svg+xml", width: args.width, height: args.height, seed: args.seed };
    },
    ...overrides,
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(store, runId, predicate = (r) => ["succeeded", "failed", "cancelled"].includes(r.status), timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = store.getRun(runId);
    if (run && predicate(run)) return run;
    if (Date.now() > deadline) throw new Error(`timed out waiting for run ${runId}; last status ${run && run.status}${run && run.error ? " (" + run.error + ")" : ""}`);
    await sleep(2);
  }
}

function pipeline(id, steps) {
  return { id, name: "Test pipeline", inputs: [], steps };
}

function engine(id, kind, extra = {}) {
  return { id, kind, name: kind + " engine", url: "http://127.0.0.1:1", enabled: true, config: {}, ...extra };
}

// ---------- tests ----------

test("startRun returns a queued run with pending step records and emits queued", () => {
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "llama3" } })],
    pipelines: [pipeline("pip_1", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }])],
  });
  const emitted = [];
  const adapter = makeAdapter({ chat: () => ({ text: "ok", model: "llama3" }) });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: (run) => emitted.push(run),
  });
  const run = runner.startRun({ pipelineId: "pip_1", inputs: { n: 5, b: true, s: "text", z: null } });
  assert.match(run.id, /^run_[0-9a-f]{10}$/);
  assert.equal(run.pipelineId, "pip_1");
  assert.equal(run.pipelineName, "Test pipeline");
  assert.equal(run.status, "queued");
  assert.deepEqual(run.inputs, { n: "5", b: "true", s: "text", z: "" });
  assert.equal(run.output, null);
  assert.equal(run.error, null);
  assert.equal(run.startedAt, null);
  assert.equal(run.endedAt, null);
  assert.equal(run.durationMs, null);
  assert.equal(typeof run.createdAt, "string");
  assert.deepEqual(run.steps, [
    {
      id: "ask",
      type: "llm",
      title: "Ask",
      status: "pending",
      engine: null,
      model: null,
      startedAt: null,
      endedAt: null,
      durationMs: null,
      error: null,
      output: null,
    },
  ]);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].status, "queued");
  assert.deepEqual(store.getRun(run.id), store.addRun ? store.getRun(run.id) : run);
});

test("llm → output succeeds: emit order, adapter arguments, step records and output", async () => {
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "llama3" } })],
    pipelines: [
      pipeline("pip_1", [
        { id: "ask", type: "llm", title: "Ask", system: "Be brief", prompt: "Question: {{inputs.q}}", temperature: 0.2, maxTokens: 64 },
        { id: "out", type: "output", title: "Answer", value: "A: {{prev}}" },
      ]),
    ],
  });
  const emitted = [];
  const adapter = makeAdapter({ chat: () => ({ text: "42", model: "llama3" }) });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: (run) => emitted.push(run),
  });
  const started = runner.startRun({ pipelineId: "pip_1", inputs: { q: "why?" } });
  const run = await waitFor(store, started.id);

  assert.equal(run.status, "succeeded");
  assert.equal(run.error, null);
  assert.deepEqual(run.output, { kind: "text", text: "A: 42" });
  assert.deepEqual(run.steps.map((s) => s.status), ["done", "done"]);
  assert.equal(run.steps[0].engine, "ollama");
  assert.equal(run.steps[0].model, "llama3");
  assert.deepEqual(run.steps[0].output, { text: "42", model: "llama3" });
  assert.equal(run.steps[0].error, null);
  assert.equal(run.steps[1].engine, null);
  assert.equal(run.steps[1].model, null);
  assert.deepEqual(run.steps[1].output, { kind: "text", text: "A: 42" });

  assert.equal(adapter.calls.length, 1);
  assert.equal(adapter.calls[0].model, "llama3");
  assert.equal(adapter.calls[0].prompt, "Question: why?");
  assert.equal(adapter.calls[0].system, "Be brief");
  assert.equal(adapter.calls[0].temperature, 0.2);
  assert.equal(adapter.calls[0].maxTokens, 64);
  assert.equal(adapter.calls[0].engine.id, "eng_llm");

  // Emit order: queued, run running, step running, step done, step running, step done, succeeded.
  assert.deepEqual(
    emitted.map((e) => `${e.status}:${e.steps.map((s) => s.status).join(",")}`),
    [
      "queued:pending,pending",
      "running:pending,pending",
      "running:running,pending",
      "running:done,pending",
      "running:done,running",
      "running:done,done",
      "succeeded:done,done",
    ]
  );
  for (const e of emitted) assert.equal(e.id, started.id);
  assert.equal(emitted[emitted.length - 1].output.text, "A: 42");

  // Duration fields are numbers and timestamps are ISO strings.
  assert.equal(typeof run.durationMs, "number");
  assert.equal(typeof run.steps[0].durationMs, "number");
  assert.equal(typeof run.steps[1].durationMs, "number");
  assert.ok(run.durationMs >= 0 && Number.isFinite(run.durationMs));
  assert.ok(run.steps[0].durationMs >= 0 && Number.isFinite(run.steps[0].durationMs));
  assert.equal(new Date(run.startedAt).toISOString(), run.startedAt);
  assert.equal(new Date(run.endedAt).toISOString(), run.endedAt);
  assert.equal(new Date(run.steps[0].startedAt).toISOString(), run.steps[0].startedAt);
  assert.equal(new Date(run.steps[0].endedAt).toISOString(), run.steps[0].endedAt);
  assert.equal(new Date(run.createdAt).toISOString(), run.createdAt);
});

test("step failure marks remaining steps skipped, trims error to 400 chars without stack", async () => {
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [
      pipeline("pip_1", [
        { id: "ask", type: "llm", title: "Ask", prompt: "hi" },
        { id: "note", type: "template", title: "Note", template: "never" },
        { id: "again", type: "llm", title: "Again", prompt: "{{prev}}" },
      ]),
    ],
  });
  const emitted = [];
  const adapter = makeAdapter({
    chat: () => {
      const err = new Error("engine exploded\n    at secret (/home/me/adapter.js:10:3)\n    at more (/x.js:1:1) " + "x".repeat(600));
      throw err;
    },
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: (run) => emitted.push(run),
  });
  const started = runner.startRun({ pipelineId: "pip_1", inputs: {} });
  const run = await waitFor(store, started.id);

  assert.equal(run.status, "failed");
  assert.equal(typeof run.error, "string");
  assert.ok(run.error.length <= 400, `error length ${run.error.length}`);
  assert.ok(run.error.startsWith("engine exploded"), run.error);
  assert.ok(!run.error.includes("at secret"), "stack frame must be stripped");
  assert.ok(!run.error.includes("\n"), "error is a single line");
  assert.equal(run.output, null);
  assert.deepEqual(run.steps.map((s) => s.status), ["failed", "skipped", "skipped"]);
  assert.equal(run.steps[0].error, run.error);
  assert.equal(run.steps[1].error, null);
  assert.equal(run.steps[1].output, null);
  assert.equal(run.steps[2].status, "skipped");
  assert.equal(adapter.calls.length, 1, "later steps must not run");
  assert.equal(typeof run.steps[0].durationMs, "number");
  assert.equal(run.steps[0].endedAt !== null, true);
  assert.equal(store.getRun(started.id).status, "failed");
  const last = emitted[emitted.length - 1];
  assert.equal(last.status, "failed");
  assert.deepEqual(last.steps.map((s) => s.status), ["failed", "skipped", "skipped"]);
});

test("cancel before step 2 marks the rest cancelled and the run cancelled", async () => {
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [
      pipeline("pip_1", [
        { id: "note", type: "template", title: "Note", template: "made {{inputs.x}}" },
        { id: "ask", type: "llm", title: "Ask", prompt: "{{prev}}" },
      ]),
    ],
  });
  const emitted = [];
  const adapter = makeAdapter({ chat: () => ({ text: "late", model: "m" }) });
  let runner;
  const cancelResults = [];
  runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: (run) => {
      emitted.push(run);
      if (run.status === "running" && run.steps[0].status === "done" && run.steps[1].status === "pending") {
        cancelResults.push(runner.cancel(run.id));
      }
    },
  });
  const started = runner.startRun({ pipelineId: "pip_1", inputs: { x: "1" } });
  const run = await waitFor(store, started.id);

  assert.deepEqual(cancelResults, [true]);
  assert.equal(run.status, "cancelled");
  assert.equal(run.error, null);
  assert.equal(run.output, null);
  assert.deepEqual(run.steps.map((s) => s.status), ["done", "cancelled"]);
  assert.equal(run.steps[0].output.text, "made 1");
  assert.equal(run.steps[1].startedAt, null);
  assert.equal(adapter.calls.length, 0, "the engine step must not start after cancel");
  assert.equal(typeof run.durationMs, "number");
  assert.equal(typeof run.endedAt, "string");
  assert.equal(emitted[emitted.length - 1].status, "cancelled");
  assert.equal(runner.cancel(run.id), false, "cancelling a finished run returns false");
  assert.equal(runner.cancel("run_missing"), false);
});

test("cancel while queued cancels immediately; cancel mid-engine call waits for the call to settle", async () => {
  const llmAdapter = makeAdapter({ chat: async () => ({ text: "late", model: "m" }) });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [
      pipeline("pip_q", [
        { id: "a", type: "llm", title: "A", prompt: "one" },
        { id: "b", type: "llm", title: "B", prompt: "two" },
      ]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: llmAdapter } }),
    demo: false,
    emit: () => {},
  });
  const queued = runner.startRun({ pipelineId: "pip_q", inputs: {} });
  assert.equal(runner.cancel(queued.id), true);
  const cancelled = store.getRun(queued.id);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.steps.map((s) => s.status), ["cancelled", "cancelled"]);
  await sleep(20);
  assert.equal(llmAdapter.calls.length, 0);

  // Mid-call cancellation: flag is checked right after the engine call resolves.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const slowCalls = [];
  const slowAdapter = makeAdapter({
    chat: async (args) => {
      slowCalls.push(args);
      if (slowCalls.length === 1) await gate;
      return { text: "slow done", model: "m" };
    },
  });
  let slowRunner;
  const slowEmitted = [];
  slowRunner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: slowAdapter } }),
    demo: false,
    emit: (run) => slowEmitted.push(run),
  });
  const slow = slowRunner.startRun({ pipelineId: "pip_q", inputs: {} });
  await sleep(10);
  assert.equal(store.getRun(slow.id).status, "running");
  assert.equal(store.getRun(slow.id).steps[0].status, "running");
  assert.equal(slowRunner.cancel(slow.id), true);
  release();
  const done = await waitFor(store, slow.id);
  assert.equal(done.status, "cancelled");
  assert.deepEqual(done.steps.map((s) => s.status), ["cancelled", "cancelled"]);
  assert.equal(slowCalls.length, 1, "the second step must not start");
  assert.equal(done.output, null);
  assert.equal(done.steps[0].output, null);
  assert.equal(slowEmitted[slowEmitted.length - 1].status, "cancelled");
});

test("demo tts creates an audio artifact and output passes it through a single ref", async () => {
  const demoAdapter = makeDemoAdapter();
  const store = createFakeStore({
    engines: [engine("eng_demo", "demo", { name: "Demo engines", url: "", config: {} })],
    pipelines: [
      pipeline("pip_voice", [
        { id: "voice", type: "tts", title: "Say it", text: "Hello {{inputs.name}}", voice: "warm" },
        { id: "out", type: "output", title: "Reply", value: "{{steps.voice.artifact}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const emitted = [];
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry(),
    demo: demoAdapter,
    emit: (run) => emitted.push(run),
  });
  const started = runner.startRun({ pipelineId: "pip_voice", inputs: { name: "Ada" } });
  const run = await waitFor(store, started.id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(demoAdapter.calls.speak.length, 1);
  assert.equal(demoAdapter.calls.speak[0].text, "Hello Ada");
  assert.equal(demoAdapter.calls.speak[0].voice, "warm");
  assert.equal(demoAdapter.calls.speak[0].model, "demo-speech-1");
  assert.equal(demoAdapter.calls.speak[0].engine.kind, "demo");

  assert.equal(artifacts.saves.length, 1);
  const saved = artifacts.saves[0];
  assert.equal(saved.kind, "audio");
  assert.equal(saved.mime, "audio/wav");
  assert.equal(saved.name, "voice.wav");
  assert.equal(saved.runId, run.id);
  assert.equal(saved.stepId, "voice");
  assert.ok(Buffer.isBuffer(saved.buffer));
  assert.ok(saved.buffer.length > 0);

  assert.equal(run.steps[0].status, "done");
  assert.equal(run.steps[0].engine, "demo");
  assert.equal(run.steps[0].model, "demo-speech-1");
  assert.deepEqual(run.steps[0].output, {
    kind: "audio",
    artifactId: saved.id,
    mime: "audio/wav",
    name: "voice.wav",
    text: "Hello Ada",
  });
  assert.deepEqual(run.steps[1].output, { kind: "audio", artifactId: saved.id, mime: "audio/wav", name: "voice.wav" });
  assert.deepEqual(run.output, { kind: "audio", artifactId: saved.id, mime: "audio/wav", name: "voice.wav" });
  assert.equal(emitted[emitted.length - 1].output.artifactId, saved.id);
});

test("tts keeps spoken text capped at 2000 chars for display and fails on empty text", async () => {
  const demoAdapter = makeDemoAdapter();
  const longText = "a".repeat(2500);
  const store = createFakeStore({
    engines: [],
    pipelines: [
      pipeline("pip_tts", [{ id: "voice", type: "tts", title: "Say", text: "{{inputs.long}}" }]),
      pipeline("pip_tts_empty", [{ id: "voice", type: "tts", title: "Say", text: "{{inputs.none}}", engine: "tts" }]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry(),
    demo: true,
    emit: () => {},
  });
  const long = await waitFor(store, runner.startRun({ pipelineId: "pip_tts", inputs: { long: longText } }).id);
  assert.equal(long.status, "succeeded", long.error || "");
  assert.equal(long.steps[0].output.text.length, 2000);
  assert.equal(long.output.kind, "audio");
  assert.equal(demoAdapter.calls.speak.length, 0, "passed demo adapter takes precedence over the fallback");

  const empty = await waitFor(store, runner.startRun({ pipelineId: "pip_tts_empty", inputs: {} }).id);
  assert.equal(empty.status, "failed");
  assert.equal(empty.error, "Nothing to read aloud.");
  assert.equal(empty.steps[0].status, "failed");
  assert.equal(empty.steps[0].error, "Nothing to read aloud.");
});

test("tts display text of exactly 2000 units drops a trailing high surrogate instead of splitting the pair", async () => {
  const demoAdapter = makeDemoAdapter();
  // 1999 plain chars, then an emoji whose high surrogate lands on unit 2000.
  const spoken = "a".repeat(1999) + "\u{1F600}" + "tail";
  const store = createFakeStore({
    engines: [],
    pipelines: [pipeline("pip_tts_emoji", [{ id: "voice", type: "tts", title: "Say", text: "{{inputs.long}}" }])],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry(),
    demo: demoAdapter,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_tts_emoji", inputs: { long: spoken } }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(demoAdapter.calls.speak.length, 1);
  assert.equal(demoAdapter.calls.speak[0].text, spoken, "the full spoken text reaches the engine");
  const shown = run.steps[0].output.text;
  assert.equal(shown, "a".repeat(1999));
  assert.ok(shown.length <= 2000);
  assert.ok(!/[\uD800-\uDFFF]/.test(shown), "display text must not end in a lone surrogate");
  assert.deepEqual(JSON.parse(JSON.stringify(run)).steps[0].output.text, shown);
});

test("image creates an artifact with width/height and output passes it through", async () => {
  const demoAdapter = makeDemoAdapter();
  const store = createFakeStore({
    engines: [engine("eng_demo", "demo", { name: "Demo engines", url: "", config: { workflowJson: "" } })],
    pipelines: [
      pipeline("pip_img", [
        {
          id: "poster",
          type: "image",
          title: "Draw",
          prompt: "A {{inputs.subject}}",
          negative: "blurry",
          width: 640,
          height: 480,
          steps: 12,
          seed: 1234,
        },
        { id: "out", type: "output", title: "Picture", value: "{{prev.artifact}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry(),
    demo: demoAdapter,
    emit: () => {},
  });
  const started = runner.startRun({ pipelineId: "pip_img", inputs: { subject: "lighthouse" } });
  const run = await waitFor(store, started.id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(demoAdapter.calls.generate.length, 1);
  assert.deepEqual(
    { ...demoAdapter.calls.generate[0], engine: undefined },
    {
      engine: undefined,
      model: "demo-canvas-1",
      prompt: "A lighthouse",
      negative: "blurry",
      width: 640,
      height: 480,
      steps: 12,
      seed: 1234,
      workflowJson: "",
    }
  );
  assert.equal(demoAdapter.calls.generate[0].engine.kind, "demo");

  assert.equal(artifacts.saves.length, 1);
  const saved = artifacts.saves[0];
  assert.equal(saved.kind, "image");
  assert.equal(saved.mime, "image/svg+xml");
  assert.equal(saved.name, "poster.svg");
  assert.equal(saved.width, 640);
  assert.equal(saved.height, 480);
  assert.equal(saved.runId, run.id);
  assert.equal(saved.stepId, "poster");

  assert.deepEqual(run.steps[0].output, {
    kind: "image",
    artifactId: saved.id,
    mime: "image/svg+xml",
    name: "poster.svg",
    width: 640,
    height: 480,
    seed: 1234,
  });
  assert.deepEqual(run.output, { kind: "image", artifactId: saved.id, mime: "image/svg+xml", name: "poster.svg" });
});

test("image defaults width/height/steps and picks a random seed when seed is -1", async () => {
  const demoAdapter = makeDemoAdapter();
  const store = createFakeStore({
    pipelines: [pipeline("pip_img", [{ id: "art", type: "image", title: "Draw", prompt: "{{inputs.p}}" }])],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry(),
    demo: demoAdapter,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_img", inputs: { p: "harbour" } }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  const call = demoAdapter.calls.generate[0];
  assert.equal(call.width, 768);
  assert.equal(call.height, 512);
  assert.equal(call.steps, 20);
  assert.equal(call.negative, "");
  assert.equal(call.workflowJson, "");
  assert.ok(Number.isInteger(call.seed) && call.seed >= 0 && call.seed < 2 ** 31, `seed ${call.seed}`);
  assert.equal(artifacts.saves[0].width, 768);
  assert.equal(artifacts.saves[0].height, 512);
  assert.equal(run.output.kind, "image");
  assert.equal(run.output.artifactId, artifacts.saves[0].id);
});

test("output step: text vs artifact, last output step wins, fallback to last non-template step", async () => {
  const demoAdapter = makeDemoAdapter();
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_text", [
        { id: "voice", type: "tts", title: "Say", text: "spoken" },
        { id: "out", type: "output", title: "Text", value: "{{steps.voice.text}} / {{inputs.name}}" },
      ]),
      pipeline("pip_multi", [
        { id: "note", type: "template", title: "Note", template: "N {{inputs.name}}" },
        { id: "out1", type: "output", title: "First", value: "first" },
        { id: "out2", type: "output", title: "Second", value: "second {{prev}} {{steps.note}}" },
      ]),
      pipeline("pip_no_output", [
        { id: "note", type: "template", title: "Note", template: "hello" },
        { id: "voice", type: "tts", title: "Say", text: "{{prev}} {{inputs.name}}" },
        { id: "tail", type: "template", title: "Tail", template: "ignored" },
      ]),
      pipeline("pip_output_first", [
        { id: "out", type: "output", title: "Out", value: "text only" },
        { id: "voice", type: "tts", title: "Say", text: "{{prev}}" },
      ]),
      pipeline("pip_input_ref", [{ id: "out", type: "output", title: "Out", value: "{{inputs.name}}" }]),
      pipeline("pip_templates", [
        { id: "a", type: "template", title: "A", template: "one" },
        { id: "b", type: "template", title: "B", template: "two" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry(),
    demo: demoAdapter,
    emit: () => {},
  });

  const text = await waitFor(store, runner.startRun({ pipelineId: "pip_text", inputs: { name: "Ada" } }).id);
  assert.equal(text.status, "succeeded", text.error || "");
  assert.deepEqual(text.steps[1].output, { kind: "text", text: "spoken / Ada" });
  assert.deepEqual(text.output, { kind: "text", text: "spoken / Ada" });

  const multi = await waitFor(store, runner.startRun({ pipelineId: "pip_multi", inputs: { name: "Ada" } }).id);
  assert.equal(multi.status, "succeeded", multi.error || "");
  assert.deepEqual(multi.steps[2].output, { kind: "text", text: "second first N Ada" });
  assert.deepEqual(multi.output, { kind: "text", text: "second first N Ada" });

  const noOutput = await waitFor(store, runner.startRun({ pipelineId: "pip_no_output", inputs: { name: "Ada" } }).id);
  assert.equal(noOutput.status, "succeeded", noOutput.error || "");
  assert.equal(noOutput.steps[1].output.text, "hello Ada");
  assert.equal(noOutput.steps[2].output.text, "ignored");
  assert.deepEqual(noOutput.output, {
    kind: "audio",
    artifactId: noOutput.steps[1].output.artifactId,
    mime: "audio/wav",
    name: "voice.wav",
  });
  assert.equal(noOutput.output.artifactId, artifacts.saves[1].id);

  // An output step wins over later steps: the run output is the last output step's output.
  const outputFirst = await waitFor(store, runner.startRun({ pipelineId: "pip_output_first", inputs: {} }).id);
  assert.equal(outputFirst.status, "succeeded", outputFirst.error || "");
  assert.deepEqual(outputFirst.steps[1].output.kind, "audio");
  assert.deepEqual(outputFirst.output, { kind: "text", text: "text only" });

  const inputRef = await waitFor(store, runner.startRun({ pipelineId: "pip_input_ref", inputs: { name: "Ada" } }).id);
  assert.equal(inputRef.status, "succeeded");
  assert.deepEqual(inputRef.output, { kind: "text", text: "Ada" });

  const templates = await waitFor(store, runner.startRun({ pipelineId: "pip_templates", inputs: {} }).id);
  assert.equal(templates.status, "succeeded");
  assert.deepEqual(templates.output, { kind: "text", text: "" });
});

test("prev chaining: {{prev}} is the previous step only, steps.* keeps every completed step", async () => {
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_chain", [
        { id: "first", type: "template", title: "First", template: "Hello {{inputs.name}}" },
        { id: "second", type: "template", title: "Second", template: "{{prev}} / {{steps.first.text}}" },
        { id: "third", type: "template", title: "Third", template: "{{prev}} | {{steps.first}} | {{steps.second}} | {{steps.missing}}" },
        { id: "out", type: "output", title: "Out", value: "{{prev}}" },
      ]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry(),
    demo: false,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_chain", inputs: { name: "Ada" } }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(run.steps[0].output.text, "Hello Ada");
  assert.equal(run.steps[1].output.text, "Hello Ada / Hello Ada");
  assert.equal(run.steps[2].output.text, "Hello Ada / Hello Ada | Hello Ada | Hello Ada / Hello Ada | ");
  assert.equal(run.output.text, "Hello Ada / Hello Ada | Hello Ada | Hello Ada / Hello Ada | ");
});

test("stt reads the referenced audio artifact and passes file, language and model", async () => {
  const sttAdapter = makeAdapter({ transcribe: () => ({ text: "spoken words", model: "whisper-base" }) });
  const audioBuffer = Buffer.from("RIFF-audio-bytes");
  const store = createFakeStore({
    engines: [engine("eng_stt", "stt", { config: { defaultModel: "whisper-base" } })],
    pipelines: [
      pipeline("pip_stt", [
        { id: "hear", type: "stt", title: "Hear", audio: "{{inputs.memo}}", language: "en" },
        { id: "out", type: "output", title: "Out", value: "{{prev}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts({ art_audio: { buffer: audioBuffer, mime: "audio/wav", name: "memo.wav" } });
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({ adapters: { stt: sttAdapter } }),
    demo: false,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_stt", inputs: { memo: "art_audio" } }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(sttAdapter.calls.length, 1);
  assert.equal(sttAdapter.calls[0].model, "whisper-base");
  assert.equal(sttAdapter.calls[0].language, "en");
  assert.equal(sttAdapter.calls[0].engine.id, "eng_stt");
  assert.equal(sttAdapter.calls[0].file.buffer, audioBuffer);
  assert.equal(sttAdapter.calls[0].file.filename, "memo.wav");
  assert.equal(sttAdapter.calls[0].file.mime, "audio/wav");
  assert.equal(run.steps[0].engine, "stt");
  assert.equal(run.steps[0].output.text, "spoken words");
  assert.deepEqual(run.output, { kind: "text", text: "spoken words" });

  // Non-audio artifact is rejected; missing artifact is rejected.
  const badStore = createFakeStore({
    engines: [engine("eng_stt", "stt", { config: { defaultModel: "whisper-base" } })],
    pipelines: [pipeline("pip_stt", [{ id: "hear", type: "stt", title: "Hear", audio: "{{inputs.memo}}" }])],
  });
  const badRunner = createRunner({
    store: badStore,
    artifacts: createFakeArtifacts({ art_image: { buffer: Buffer.from("<svg/>"), mime: "image/svg+xml", name: "pic.svg" } }),
    registry: createFakeRegistry({ adapters: { stt: sttAdapter } }),
    demo: false,
    emit: () => {},
  });
  const notAudio = await waitFor(badStore, badRunner.startRun({ pipelineId: "pip_stt", inputs: { memo: "art_image" } }).id);
  assert.equal(notAudio.status, "failed");
  assert.match(notAudio.error, /not audio/i);
  const missing = await waitFor(badStore, badRunner.startRun({ pipelineId: "pip_stt", inputs: { memo: "art_nope" } }).id);
  assert.equal(missing.status, "failed");
  assert.match(missing.error, /not found/i);
});

test("no enabled engine for the capability produces a clear error", async () => {
  const store = createFakeStore({
    engines: [engine("eng_tts", "tts", { config: { defaultModel: "voice-1" } }), engine("eng_off", "ollama", { enabled: false, config: { defaultModel: "m" } })],
    pipelines: [
      pipeline("pip_llm", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }]),
      pipeline("pip_kind", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi", engine: "openai" }]),
    ],
  });
  const registry = createFakeRegistry({ adapters: {} });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });

  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_llm", inputs: {} }).id);
  assert.equal(run.status, "failed");
  assert.match(run.error, /no enabled llm engine/i);
  assert.ok(run.error.length <= 400);
  assert.equal(run.steps[0].status, "failed");
  assert.equal(run.steps[0].error, run.error);
  assert.deepEqual(run.steps.map((s) => s.status), ["failed"]);

  const wrongKind = await waitFor(store, runner.startRun({ pipelineId: "pip_kind", inputs: {} }).id);
  assert.equal(wrongKind.status, "failed");
  assert.match(wrongKind.error, /no enabled llm engine/i);
  assert.match(wrongKind.error, /openai/);
});

test("model resolution: step.model, then engine.config.defaultModel, then refreshed models", async () => {
  const runWith = async ({ stepModel, config, models }) => {
    const adapter = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
    const registry = createFakeRegistry({ adapters: { ollama: adapter }, models: { ollama: models || [] } });
    const store = createFakeStore({
      engines: [engine("eng_llm", "ollama", { config })],
      pipelines: [pipeline("pip_m", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi", model: stepModel }])],
    });
    const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
    const run = await waitFor(store, runner.startRun({ pipelineId: "pip_m", inputs: {} }).id);
    return { run, adapter, registry };
  };

  const explicit = await runWith({ stepModel: "mistral", config: { defaultModel: "llama-default" }, models: ["listed-model"] });
  assert.equal(explicit.run.status, "succeeded", explicit.run.error || "");
  assert.equal(explicit.adapter.calls[0].model, "mistral");
  assert.equal(explicit.run.steps[0].model, "mistral");
  assert.equal(explicit.registry.refreshCalls.length, 0);

  const configured = await runWith({ stepModel: "", config: { defaultModel: "llama-default" }, models: ["listed-model"] });
  assert.equal(configured.run.status, "succeeded", configured.run.error || "");
  assert.equal(configured.adapter.calls[0].model, "llama-default");
  assert.equal(configured.run.steps[0].model, "llama-default");
  assert.equal(configured.registry.refreshCalls.length, 0);

  const auto = await runWith({ stepModel: "auto", config: { defaultModel: "llama-default" }, models: ["listed-model"] });
  assert.equal(auto.run.status, "succeeded", auto.run.error || "");
  assert.equal(auto.adapter.calls[0].model, "llama-default");
  assert.equal(auto.run.steps[0].model, "llama-default");

  const listed = await runWith({ stepModel: "auto", config: {}, models: ["first-from-refresh", "second"] });
  assert.equal(listed.run.status, "succeeded", listed.run.error || "");
  assert.equal(listed.adapter.calls[0].model, "first-from-refresh");
  assert.equal(listed.run.steps[0].model, "first-from-refresh");
  assert.equal(listed.registry.refreshCalls.length, 1);
  assert.equal(listed.registry.refreshCalls[0].id, "eng_llm");

  const none = await runWith({ stepModel: "", config: {}, models: [] });
  assert.equal(none.run.status, "failed");
  assert.match(none.run.error, /no model/i);
  assert.equal(none.adapter.calls.length, 0);
});

test("live engine selection respects step.engine kind and picks the first enabled match", async () => {
  const ollama = makeAdapter({ chat: () => ({ text: "from ollama", model: "m" }) });
  const openai = makeAdapter({ chat: () => ({ text: "from openai", model: "m" }) });
  const store = createFakeStore({
    engines: [
      engine("eng_1", "ollama", { config: { defaultModel: "m" } }),
      engine("eng_2", "openai", { config: { defaultModel: "m" } }),
    ],
    pipelines: [
      pipeline("pip_first", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }]),
      pipeline("pip_openai", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi", engine: "openai" }]),
    ],
  });
  const registry = createFakeRegistry({ adapters: { ollama, openai } });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });

  const first = await waitFor(store, runner.startRun({ pipelineId: "pip_first", inputs: {} }).id);
  assert.equal(first.status, "succeeded", first.error || "");
  assert.equal(first.steps[0].engine, "ollama");
  assert.equal(first.steps[0].output.text, "from ollama");
  assert.equal(openai.calls.length, 0);

  const second = await waitFor(store, runner.startRun({ pipelineId: "pip_openai", inputs: {} }).id);
  assert.equal(second.status, "succeeded", second.error || "");
  assert.equal(second.steps[0].engine, "openai");
  assert.equal(second.steps[0].output.text, "from openai");
  assert.equal(openai.calls.length, 1);
  assert.equal(ollama.calls.length, 1);
});

test("registry.resolveEngine supplies engine, adapter and fallback model with SPEC precedence", async () => {
  const adapter = makeAdapter({ chat: (args) => ({ text: "via " + args.model, model: args.model }) });
  const calls = [];
  const registry = {
    async resolveEngine(params) {
      calls.push(clone(params));
      if (params.kind === "openai") {
        return {
          adapter,
          engine: engine("eng_cfg", "openai", { name: "Resolved OpenAI", config: { defaultModel: "engine-default" } }),
          model: "registry-model",
        };
      }
      return {
        adapter,
        engine: engine("eng_reg", "ollama", { name: "Resolved Ollama", config: {} }),
        model: "registry-model",
      };
    },
  };
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_explicit", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi", model: "explicit" }]),
      pipeline("pip_auto", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi", model: "auto" }]),
      pipeline("pip_cfg", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi", engine: "openai" }]),
    ],
  });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });

  const explicit = await waitFor(store, runner.startRun({ pipelineId: "pip_explicit", inputs: {} }).id);
  assert.equal(explicit.status, "succeeded", explicit.error || "");
  assert.equal(explicit.steps[0].engine, "ollama");
  assert.equal(explicit.steps[0].model, "explicit");
  assert.equal(explicit.output.text, "via explicit");

  const auto = await waitFor(store, runner.startRun({ pipelineId: "pip_auto", inputs: {} }).id);
  assert.equal(auto.status, "succeeded", auto.error || "");
  assert.equal(auto.steps[0].model, "registry-model");
  assert.equal(auto.output.text, "via registry-model");

  const configured = await waitFor(store, runner.startRun({ pipelineId: "pip_cfg", inputs: {} }).id);
  assert.equal(configured.status, "succeeded", configured.error || "");
  assert.equal(configured.steps[0].engine, "openai");
  assert.equal(configured.steps[0].model, "engine-default");
  assert.equal(configured.output.text, "via engine-default");

  assert.deepEqual(calls[0], { capability: "llm", kind: "", demo: false });
  assert.deepEqual(calls[1], { capability: "llm", kind: "", demo: false });
  assert.deepEqual(calls[2], { capability: "llm", kind: "openai", demo: false });
  assert.equal(adapter.calls.length, 3);
});

test("demo mode prefers registry.resolveEngine and keeps step.model ahead of its model", async () => {
  const registryAdapter = makeDemoAdapter();
  const optionAdapter = makeDemoAdapter();
  const calls = [];
  const registry = {
    async resolveEngine(params) {
      calls.push(clone(params));
      return {
        adapter: registryAdapter,
        engine: engine("eng_demo_x", "demo", { name: "Resolved demo", url: "", config: {} }),
        model: "registry-demo-model",
      };
    },
  };
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_default", [{ id: "voice", type: "tts", title: "Say", text: "hello" }]),
      pipeline("pip_explicit", [{ id: "voice", type: "tts", title: "Say", text: "hello", model: "demo-speech-1" }]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({ store, artifacts, registry, demo: true, emit: () => {} });

  const fallback = await waitFor(store, runner.startRun({ pipelineId: "pip_default", inputs: {} }).id);
  assert.equal(fallback.status, "succeeded", fallback.error || "");
  assert.equal(fallback.steps[0].engine, "demo");
  assert.equal(fallback.steps[0].model, "registry-demo-model");
  assert.equal(fallback.output.kind, "audio");

  const explicit = await waitFor(store, runner.startRun({ pipelineId: "pip_explicit", inputs: {} }).id);
  assert.equal(explicit.status, "succeeded", explicit.error || "");
  assert.equal(explicit.steps[0].model, "demo-speech-1");

  assert.equal(optionAdapter.calls.speak.length, 0, "resolveEngine adapter wins over the demo option adapter");
  assert.deepEqual(registryAdapter.calls.speak.map((c) => c.model), ["registry-demo-model", "demo-speech-1"]);
  assert.equal(registryAdapter.calls.speak[0].engine.id, "eng_demo_x");
  assert.deepEqual(calls[0], { capability: "tts", kind: "demo", demo: true });
  assert.deepEqual(calls[1], { capability: "tts", kind: "demo", demo: true });
});

test("registry.resolveEngine declining or failing falls back to store selection and adapterFor", async () => {
  const adapter = makeAdapter({ chat: (args) => ({ text: "fallback " + args.model, model: args.model }) });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "stored-model" } })],
    pipelines: [pipeline("pip_1", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }])],
  });
  const registry = createFakeRegistry({ adapters: { ollama: adapter } });
  let mode = "null";
  const seen = [];
  registry.resolveEngine = async (params) => {
    seen.push(clone(params));
    if (mode === "throw") throw new Error("not ready");
    return null;
  };
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });

  const declined = await waitFor(store, runner.startRun({ pipelineId: "pip_1", inputs: {} }).id);
  assert.equal(declined.status, "succeeded", declined.error || "");
  assert.equal(declined.steps[0].engine, "ollama");
  assert.equal(declined.steps[0].model, "stored-model");

  mode = "throw";
  const failed = await waitFor(store, runner.startRun({ pipelineId: "pip_1", inputs: {} }).id);
  assert.equal(failed.status, "succeeded", failed.error || "");
  assert.equal(failed.output.text, "fallback stored-model");
  assert.equal(seen.length, 2);
  assert.equal(seen[0].capability, "llm");
  assert.equal(seen[0].demo, false);
});

test("two runs can overlap and both persist their own state", async () => {
  const pending = [];
  const adapter = makeAdapter({
    chat: async (args) => {
      await new Promise((resolve) => {
        pending.push(resolve);
        if (pending.length === 2) pending.splice(0).forEach((fn) => fn());
      });
      return { text: "echo:" + args.prompt, model: args.model };
    },
  });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [pipeline("pip_1", [{ id: "ask", type: "llm", title: "Ask", prompt: "{{inputs.q}}" }])],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: () => {},
  });
  const a = runner.startRun({ pipelineId: "pip_1", inputs: { q: "one" } });
  const b = runner.startRun({ pipelineId: "pip_1", inputs: { q: "two" } });
  assert.notEqual(a.id, b.id);
  const [ra, rb] = await Promise.all([waitFor(store, a.id), waitFor(store, b.id)]);
  assert.equal(ra.status, "succeeded", ra.error || "");
  assert.equal(rb.status, "succeeded", rb.error || "");
  assert.equal(ra.output.text, "echo:one");
  assert.equal(rb.output.text, "echo:two");
  assert.equal(ra.pipelineName, "Test pipeline");
});

test("demo mode without a supplied adapter uses the bundled demo fallback", async () => {
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_demo", [
        { id: "ask", type: "llm", title: "Ask", prompt: "Summarize {{inputs.note}}" },
        { id: "voice", type: "tts", title: "Say", text: "{{prev}}" },
        { id: "out", type: "output", title: "Out", value: "{{steps.voice.artifact}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({ store, artifacts, registry: createFakeRegistry(), demo: true, emit: () => {} });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_demo", inputs: { note: "the bench is tidy" } }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(run.steps[0].engine, "demo");
  assert.equal(run.steps[0].model, "demo-text-1");
  assert.ok(run.steps[0].output.text.includes("the bench is tidy"));
  assert.equal(run.steps[1].model, "demo-speech-1");
  assert.equal(run.steps[1].output.kind, "audio");
  assert.equal(run.steps[1].output.artifactId, artifacts.saves[0].id);
  assert.equal(run.output.kind, "audio");
  assert.equal(run.output.artifactId, artifacts.saves[0].id);
  assert.ok(artifacts.saves[0].buffer.slice(0, 4).toString() === "RIFF");
});

test("unknown step type fails the step without crashing the runner", async () => {
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_bad", [
        { id: "weird", type: "teleport", title: "Weird" },
        { id: "after", type: "template", title: "After", template: "x" },
      ]),
    ],
  });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry: createFakeRegistry(), demo: false, emit: () => {} });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_bad", inputs: {} }).id);
  assert.equal(run.status, "failed");
  assert.match(run.error, /unknown step type/i);
  assert.deepEqual(run.steps.map((s) => s.status), ["failed", "skipped"]);
});

test("cancel wins when an in-flight engine call rejects after cancellation", async () => {
  let rejectCall;
  const adapter = makeAdapter({
    chat: () =>
      new Promise((_resolve, reject) => {
        rejectCall = reject;
      }),
  });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [
      pipeline("pip_cancel_reject", [
        { id: "first", type: "llm", title: "First", prompt: "one" },
        { id: "second", type: "llm", title: "Second", prompt: "two" },
      ]),
    ],
  });
  const emitted = [];
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: (run) => emitted.push(run),
  });
  const started = runner.startRun({ pipelineId: "pip_cancel_reject", inputs: {} });
  await sleep(10);
  assert.equal(store.getRun(started.id).status, "running");
  assert.equal(runner.cancel(started.id), true);
  rejectCall(new Error("socket closed\n    at hidden (/x.js:1:1)"));
  const run = await waitFor(store, started.id);
  assert.equal(run.status, "cancelled");
  assert.equal(run.error, null);
  assert.equal(run.output, null);
  assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled"]);
  assert.equal(typeof run.steps[0].durationMs, "number");
  assert.equal(typeof run.steps[0].endedAt, "string");
  assert.equal(run.steps[1].startedAt, null);
  assert.equal(adapter.calls.length, 1);
  assert.equal(emitted[emitted.length - 1].status, "cancelled");
});

test("a demo engine picked in live mode resolves the demo model for the step capability", async () => {
  const demoAdapter = makeDemoAdapter();
  const store = createFakeStore({
    engines: [engine("eng_demo", "demo", { name: "Demo engines", url: "", config: {} })],
    pipelines: [
      pipeline("pip_img_live", [{ id: "poster", type: "image", title: "Draw", prompt: "a quiet bench" }]),
    ],
  });
  const allDemoModels = ["demo-text-1", "demo-whisper-1", "demo-speech-1", "demo-canvas-1"];
  const registry = createFakeRegistry({ adapters: { demo: demoAdapter }, models: { demo: allDemoModels } });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({ store, artifacts, registry, demo: false, emit: () => {} });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_img_live", inputs: {} }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(demoAdapter.calls.generate.length, 1);
  assert.equal(demoAdapter.calls.generate[0].model, "demo-canvas-1");
  assert.equal(run.steps[0].engine, "demo");
  assert.equal(run.steps[0].model, "demo-canvas-1");
  assert.equal(run.output.kind, "image");
});

test("live demo-kind engine asks its adapter for models by capability, not by engine row", async () => {
  const listArgs = [];
  const demoAdapter = {
    listModels(capability) {
      listArgs.push(clone(capability));
      if (typeof capability !== "string") return [];
      return [{ id: "studio-" + capability + "-2", name: "Studio demo" }];
    },
    async generate(args) {
      return { image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: args.width, height: args.height, seed: args.seed, model: args.model };
    },
  };
  const store = createFakeStore({
    engines: [engine("eng_demo", "demo", { name: "Demo engines", url: "", config: {} })],
    pipelines: [pipeline("pip_demo_live_cap", [{ id: "poster", type: "image", title: "Draw", prompt: "a quiet bench" }])],
  });
  const registry = createFakeRegistry({ adapters: { demo: demoAdapter }, models: {} });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_demo_live_cap", inputs: {} }).id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.deepEqual(listArgs, ["image"], "demo adapters take the capability, never the engine row");
  assert.equal(run.steps[0].engine, "demo");
  assert.equal(run.steps[0].model, "studio-image-2");
  assert.equal(run.output.kind, "image");
});

test("model lookup failure surfaces the underlying refresh error without stack frames", async () => {
  const adapter = makeAdapter({ chat: () => ({ text: "never", model: "m" }) });
  const registry = createFakeRegistry({ adapters: { ollama: adapter }, models: {} });
  registry.refreshEngine = async () => ({
    online: false,
    models: [],
    error: "connect ECONNREFUSED 127.0.0.1:11434\n    at TCPConnectWrap (/home/me/engine.js:10:3)",
  });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: {} })],
    pipelines: [pipeline("pip_offline", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }])],
  });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_offline", inputs: {} }).id);

  assert.equal(run.status, "failed");
  assert.match(run.error, /^No model is available for engine "ollama engine"/);
  assert.match(run.error, /ECONNREFUSED 127\.0\.0\.1:11434/);
  assert.ok(!run.error.includes("TCPConnectWrap"), run.error);
  assert.ok(!run.error.includes("\n"), run.error);
  assert.ok(run.error.length <= 400);
  assert.equal(run.steps[0].status, "failed");
  assert.equal(run.steps[0].error, run.error);
  assert.equal(adapter.calls.length, 0, "the engine must not be called without a model");
});

test("cancel while tts is in flight saves no artifact and marks the step cancelled", async () => {
  let release = null;
  const speakAdapter = makeAdapter({
    speak: () =>
      new Promise((resolve) => {
        release = () => resolve({ audio: Buffer.from("RIFF-late-audio"), mime: "audio/wav", model: "voice-1" });
      }),
  });
  const store = createFakeStore({
    engines: [engine("eng_tts", "tts", { config: { defaultModel: "voice-1" } })],
    pipelines: [
      pipeline("pip_tts_cancel", [
        { id: "voice", type: "tts", title: "Say", text: "hello there" },
        { id: "after", type: "template", title: "After", template: "never" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const emitted = [];
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({ adapters: { tts: speakAdapter } }),
    demo: false,
    emit: (run) => emitted.push(run),
  });
  const started = runner.startRun({ pipelineId: "pip_tts_cancel", inputs: {} });
  await waitFor(
    store,
    started.id,
    (r) => r.status === "running" && r.steps[0].status === "running" && typeof release === "function"
  );
  assert.equal(runner.cancel(started.id), true);
  release();
  const run = await waitFor(store, started.id);

  assert.equal(speakAdapter.calls.length, 1);
  assert.equal(artifacts.saves.length, 0, "audio that arrived after cancel must be discarded");
  assert.equal(run.status, "cancelled");
  assert.equal(run.output, null);
  assert.equal(run.error, null);
  assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled"]);
  assert.equal(run.steps[0].error, null);
  assert.equal(run.steps[0].output, null);
  assert.equal(run.steps[0].engine, "tts");
  assert.equal(run.steps[0].model, "voice-1");
  assert.equal(typeof run.steps[0].durationMs, "number");
  assert.equal(run.steps[1].startedAt, null);
  assert.equal(emitted[emitted.length - 1].status, "cancelled");
});

test("cancel while tts is saving removes the fresh artifact and leaves no step output", async () => {
  let releaseSave = null;
  const artifacts = createFakeArtifacts();
  const realSave = artifacts.saveBuffer.bind(artifacts);
  artifacts.saveBuffer = (input) =>
    new Promise((resolve) => {
      releaseSave = () => resolve(realSave(input));
    });
  const store = createFakeStore({
    engines: [engine("eng_tts", "tts", { config: { defaultModel: "voice-1" } })],
    pipelines: [
      pipeline("pip_tts_save_cancel", [
        { id: "voice", type: "tts", title: "Say", text: "hello there" },
        { id: "out", type: "output", title: "Out", value: "{{steps.voice.artifact}}" },
      ]),
    ],
  });
  const speakAdapter = makeAdapter({ speak: () => ({ audio: Buffer.from("RIFF-audio"), mime: "audio/wav", model: "voice-1" }) });
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({ adapters: { tts: speakAdapter } }),
    demo: false,
    emit: () => {},
  });
  const started = runner.startRun({ pipelineId: "pip_tts_save_cancel", inputs: {} });
  await waitFor(store, started.id, (r) => typeof releaseSave === "function");
  assert.equal(runner.cancel(started.id), true);
  releaseSave();
  const run = await waitFor(store, started.id);

  assert.equal(run.status, "cancelled");
  assert.equal(run.output, null);
  assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled"]);
  assert.equal(run.steps[0].output, null);
  assert.equal(artifacts.saves.length, 1);
  assert.deepEqual(artifacts.removals, [artifacts.saves[0].id], "the artifact saved after cancel is removed again");
  assert.equal(artifacts.files.size, 0, "no orphan artifact stays in the store");
});

test("cancel while image is saving removes the artifact; artifacts without a remover still cancel cleanly", async () => {
  for (const withRemover of [true, false]) {
    let releaseSave = null;
    const artifacts = createFakeArtifacts();
    if (!withRemover) delete artifacts.remove;
    const realSave = artifacts.saveBuffer.bind(artifacts);
    artifacts.saveBuffer = (input) =>
      new Promise((resolve) => {
        releaseSave = () => resolve(realSave(input));
      });
    const store = createFakeStore({
      engines: [engine("eng_img", "a1111", { config: { defaultModel: "sdxl" } })],
      pipelines: [
        pipeline("pip_img_save_cancel", [
          { id: "poster", type: "image", title: "Paint", prompt: "a bench", width: 640, height: 480 },
          { id: "out", type: "output", title: "Out", value: "{{steps.poster.artifact}}" },
        ]),
      ],
    });
    const imageAdapter = makeAdapter({
      generate: () => ({ image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: 640, height: 480, seed: 7 }),
    });
    const runner = createRunner({
      store,
      artifacts,
      registry: createFakeRegistry({ adapters: { a1111: imageAdapter } }),
      demo: false,
      emit: () => {},
    });
    const started = runner.startRun({ pipelineId: "pip_img_save_cancel", inputs: {} });
    await waitFor(store, started.id, (r) => typeof releaseSave === "function");
    assert.equal(runner.cancel(started.id), true);
    releaseSave();
    const run = await waitFor(store, started.id);

    assert.equal(run.status, "cancelled");
    assert.equal(run.output, null);
    assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled"]);
    assert.equal(run.steps[0].output, null);
    assert.equal(run.error, null);
    assert.equal(artifacts.saves.length, 1);
    if (withRemover) {
      assert.deepEqual(artifacts.removals, [artifacts.saves[0].id]);
      assert.equal(artifacts.files.size, 0);
    }
  }
});

test("cancel while tts is saving tolerates an async remover: a rejected cleanup never becomes an unhandled rejection", async () => {
  let releaseSave = null;
  const artifacts = createFakeArtifacts();
  const realSave = artifacts.saveBuffer.bind(artifacts);
  artifacts.saveBuffer = (input) =>
    new Promise((resolve) => {
      releaseSave = () => resolve(realSave(input));
    });
  const attempted = [];
  artifacts.remove = async (id) => {
    attempted.push(id);
    await sleep(1);
    throw new Error("cleanup failed");
  };
  const store = createFakeStore({
    engines: [engine("eng_tts", "tts", { config: { defaultModel: "voice-1" } })],
    pipelines: [
      pipeline("pip_tts_async_remove", [
        { id: "voice", type: "tts", title: "Say", text: "hello there" },
        { id: "out", type: "output", title: "Out", value: "{{steps.voice.artifact}}" },
      ]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({
      adapters: { tts: makeAdapter({ speak: () => ({ audio: Buffer.from("RIFF-audio"), mime: "audio/wav", model: "voice-1" }) }) },
    }),
    demo: false,
    emit: () => {},
  });
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    const started = runner.startRun({ pipelineId: "pip_tts_async_remove", inputs: {} });
    await waitFor(store, started.id, (r) => typeof releaseSave === "function");
    assert.equal(runner.cancel(started.id), true);
    releaseSave();
    const run = await waitFor(store, started.id);
    await sleep(20);
    assert.equal(run.status, "cancelled");
    assert.equal(run.output, null);
    assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled"]);
    assert.deepEqual(attempted, [artifacts.saves[0].id], "the async remover is asked once for the fresh artifact");
    assert.deepEqual(rejections, [], "a failing cleanup must not escape as an unhandled rejection");
  } finally {
    process.removeListener("unhandledRejection", onRejection);
  }
});

test("tts and image default text/prompt to {{prev}}, and output passes a whole step ref through", async () => {
  const demoAdapter = makeDemoAdapter();
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_media_chain", [
        { id: "note", type: "template", title: "Note", template: "a quiet bench" },
        { id: "voice", type: "tts", title: "Read" },
        { id: "poster", type: "image", title: "Paint" },
        { id: "out", type: "output", title: "Out", value: "{{steps.poster}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry(),
    demo: demoAdapter,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_media_chain", inputs: {} }).id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(demoAdapter.calls.speak.length, 1);
  assert.equal(demoAdapter.calls.speak[0].text, "a quiet bench");
  assert.equal(demoAdapter.calls.generate.length, 1);
  assert.equal(demoAdapter.calls.generate[0].prompt, "a quiet bench");
  assert.equal(demoAdapter.calls.generate[0].width, 768);
  assert.equal(demoAdapter.calls.generate[0].height, 512);

  assert.equal(artifacts.saves.length, 2);
  assert.equal(artifacts.saves[0].kind, "audio");
  assert.equal(artifacts.saves[0].name, "voice.wav");
  assert.equal(artifacts.saves[1].kind, "image");
  assert.equal(artifacts.saves[1].name, "poster.svg");
  assert.equal(artifacts.saves[1].width, 768);
  assert.equal(artifacts.saves[1].height, 512);

  const expected = { kind: "image", artifactId: artifacts.saves[1].id, mime: "image/svg+xml", name: "poster.svg" };
  assert.deepEqual(run.steps[3].output, expected);
  assert.deepEqual(run.output, expected);
});

test("the now option drives createdAt, timestamps and durationMs", async () => {
  let clock = 1000000;
  const at = (ms) => new Date(ms).toISOString();
  const adapter = makeAdapter({
    chat: async () => {
      clock += 250;
      return { text: "timed", model: "m" };
    },
  });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [
      pipeline("pip_now", [
        { id: "ask", type: "llm", title: "Ask", prompt: "hi" },
        { id: "out", type: "output", title: "Out", value: "{{prev}}" },
      ]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    now: () => clock,
    emit: () => {},
  });
  const started = runner.startRun({ pipelineId: "pip_now", inputs: {} });
  assert.equal(started.createdAt, at(1000000));
  const run = await waitFor(store, started.id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(run.createdAt, at(1000000));
  assert.equal(run.startedAt, at(1000000));
  assert.equal(run.endedAt, at(1000250));
  assert.equal(run.durationMs, 250);
  assert.equal(run.steps[0].startedAt, at(1000000));
  assert.equal(run.steps[0].endedAt, at(1000250));
  assert.equal(run.steps[0].durationMs, 250);
  assert.equal(run.steps[1].durationMs, 0);
});

test("demo stt reads an uploaded audio artifact and transcribes with the demo model", async () => {
  const demoAdapter = createDemo();
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_demo_stt", [
        { id: "hear", type: "stt", title: "Hear", audio: "{{inputs.memo}}" },
        { id: "out", type: "output", title: "Out", value: "{{prev}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts({
    art_memo0001: { buffer: Buffer.alloc(32000, 1), mime: "audio/wav", name: "voice_memo_team_sync.wav" },
  });
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry(),
    demo: demoAdapter,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_demo_stt", inputs: { memo: "art_memo0001" } }).id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(run.steps[0].engine, "demo");
  assert.equal(run.steps[0].model, "demo-whisper-1");
  assert.match(run.steps[0].output.text, /Voice memo team sync/);
  assert.deepEqual(run.output, { kind: "text", text: run.steps[0].output.text });
});

test("engine text output and model names are capped before being stored or chained", async () => {
  const longModel = "m".repeat(120);
  const llmAdapter = makeAdapter({ chat: () => ({ text: "x".repeat(150000), model: longModel }) });
  const sttAdapter = makeAdapter({ transcribe: () => ({ text: "y".repeat(100001), model: "  " + longModel + "  " }) });
  const store = createFakeStore({
    engines: [
      engine("eng_llm", "ollama", { config: { defaultModel: "llama3" } }),
      engine("eng_stt", "stt", { config: { defaultModel: "whisper" } }),
    ],
    pipelines: [
      pipeline("pip_long_llm", [
        { id: "ask", type: "llm", title: "Ask", prompt: "hi" },
        { id: "out", type: "output", title: "Out", value: "{{prev}}" },
      ]),
      pipeline("pip_long_stt", [
        { id: "hear", type: "stt", title: "Hear", audio: "{{inputs.memo}}" },
        { id: "out", type: "output", title: "Out", value: "{{prev}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts({ art_audio: { buffer: Buffer.from("RIFF"), mime: "audio/wav", name: "memo.wav" } });
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({ adapters: { ollama: llmAdapter, stt: sttAdapter } }),
    demo: false,
    emit: () => {},
  });

  const cappedModel = "m".repeat(80);
  const llm = await waitFor(store, runner.startRun({ pipelineId: "pip_long_llm", inputs: {} }).id);
  assert.equal(llm.status, "succeeded", llm.error || "");
  assert.equal(llmAdapter.calls[0].model, "llama3", "the request still uses the resolved model");
  assert.equal(llm.steps[0].output.text, "x".repeat(99999) + "…");
  assert.equal(llm.steps[0].output.text.length, 100000);
  assert.equal(llm.steps[0].model, cappedModel);
  assert.equal(llm.steps[0].output.model, cappedModel);
  assert.equal(llm.steps[1].output.text.length, 100000);
  assert.equal(llm.output.text, llm.steps[0].output.text);

  const stt = await waitFor(store, runner.startRun({ pipelineId: "pip_long_stt", inputs: { memo: "art_audio" } }).id);
  assert.equal(stt.status, "succeeded", stt.error || "");
  assert.equal(stt.steps[0].output.text, "y".repeat(99999) + "…");
  assert.equal(stt.steps[0].output.text.length, 100000);
  assert.equal(stt.steps[0].model, cappedModel);
  assert.equal(stt.output.text.length, 100000);
});

test("template and output steps cap rendered text at 100,000 characters", async () => {
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_amp", [
        { id: "loud", type: "template", title: "Loud", template: "{{inputs.big}}{{inputs.big}}" },
        { id: "out", type: "output", title: "Out", value: "{{prev}}{{prev}}" },
      ]),
    ],
  });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry: createFakeRegistry(), demo: false, emit: () => {} });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_amp", inputs: { big: "z".repeat(60000) } }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(run.steps[0].output.text, "z".repeat(99999) + "…");
  assert.equal(run.steps[0].output.text.length, 100000);
  assert.equal(run.steps[1].output.text.length, 100000);
  assert.ok(run.steps[1].output.text.endsWith("…"));
  assert.equal(run.output.text.length, 100000);
});

test("engine steps cap rendered prompts, system text, speech text and negative prompts at 100,000 characters", async () => {
  const demoAdapter = makeDemoAdapter();
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_prompts", [
        { id: "big", type: "template", title: "Big", template: "{{inputs.big}}{{inputs.big}}" },
        { id: "ask", type: "llm", title: "Ask", system: "{{steps.big}}{{steps.big}}", prompt: "{{steps.big}}{{steps.big}}" },
        { id: "voice", type: "tts", title: "Voice", text: "{{steps.big}}{{steps.big}}" },
        { id: "draw", type: "image", title: "Draw", prompt: "{{steps.big}}{{steps.big}}", negative: "{{steps.big}}{{steps.big}}" },
      ]),
    ],
  });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry: createFakeRegistry(), demo: demoAdapter, emit: () => {} });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_prompts", inputs: { big: "q".repeat(60000) } }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  const capped = "q".repeat(99999) + "…";
  assert.equal(run.steps[0].output.text.length, 100000);
  assert.equal(demoAdapter.calls.chat.length, 1);
  assert.equal(demoAdapter.calls.chat[0].system, capped);
  assert.equal(demoAdapter.calls.chat[0].prompt, capped);
  assert.equal(demoAdapter.calls.speak.length, 1);
  assert.equal(demoAdapter.calls.speak[0].text, capped);
  assert.equal(demoAdapter.calls.generate.length, 1);
  assert.equal(demoAdapter.calls.generate[0].prompt, capped);
  assert.equal(demoAdapter.calls.generate[0].negative, capped);
});

test("image steps clamp dimensions, steps, seeds and engine-returned numbers", async () => {
  const demoAdapter = makeDemoAdapter({
    async generate(args) {
      this.calls.generate.push(args);
      if (args.prompt === "wild") {
        return { image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: 999999, height: "nope", seed: -25, model: "  " + "g".repeat(100) };
      }
      return { image: Buffer.from("<svg/>"), mime: "image/svg+xml" };
    },
  });
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_clamp", [
        { id: "poster", type: "image", title: "Wild", prompt: "wild", width: 10, height: 99999, steps: 500, seed: 5000000000 },
      ]),
      pipeline("pip_plain", [{ id: "art", type: "image", title: "Calm", prompt: "calm", seed: -7 }]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({ store, artifacts, registry: createFakeRegistry(), demo: demoAdapter, emit: () => {} });

  const wild = await waitFor(store, runner.startRun({ pipelineId: "pip_clamp", inputs: {} }).id);
  assert.equal(wild.status, "succeeded", wild.error || "");
  const first = demoAdapter.calls.generate[0];
  assert.equal(first.width, 64);
  assert.equal(first.height, 4096);
  assert.equal(first.steps, 150);
  assert.equal(first.seed, 2147483647);
  assert.equal(artifacts.saves[0].width, 4096);
  assert.equal(artifacts.saves[0].height, 4096);
  assert.equal(wild.steps[0].model, "g".repeat(80));
  assert.deepEqual(wild.steps[0].output, {
    kind: "image",
    artifactId: artifacts.saves[0].id,
    mime: "image/svg+xml",
    name: "poster.svg",
    width: 4096,
    height: 4096,
    seed: 0,
  });
  assert.deepEqual(wild.output, { kind: "image", artifactId: artifacts.saves[0].id, mime: "image/svg+xml", name: "poster.svg" });

  const plain = await waitFor(store, runner.startRun({ pipelineId: "pip_plain", inputs: {} }).id);
  assert.equal(plain.status, "succeeded", plain.error || "");
  const second = demoAdapter.calls.generate[1];
  assert.equal(second.width, 768);
  assert.equal(second.height, 512);
  assert.equal(second.steps, 20);
  assert.equal(second.seed, 0, "a negative seed other than -1 is clamped into range");
  assert.equal(artifacts.saves[1].width, 768);
  assert.equal(artifacts.saves[1].height, 512);
  assert.equal(plain.steps[0].output.seed, second.seed);
  assert.equal(plain.steps[0].output.width, 768);
  assert.equal(plain.steps[0].output.height, 512);
  assert.equal(plain.output.kind, "image");
});

test("model resolution caps explicit, configured and listed model ids at 80 characters", async () => {
  const longId = "L".repeat(100);
  const cappedId = "L".repeat(80);
  const runWith = async ({ stepModel, config, models }) => {
    const adapter = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
    const registry = createFakeRegistry({ adapters: { ollama: adapter }, models: { ollama: models || [] } });
    const store = createFakeStore({
      engines: [engine("eng_llm", "ollama", { config })],
      pipelines: [pipeline("pip_cap", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi", model: stepModel }])],
    });
    const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
    const run = await waitFor(store, runner.startRun({ pipelineId: "pip_cap", inputs: {} }).id);
    return { run, adapter };
  };

  const explicit = await runWith({ stepModel: longId, config: {}, models: [] });
  assert.equal(explicit.run.status, "succeeded", explicit.run.error || "");
  assert.equal(explicit.adapter.calls[0].model, cappedId);
  assert.equal(explicit.run.steps[0].model, cappedId);

  const configured = await runWith({ stepModel: "", config: { defaultModel: longId }, models: [] });
  assert.equal(configured.run.status, "succeeded", configured.run.error || "");
  assert.equal(configured.adapter.calls[0].model, cappedId);
  assert.equal(configured.run.steps[0].model, cappedId);

  const listed = await runWith({ stepModel: "auto", config: {}, models: [longId] });
  assert.equal(listed.run.status, "succeeded", listed.run.error || "");
  assert.equal(listed.adapter.calls[0].model, cappedId);
  assert.equal(listed.run.steps[0].model, cappedId);
});

test("demo mode can come from the registry alone: useDemo flag, useDemo factory or mode string", async () => {
  const demoIds = ["demo-text-1", "demo-whisper-1", "demo-speech-1", "demo-canvas-1"];
  const steps = [
    { id: "ask", type: "llm", title: "Ask", prompt: "Summarize {{inputs.note}}" },
    { id: "voice", type: "tts", title: "Say", text: "{{prev}}" },
    { id: "out", type: "output", title: "Out", value: "{{steps.voice.artifact}}" },
  ];
  const variants = [
    { opts: { adapters: { demo: createDemo() } }, extra: { useDemo: true } },
    { opts: {}, extra: { useDemo: () => createDemo() } },
    { opts: { adapters: { demo: createDemo() } }, extra: { mode: "demo" } },
    // A union model list in a different order still resolves the demo model for each capability.
    { opts: { adapters: { demo: createDemo() }, models: { demo: demoIds.slice().reverse() } }, extra: { mode: "demo" } },
  ];
  for (const { opts, extra } of variants) {
    const store = createFakeStore({ pipelines: [pipeline("pip_flag", steps)] });
    const artifacts = createFakeArtifacts();
    const registry = Object.assign(createFakeRegistry(opts), extra);
    const runner = createRunner({ store, artifacts, registry, emit: () => {} });
    const run = await waitFor(store, runner.startRun({ pipelineId: "pip_flag", inputs: { note: "the bench is tidy" } }).id);
    assert.equal(run.status, "succeeded", run.error || "");
    assert.equal(run.steps[0].engine, "demo");
    assert.equal(run.steps[0].model, "demo-text-1");
    assert.equal(run.steps[1].engine, "demo");
    assert.equal(run.steps[1].model, "demo-speech-1");
    assert.equal(run.steps[1].output.kind, "audio");
    assert.equal(run.output.kind, "audio");
    assert.equal(run.output.artifactId, artifacts.saves[0].id);
  }
});

test("model fallback order: registry.getModelIds, then registry.listModels, then adapter.listModels", async () => {
  const runWith = async (registry) => {
    const store = createFakeStore({
      engines: [engine("eng_llm", "ollama")],
      pipelines: [pipeline("pip_m", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }])],
    });
    const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
    return waitFor(store, runner.startRun({ pipelineId: "pip_m", inputs: {} }).id);
  };

  // 1. A registry model cache is asked first and skips refreshEngine entirely.
  const cachedAdapter = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
  const cached = createFakeRegistry({ adapters: { ollama: cachedAdapter }, models: { ollama: ["from-refresh"] } });
  const cacheCalls = [];
  cached.getModelIds = async (eng, capability) => {
    cacheCalls.push([eng.id, capability]);
    return ["from-cache", "second-choice"];
  };
  cached.listModels = async () => {
    throw new Error("listModels should not be called when the cache answers");
  };
  const fromCache = await runWith(cached);
  assert.equal(fromCache.status, "succeeded", fromCache.error || "");
  assert.equal(cachedAdapter.calls[0].model, "from-cache");
  assert.equal(fromCache.steps[0].model, "from-cache");
  assert.deepEqual(cacheCalls, [["eng_llm", "llm"]]);
  assert.equal(cached.refreshCalls.length, 0);

  // 2. A failing cache lookup falls through; registry.listModels answers when refresh has nothing.
  const listedAdapter = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
  const listed = createFakeRegistry({ adapters: { ollama: listedAdapter }, models: {} });
  listed.getModelIds = async () => {
    throw new Error("cache unavailable");
  };
  const listCalls = [];
  listed.listModels = async (eng, capability) => {
    listCalls.push([eng.id, capability]);
    return { models: [{ id: "from-registry-list" }] };
  };
  const fromList = await runWith(listed);
  assert.equal(fromList.status, "succeeded", fromList.error || "");
  assert.equal(listedAdapter.calls[0].model, "from-registry-list");
  assert.equal(fromList.steps[0].model, "from-registry-list");
  assert.equal(listed.refreshCalls.length, 1);
  assert.deepEqual(listCalls, [["eng_llm", "llm"]]);

  // 3. Without registry lookups the adapter's own listModels is the last resort.
  const directAdapter = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
  const directCalls = [];
  directAdapter.listModels = async (eng, capability) => {
    directCalls.push([eng.id, capability]);
    return { models: ["from-adapter-list"] };
  };
  const direct = createFakeRegistry({ adapters: { ollama: directAdapter }, models: {} });
  const fromAdapter = await runWith(direct);
  assert.equal(fromAdapter.status, "succeeded", fromAdapter.error || "");
  assert.equal(directAdapter.calls[0].model, "from-adapter-list");
  assert.equal(direct.refreshCalls.length, 1);
  assert.deepEqual(directCalls, [["eng_llm", "llm"]]);

  // 4. When every lookup comes up empty the cache error is surfaced without a stack.
  const emptyAdapter = makeAdapter({ chat: () => ({ text: "never", model: "never" }) });
  const empty = createFakeRegistry({ adapters: { ollama: emptyAdapter }, models: {} });
  empty.getModelIds = async () => {
    throw new Error("cache unavailable");
  };
  const nothing = await runWith(empty);
  assert.equal(nothing.status, "failed");
  assert.match(nothing.error, /no model/i);
  assert.match(nothing.error, /cache unavailable/);
  assert.doesNotMatch(nothing.error, /\n\s+at\s/);
  assert.equal(emptyAdapter.calls.length, 0);
  assert.equal(nothing.steps[0].status, "failed");
  assert.equal(nothing.steps[0].error, nothing.error);
});

test("real store, artifacts, registry and starters: every starter runs to completion in demo mode", async (t) => {
  let createStore;
  try {
    ({ createStore } = require("../src/store.js"));
  } catch {
    t.skip("src/store.js is not available");
    return;
  }
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { createArtifacts } = require("../src/artifacts.js");
  const registry = require("../src/engines/registry.js");
  const { starters } = require("../src/starters.js");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-runner-"));
  const store = createStore({ dbPath: path.join(dir, "jackfield.db") });
  try {
    const artifacts = createArtifacts({ dataDir: dir, store });
    store.seedIfEmpty(starters());
    store.addEngine({ kind: "demo", name: "Demo engines", url: "", config: {} });
    const audio = artifacts.saveUpload({ buffer: Buffer.alloc(32000, 1), mime: "audio/wav", name: "memo.wav" });
    const picture = artifacts.saveUpload({ buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), mime: "image/svg+xml", name: "pic.svg" });
    const emitted = [];
    const runner = createRunner({ store, artifacts, registry, demo: true, emit: (run) => emitted.push(run) });

    const pipelines = store.listPipelines();
    assert.equal(pipelines.length, 5);
    for (const p of pipelines) {
      const inputs = {};
      for (const input of p.inputs || []) {
        if (input.type === "audio") inputs[input.key] = audio.id;
        else if (input.type === "image") inputs[input.key] = picture.id;
        else inputs[input.key] = input.default || "A quick note about patch cables and local models";
      }
      const before = emitted.length;
      const started = runner.startRun({ pipelineId: p.id, inputs });
      assert.equal(started.status, "queued");
      const run = await waitFor(store, started.id);
      assert.equal(run.status, "succeeded", `${p.name}: ${run.error || ""}`);
      assert.ok(run.steps.every((s) => s.status === "done"), p.name);
      assert.ok(run.steps.filter((s) => s.type !== "template" && s.type !== "output").every((s) => s.engine === "demo" && /^demo-/.test(s.model)), p.name);
      assert.ok(run.output && (run.output.kind === "text" ? typeof run.output.text === "string" && run.output.text.length > 0 : typeof run.output.artifactId === "string"), p.name);
      if (run.output.kind !== "text") {
        const saved = artifacts.read(run.output.artifactId);
        assert.ok(saved && Buffer.isBuffer(saved.buffer) && saved.buffer.length > 0, p.name);
      }
      assert.equal(typeof run.durationMs, "number");
      assert.ok(run.steps.every((s) => typeof s.durationMs === "number"));
      const events = emitted.slice(before);
      assert.equal(events[0].status, "queued");
      assert.equal(events[events.length - 1].status, "succeeded");
      assert.equal(store.getRun(run.id).status, "succeeded");
    }
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("engine-returned mime types are folded onto canonical media types per artifact kind", async () => {
  const audioByText = { html: "text/html", alias: "Audio/X-WAV; codecs=1", ogg: "audio/ogg", opus: "audio/opus", junk: "audio/../../evil", none: undefined };
  const imageByPrompt = { html: "text/html; charset=utf-8", jpg: "image/jpg", webp: "image/webp", junk: "application/octet-stream", none: null };
  const tts = makeAdapter({
    speak: (args) => ({ audio: Buffer.from("RIFF-audio"), mime: audioByText[args.text] }),
  });
  const image = makeAdapter({
    generate: (args) => ({ image: Buffer.from("<svg/>"), mime: imageByPrompt[args.prompt], width: args.width, height: args.height, seed: args.seed }),
  });
  const store = createFakeStore({
    engines: [engine("eng_tts", "tts", { config: { defaultModel: "kokoro" } }), engine("eng_img", "a1111", { config: { defaultModel: "sd" } })],
    pipelines: [
      ...Object.keys(audioByText).map((k) => pipeline("pip_a_" + k, [{ id: "voice", type: "tts", title: "Say", text: k }])),
      ...Object.keys(imageByPrompt).map((k) => pipeline("pip_i_" + k, [{ id: "pic", type: "image", title: "Draw", prompt: k }])),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({ store, artifacts, registry: createFakeRegistry({ adapters: { tts, a1111: image } }), demo: false, emit: () => {} });

  const expectedAudio = { html: ["audio/wav", "voice.wav"], alias: ["audio/wav", "voice.wav"], ogg: ["audio/ogg", "voice.ogg"], opus: ["audio/opus", "voice.opus"], junk: ["audio/wav", "voice.wav"], none: ["audio/wav", "voice.wav"] };
  for (const [k, [mime, name]] of Object.entries(expectedAudio)) {
    const run = await waitFor(store, runner.startRun({ pipelineId: "pip_a_" + k, inputs: {} }).id);
    assert.equal(run.status, "succeeded", `${k}: ${run.error || ""}`);
    const saved = artifacts.saves[artifacts.saves.length - 1];
    assert.equal(saved.kind, "audio", k);
    assert.equal(saved.mime, mime, k);
    assert.equal(saved.name, name, k);
    assert.equal(run.steps[0].output.mime, mime, k);
    assert.equal(run.steps[0].output.name, name, k);
    assert.equal(run.output.mime, mime, k);
  }

  const expectedImage = { html: ["image/png", "pic.png"], jpg: ["image/jpeg", "pic.jpg"], webp: ["image/webp", "pic.webp"], junk: ["image/png", "pic.png"], none: ["image/png", "pic.png"] };
  for (const [k, [mime, name]] of Object.entries(expectedImage)) {
    const run = await waitFor(store, runner.startRun({ pipelineId: "pip_i_" + k, inputs: {} }).id);
    assert.equal(run.status, "succeeded", `${k}: ${run.error || ""}`);
    const saved = artifacts.saves[artifacts.saves.length - 1];
    assert.equal(saved.kind, "image", k);
    assert.equal(saved.mime, mime, k);
    assert.equal(saved.name, name, k);
    assert.equal(run.steps[0].output.mime, mime, k);
    assert.equal(run.steps[0].output.name, name, k);
    assert.equal(run.output.mime, mime, k);
  }
});

test("model resolution treats auto (any case) as unset for step.model and engine.config.defaultModel", async () => {
  const adapter = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: " AUTO " } })],
    pipelines: [pipeline("pip_auto_step", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi", model: " Auto " }])],
  });
  const registry = createFakeRegistry({ adapters: { ollama: adapter }, models: { ollama: ["listed-first"] } });
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });

  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_auto_step", inputs: {} }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(run.steps[0].model, "listed-first");
  assert.equal(adapter.calls[0].model, "listed-first");
});

test("image steps fail on an empty prompt and prefer step.workflowJson over engine config", async () => {
  const adapter = makeAdapter({
    generate: (args) => ({ image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: args.width, height: args.height, seed: args.seed }),
  });
  const store = createFakeStore({
    engines: [engine("eng_img", "a1111", { config: { defaultModel: "sd", workflowJson: '{"engine":true}' } })],
    pipelines: [
      pipeline("pip_empty", [{ id: "poster", type: "image", title: "Paint", prompt: "{{inputs.missing}}", width: 640, height: 480 }]),
      pipeline("pip_step_wf", [{ id: "poster", type: "image", title: "Paint", prompt: "a bench", workflowJson: '{"step":true}' }]),
      pipeline("pip_engine_wf", [{ id: "poster", type: "image", title: "Paint", prompt: "a bench" }]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { a1111: adapter } }),
    demo: false,
    emit: () => {},
  });

  const empty = await waitFor(store, runner.startRun({ pipelineId: "pip_empty", inputs: {} }).id);
  assert.equal(empty.status, "failed");
  assert.equal(empty.steps[0].status, "failed");
  assert.equal(empty.steps[0].error, "Nothing to draw.");
  assert.equal(empty.error, "Nothing to draw.");
  assert.equal(adapter.calls.length, 0, "the image engine must not be called without a prompt");

  const stepWf = await waitFor(store, runner.startRun({ pipelineId: "pip_step_wf", inputs: {} }).id);
  assert.equal(stepWf.status, "succeeded", stepWf.error || "");
  assert.equal(adapter.calls[0].workflowJson, '{"step":true}');
  assert.equal(adapter.calls[0].width, 768);
  assert.equal(adapter.calls[0].height, 512);
  assert.equal(adapter.calls[0].steps, 20);

  const engineWf = await waitFor(store, runner.startRun({ pipelineId: "pip_engine_wf", inputs: {} }).id);
  assert.equal(engineWf.status, "succeeded", engineWf.error || "");
  assert.equal(adapter.calls[1].workflowJson, '{"engine":true}');
});

test("stt fails clearly for a missing or non-audio artifact without calling the engine", async () => {
  const adapter = makeAdapter({ transcribe: () => ({ text: "should not run", model: "whisper-1" }) });
  const artifacts = createFakeArtifacts({
    art_pic: { buffer: Buffer.from("<svg/>"), mime: "image/svg+xml", name: "pic.svg" },
    art_txt: { buffer: Buffer.from("hello"), mime: "text/plain", name: "note.txt" },
  });
  const store = createFakeStore({
    engines: [engine("eng_stt", "stt", { config: { defaultModel: "whisper-1" } })],
    pipelines: [
      pipeline("pip_missing", [
        { id: "hear", type: "stt", title: "Hear", audio: "art_does_not_exist" },
        { id: "after", type: "template", title: "After", template: "never" },
      ]),
      pipeline("pip_pic", [{ id: "hear", type: "stt", title: "Hear", audio: "art_pic" }]),
      pipeline("pip_txt", [{ id: "hear", type: "stt", title: "Hear", audio: "art_txt" }]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({ adapters: { stt: adapter } }),
    demo: false,
    emit: () => {},
  });

  const missing = await waitFor(store, runner.startRun({ pipelineId: "pip_missing", inputs: {} }).id);
  assert.equal(missing.status, "failed");
  assert.equal(missing.error, 'Audio artifact "art_does_not_exist" was not found.');
  assert.deepEqual(missing.steps.map((s) => s.status), ["failed", "skipped"]);

  const pic = await waitFor(store, runner.startRun({ pipelineId: "pip_pic", inputs: {} }).id);
  assert.equal(pic.status, "failed");
  assert.equal(pic.error, 'Artifact "art_pic" is not audio (image/svg+xml).');

  const txt = await waitFor(store, runner.startRun({ pipelineId: "pip_txt", inputs: {} }).id);
  assert.equal(txt.status, "failed");
  assert.equal(txt.error, 'Artifact "art_txt" is not audio (text/plain).');
  assert.equal(adapter.calls.length, 0);
});

test("cancel returns false for unknown, finished and already-cancelled runs", async () => {
  const adapter = makeAdapter({ chat: () => ({ text: "ok", model: "m" }) });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [pipeline("pip_one", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }])],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: () => {},
  });

  assert.equal(runner.cancel("run_missing"), false);
  assert.equal(runner.cancel(""), false);
  assert.equal(runner.cancel(undefined), false);

  const done = await waitFor(store, runner.startRun({ pipelineId: "pip_one", inputs: {} }).id);
  assert.equal(done.status, "succeeded");
  assert.equal(runner.cancel(done.id), false);

  const queued = runner.startRun({ pipelineId: "pip_one", inputs: {} });
  assert.equal(runner.cancel(queued.id), true);
  assert.equal(runner.cancel(queued.id), false);
  const cancelled = await waitFor(store, queued.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.steps[0].status, "cancelled");
});

test("cancel from inside emit on the run-running and step-running transitions stops before the engine call", async () => {
  for (const target of ["running:pending,pending", "running:running,pending"]) {
    const adapter = makeAdapter({ chat: () => ({ text: "late", model: "m" }) });
    const store = createFakeStore({
      engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
      pipelines: [
        pipeline("pip_emit_cancel", [
          { id: "first", type: "llm", title: "First", prompt: "one" },
          { id: "second", type: "llm", title: "Second", prompt: "two" },
        ]),
      ],
    });
    const emitted = [];
    const cancelResults = [];
    let runner;
    runner = createRunner({
      store,
      artifacts: createFakeArtifacts(),
      registry: createFakeRegistry({ adapters: { ollama: adapter } }),
      demo: false,
      emit: (run) => {
        emitted.push(run);
        const shape = `${run.status}:${run.steps.map((s) => s.status).join(",")}`;
        if (shape === target) cancelResults.push(runner.cancel(run.id));
      },
    });
    const started = runner.startRun({ pipelineId: "pip_emit_cancel", inputs: {} });
    const run = await waitFor(store, started.id);

    assert.deepEqual(cancelResults, [true], target);
    assert.equal(run.status, "cancelled", target);
    assert.equal(run.error, null, target);
    assert.equal(run.output, null, target);
    assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled"], target);
    assert.equal(adapter.calls.length, 0, `${target}: no engine call may start after the cancel`);
    assert.equal(run.steps[1].startedAt, null, target);
    assert.equal(run.steps[1].endedAt, null, target);
    assert.equal(typeof run.durationMs, "number", target);
    assert.equal(typeof run.endedAt, "string", target);
    const last = emitted[emitted.length - 1];
    assert.equal(last.status, "cancelled", target);
    assert.deepEqual(store.getRun(started.id), last, target);
    assert.deepEqual(
      emitted.map((e) => `${e.status}:${e.steps.map((s) => s.status).join(",")}`),
      target === "running:pending,pending"
        ? ["queued:pending,pending", "running:pending,pending", "cancelled:cancelled,cancelled"]
        : ["queued:pending,pending", "running:pending,pending", "running:running,pending", "cancelled:cancelled,cancelled"]
    );
  }
});

test("cancel while queued records no start time, zero duration and exactly one persisted update", async () => {
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_queued_cancel", [
        { id: "first", type: "template", title: "First", template: "one" },
        { id: "second", type: "template", title: "Second", template: "two" },
      ]),
    ],
  });
  const emitted = [];
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry(),
    demo: false,
    emit: (run) => emitted.push(run),
  });
  const started = runner.startRun({ pipelineId: "pip_queued_cancel", inputs: {} });
  assert.equal(started.status, "queued");
  assert.deepEqual(store.updates, []);
  assert.equal(runner.cancel(started.id), true);

  const run = await waitFor(store, started.id);
  assert.equal(run.status, "cancelled");
  assert.equal(run.error, null);
  assert.equal(run.output, null);
  assert.equal(run.createdAt, started.createdAt);
  assert.equal(run.startedAt, null, "a run cancelled before it started never gets a start time");
  assert.equal(new Date(run.endedAt).toISOString(), run.endedAt);
  assert.equal(run.durationMs, 0);
  for (const step of run.steps) {
    assert.equal(step.status, "cancelled");
    assert.equal(step.engine, null);
    assert.equal(step.model, null);
    assert.equal(step.startedAt, null);
    assert.equal(step.endedAt, null);
    assert.equal(step.durationMs, null);
    assert.equal(step.error, null);
    assert.equal(step.output, null);
  }
  assert.equal(store.updates.length, 1, "only the queued → cancelled transition is written");
  assert.equal(store.updates[0].patch.status, "cancelled");
  assert.deepEqual(emitted.map((e) => e.status), ["queued", "cancelled"]);
  assert.deepEqual(store.getRun(started.id), emitted[emitted.length - 1], "the cancelled emit carries the persisted run");

  await sleep(15);
  assert.equal(store.updates.length, 1, "the scheduled execution must not touch the run after cancellation");
  assert.equal(store.getRun(started.id).status, "cancelled");
});

test("output step passes artifacts through single refs only: whitespace, prev.artifact and whole-step refs", async () => {
  const demoAdapter = makeDemoAdapter();
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_refs", [
        { id: "note", type: "template", title: "Note", template: "hello" },
        { id: "voice", type: "tts", title: "Say", text: "{{prev}}" },
        { id: "o1", type: "output", title: "Padded ref", value: " {{steps.voice.artifact}}\n" },
        { id: "o2", type: "output", title: "Prev artifact", value: "{{prev.artifact}}" },
        { id: "o3", type: "output", title: "Step text", value: "{{steps.voice.text}}" },
        { id: "o4", type: "output", title: "Repeated ref", value: "{{steps.voice.artifact}} {{steps.voice.artifact}}" },
        { id: "o5", type: "output", title: "Template step", value: "{{steps.note}}" },
        { id: "o6", type: "output", title: "Whole step", value: "{{steps.voice}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry(),
    demo: demoAdapter,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_refs", inputs: {} }).id);

  assert.equal(run.status, "succeeded", run.error || "");
  const artifactId = artifacts.saves[0].id;
  const artifactOut = { kind: "audio", artifactId, mime: "audio/wav", name: "voice.wav" };
  assert.deepEqual(run.steps[2].output, artifactOut, "a single ref padded with whitespace still passes the artifact through");
  assert.deepEqual(run.steps[3].output, artifactOut, "prev.artifact names the previous output step's artifact");
  assert.deepEqual(run.steps[4].output, { kind: "text", text: "hello" }, "steps.<id>.text is always text");
  assert.deepEqual(run.steps[5].output, { kind: "text", text: `${artifactId} ${artifactId}` }, "two refs render as text");
  assert.deepEqual(run.steps[6].output, { kind: "text", text: "hello" }, "steps.<id> without an artifact renders text");
  assert.deepEqual(run.steps[7].output, artifactOut, "a whole-step ref to an artifact output passes it through");
  assert.deepEqual(run.output, artifactOut, "the last output step wins");
  assert.equal(artifacts.saves.length, 1, "passing artifacts through never saves copies");
});

test("every emit carries the freshly persisted run as an isolated copy, including the failure transition", async () => {
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [
      pipeline("pip_emit_persist", [
        { id: "ask", type: "llm", title: "Ask", prompt: "hi" },
        { id: "after", type: "template", title: "After", template: "never" },
      ]),
    ],
  });
  const snapshots = [];
  const adapter = makeAdapter({
    chat: () => {
      throw new Error("engine said no");
    },
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: (run) => snapshots.push({ run, stored: store.getRun(run.id) }),
  });
  const started = runner.startRun({ pipelineId: "pip_emit_persist", inputs: {} });
  const run = await waitFor(store, started.id);

  assert.equal(run.status, "failed");
  assert.equal(run.error, "engine said no");
  assert.deepEqual(
    snapshots.map((s) => `${s.run.status}:${s.run.steps.map((x) => x.status).join(",")}`),
    ["queued:pending,pending", "running:pending,pending", "running:running,pending", "failed:failed,skipped"]
  );
  for (const snap of snapshots) {
    assert.deepEqual(snap.stored, snap.run, "the store must already hold the state that is emitted");
  }
  assert.equal(store.updates.length, 3, "running, step running, and the terminal failure are each persisted once");
  assert.deepEqual(store.updates.map((u) => u.patch.status), ["running", "running", "failed"]);

  // Emitted objects are snapshots: mutating or keeping an early one never rewrites history.
  snapshots[0].run.status = "mutated";
  snapshots[0].run.steps[0].status = "mutated";
  const persisted = store.getRun(started.id);
  assert.equal(persisted.status, "failed");
  assert.deepEqual(persisted, snapshots[snapshots.length - 1].run);
  assert.equal(snapshots[1].run.status, "running");
});

test("tts → stt → image chaining: steps.<id>.artifact feeds stt, prev feeds the image prompt and output {{prev}} passes the image through", async () => {
  const audioBytes = Buffer.from("RIFF-generated-voice");
  const spoken = [];
  const ttsAdapter = makeAdapter({
    speak: (args) => {
      spoken.push(args.text);
      return { audio: audioBytes, mime: "audio/wav", model: "voice-1" };
    },
  });
  const sttAdapter = makeAdapter({ transcribe: () => ({ text: "Hello Ada", model: "whisper-1" }) });
  const imageCalls = [];
  const imageAdapter = makeAdapter({
    generate: (args) => {
      imageCalls.push(args);
      return { image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: args.width, height: args.height, seed: args.seed };
    },
  });
  const store = createFakeStore({
    engines: [
      engine("eng_tts", "tts", { config: { defaultModel: "voice-1" } }),
      engine("eng_stt", "stt", { config: { defaultModel: "whisper-1" } }),
      engine("eng_img", "a1111", { config: { defaultModel: "sd-1" } }),
    ],
    pipelines: [
      pipeline("pip_media_roundtrip", [
        { id: "voice", type: "tts", title: "Say", text: "Hello {{inputs.name}}" },
        { id: "hear", type: "stt", title: "Hear", audio: "{{steps.voice.artifact}}", language: "en" },
        { id: "poster", type: "image", title: "Paint", prompt: "{{prev}}", width: 320, height: 200, seed: 7 },
        { id: "out", type: "output", title: "Out", value: "{{prev}}" },
      ]),
    ],
  });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({ adapters: { tts: ttsAdapter, stt: sttAdapter, a1111: imageAdapter } }),
    demo: false,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_media_roundtrip", inputs: { name: "Ada" } }).id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.deepEqual(spoken, ["Hello Ada"]);
  assert.equal(artifacts.saves.length, 2);
  const [audioSave, imageSave] = artifacts.saves;
  assert.equal(audioSave.kind, "audio");
  assert.equal(audioSave.name, "voice.wav");
  assert.equal(audioSave.stepId, "voice");

  // stt received the freshly saved audio artifact through {{steps.voice.artifact}}.
  assert.equal(sttAdapter.calls.length, 1);
  assert.equal(sttAdapter.calls[0].file.buffer, audioBytes);
  assert.equal(sttAdapter.calls[0].file.filename, "voice.wav");
  assert.equal(sttAdapter.calls[0].file.mime, "audio/wav");
  assert.equal(sttAdapter.calls[0].language, "en");
  assert.equal(sttAdapter.calls[0].model, "whisper-1");

  // The image prompt defaulted through {{prev}} to the transcript text.
  assert.equal(imageCalls.length, 1);
  assert.equal(imageCalls[0].prompt, "Hello Ada");
  assert.equal(imageCalls[0].negative, "");
  assert.equal(imageCalls[0].width, 320);
  assert.equal(imageCalls[0].height, 200);
  assert.equal(imageCalls[0].seed, 7);
  assert.equal(imageSave.kind, "image");
  assert.equal(imageSave.name, "poster.svg");
  assert.equal(imageSave.width, 320);
  assert.equal(imageSave.height, 200);

  // A bare {{prev}} output after an artifact step passes the artifact through without copying it.
  const expected = { kind: "image", artifactId: imageSave.id, mime: "image/svg+xml", name: "poster.svg" };
  assert.equal(run.steps[1].output.text, "Hello Ada");
  assert.equal(run.steps[1].output.model, "whisper-1");
  assert.equal(run.steps[1].output.artifactId, undefined, "stt output is text, not an artifact");
  assert.deepEqual(run.steps[3].output, expected);
  assert.deepEqual(run.output, expected);
  assert.equal(artifacts.saves.length, 2, "passing the artifact through must not save another copy");
});

test("llm steps use the default title and adapter defaults (temperature 0.7, maxTokens 1024), while 0 is kept explicit", async () => {
  const adapter = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [
      pipeline("pip_defaults", [
        { id: "ask", type: "llm", prompt: "hi" },
        { id: "precise", type: "llm", title: "Precise", system: "", prompt: "again", temperature: 0, maxTokens: 16 },
      ]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_defaults" }).id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.deepEqual(run.inputs, {}, "omitted inputs are stored as an empty object");
  assert.deepEqual(run.steps.map((s) => s.title), ["Language model", "Precise"]);
  assert.equal(adapter.calls.length, 2);
  assert.equal(adapter.calls[0].system, "");
  assert.equal(adapter.calls[0].prompt, "hi");
  assert.equal(adapter.calls[0].temperature, 0.7);
  assert.equal(adapter.calls[0].maxTokens, 1024);
  assert.equal(adapter.calls[1].system, "");
  assert.equal(adapter.calls[1].temperature, 0, "temperature 0 must not fall back to the default");
  assert.equal(adapter.calls[1].maxTokens, 16);
});

test("error trimming: 400 chars are kept as-is, longer errors end in ... at exactly 400 and stack lines vanish", async () => {
  const adapter = makeAdapter({
    chat: (args) => {
      if (args.prompt === "string") throw "string boom\n    at hidden (/home/me/x.js:1:1)";
      throw new Error(args.prompt);
    },
  });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [pipeline("pip_err", [{ id: "ask", type: "llm", title: "Ask", prompt: "{{inputs.k}}" }])],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: () => {},
  });

  const exact = "y".repeat(400);
  const kept = await waitFor(store, runner.startRun({ pipelineId: "pip_err", inputs: { k: exact } }).id);
  assert.equal(kept.status, "failed");
  assert.equal(kept.error, exact);
  assert.equal(kept.error.length, 400);

  const long = await waitFor(store, runner.startRun({ pipelineId: "pip_err", inputs: { k: "x".repeat(450) } }).id);
  assert.equal(long.status, "failed");
  assert.equal(long.error, "x".repeat(397) + "...");
  assert.equal(long.error.length, 400);
  assert.equal(long.steps[0].error, long.error);

  const thrown = await waitFor(store, runner.startRun({ pipelineId: "pip_err", inputs: { k: "string" } }).id);
  assert.equal(thrown.status, "failed");
  assert.equal(thrown.error, "string boom");
  assert.ok(!thrown.error.includes("hidden"));
});

test("error trimming never splits a surrogate pair at the 400-character boundary", async () => {
  const adapter = makeAdapter({
    chat: () => {
      throw new Error("e".repeat(396) + "\u{1F600}" + "tail");
    },
  });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "m" } })],
    pipelines: [pipeline("pip_emoji", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }])],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_emoji", inputs: {} }).id);
  assert.equal(run.status, "failed");
  assert.equal(run.error, "e".repeat(396) + "...");
  assert.ok(run.error.length <= 400);
  assert.ok(!/[\uD800-\uDFFF]/.test(run.error), "error must not end in a lone surrogate");
});

test("step and input ids that collide with Object.prototype stay ordinary context entries", async () => {
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_proto", [
        { id: "constructor", type: "template", title: "First", template: "first {{inputs.constructor}} {{inputs.toString}}" },
        { id: "__proto__", type: "template", title: "Second", template: "second {{prev}} / {{steps.constructor}}" },
        { id: "out", type: "output", title: "Out", value: "{{steps.__proto__}} | {{steps.constructor.text}} | {{steps.toString}}" },
      ]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry(),
    demo: false,
    emit: () => {},
  });
  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_proto", inputs: { constructor: "Ada" } }).id);

  assert.equal(run.status, "succeeded", run.error || "");
  assert.deepEqual(run.steps.map((s) => s.output.text), [
    "first Ada ",
    "second first Ada  / first Ada ",
    "second first Ada  / first Ada  | first Ada  | ",
  ]);
  assert.deepEqual(run.output, { kind: "text", text: "second first Ada  / first Ada  | first Ada  | " });
  assert.equal(Object.prototype.text, undefined);
});

test("an input named __proto__ is stored as an ordinary own string and renders like any other input", async () => {
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_proto_input", [
        { id: "first", type: "template", title: "First", template: "[{{inputs.__proto__}}] [{{inputs.constructor}}] [{{inputs.toString}}]" },
        { id: "out", type: "output", title: "Out", value: "{{prev}}" },
      ]),
    ],
  });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry(),
    demo: false,
    emit: () => {},
  });
  // JSON.parse creates a real own "__proto__" key, exactly like the request body parser does.
  const inputs = JSON.parse('{"__proto__":"kept","constructor":"Ada"}');
  const started = runner.startRun({ pipelineId: "pip_proto_input", inputs });
  assert.equal(Object.getPrototypeOf(started.inputs), Object.prototype);
  assert.deepEqual(Object.keys(started.inputs), ["__proto__", "constructor"]);
  assert.equal(Object.getOwnPropertyDescriptor(started.inputs, "__proto__").value, "kept");
  assert.equal(({}).kept, undefined);

  const run = await waitFor(store, started.id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.deepEqual(run.inputs, inputs);
  assert.equal(run.steps[0].output.text, "[kept] [Ada] []");
  assert.deepEqual(run.output, { kind: "text", text: "[kept] [Ada] []" });
  assert.equal(Object.getPrototypeOf(run.inputs), Object.prototype);
  assert.equal(Object.prototype.kept, undefined);
});

test("modelsFor answers with an empty list: status models from another capability are not used", async () => {
  const runWith = async (listModels) => {
    const adapter = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
    adapter.listModels = listModels;
    const store = createFakeStore({
      engines: [engine("eng_llm", "ollama")],
      pipelines: [pipeline("pip_m", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }])],
    });
    const registry = createFakeRegistry({ adapters: { ollama: adapter }, models: { ollama: ["demo-canvas-1", "other-capability-model"] } });
    registry.modelsFor = (status, capability) => (capability === "llm" ? [] : status.models.map((m) => m.id));
    const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
    return { run: await waitFor(store, runner.startRun({ pipelineId: "pip_m", inputs: {} }).id), adapter };
  };

  const fallback = await runWith(async () => ({ models: [{ id: "adapter-list-model" }] }));
  assert.equal(fallback.run.status, "succeeded", fallback.run.error || "");
  assert.equal(fallback.run.steps[0].model, "adapter-list-model");
  assert.equal(fallback.adapter.calls[0].model, "adapter-list-model");

  const emptyAdapterList = makeAdapter({ chat: () => ({ text: "never", model: "never" }) });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama")],
    pipelines: [pipeline("pip_m", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }])],
  });
  const registry = createFakeRegistry({ adapters: { ollama: emptyAdapterList }, models: { ollama: ["other-capability-model"] } });
  registry.modelsFor = () => [];
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
  const failed = await waitFor(store, runner.startRun({ pipelineId: "pip_m", inputs: {} }).id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /no model/i);
  assert.equal(emptyAdapterList.calls.length, 0, "the engine must not be called with another capability's model");
});

test("cancel from inside emit on the queued transition cancels at once: no step starts, nothing is saved", async () => {
  const adapter = makeAdapter({ chat: () => ({ text: "late", model: "m" }) });
  const artifacts = createFakeArtifacts();
  const store = createFakeStore({
    engines: [
      engine("eng_llm", "ollama", { config: { defaultModel: "m" } }),
      engine("eng_tts", "tts", { config: { defaultModel: "voice-1" } }),
    ],
    pipelines: [
      pipeline("pip_queued_emit_cancel", [
        { id: "first", type: "llm", title: "First", prompt: "one" },
        { id: "second", type: "tts", title: "Second", text: "two" },
      ]),
    ],
  });
  const emitted = [];
  const cancelResults = [];
  let runner;
  runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    now: () => Date.parse("2026-01-02T03:04:05.000Z"),
    emit: (run) => {
      emitted.push(run);
      if (run.status === "queued") cancelResults.push(runner.cancel(run.id));
    },
  });

  const started = runner.startRun({ pipelineId: "pip_queued_emit_cancel", inputs: {} });
  assert.deepEqual(cancelResults, [true]);
  assert.equal(started.status, "cancelled", "startRun returns the fresh cancelled row when the queued emit cancelled it");
  assert.deepEqual(started.steps.map((s) => s.status), ["cancelled", "cancelled"]);
  assert.equal(started.startedAt, null);
  assert.equal(typeof started.endedAt, "string");
  assert.equal(started.durationMs, 0);

  await sleep(20);
  const run = store.getRun(started.id);
  assert.equal(run.status, "cancelled");
  assert.equal(run.startedAt, null);
  assert.equal(run.error, null);
  assert.equal(run.output, null);
  assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled"]);
  for (const step of run.steps) {
    assert.equal(step.startedAt, null);
    assert.equal(step.endedAt, null);
    assert.equal(step.durationMs, null);
    assert.equal(step.engine, null);
    assert.equal(step.model, null);
    assert.equal(step.output, null);
  }
  assert.equal(adapter.calls.length, 0, "no engine call may start after the queued cancel");
  assert.equal(artifacts.saves.length, 0, "no artifact may be saved after the queued cancel");
  assert.equal(store.updates.length, 1, "the queued cancel is persisted exactly once");
  assert.equal(runner.cancel(started.id), false, "an already cancelled run cannot be cancelled again");
  assert.deepEqual(
    emitted.map((e) => `${e.status}:${e.steps.map((s) => s.status).join(",")}`),
    ["queued:pending,pending", "cancelled:cancelled,cancelled"]
  );
  assert.deepEqual(emitted[emitted.length - 1], run);
});

test("cancel() finalizes persisted queued and running runs that are not active in this runner", () => {
  const store = createFakeStore();
  const emitted = [];
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry(),
    demo: false,
    now: () => Date.parse("2026-01-02T03:04:05.000Z"),
    emit: (run) => emitted.push(run),
  });
  const pendingStep = (id) => ({ id, type: "llm", title: id, status: "pending", engine: null, model: null, startedAt: null, endedAt: null, durationMs: null, error: null, output: null });
  const base = { pipelineId: "pip_x", pipelineName: "Persisted", inputs: {}, output: null, error: null, createdAt: "2026-01-01T00:00:00.000Z" };
  store.addRun({ ...base, id: "run_queued0001", status: "queued", startedAt: null, endedAt: null, durationMs: null, steps: [pendingStep("a"), pendingStep("b")] });
  store.addRun({
    ...base,
    id: "run_running001",
    status: "running",
    startedAt: "2026-01-02T03:04:04.000Z",
    endedAt: null,
    durationMs: null,
    steps: [
      { ...pendingStep("a"), status: "running", startedAt: "2026-01-02T03:04:04.250Z", engine: "ollama", model: "llama3" },
      pendingStep("b"),
    ],
  });
  store.addRun({ ...base, id: "run_done000001", status: "succeeded", startedAt: "2026-01-02T03:04:00.000Z", endedAt: "2026-01-02T03:04:01.000Z", durationMs: 1000, steps: [] });

  assert.equal(runner.cancel("run_queued0001"), true);
  const queued = store.getRun("run_queued0001");
  assert.equal(queued.status, "cancelled");
  assert.equal(queued.startedAt, null);
  assert.equal(queued.endedAt, "2026-01-02T03:04:05.000Z");
  assert.equal(queued.durationMs, 0);
  assert.equal(queued.error, null);
  assert.equal(queued.output, null);
  assert.deepEqual(queued.steps.map((s) => [s.status, s.endedAt, s.durationMs, s.error]), [
    ["cancelled", null, null, null],
    ["cancelled", null, null, null],
  ]);

  assert.equal(runner.cancel("run_running001"), true);
  const running = store.getRun("run_running001");
  assert.equal(running.status, "cancelled");
  assert.equal(running.error, null);
  assert.equal(running.output, null);
  assert.equal(running.endedAt, "2026-01-02T03:04:05.000Z");
  assert.equal(running.durationMs, 1000);
  assert.deepEqual(running.steps.map((s) => [s.status, s.startedAt, s.endedAt, s.durationMs]), [
    ["cancelled", "2026-01-02T03:04:04.250Z", "2026-01-02T03:04:05.000Z", 750],
    ["cancelled", null, null, null],
  ]);
  assert.equal(running.steps[0].engine, "ollama", "the engine that was running stays visible on the step");
  assert.equal(running.steps[0].model, "llama3");

  assert.equal(runner.cancel("run_queued0001"), false, "a finalized run cannot be cancelled again");
  assert.equal(runner.cancel("run_running001"), false);
  assert.equal(runner.cancel("run_done000001"), false, "a succeeded run is never rewritten");
  assert.equal(store.getRun("run_done000001").status, "succeeded");
  assert.equal(runner.cancel("run_missing001"), false);
  assert.deepEqual(emitted.map((e) => `${e.id}:${e.status}`), ["run_queued0001:cancelled", "run_running001:cancelled"]);
  assert.deepEqual(emitted[0], queued);
  assert.deepEqual(emitted[1], running);
});

test("a transient persistence failure mid-run fails the run cleanly and leaves the runner usable", async () => {
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "llama3" } })],
    pipelines: [pipeline("pip_flaky", [{ id: "one", type: "llm", prompt: "hi" }, { id: "two", type: "llm", prompt: "again" }])],
  });
  const realUpdate = store.updateRun.bind(store);
  let updates = 0;
  store.updateRun = (id, patch) => {
    updates += 1;
    if (updates === 2) throw new Error("disk is full");
    return realUpdate(id, patch);
  };
  const emitted = [];
  const adapter = makeAdapter({ chat: () => ({ text: "ok", model: "llama3" }) });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: (run) => emitted.push(run),
  });

  const started = runner.startRun({ pipelineId: "pip_flaky", inputs: {} });
  const failed = await waitFor(store, started.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "disk is full");
  assert.equal(failed.output, null);
  assert.deepEqual(failed.steps.map((s) => s.status), ["failed", "skipped"]);
  assert.equal(failed.steps[0].error, "disk is full");
  assert.equal(failed.steps[1].error, null);
  assert.equal(adapter.calls.length, 0, "the engine is not called after the step could not be persisted as running");
  assert.equal(runner.cancel(started.id), false, "the failed run is no longer active");
  assert.equal(emitted[emitted.length - 1].status, "failed");
  assert.deepEqual(emitted[emitted.length - 1], failed);

  // Once the store recovers, the runner keeps working and later runs complete normally.
  const second = runner.startRun({ pipelineId: "pip_flaky", inputs: {} });
  const done = await waitFor(store, second.id);
  assert.equal(done.status, "succeeded");
  assert.deepEqual(done.steps.map((s) => s.status), ["done", "done"]);
  assert.equal(done.output.text, "ok");
  assert.equal(adapter.calls.length, 2);
});
test("a persistence failure on the final transition records the run as failed instead of leaving it running", async () => {
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: { defaultModel: "llama3" } })],
    pipelines: [pipeline("pip_final", [{ id: "one", type: "llm", prompt: "hi" }, { id: "two", type: "llm", prompt: "again" }])],
  });
  const realUpdate = store.updateRun.bind(store);
  let updates = 0;
  store.updateRun = (id, patch) => {
    updates += 1;
    // 1 running, 2 step one running, 3 step one done, 4 step two running, 5 step two done,
    // 6 the final succeeded transition, 7 the failed transition written after the retry.
    if (updates === 6) throw new Error("disk is full");
    return realUpdate(id, patch);
  };
  const emitted = [];
  const adapter = makeAdapter({ chat: () => ({ text: "ok", model: "llama3" }) });
  const runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { ollama: adapter } }),
    demo: false,
    emit: (run) => emitted.push(run),
  });

  const started = runner.startRun({ pipelineId: "pip_final", inputs: {} });
  const failed = await waitFor(store, started.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "disk is full");
  assert.equal(failed.output, null);
  assert.ok(failed.endedAt && typeof failed.durationMs === "number");
  assert.deepEqual(failed.steps.map((s) => s.status), ["done", "done"]);
  assert.equal(adapter.calls.length, 2);
  assert.equal(emitted[emitted.length - 1].status, "failed");
  assert.deepEqual(emitted[emitted.length - 1], failed);
  assert.equal(runner.cancel(started.id), false, "the run was released after the failure was persisted");

  // Once the store recovers, the runner keeps working and later runs complete normally.
  const second = runner.startRun({ pipelineId: "pip_final", inputs: {} });
  const done = await waitFor(store, second.id);
  assert.equal(done.status, "succeeded");
  assert.deepEqual(done.steps.map((s) => s.status), ["done", "done"]);
  assert.equal(done.output.text, "ok");
  assert.equal(adapter.calls.length, 4);
});
test("engine.config.timeoutMs is forwarded to every engine call and omitted when unset", async () => {
  const llm = makeAdapter({ chat: (args) => ({ text: "ok", model: args.model }) });
  const stt = makeAdapter({ transcribe: (args) => ({ text: "heard", model: args.model }) });
  const tts = makeAdapter({ speak: (args) => ({ audio: Buffer.from("RIFF"), mime: "audio/wav", model: args.model }) });
  const image = makeAdapter({ generate: (args) => ({ image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: args.width, height: args.height, seed: args.seed }) });
  const store = createFakeStore({
    engines: [
      engine("eng_llm", "ollama", { config: { defaultModel: "llama3", timeoutMs: 45000 } }),
      engine("eng_stt", "stt", { config: { defaultModel: "whisper-1", timeoutMs: "90000" } }),
      engine("eng_tts", "tts", { config: { defaultModel: "tts-1" } }),
      engine("eng_img", "a1111", { config: { defaultModel: "sd", timeoutMs: 180000.9 } }),
    ],
    pipelines: [
      pipeline("pip_llm", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }]),
      pipeline("pip_stt", [{ id: "hear", type: "stt", title: "Hear", audio: "art_voice" }]),
      pipeline("pip_tts", [{ id: "voice", type: "tts", title: "Voice", text: "hello" }]),
      pipeline("pip_img", [{ id: "poster", type: "image", title: "Draw", prompt: "a bench" }]),
    ],
  });
  const artifacts = createFakeArtifacts({ art_voice: { buffer: Buffer.from("RIFF"), mime: "audio/wav", name: "memo.wav" } });
  const runner = createRunner({
    store,
    artifacts,
    registry: createFakeRegistry({ adapters: { ollama: llm, stt, tts, a1111: image } }),
    demo: false,
    emit: () => {},
  });

  for (const id of ["pip_llm", "pip_stt", "pip_tts", "pip_img"]) {
    const run = await waitFor(store, runner.startRun({ pipelineId: id, inputs: {} }).id);
    assert.equal(run.status, "succeeded", `${id}: ${run.error || ""}`);
  }
  assert.equal(llm.calls[0].timeoutMs, 45000);
  assert.equal(stt.calls[0].timeoutMs, 90000, "a numeric string from the engine config is coerced");
  assert.equal(image.calls[0].timeoutMs, 180000, "fractional values are floored for the image adapter");
  assert.ok(!("timeoutMs" in tts.calls[0]), "an engine without config.timeoutMs leaves the adapter default in place");
});

test("engine.config.timeoutMs junk is ignored and huge values clamp to the 32-bit timer ceiling", async () => {
  const image = makeAdapter({ generate: (args) => ({ image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: args.width, height: args.height, seed: args.seed }) });
  const badStore = createFakeStore({
    engines: [engine("eng_bad", "a1111", { config: { defaultModel: "sd", timeoutMs: -5 } })],
    pipelines: [pipeline("pip_img", [{ id: "poster", type: "image", title: "Draw", prompt: "a bench" }])],
  });
  const registry = createFakeRegistry({ adapters: { a1111: image } });
  const runner = createRunner({ store: badStore, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
  const first = await waitFor(badStore, runner.startRun({ pipelineId: "pip_img", inputs: {} }).id);
  assert.equal(first.status, "succeeded", first.error || "");
  assert.ok(!("timeoutMs" in image.calls[0]), "negative values fall back to the adapter default");

  const strStore = createFakeStore({
    engines: [engine("eng_str", "a1111", { config: { defaultModel: "sd", timeoutMs: "soon" } })],
    pipelines: [pipeline("pip_img", [{ id: "poster", type: "image", title: "Draw", prompt: "a bench" }])],
  });
  const strRunner = createRunner({ store: strStore, artifacts: createFakeArtifacts(), registry, demo: false, emit: () => {} });
  const second = await waitFor(strStore, strRunner.startRun({ pipelineId: "pip_img", inputs: {} }).id);
  assert.equal(second.status, "succeeded", second.error || "");
  assert.ok(!("timeoutMs" in image.calls[1]), "non-numeric values fall back to the adapter default");

  const huge = makeAdapter({ generate: (args) => ({ image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: args.width, height: args.height, seed: args.seed }) });
  const hugeStore = createFakeStore({
    engines: [engine("eng_huge", "a1111", { config: { defaultModel: "sd", timeoutMs: 1e12 } })],
    pipelines: [pipeline("pip_img", [{ id: "poster", type: "image", title: "Draw", prompt: "a bench" }])],
  });
  const hugeRunner = createRunner({
    store: hugeStore,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry({ adapters: { a1111: huge } }),
    demo: false,
    emit: () => {},
  });
  const third = await waitFor(hugeStore, hugeRunner.startRun({ pipelineId: "pip_img", inputs: {} }).id);
  assert.equal(third.status, "succeeded", third.error || "");
  assert.equal(huge.calls[0].timeoutMs, 2147483647);
});

test("image steps run without a resolved model when the image engine lists none; llm steps still require one", async () => {
  // Workflow-driven image engines (ComfyUI graphs without CheckpointLoaderSimple, A1111 installs
  // whose sd-models list is empty) generate fine without any model id, and generate() takes no
  // model. A missing model must not block the image step before the engine is called.
  const image = makeAdapter({
    generate: (args) => ({ image: Buffer.from("<svg/>"), mime: "image/svg+xml", width: args.width, height: args.height, seed: args.seed }),
  });
  const llm = makeAdapter({ chat: () => ({ text: "never", model: "never" }) });
  const store = createFakeStore({
    engines: [
      engine("eng_comfy", "comfyui", { config: {} }),
      engine("eng_llm", "ollama", { config: {} }),
    ],
    pipelines: [
      pipeline("pip_img_nomodel", [
        { id: "poster", type: "image", title: "Draw", prompt: "a quiet bench" },
        { id: "out", type: "output", title: "Out", value: "{{steps.poster.artifact}}" },
      ]),
      pipeline("pip_llm_nomodel", [{ id: "ask", type: "llm", title: "Ask", prompt: "hi" }]),
    ],
  });
  const registry = createFakeRegistry({ adapters: { comfyui: image, ollama: llm }, models: {} });
  const artifacts = createFakeArtifacts();
  const runner = createRunner({ store, artifacts, registry, demo: false, emit: () => {} });

  const run = await waitFor(store, runner.startRun({ pipelineId: "pip_img_nomodel", inputs: {} }).id);
  assert.equal(run.status, "succeeded", run.error || "");
  assert.equal(image.calls.length, 1);
  assert.equal(image.calls[0].model, "");
  assert.equal(image.calls[0].prompt, "a quiet bench");
  assert.equal(run.steps[0].engine, "comfyui");
  assert.equal(run.steps[0].model, null, "no model is invented for the image step");
  assert.equal(run.steps[0].status, "done");
  assert.equal(artifacts.saves.length, 1);
  assert.equal(artifacts.saves[0].width, 768);
  assert.equal(artifacts.saves[0].height, 512);
  assert.equal(run.output.kind, "image");
  assert.equal(run.output.artifactId, artifacts.saves[0].id);

  const text = await waitFor(store, runner.startRun({ pipelineId: "pip_llm_nomodel", inputs: {} }).id);
  assert.equal(text.status, "failed");
  assert.match(text.error, /^No model is available for engine "ollama engine"/);
  assert.equal(llm.calls.length, 0, "llm steps still refuse to run without a model");
});
test("cancel from inside emit on the last step's done transition marks the run cancelled", async () => {
  const store = createFakeStore({
    pipelines: [
      pipeline("pip_last_done", [
        { id: "write", type: "template", title: "Write", template: "hello {{inputs.name}}" },
        { id: "out", type: "output", title: "Out", value: "{{steps.write.text}}" },
      ]),
    ],
  });
  const emitted = [];
  const cancelResults = [];
  let runner;
  runner = createRunner({
    store,
    artifacts: createFakeArtifacts(),
    registry: createFakeRegistry(),
    demo: false,
    now: () => Date.parse("2026-02-03T04:05:06.000Z"),
    emit: (run) => {
      emitted.push(run);
      if (run.status === "running" && run.steps.length === 2 && run.steps.every((s) => s.status === "done")) {
        cancelResults.push(runner.cancel(run.id));
      }
    },
  });
  const started = runner.startRun({ pipelineId: "pip_last_done", inputs: { name: "Ada" } });
  const run = await waitFor(store, started.id);

  assert.deepEqual(cancelResults, [true], "the cancel lands while the run is still running");
  assert.equal(run.status, "cancelled");
  assert.equal(run.error, null);
  assert.equal(run.output, null, "a cancelled run has no output even when every step finished");
  assert.deepEqual(run.steps.map((s) => s.status), ["done", "done"]);
  assert.deepEqual(run.steps[1].output, { kind: "text", text: "hello Ada" });
  assert.equal(run.endedAt, "2026-02-03T04:05:06.000Z");
  assert.equal(run.durationMs, 0);
  assert.deepEqual(
    emitted.map((e) => `${e.status}:${e.steps.map((s) => s.status).join(",")}`),
    [
      "queued:pending,pending",
      "running:pending,pending",
      "running:running,pending",
      "running:done,pending",
      "running:done,running",
      "running:done,done",
      "cancelled:done,done",
    ]
  );
  assert.deepEqual(emitted[emitted.length - 1], run);
  assert.deepEqual(store.getRun(started.id), run);
  assert.equal(runner.cancel(started.id), false, "a cancelled run cannot be cancelled again");
});

test("cancel while a model lookup is pending skips the engine call and cancels the rest of the run", async () => {
  const adapter = makeAdapter({ chat: () => ({ text: "should not run", model: "llama3" }) });
  const store = createFakeStore({
    engines: [engine("eng_llm", "ollama", { config: {} })],
    pipelines: [
      pipeline("pip_model_lookup_cancel", [
        { id: "ask", type: "llm", title: "Ask", prompt: "hello" },
        { id: "out", type: "output", title: "Out", value: "{{steps.ask.text}}" },
      ]),
    ],
  });
  const registry = createFakeRegistry({ adapters: { ollama: adapter } });
  let lookupStarted;
  const startedLookup = new Promise((resolve) => {
    lookupStarted = resolve;
  });
  let releaseLookup;
  registry.refreshEngine = (eng) =>
    new Promise((resolve) => {
      lookupStarted(eng);
      releaseLookup = () => resolve({ online: true, models: [{ id: "llama3" }], checkedAt: new Date().toISOString(), error: null });
    });
  const emitted = [];
  const runner = createRunner({ store, artifacts: createFakeArtifacts(), registry, demo: false, emit: (run) => emitted.push(run) });

  const started = runner.startRun({ pipelineId: "pip_model_lookup_cancel", inputs: {} });
  const lookupEngine = await startedLookup;
  assert.equal(lookupEngine.kind, "ollama");
  const before = store.getRun(started.id);
  assert.equal(before.status, "running");
  assert.deepEqual(before.steps.map((s) => s.status), ["running", "pending"]);
  assert.equal(adapter.calls.length, 0);

  assert.equal(runner.cancel(started.id), true, "the cancel lands while the model lookup is in flight");
  releaseLookup();
  const run = await waitFor(store, started.id);

  assert.equal(adapter.calls.length, 0, "a cancelled run never reaches the engine after the lookup resolves");
  assert.equal(run.status, "cancelled");
  assert.equal(run.error, null);
  assert.equal(run.output, null);
  assert.deepEqual(run.steps.map((s) => s.status), ["cancelled", "cancelled"]);
  assert.equal(run.steps[0].engine, "ollama");
  assert.equal(run.steps[0].model, null, "no resolved model is recorded for a cancelled step");
  assert.equal(run.steps[0].output, null);
  assert.equal(typeof run.steps[0].startedAt, "string");
  assert.equal(typeof run.steps[0].endedAt, "string");
  assert.equal(typeof run.steps[0].durationMs, "number");
  assert.equal(run.steps[1].startedAt, null);
  assert.equal(run.steps[1].endedAt, null);
  assert.equal(run.steps[1].durationMs, null);
  assert.equal(run.steps[1].engine, null);
  assert.equal(run.steps[1].model, null);
  assert.equal(typeof run.endedAt, "string");
  assert.equal(typeof run.durationMs, "number");
  assert.equal(emitted[emitted.length - 1].status, "cancelled");
  assert.deepEqual(store.getRun(started.id), run);
  assert.equal(runner.cancel(started.id), false);
});
