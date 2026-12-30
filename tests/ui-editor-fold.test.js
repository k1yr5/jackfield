"use strict";

// Pins the wide-editor fold rules: at 1440x900 the editor header and cards stay compact and the
// Details and Inputs rows use the horizontal space, so the Steps card peeks above the fold.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

test("wide editor keeps the header and cards tight so steps peek above the fold", () => {
  const css = fs.readFileSync(path.join(ROOT, "src", "ui", "app.css"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "src", "ui", "index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "src", "ui", "app.js"), "utf8");

  const start = css.indexOf("@media (min-width: 1121px) {");
  assert.ok(start !== -1, "wide-editor media query exists");
  const block = css.slice(start, css.indexOf("\n}\n", start) + 3);
  for (const rule of [
    ".editor-head { margin-bottom: 10px; }",
    "#view-editor .panel { padding: 12px 16px; margin-bottom: 10px; }",
    "#view-editor .editor-main > section:first-child .field-grid { grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); gap: 8px 12px; }",
    "#view-editor .editor-main > section:first-child .field-wide { grid-column: auto; }",
    "#view-editor .input-row { padding: 8px 10px; gap: 6px; }",
    "#view-editor .input-row-grid > :nth-child(5) { grid-column: 1 / span 2; }",
    "#view-editor .input-row-grid > .field-wide { grid-column: 3 / span 2; }",
  ]) {
    assert.ok(block.includes(rule), "wide-editor rule: " + rule);
  }

  // The rules above assume this markup shape: the editor head wraps crumbs/eyebrow/title, the
  // Details card pairs Name with a field-wide Description, and the input row has six grid children
  // (key, label, type, required, placeholder, default) so nth-child(5) and .field-wide are the last two.
  assert.ok(html.includes('<header class="view-head editor-head">'), "editor head class");
  assert.ok(html.includes('<h2 id="editor-title">'), "editor title inside the head");
  assert.ok(html.includes('<div class="field field-wide">\n                  <label for="editor-desc">'), "field-wide description");
  assert.ok(
    appJs.includes('row.appendChild(mk("div", { class: "input-row-grid" }, [keyField, labelField, typeField, reqField, phField, defField]));'),
    "input row grid children order"
  );

  const bundlePath = path.join(ROOT, "src", "ui", "bundle.js");
  if (!fs.existsSync(bundlePath)) return;
  delete require.cache[require.resolve(bundlePath)];
  const bundle = require(bundlePath);
  assert.ok(bundle.css.includes("#view-editor .input-row-grid > :nth-child(5) { grid-column: 1 / span 2; }"), "bundle carries the wide-editor rules");
});

test("compact laptop editor (1121-1360px) keeps its header and card trims", () => {
  const css = fs.readFileSync(path.join(ROOT, "src", "ui", "app.css"), "utf8");
  const opener = "@media (min-width: 1121px) and (max-width: 1360px) {";
  const start = css.indexOf(opener);
  assert.ok(start !== -1, "compact-laptop media query exists");
  const block = css.slice(start, css.indexOf("\n}\n", start) + 3);
  const rules = [
    ".main { padding-top: 18px; }",
    ".editor-head { margin-bottom: 6px; }",
    ".view-head-text { flex-basis: 340px; }",
    "#view-editor .panel { padding: 10px 14px; margin-bottom: 8px; }",
    "#view-editor .panel-head { margin-bottom: 4px; }",
    "#view-editor .panel-head .hint { font-size: 0.76rem; line-height: 1.4; margin-top: 2px; }",
    "#view-editor .input-row > .hint { line-height: 1.35; }",
  ];
  for (const rule of rules) {
    assert.ok(block.includes(rule), "compact-laptop rule: " + rule);
  }

  // The compact block must come after the wide-editor block so it overrides it at 1121-1360px,
  // and it must not leak into the base styles that 1440px and phones share.
  const wideStart = css.indexOf("@media (min-width: 1121px) {");
  assert.ok(wideStart !== -1 && wideStart < start, "compact-laptop block follows the wide-editor block");
  const before = css.slice(0, wideStart);
  const after = css.slice(css.indexOf("\n}\n", start) + 3);
  for (const leaked of [".view-head-text { flex-basis: 340px; }", "#view-editor .panel-head { margin-bottom: 4px; }"]) {
    assert.ok(!before.includes(leaked) && !after.includes(leaked), "compact-laptop rule stays inside its media query: " + leaked);
  }

  const bundlePath = path.join(ROOT, "src", "ui", "bundle.js");
  if (!fs.existsSync(bundlePath)) return;
  delete require.cache[require.resolve(bundlePath)];
  const bundle = require(bundlePath);
  assert.ok(bundle.css.includes(opener), "bundle carries the compact-laptop media query");
  for (const rule of rules) {
    assert.ok(bundle.css.includes(rule), "bundle carries compact-laptop rule: " + rule);
  }
});
