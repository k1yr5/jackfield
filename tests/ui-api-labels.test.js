"use strict";

// Guard the dynamic API view (src/ui/app.js) and the static fallback (src/ui/index.html)
// against drifting apart on their focusable scroll-region names (axe landmark-unique).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const appJs = fs.readFileSync(path.join(ROOT, "src", "ui", "app.js"), "utf8");
const indexHtml = fs.readFileSync(path.join(ROOT, "src", "ui", "index.html"), "utf8");
const bundleJs = fs.readFileSync(path.join(ROOT, "src", "ui", "bundle.js"), "utf8");

test("dynamic API view uses the same scroll-region labels as the static fallback", () => {
  for (const label of ["API endpoints", "Example curl commands", "CLI flags table"]) {
    assert.ok(indexHtml.includes(`aria-label="${label}"`), `static fallback should label the region "${label}"`);
    assert.ok(appJs.includes(`"${label}"`), `src/ui/app.js should use the region label "${label}"`);
    assert.ok(bundleJs.includes(label), `rebuilt bundle.js should carry the region label "${label}"`);
  }
  // The CLI flags table sits inside the section named "CLI flags"; the scroll region must
  // have a distinct accessible name so the landmark is unique.
  assert.ok(appJs.includes('apiCard("api-cli-heading", "CLI flags"'), "CLI section heading stays CLI flags");
  assert.ok(!appJs.includes('label: "CLI flags"'), 'table region must not reuse the section name "CLI flags"');
  assert.ok(appJs.includes("JACKFIELD_NO_OPEN"), "dynamic CLI card hint should mention JACKFIELD_NO_OPEN like the static fallback");
});
