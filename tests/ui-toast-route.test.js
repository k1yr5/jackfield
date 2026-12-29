"use strict";

// Pins toast lifecycle on route changes: a toast is cleared when the view changes, except
// for the confirmations that intentionally accompany navigation (created, duplicated, deleted).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

test("route changes clear stale toasts but keep navigation confirmations", () => {
  const appJs = fs.readFileSync(path.join(ROOT, "src", "ui", "app.js"), "utf8");
  assert.ok(appJs.includes("function clearToast()"), "clearToast helper");
  assert.ok(appJs.includes("function toastForRoute(hash, message, kind)"), "toastForRoute helper");
  assert.ok(appJs.includes('if (toastTimer && !keepToast) clearToast();'), "handleRoute clears stale toast");
  assert.ok(appJs.includes('toastCarryHash === location.hash'), "handleRoute keeps carried toast");
  assert.ok(
    appJs.includes("toastForRoute(\"#/pipelines/\" + encodeURIComponent(p.id), 'Created \"' + p.name + '\".', \"ok\")"),
    "new pipeline confirmation keeps toast across navigation"
  );
  assert.ok(
    appJs.includes("toastForRoute(\"#/pipelines/\" + encodeURIComponent(copy.id), 'Duplicated as \"' + copy.name + '\".', \"ok\")"),
    "duplicate confirmation keeps toast across navigation"
  );
  assert.ok(
    appJs.includes("toastForRoute(\"#/pipelines\", 'Deleted \"' + name + '\".', \"ok\")"),
    "delete confirmation keeps toast across navigation"
  );

  const bundlePath = path.join(ROOT, "src", "ui", "bundle.js");
  if (!fs.existsSync(bundlePath)) return;
  const bundle = fs.readFileSync(bundlePath, "utf8");
  assert.ok(bundle.includes("function clearToast()"), "bundle clearToast helper");
  assert.ok(bundle.includes("toastCarryHash"), "bundle toast carry state");
});
