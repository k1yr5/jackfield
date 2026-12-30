"use strict";

// Pins the stacked editor order: at 1120px and narrower the editor is one column, so the Steps
// panel is pulled to the top (visual order only, DOM order unchanged) and the step cards sit above
// the fold on phones and tablets. Desktop widths (>= 1121px) keep the Details/Inputs/Steps order.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

test("stacked editor shows the Steps panel first at 1120px and narrower", () => {
  const css = fs.readFileSync(path.join(ROOT, "src", "ui", "app.css"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "src", "ui", "index.html"), "utf8");

  const opener = "@media (max-width: 1120px) {";
  const start = css.indexOf(opener);
  assert.ok(start !== -1, "stacked-layout media query exists");
  const block = css.slice(start, css.indexOf("\n}\n", start) + 3);
  const rules = [
    "#view-editor .editor-main { display: flex; flex-direction: column; }",
    "#view-editor .editor-main > .editor-steps-panel { order: -1; }",
  ];
  for (const rule of rules) {
    assert.ok(block.includes(rule), "stacked-editor rule: " + rule);
    const first = css.indexOf(rule);
    const last = css.lastIndexOf(rule);
    assert.ok(first === last && first >= start && first < start + block.length, "stacked-editor rule appears only inside its media query: " + rule);
  }

  // The reorder targets the last panel inside .editor-main, so the Steps section must keep its class.
  assert.ok(html.includes('<section class="panel card editor-steps-panel" aria-labelledby="editor-steps-heading">'), "steps panel class");

  const bundlePath = path.join(ROOT, "src", "ui", "bundle.js");
  if (!fs.existsSync(bundlePath)) return;
  delete require.cache[require.resolve(bundlePath)];
  const bundle = require(bundlePath);
  assert.ok(bundle.css.includes(opener), "bundle carries the stacked-layout media query");
  for (const rule of rules) {
    assert.ok(bundle.css.includes(rule), "bundle carries stacked-editor rule: " + rule);
  }
});
