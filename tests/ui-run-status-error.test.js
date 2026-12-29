"use strict";

// Pins the editor Run panel status: a fresh validation or submit message replaces whatever was
// shown before (no stale succeeded summary above the error, no placeholder beside it).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

test("a run-status error renders alone instead of under the previous run summary", () => {
  const appJs = fs.readFileSync(path.join(ROOT, "src", "ui", "app.js"), "utf8");
  const start = appJs.indexOf("function renderRunStatus(errorMessage) {");
  const end = appJs.indexOf("function onRunSubmit(ev) {", start);
  assert.ok(start !== -1 && end > start, "renderRunStatus found before onRunSubmit");
  const fn = appJs.slice(start, end);
  const errorAt = fn.indexOf("if (errorMessage) {");
  const runAt = fn.indexOf("var run = editor.lastRun;");
  assert.ok(errorAt !== -1 && runAt !== -1 && errorAt < runAt, "error branch returns before the previous summary is read");
  assert.ok(
    fn.includes('els.runStatus.appendChild(mk("p", { class: "form-error", text: String(errorMessage), attrs: { role: "alert" } }));\n      return;'),
    "error branch appends the form-error paragraph and returns"
  );
  assert.equal((fn.match(/class: "form-error"/g) || []).length, 1, "the error paragraph is appended in one place only");
  assert.equal((fn.match(/role: "alert"/g) || []).length, 1, "one alert role in renderRunStatus");

  const bundlePath = path.join(ROOT, "src", "ui", "bundle.js");
  if (!fs.existsSync(bundlePath)) return;
  const bundle = fs.readFileSync(bundlePath, "utf8");
  assert.ok(bundle.includes('if (errorMessage) {\\n      // A fresh validation or submit error stands on its own'), "bundle carries the early error branch");
});
