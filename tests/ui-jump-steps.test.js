"use strict";

// Pins the editor's "Steps" jump link: the static markup, the route-safe click handler and
// the built bundle must stay in sync so the link cannot silently turn into a non-route hash.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

test("editor Steps jump link focuses and scrolls to the steps heading without changing the hash", () => {
  const html = fs.readFileSync(path.join(ROOT, "src", "ui", "index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "src", "ui", "app.js"), "utf8");
  const appCss = fs.readFileSync(path.join(ROOT, "src", "ui", "app.css"), "utf8");
  assert.ok(html.includes('href="#editor-steps-heading" id="link-jump-steps"'), "jump link markup");
  assert.ok(html.includes('<h3 id="editor-steps-heading" tabindex="-1">Steps</h3>'), "focusable steps heading");
  assert.ok(appJs.includes('document.getElementById("link-jump-steps")'), "jump link listener");
  assert.ok(appJs.includes('heading.scrollIntoView({ block: "start" })'), "jump link scrolls to steps");
  assert.ok(appJs.includes("ev.preventDefault();"), "jump link keeps the route hash");
  assert.ok(appCss.includes("#editor-steps-heading { scroll-margin-top: 16px; }"), "steps scroll margin");

  const bundlePath = path.join(ROOT, "src", "ui", "bundle.js");
  if (!fs.existsSync(bundlePath)) return;
  const bundle = fs.readFileSync(bundlePath, "utf8");
  assert.ok(bundle.includes("link-jump-steps"), "bundle jump link markup");
  assert.ok(bundle.includes("heading.scrollIntoView"), "bundle jump link handler");
});
