"use strict";

// Pins that starting a run from the editor does not raise a "Run started." toast right before
// navigating to the run detail: handleRoute() clears toasts on a route change, so that call was
// never visible. The run page (QUEUED, then live step status) is the feedback instead.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

test("starting a run navigates to the run detail without a toast cleared on arrival", () => {
  const appJs = fs.readFileSync(path.join(ROOT, "src", "ui", "app.js"), "utf8");
  const start = appJs.indexOf("function onRunSubmit(");
  const end = appJs.indexOf("// ------------------------------------------------------------------ EDITOR: save, duplicate, delete", start);
  assert.ok(start > 0 && end > start, "onRunSubmit block found");
  const body = appJs.slice(start, end);
  assert.ok(body.includes('location.hash = "#/runs/" + encodeURIComponent(run.id);'), "run submit navigates to the run detail");
  assert.ok(!/toast\(\s*"Run started\."/.test(body), "no run-start toast on submit");
  assert.ok(!/toastForRoute\([^)]*Run started/.test(body), "no carried run-start toast either");
  assert.ok(!appJs.includes('"Run started."'), "run-start toast string removed from app source");

  const bundlePath = path.join(ROOT, "src", "ui", "bundle.js");
  if (!fs.existsSync(bundlePath)) return;
  const bundle = fs.readFileSync(bundlePath, "utf8");
  assert.ok(bundle.includes("#/runs/"), "bundle still routes to the run detail");
  assert.ok(!bundle.includes("Run started."), "bundle drops the run-start toast");
});
