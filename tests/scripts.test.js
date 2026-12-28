"use strict";

// Tests for the repo tooling in scripts/: scripts/build.mjs (single-file bundle, --check,
// --emit-only) and scripts/smoke.mjs argument handling / missing-bundle failure.
// Every build test runs against a scratch copy so the working tree is never touched.

const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const BUILD = path.join(ROOT, "scripts", "build.mjs");
const SMOKE = path.join(ROOT, "scripts", "smoke.mjs");

function run(script, args, cwd) {
  const res = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", timeout: 20000 });
  return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
}

function scratchPath(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const scratchDirs = [];
after(() => {
  for (const dir of scratchDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Best effort on Windows (handles can linger briefly).
    }
  }
});

// Scratch copy with scripts/build.mjs, package.json and src/ (same layout as the repo root).
function scratchBuild() {
  const dir = scratchPath("jackfield-tooling-");
  scratchDirs.push(dir);
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.copyFileSync(BUILD, path.join(dir, "scripts", "build.mjs"));
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(dir, "package.json"));
  fs.copyFileSync(path.join(ROOT, "jackfield.js"), path.join(dir, "jackfield.js"));
  fs.cpSync(path.join(ROOT, "src"), path.join(dir, "src"), { recursive: true });
  return dir;
}

const build = (dir, args = []) => run(path.join(dir, "scripts", "build.mjs"), args, dir);
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");

// ---------------------------------------------------------------------------
// scripts/build.mjs

