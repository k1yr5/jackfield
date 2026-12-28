"use strict";

// Unit tests for src/template.js (docs/SPEC.md §7.1).

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { render, references, isSingleRef } = require("../src/template.js");

function fullCtx() {
  return {
    inputs: {
      name: "Ada",
      topic: "patch cables",
      count: 3,
      flag: false,
      zero: 0,
      empty: "",
      nothing: null,
      obj: { nested: true },
      list: ["a", "b"],
    },
    steps: {
      write: { text: "Draft text", artifact: "art_draft" },
      voice: { text: "Spoken words", artifact: "art_voice" },
      bare: {},
      numeric: { text: 7, artifact: 9 },
    },
    prev: { text: "Previous text", artifact: "art_prev" },
  };
}

test("render: inputs.<key>", () => {
  const ctx = fullCtx();
  assert.equal(render("{{inputs.name}}", ctx), "Ada");
  assert.equal(render("Topic: {{inputs.topic}}!", ctx), "Topic: patch cables!");
  assert.equal(render("{{inputs.unknown}}", ctx), "");
  assert.equal(render("{{inputs.name}} / {{inputs.topic}}", ctx), "Ada / patch cables");
});

test("render: prev, prev.text and prev.artifact", () => {
  const ctx = fullCtx();
  assert.equal(render("{{prev}}", ctx), "Previous text");
  assert.equal(render("{{prev.text}}", ctx), "Previous text");
  assert.equal(render("{{prev.artifact}}", ctx), "art_prev");
  assert.equal(render("{{prev.other}}", ctx), "");
  assert.equal(render("{{prev.text.extra}}", ctx), "");
  assert.equal(render("{{prev}}", { prev: { artifact: "art_only" } }), "");
  assert.equal(render("{{prev.artifact}}", { prev: { text: "only text" } }), "");
});

test("render: steps.<id>, steps.<id>.text and steps.<id>.artifact", () => {
  const ctx = fullCtx();
  assert.equal(render("{{steps.write}}", ctx), "Draft text");
  assert.equal(render("{{steps.write.text}}", ctx), "Draft text");
  assert.equal(render("{{steps.write.artifact}}", ctx), "art_draft");
  assert.equal(render("{{steps.voice}}", ctx), "Spoken words");
  assert.equal(render("{{steps.voice.artifact}}", ctx), "art_voice");
  assert.equal(render("{{steps.nope}}", ctx), "");
  assert.equal(render("{{steps.nope.text}}", ctx), "");
  assert.equal(render("{{steps.nope.artifact}}", ctx), "");
  assert.equal(render("{{steps.write.other}}", ctx), "");
  assert.equal(render("{{steps.write.text.extra}}", ctx), "");
  assert.equal(render("{{steps.bare}}", ctx), "");
  assert.equal(render("{{steps.bare.text}}", ctx), "");
  assert.equal(render("{{steps.bare.artifact}}", ctx), "");
});

test("render: whitespace around the path is trimmed", () => {
  const ctx = fullCtx();
  assert.equal(render("{{ inputs.name }}", ctx), "Ada");
  assert.equal(render("{{\tinputs.name\n}}", ctx), "Ada");
  assert.equal(render("{{    prev.text    }}", ctx), "Previous text");
  assert.equal(render("{{ steps.write.artifact }}", ctx), "art_draft");
  assert.equal(render("a{{  inputs.name  }}b", ctx), "aAdab");
  assert.equal(render("{{   }}", ctx), "");
  assert.equal(render("{{}}", ctx), "");
  assert.equal(render("{{ steps.write . text }}", ctx), "");
  assert.equal(render("{{inputs.a b}}", { inputs: { a: "A", b: "B" } }), "");
  assert.equal(render("{{steps.write text}}", ctx), "");
});

