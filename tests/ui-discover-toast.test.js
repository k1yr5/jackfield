"use strict";

// Pins the Discover notice tone: a scan notice (for example the demo-mode
// "localhost discovery is off" message) is informational, not a failure, so it
// uses the mustard warn toast like an offline-engine add instead of the plain
// dark default that read the same as neutral chatter.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

test("discover notices use the warn toast tone", () => {
  const appJs = fs.readFileSync(path.join(ROOT, "src", "ui", "app.js"), "utf8");
  assert.ok(appJs.includes('toast(String(data.notice), "warn");'), "notice toast uses kind warn");
  assert.ok(!appJs.includes("toast(String(data.notice), undefined);"), "notice toast no longer uses the neutral default");

  const bundlePath = path.join(ROOT, "src", "ui", "bundle.js");
  if (!fs.existsSync(bundlePath)) return;
  const bundle = fs.readFileSync(bundlePath, "utf8");
  // bundle.js stores the source as an escaped JSON string.
  assert.ok(bundle.includes('toast(String(data.notice), \\"warn\\")'), "bundle notice toast uses kind warn");
});
