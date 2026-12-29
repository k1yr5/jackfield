"use strict";

// Strict JSON types on pipeline writes: wrong-typed step/input fields are refused with 400
// instead of being coerced (qa-api F-09). Each refused write must leave stored pipelines untouched.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createJackfield } = require("../src/server.js");

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const base = () => ({ name: "Strict types", steps: [{ id: "out", type: "output", value: "hi" }] });

test("POST /api/pipelines refuses wrong JSON types instead of coercing them", { timeout: 30000 }, async () => {
  const dir = tempDir("jf-validation-types-");
  const app = createJackfield({ demo: true, port: 0, host: "127.0.0.1", dataDir: dir, token: null });
  try {
    const { port } = await app.start();
    const url = `http://127.0.0.1:${port}/api/pipelines`;
    const post = (body) =>
      fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const list = async () => (await (await fetch(url)).json()).pipelines;
    const before = await list();
    const starter = before.find((p) => p.builtin);
    assert.ok(starter, "a builtin starter pipeline is seeded");

    const cases = [
      ["non-string input key", { ...base(), inputs: [{ key: null }] }, /key must match/],
      ["numeric input key", { ...base(), inputs: [{ key: 7 }] }, /key must match/],
      ["string required flag", { ...base(), inputs: [{ key: "a", required: "false" }] }, /required must be true or false/],
      ["numeric required flag", { ...base(), inputs: [{ key: "a", required: 1 }] }, /required must be true or false/],
      ["non-string input label", { ...base(), inputs: [{ key: "a", label: 5 }] }, /label must be text/],
      ["non-string input default", { ...base(), inputs: [{ key: "a", default: 5 }] }, /default must be text/],
      ["numeric step id", { name: "Strict types", steps: [{ id: 12, type: "output" }] }, /id must match/],
      ["null step id", { name: "Strict types", steps: [{ id: null, type: "output" }] }, /id must match/],
      ["boolean temperature", { name: "Strict types", steps: [{ id: "a", type: "llm", temperature: true }] }, /temperature must be a number/],
      ["string temperature", { name: "Strict types", steps: [{ id: "a", type: "llm", temperature: "1.5" }] }, /temperature must be a number/],
      ["string maxTokens", { name: "Strict types", steps: [{ id: "a", type: "llm", maxTokens: "8" }] }, /maxTokens must be a number/],
      ["fractional width", { name: "Strict types", steps: [{ id: "a", type: "image", width: 320.5 }] }, /width must be a whole number/],
      ["string seed", { name: "Strict types", steps: [{ id: "a", type: "image", seed: "7" }] }, /seed must be a number/],
      ["numeric prompt", { name: "Strict types", steps: [{ id: "a", type: "llm", prompt: 42 }] }, /prompt must be text/],
    ];

    for (const [label, body, pattern] of cases) {
      const res = await post(body);
      assert.equal(res.status, 400, `${label}: expected 400`);
      const json = await res.json();
      assert.match(json.error, pattern, `${label}: error message`);
    }

    const after = await list();
    assert.equal(after.length, before.length, "refused writes must not add pipelines");

    // Control: the same shapes with correct JSON types are accepted.
    const good = await post({
      name: "Strict types",
      inputs: [{ key: "a", label: "A", required: false, default: "x" }],
      steps: [
        { id: "a", type: "llm", temperature: 1.5, maxTokens: 16, prompt: "42" },
        { id: "out", type: "output", value: "{{prev}}" },
      ],
    });
    assert.equal(good.status, 201);
    const created = (await good.json()).pipeline;
    assert.equal(created.steps[0].temperature, 1.5);
    assert.equal(created.steps[0].maxTokens, 16);
    assert.equal(created.steps[0].prompt, "42");
    assert.equal(created.inputs[0].required, false);

    // PUT with wrong types is refused and leaves the stored pipeline unchanged.
    const putUrl = `${url}/${created.id}`;
    for (const patch of [{ name: 5 }, { steps: [{ id: "a", type: "llm", temperature: true }, { id: "out", type: "output" }] }, { inputs: [{ key: "a", required: "false" }] }]) {
      const res = await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...created, ...patch }),
      });
      assert.equal(res.status, 400, `PUT ${JSON.stringify(patch).slice(0, 60)}: expected 400`);
      assert.match((await res.json()).error, /must be/);
    }
    const stored = (await (await fetch(putUrl)).json()).pipeline;
    assert.equal(stored.name, "Strict types");
    assert.equal(stored.steps[0].temperature, 1.5);
    assert.equal(stored.inputs[0].required, false);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