test("render: numbers and booleans become text, other non-strings are blank", () => {
  const ctx = fullCtx();
  assert.equal(render("{{inputs.count}}", ctx), "3");
  assert.equal(render("{{inputs.flag}}", ctx), "false");
  assert.equal(render("{{inputs.zero}}", ctx), "0");
  assert.equal(render("{{steps.numeric.text}}-{{steps.numeric.artifact}}", ctx), "7-9");
  assert.equal(render("{{inputs.empty}}", ctx), "");
  assert.equal(render("{{inputs.nothing}}", ctx), "");
  assert.equal(render("{{inputs.obj}}", ctx), "");
  assert.equal(render("{{inputs.list}}", ctx), "");
  assert.equal(render("{{inputs.missing}}", ctx), "");
  const odd = { inputs: { nan: NaN, yes: true, big: 10n, fn: () => "x" }, prev: { text: 0 }, steps: { n: { text: false, artifact: 0 } } };
  assert.equal(render("{{inputs.nan}}|{{inputs.yes}}|{{inputs.big}}|{{inputs.fn}}", odd), "NaN|true||");
  assert.equal(render("{{prev}}|{{prev.text}}|{{steps.n.artifact}}", odd), "0|0|0");
});

test("render: missing context and partial context stay safe", () => {
  assert.equal(render("{{inputs.name}}", {}), "");
  assert.equal(render("{{prev}}", {}), "");
  assert.equal(render("{{prev.artifact}}", undefined), "");
  assert.equal(render("{{steps.a}}", null), "");
  assert.equal(render("x{{inputs.a}}y", { inputs: null }), "xy");
  assert.equal(render("{{inputs.a}}", { inputs: { a: "ok" } }), "ok");
  assert.equal(render("{{inputs.length}}", { inputs: {} }), "");
  assert.equal(render("{{steps.constructor}}", { steps: {} }), "");
  assert.equal(render("{{inputs.toString}}", { inputs: {} }), "");
});

test("render: unknown paths and literal braces are left alone or blank", () => {
  assert.equal(render("no refs here", fullCtx()), "no refs here");
  assert.equal(render("{{unknown}}", fullCtx()), "");
  assert.equal(render("{{foo.bar.baz}}", fullCtx()), "");
  assert.equal(render("{{inputs}}", fullCtx()), "");
  assert.equal(render("{{steps}}", fullCtx()), "");
  assert.equal(render("{{inputs.a.b}}", fullCtx()), "");
  assert.equal(render("{{ inputs.name", fullCtx()), "{{ inputs.name");
  assert.equal(render("inputs.name }}", fullCtx()), "inputs.name }}");
  assert.equal(render("{ single braces }", fullCtx()), "{ single braces }");
  assert.equal(render("{{inputs.name}} {{unclosed", fullCtx()), "Ada {{unclosed");
});

test("render: single pass, inserted values are never re-scanned", () => {
  const ctx = {
    inputs: {
      a: "{{inputs.b}}",
      b: "SECRET",
      c: "{{prev}}",
      dollar: "$& $1 $$",
      braces: "}} {{inputs.b}}",
    },
    prev: { text: "prev text" },
  };
  assert.equal(render("{{inputs.a}}", ctx), "{{inputs.b}}");
  assert.equal(render("A {{inputs.a}} B {{inputs.b}}", ctx), "A {{inputs.b}} B SECRET");
  assert.equal(render("{{inputs.c}}-{{prev}}", ctx), "{{prev}}-prev text");
  assert.equal(render("{{inputs.dollar}}", ctx), "$& $1 $$");
  assert.equal(render("x{{inputs.braces}}y", ctx), "x}} {{inputs.b}}y");
  const ctx2 = { inputs: { a: "{{inputs.b}}", b: "{{inputs.c}}", c: "done" } };
  assert.equal(render("{{inputs.a}}", ctx2), "{{inputs.b}}");
});

test("render: non-string templates", () => {
  assert.equal(render(null, fullCtx()), "");
  assert.equal(render(undefined, fullCtx()), "");
  assert.equal(render(42, {}), "42");
  assert.equal(render(0, {}), "0");
  assert.equal(render(false, {}), "false");
  assert.equal(render(true, {}), "true");
  assert.equal(render(-3.5, {}), "-3.5");
  assert.equal(render(["a", "b"], {}), "a,b");
});

test("references: lists paths in order, trimmed and distinct", () => {
  const tpl = "{{inputs.a}} then {{ steps.write.text }} and {{inputs.a}} + {{prev}} + {{steps.voice.artifact}} + {{prev.text}}";
  assert.deepEqual(references(tpl), ["inputs.a", "steps.write.text", "prev", "steps.voice.artifact", "prev.text"]);
  assert.deepEqual(references("{{  inputs.x  }}"), ["inputs.x"]);
  assert.deepEqual(references("{{inputs.missing}} {{steps.nope}}"), ["inputs.missing", "steps.nope"]);
  assert.deepEqual(references("plain text"), []);
  assert.deepEqual(references(""), []);
});