describe("scripts/build.mjs", () => {
  test("a scratch copy of scripts/ and src/ passes --check", () => {
    const dir = scratchBuild();
    const r = build(dir, ["--check"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /build --check: OK \(\d+ modules, bundle\.js \+ jackfield\.js up to date\)/);
  });

  test("--check flags a src edit as a stale jackfield.js without rewriting either artifact", () => {
    const dir = scratchBuild();
    const bundleBefore = read(dir, "src/ui/bundle.js");
    const artifactBefore = read(dir, "jackfield.js");
    fs.appendFileSync(path.join(dir, "src/artifacts.js"), "\n// stale-probe-marker\n");

    const r = build(dir, ["--check"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /stale artifacts: jackfield\.js\./);
    assert.doesNotMatch(r.stderr, /src\/ui\/bundle\.js/);
    assert.equal(read(dir, "src/ui/bundle.js"), bundleBefore);
    assert.equal(read(dir, "jackfield.js"), artifactBefore);
  });

  test("build picks up the src edit and the next --check passes", () => {
    const dir = scratchBuild();
    const bundleBefore = read(dir, "src/ui/bundle.js");
    fs.appendFileSync(path.join(dir, "src/artifacts.js"), "\n// stale-probe-marker\n");

    const r = build(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /wrote src\/ui\/bundle\.js/);
    assert.match(r.stdout, /wrote jackfield\.js \(\d+ modules, \d+ KB, \d+ lines\)/);
    assert.ok(read(dir, "jackfield.js").includes("// stale-probe-marker"));
    assert.equal(read(dir, "src/ui/bundle.js"), bundleBefore);
    assert.equal(build(dir, ["--check"]).status, 0);
  });

  test("a UI asset edit makes only bundle.js stale and --emit-only rewrites only that file", () => {
    const dir = scratchBuild();
    const artifactBefore = read(dir, "jackfield.js");
    const html = "<!doctype html><title>probe</title>\n";
    fs.mkdirSync(path.join(dir, "src/ui"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/ui/index.html"), html, "utf8");

    const stale = build(dir, ["--check"]);
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /stale artifacts: src\/ui\/bundle\.js\./);
    assert.doesNotMatch(stale.stderr, /stale artifacts: [^\n]*jackfield\.js/);

    const emit = build(dir, ["--emit-only"]);
    assert.equal(emit.status, 0, emit.stderr);
    assert.match(emit.stdout, /wrote src\/ui\/bundle\.js/);
    assert.doesNotMatch(emit.stdout, /wrote jackfield\.js/);
    assert.equal(read(dir, "jackfield.js"), artifactBefore);

    // bundle.js is a CommonJS module exporting the four UI asset strings.
    const bundlePath = path.join(dir, "src/ui/bundle.js");
    delete require.cache[require.resolve(bundlePath)];
    const assets = require(bundlePath);
    assert.equal(assets.html, html);
    assert.equal(typeof assets.css, "string");
    assert.equal(typeof assets.js, "string");
    assert.equal(typeof assets.icon, "string");

    // jackfield.js is now the only stale artifact; a full build brings both back in sync.
    const afterEmit = build(dir, ["--check"]);
    assert.equal(afterEmit.status, 1);
    assert.match(afterEmit.stderr, /stale artifacts: jackfield\.js\./);
    assert.doesNotMatch(afterEmit.stderr, /src\/ui\/bundle\.js/);
    assert.equal(build(dir).status, 0);
    assert.equal(build(dir, ["--check"]).status, 0);
  });

  test("--check fails when a required UI source is empty", () => {
    const dir = scratchBuild();
    fs.writeFileSync(path.join(dir, "src/ui/app.js"), "", "utf8");
    const r = build(dir, ["--check"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /missing or empty UI sources: src\/ui\/app\.js \(empty\)\./);
    assert.doesNotMatch(r.stdout, /build --check: OK/);
  });

  test("--check fails when a required UI source is missing", () => {
    const dir = scratchBuild();
    fs.rmSync(path.join(dir, "src/ui/icon.svg"));
    const r = build(dir, ["--check"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /missing or empty UI sources: src\/ui\/icon\.svg \(missing\)\./);
    assert.doesNotMatch(r.stdout, /build --check: OK/);
  });

  test("rejects an unknown argument with exit 2 without rewriting artifacts", () => {
    const dir = scratchBuild();
    fs.appendFileSync(path.join(dir, "src/artifacts.js"), "\n// stale-probe-marker\n");
    const bundleBefore = read(dir, "src/ui/bundle.js");
    const artifactBefore = read(dir, "jackfield.js");
    const r = build(dir, ["--chek"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /build: unknown argument --chek/);
    assert.equal(r.stdout, "");
    assert.equal(read(dir, "src/ui/bundle.js"), bundleBefore);
    assert.equal(read(dir, "jackfield.js"), artifactBefore);
  });

  test("rejects --check combined with --emit-only with exit 2 without rewriting artifacts", () => {
    const dir = scratchBuild();
    fs.writeFileSync(path.join(dir, "src/ui/index.html"), "<!doctype html><title>probe</title>\n", "utf8");
    const bundleBefore = read(dir, "src/ui/bundle.js");
    const artifactBefore = read(dir, "jackfield.js");
    const r = build(dir, ["--check", "--emit-only"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /build: --check and --emit-only cannot be combined/);
    assert.equal(r.stdout, "");
    assert.equal(read(dir, "src/ui/bundle.js"), bundleBefore);
    assert.equal(read(dir, "jackfield.js"), artifactBefore);
  });
});

// ---------------------------------------------------------------------------
// scripts/smoke.mjs

describe("scripts/smoke.mjs", () => {
  const badPort = [
    ["--port", "0"],
    ["--port", "65536"],
    ["--port", "abc"],
    ["--port", "18180.5"],
    ["--port"],
  ];
  for (const args of badPort) {
    test(`rejects ${args.join(" ") || "(nothing)"} with exit 2`, () => {
      const r = run(SMOKE, args, ROOT);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /smoke: --port needs an integer 1\.\.65535/);
      assert.equal(r.stdout, "");
    });
  }

  test("rejects an unknown argument with exit 2", () => {
    const r = run(SMOKE, ["--bogus"], ROOT);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /smoke: unknown argument --bogus/);
    assert.equal(r.stdout, "");
  });

  test("fails cleanly when jackfield.js is missing", () => {
    const dir = scratchPath("jackfield-smoke-missing-");
    scratchDirs.push(dir);
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.copyFileSync(SMOKE, path.join(dir, "scripts", "smoke.mjs"));
    const r = run(path.join(dir, "scripts", "smoke.mjs"), ["--port", "18199"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FAIL jackfield\.js is missing at the repo root/);
    assert.doesNotMatch(r.stdout, /smoke: PASS/);
  });
});