test("references: skips empty refs and non-strings, keeps odd paths literal", () => {
  assert.deepEqual(references("{{}} {{   }} {{inputs.x}} {{}}"), ["inputs.x"]);
  assert.deepEqual(references("{{inputs.a.b}} {{steps.x.unknown}}"), ["inputs.a.b", "steps.x.unknown"]);
  assert.deepEqual(references("{{inputs.name}} {{unclosed"), ["inputs.name"]);
  assert.deepEqual(references(null), []);
  assert.deepEqual(references(undefined), []);
  assert.deepEqual(references(123), []);
  assert.deepEqual(references({ a: "{{inputs.a}}" }), []);
});

test("isSingleRef: true cases return the trimmed path", () => {
  assert.equal(isSingleRef("{{prev}}"), "prev");
  assert.equal(isSingleRef("{{ prev }}"), "prev");
  assert.equal(isSingleRef("{{prev.artifact}}"), "prev.artifact");
  assert.equal(isSingleRef("{{inputs.name}}"), "inputs.name");
  assert.equal(isSingleRef("  {{ inputs.name }}  "), "inputs.name");
  assert.equal(isSingleRef("\n{{\tsteps.write.text\t}}\n"), "steps.write.text");
  assert.equal(isSingleRef("{{ steps.voice.artifact }}"), "steps.voice.artifact");
  assert.equal(isSingleRef("{{inputs.a_b}}"), "inputs.a_b");
  assert.equal(isSingleRef("{{inputs.a. }}"), "inputs.a.");
  assert.equal(isSingleRef("{{ .inputs.a}}"), ".inputs.a");
});

test("render: own prototype-named keys resolve, inherited keys and null-prototype contexts stay safe", () => {
  const ctx = {
    inputs: { constructor: "Ada", toString: 3 },
    steps: { constructor: { text: "step text", artifact: "art_1" }, ["__proto__"]: { text: "proto step" } },
    prev: { text: "prev text" },
  };
  assert.equal(render("{{inputs.constructor}}/{{inputs.toString}}", ctx), "Ada/3");
  assert.equal(render("{{steps.constructor}}/{{steps.constructor.artifact}}", ctx), "step text/art_1");
  assert.equal(render("{{inputs.hasOwnProperty}}|{{inputs.valueOf}}|{{steps.toString}}|{{steps.valueOf.artifact}}", ctx), "|||");
  assert.equal(render("{{steps.__proto__}}|{{steps.__proto__.text}}", ctx), "proto step|proto step");
  assert.equal(render("{{prev.constructor}}|{{prev.toString}}", ctx), "|");

  const bare = Object.create(null);
  bare.inputs = Object.assign(Object.create(null), { name: "Null proto" });
  bare.steps = Object.assign(Object.create(null), { ask: { text: "answer" } });
  bare.prev = { text: "before" };
  assert.equal(render("{{inputs.name}} {{steps.ask}} {{prev}}", bare), "Null proto answer before");
  assert.equal(render("{{inputs.constructor}} {{steps.constructor}}", bare), " ");
});

test("isSingleRef: false cases return null", () => {
  for (const tpl of [
    "",
    "   ",
    "plain",
    "{{}}",
    "{{   }}",
    "{{inputs.a b}}",
    "{{steps.write text}}",
    "{{inputs.a}}{{inputs.b}}",
    "{{inputs.a}} {{inputs.b}}",
    "x{{inputs.a}}",
    "{{inputs.a}}x",
    "prefix {{inputs.a}} suffix",
    "{{inputs.a",
    "inputs.a}}",
    "{{{inputs.a}}}",
    "{ {{inputs.a}} }",
    "{{inputs.a}} and {{prev}}",
    null,
    undefined,
    42,
    { ref: "{{inputs.a}}" },
    ["{{inputs.a}}"],
  ]) {
    assert.equal(isSingleRef(tpl), null, `expected null for ${JSON.stringify(tpl)}`);
  }
});
