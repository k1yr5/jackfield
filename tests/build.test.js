"use strict";

// Bundle tests: scripts/build.mjs --check stays green and the single-file artifact
// jackfield.js runs on its own from an otherwise empty directory.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const { ROOT, BUNDLE_PATH, hasBundle, makeTempDir, safeRm, sleep, waitFor } = require("./helpers.js");

const NODE = process.execPath;
const CLI_PATH = path.join(ROOT, "src", "cli.js");
const SERVER_ENTRY = path.join(ROOT, "src", "server.js");
// A jackfield.js emitted before src/cli.js and src/server.js exist is only a scaffold
// placeholder and cannot run; skip until the real entry points have landed.
const bundleReady = hasBundle() && fs.existsSync(CLI_PATH) && fs.existsSync(SERVER_ENTRY);
const skip = bundleReady ? false : "jackfield.js / src/cli.js / src/server.js are not complete on main yet";

// Spawn env without inherited JACKFIELD_* variables so tests are hermetic.
function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^JACKFIELD_/i.test(k)) env[k] = v;
  }
  return { ...env, NO_COLOR: "1", ...extra };
}

async function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    let done = false;
    let forceTimer = null;
    let giveUpTimer = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (forceTimer) clearTimeout(forceTimer);
      if (giveUpTimer) clearTimeout(giveUpTimer);
      resolve();
    };
    child.once("exit", finish);
    try {
      child.kill();
    } catch {
      finish();
      return;
    }
    forceTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }, 1500);
    giveUpTimer = setTimeout(finish, 4000);
  });
}

// Spawn the bundle and collect stdout/stderr until the banner prints a URL.
function launchBundle(bundleFile, args, { env = {}, cwd } = {}) {
  const child = spawn(NODE, [bundleFile, ...args], {
    cwd,
    env: cleanEnv(env),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const state = { out: "", err: "", exited: false, code: null, signal: null };
  child.stdout.on("data", (d) => {
    state.out += d.toString("utf8");
  });
  child.stderr.on("data", (d) => {
    state.err += d.toString("utf8");
  });
  child.on("exit", (code, signal) => {
    state.exited = true;
    state.code = code;
    state.signal = signal;
  });
  return { child, state };
}

async function waitForUrl(state, timeout = 12000) {
  try {
    return await waitFor(
      () => {
        const m = state.out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        return m ? { url: m[0], port: Number(m[1]) } : null;
      },
      { timeout, interval: 50, label: "banner URL on stdout" }
    );
  } catch (err) {
    throw new Error(
      `${err.message} (exited=${state.exited} code=${state.code}; stdout=${JSON.stringify(state.out.slice(0, 500))}; stderr=${JSON.stringify(state.err.slice(0, 500))})`
    );
  }
}

async function waitForHealth(url, timeout = 8000) {
  try {
    return await waitFor(
      async () => {
        try {
          const res = await fetch(`${url}/api/healthz`);
          return res.ok ? res : null;
        } catch {
          return null;
        }
      },
      { timeout, interval: 80, label: "GET /api/healthz on the spawned server" }
    );
  } catch (err) {
    throw new Error(`${err.message} (url=${url})`);
  }
}

describe("workbench UI regressions", () => {
  // Accessibility and narrow-screen fixes that were only verified by hand in a browser; pin the
  // source snippets (and the rebuilt bundle) so a refactor cannot silently drop them again.
  const appJs = fs.readFileSync(path.join(ROOT, "src", "ui", "app.js"), "utf8");
  const appCss = fs.readFileSync(path.join(ROOT, "src", "ui", "app.css"), "utf8");

  test("API reference tables keep labelled, focusable scroll wrappers", () => {
    assert.ok(appJs.includes('wrap.setAttribute("role", "region")'), "table-wrap role=region");
    assert.ok(appJs.includes('wrap.setAttribute("aria-label", opts.label)'), "table-wrap aria-label");
    assert.ok(appJs.includes('wrap.setAttribute("tabindex", "0")'), "table-wrap tabindex=0");
  });

  test("skip link moves focus without writing #main into the route hash", () => {
    assert.ok(appJs.includes('document.querySelector(".skip-link")'), "skip link listener");
    assert.ok(appJs.includes('main.focus({ preventScroll: true })'), "skip link focuses #main");
  });

  test("stacked runs layout shows the selected run above the list", () => {
    assert.ok(appCss.includes(".runs-layout > .run-detail-panel { order: -1; }"), "run detail order in the single-column layout");
  });

  test("the built bundle carries the same UI snippets", { skip: skip }, () => {
    const bundle = fs.readFileSync(BUNDLE_PATH, "utf8");
    assert.ok(bundle.includes('wrap.setAttribute("aria-label", opts.label)'), "bundle API table wrapper");
    assert.ok(bundle.includes('main.focus({ preventScroll: true })'), "bundle skip link handler");
    assert.ok(bundle.includes(".runs-layout > .run-detail-panel { order: -1; }"), "bundle stacked runs rule");
  });
});

describe("build script", () => {
  test("node scripts/build.mjs --check exits 0 when jackfield.js exists", { skip: skip }, () => {
    const res = spawnSync(NODE, [path.join(ROOT, "scripts", "build.mjs"), "--check"], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 20000,
    });
    assert.equal(res.status, 0, `build --check failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stdout + res.stderr, /OK|up to date/i);
  });

  test("unknown build argument exits 2 without touching either artifact", { skip: skip }, () => {
    const outputs = [path.join(ROOT, "jackfield.js"), path.join(ROOT, "src", "ui", "bundle.js")];
    const before = outputs.map((f) => ({ hash: crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"), mtimeMs: fs.statSync(f).mtimeMs }));
    const res = spawnSync(NODE, [path.join(ROOT, "scripts", "build.mjs"), "--bogus-flag"], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 20000,
    });
    assert.equal(res.status, 2, `unknown argument should exit 2, got ${res.status}:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stderr, /--bogus-flag/, "the error should name the rejected argument");
    outputs.forEach((f, i) => {
      const now = fs.statSync(f);
      assert.equal(now.mtimeMs, before[i].mtimeMs, `${path.relative(ROOT, f)} must not be rewritten for a rejected invocation`);
      assert.equal(crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"), before[i].hash);
    });
  });

  test("--check combined with --emit-only exits 2 and leaves artifacts untouched", { skip: skip }, () => {
    const bundle = path.join(ROOT, "src", "ui", "bundle.js");
    const bundleBefore = fs.readFileSync(bundle);
    const mtimeBefore = fs.statSync(bundle).mtimeMs;
    const res = spawnSync(NODE, [path.join(ROOT, "scripts", "build.mjs"), "--check", "--emit-only"], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 20000,
    });
    assert.equal(res.status, 2, `conflicting flags should exit 2, got ${res.status}:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    assert.match(res.stderr, /cannot be combined/i);
    assert.equal(fs.statSync(bundle).mtimeMs, mtimeBefore, "--emit-only must not run when --check is also present");
    assert.ok(fs.readFileSync(bundle).equals(bundleBefore), "bundle.js bytes must be unchanged");
  });

  test("--check detects stale and missing artifacts, and a clean rebuild in a copy restores parity", { skip: skip }, () => {
    // Work on a throwaway copy of the sources so the real checkout is never modified.
    const copy = makeTempDir("jackfield-buildcopy-");
    try {
      fs.cpSync(path.join(ROOT, "src"), path.join(copy, "src"), { recursive: true });
      fs.cpSync(path.join(ROOT, "scripts", "build.mjs"), path.join(copy, "scripts", "build.mjs"));
      fs.copyFileSync(path.join(ROOT, "package.json"), path.join(copy, "package.json"));
      fs.copyFileSync(path.join(ROOT, "jackfield.js"), path.join(copy, "jackfield.js"));
      const build = path.join(copy, "scripts", "build.mjs");
      const run = () => spawnSync(NODE, [build, "--check"], { cwd: copy, encoding: "utf8", timeout: 20000 });

      const clean = run();
      assert.equal(clean.status, 0, `copied tree should check clean first:\n${clean.stdout}\n${clean.stderr}`);

      // Stale single-file artifact.
      fs.appendFileSync(path.join(copy, "jackfield.js"), "\n// stale\n");
      const staleArtifact = run();
      assert.equal(staleArtifact.status, 1, `stale jackfield.js should fail --check:\n${staleArtifact.stdout}\n${staleArtifact.stderr}`);
      assert.match(staleArtifact.stderr + staleArtifact.stdout, /jackfield\.js/);

      // Rebuild in the copy; the fixed point must check clean again.
      const rebuilt = spawnSync(NODE, [build], { cwd: copy, encoding: "utf8", timeout: 20000 });
      assert.equal(rebuilt.status, 0, `rebuild failed:\n${rebuilt.stdout}\n${rebuilt.stderr}`);
      const afterRebuild = run();
      assert.equal(afterRebuild.status, 0, `freshly built copy should check clean:\n${afterRebuild.stdout}\n${afterRebuild.stderr}`);
      assert.ok(
        fs.readFileSync(path.join(copy, "jackfield.js")).equals(fs.readFileSync(path.join(ROOT, "jackfield.js"))),
        "a rebuild from unchanged sources should reproduce the committed jackfield.js byte for byte"
      );
      assert.ok(
        fs.readFileSync(path.join(copy, "src", "ui", "bundle.js")).equals(fs.readFileSync(path.join(ROOT, "src", "ui", "bundle.js"))),
        "a rebuild from unchanged sources should reproduce the committed bundle.js byte for byte"
      );

      // Stale UI bundle.
      fs.appendFileSync(path.join(copy, "src", "ui", "bundle.js"), "\n// stale\n");
      const staleBundle = run();
      assert.equal(staleBundle.status, 1, `stale bundle.js should fail --check:\n${staleBundle.stdout}\n${staleBundle.stderr}`);
      assert.match(staleBundle.stderr + staleBundle.stdout, /bundle\.js/);

      // Emptied required UI source.
      fs.writeFileSync(path.join(copy, "src", "ui", "app.css"), "");
      const emptyCss = run();
      assert.equal(emptyCss.status, 1, `an empty UI source should fail --check:\n${emptyCss.stdout}\n${emptyCss.stderr}`);
      assert.match(emptyCss.stderr + emptyCss.stdout, /app\.css/);
    } finally {
      safeRm(copy);
    }
  });
});

describe("single-file bundle jackfield.js", { skip }, () => {
  let workDir;
  let bundleFile;

  before(() => {
    workDir = makeTempDir("jackfield-bundle-");
    bundleFile = path.join(workDir, "jackfield.js");
    // Only the bundle is copied: it must run with zero dependencies.
    fs.copyFileSync(BUNDLE_PATH, bundleFile);
  });

  after(() => {
    safeRm(workDir);
  });

  test("--help exits 0 and mentions --demo", { timeout: 20000 }, () => {
    const res = spawnSync(NODE, [bundleFile, "--help"], { cwd: workDir, encoding: "utf8", timeout: 15000 });
    assert.equal(res.status, 0, `--help exited ${res.status}: ${res.stderr}`);
    assert.match(res.stdout, /--demo/);
    assert.match(res.stdout, /--port/);
    assert.match(res.stdout, /--data/);
    assert.match(res.stdout, /--token/);
    assert.match(res.stdout, /--no-open/);
  });

  test("--version and -v exit 0 with the package version", { timeout: 20000 }, () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    for (const flag of ["--version", "-v"]) {
      const res = spawnSync(NODE, [bundleFile, flag], { cwd: workDir, encoding: "utf8", timeout: 15000 });
      assert.equal(res.status, 0, `${flag} exited ${res.status}: ${res.stderr}`);
      assert.ok(res.stdout.includes(pkg.version), `${flag} output should include ${pkg.version}: ${res.stdout}`);
    }
  });

  test("unknown flag exits 2 with a message on stderr", { timeout: 20000 }, () => {
    const res = spawnSync(NODE, [bundleFile, "--definitely-not-a-flag"], { cwd: workDir, encoding: "utf8", timeout: 15000 });
    assert.equal(res.status, 2, `expected exit 2, got ${res.status}; stdout=${res.stdout}; stderr=${res.stderr}`);
    assert.match(res.stderr, /definitely-not-a-flag/);
    assert.ok(!fs.existsSync(path.join(workDir, "jackfield-data")), "a failed invocation must not create a data directory");
  });

  test("bad flag value exits 2", { timeout: 20000 }, () => {
    const res = spawnSync(NODE, [bundleFile, "--port", "not-a-number", "--demo", "--no-open"], {
      cwd: workDir,
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(res.status, 2, `expected exit 2, got ${res.status}; stderr=${res.stderr}`);
    assert.ok(res.stderr.trim().length > 0);
  });

  test("malformed argument shapes exit 2 with a usage hint and start nothing", { timeout: 40000 }, () => {
    const cases = [
      ["port above 65535", ["--port", "70000"], /65535/],
      ["negative port", ["--port", "-1"], /--port|65535/],
      ["missing port value", ["--port"], /needs a value/],
      ["missing token value", ["--demo", "--token"], /needs a value/],
      ["empty token", ["--token=", "--demo"], /needs a value/],
      ["boolean flag with a value", ["--demo=yes"], /does not take a value/],
      ["stray positional argument", ["bench", "--demo"], /Unexpected argument/],
      ["unknown short flag", ["-x"], /Unknown option/],
      ["removed --json flag", ["--json", "--demo"], /--json/],
    ];
    for (const [label, args, pattern] of cases) {
      const res = spawnSync(NODE, [bundleFile, ...args], { cwd: workDir, encoding: "utf8", timeout: 15000 });
      assert.equal(res.status, 2, `${label}: expected exit 2, got ${res.status}; stdout=${res.stdout}; stderr=${res.stderr}`);
      assert.equal(res.stdout, "", `${label}: nothing should be printed to stdout`);
      assert.match(res.stderr, pattern, `${label}: unexpected stderr ${JSON.stringify(res.stderr)}`);
      assert.match(res.stderr, /--help/, `${label}: the error should point at --help`);
    }
    assert.ok(!fs.existsSync(path.join(workDir, "jackfield-data")), "rejected invocations must not create a data directory");
  });

  test("-h prints the same help as --help and exits 0", { timeout: 20000 }, () => {
    const long = spawnSync(NODE, [bundleFile, "--help"], { cwd: workDir, encoding: "utf8", timeout: 15000 });
    const short = spawnSync(NODE, [bundleFile, "-h"], { cwd: workDir, encoding: "utf8", timeout: 15000 });
    assert.equal(short.status, 0, `-h exited ${short.status}: ${short.stderr}`);
    assert.equal(short.stdout, long.stdout, "-h and --help should print identical text");
    assert.equal(short.stderr, "");
    assert.ok(!fs.existsSync(path.join(workDir, "jackfield-data")), "printing help must not create a data directory");
  });

  test("--demo --no-open --port 0 --data <tmp> serves healthz and demo state, then stops", { timeout: 30000 }, async () => {
    const dataDir = path.join(workDir, "data-demo");
    const { child, state } = launchBundle(bundleFile, ["--demo", "--no-open", "--port", "0", "--data", dataDir], { cwd: workDir });
    try {
      const { url, port } = await waitForUrl(state);
      assert.ok(port > 0 && port < 65536, `expected an ephemeral port in the banner, got ${port}`);

      const healthRes = await waitForHealth(url);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.ok, true);
      assert.equal(health.name, "jackfield");
      assert.equal(typeof health.version, "string");

      const stateRes = await fetch(`${url}/api/state`);
      assert.equal(stateRes.status, 200);
      const snapshot = await stateRes.json();
      assert.equal(snapshot.meta.mode, "demo");
      assert.equal(snapshot.meta.demo, true);
      assert.ok(snapshot.engines.some((e) => e.kind === "demo" && e.status.online), "demo engine should be online");
      assert.ok(snapshot.pipelines.length >= 5, "starter pipelines should be seeded");
      assert.ok(Array.isArray(snapshot.runs));

      // The page and its assets are served from the bundle.
      const page = await fetch(`${url}/`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get("content-type") || "", /^text\/html/);
      assert.match(page.headers.get("content-security-policy") || "", /default-src/);

      assert.ok(fs.existsSync(dataDir), "the --data directory should be created");
      const banner = state.out;
      assert.match(banner, /jackfield/);
      assert.match(banner, /demo/i);
      assert.match(banner, new RegExp(`:${port}`), "banner should show the chosen port");
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
  });

  test("the standalone bundle runs a seeded starter end to end", { timeout: 30000 }, async () => {
    const dataDir = path.join(workDir, "data-run");
    const { child, state } = launchBundle(bundleFile, ["--demo", "--no-open", "--port", "0", "--data", dataDir], { cwd: workDir });
    try {
      const { url } = await waitForUrl(state);
      await waitForHealth(url);

      const snapshot = await (await fetch(`${url}/api/state`)).json();
      const starter = snapshot.pipelines.find(
        (p) =>
          Array.isArray(p.inputs) &&
          p.inputs.length > 0 &&
          p.inputs.every((i) => i.type === "text" && i.required) &&
          Array.isArray(p.steps) &&
          p.steps[0] &&
          p.steps[0].type === "llm"
      );
      assert.ok(starter, "expected a seeded text-in, llm-first starter pipeline");
      const inputs = {};
      for (const input of starter.inputs) inputs[input.key] = "Explain what a patch cable does in one calm sentence.";

      const started = await fetch(`${url}/api/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pipelineId: starter.id, inputs }),
      });
      assert.equal(started.status, 202, `POST /api/runs returned ${started.status}`);
      const queued = await started.json();
      assert.equal(queued.run.status, "queued");
      const runId = queued.run.id;

      let run = null;
      await waitFor(
        async () => {
          try {
            const res = await fetch(`${url}/api/runs/${runId}`);
            if (!res.ok) return false;
            run = (await res.json()).run;
            return ["succeeded", "failed", "cancelled"].includes(run.status);
          } catch {
            return false;
          }
        },
        { timeout: 12000, interval: 60, label: "bundled run to reach a terminal status" }
      );
      assert.equal(run.status, "succeeded", `bundled run failed: ${run.error}`);
      assert.equal(run.pipelineId, starter.id);
      assert.equal(run.steps[0].status, "done");
      assert.equal(run.steps[0].type, "llm");
      assert.equal(run.steps[0].engine, "demo", "a bundled demo run should use the built-in demo engine");
      assert.ok(run.steps[0].output && typeof run.steps[0].output.text === "string" && run.steps[0].output.text.trim().length > 0);
      assert.equal(run.output.kind, "text", "the starter's output step should yield text");
      assert.ok(typeof run.output.text === "string" && run.output.text.trim().length > 0, "bundled demo output should not be empty");
      assert.equal(run.output.text.trim(), run.steps[0].output.text.trim(), "{{prev}} should pass the model reply through");

      const after = await (await fetch(`${url}/api/state`)).json();
      assert.ok(
        after.runs.some((r) => r.id === runId && r.status === "succeeded" && r.outputKind === "text"),
        "the finished run should be listed in state as a summary"
      );

      const page = await fetch(`${url}/page-that-does-not-exist`);
      assert.equal(page.status, 404);
      await page.arrayBuffer();
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
  });

  test("JACKFIELD_PORT, JACKFIELD_HOST and JACKFIELD_DATA configure the standalone bundle", { timeout: 30000 }, async () => {
    const dataDir = path.join(workDir, "data-env");
    const { child, state } = launchBundle(bundleFile, ["--demo", "--no-open"], {
      cwd: workDir,
      env: { JACKFIELD_PORT: "0", JACKFIELD_HOST: "127.0.0.1", JACKFIELD_DATA: dataDir },
    });
    try {
      const { url, port } = await waitForUrl(state);
      assert.ok(port > 0 && port < 65536, `JACKFIELD_PORT=0 should pick an ephemeral port, got ${port}`);
      await waitForHealth(url);
      await sleep(200);
      assert.ok(!state.out.includes(":0\n"), `the banner must show the chosen port, not the configured 0: ${state.out}`);
      assert.ok(state.out.includes(dataDir), `the banner should show the JACKFIELD_DATA directory: ${state.out}`);

      const snapshot = await (await fetch(`${url}/api/state`)).json();
      assert.equal(snapshot.meta.mode, "demo", "--demo on the command line still enables demo mode with env config");
      assert.ok(fs.existsSync(dataDir), "JACKFIELD_DATA should be created on startup");
      assert.ok(fs.existsSync(path.join(dataDir, "jackfield.db")), "the SQLite database should live in JACKFIELD_DATA");
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
  });

  test("JACKFIELD_TOKEN is never echoed in the banner", { timeout: 30000 }, async () => {
    const token = `s3cret-${crypto.randomBytes(8).toString("hex")}`;
    const dataDir = path.join(workDir, "data-token");
    const { child, state } = launchBundle(bundleFile, ["--demo", "--no-open", "--port", "0", "--data", dataDir], {
      cwd: workDir,
      env: { JACKFIELD_TOKEN: token },
    });
    try {
      const { url } = await waitForUrl(state);
      // Give the banner a moment to finish flushing.
      await sleep(400);
      assert.ok(!state.out.includes(token), `stdout must not echo JACKFIELD_TOKEN: ${state.out}`);
      assert.ok(!state.err.includes(token), `stderr must not echo JACKFIELD_TOKEN: ${state.err}`);
      assert.match(state.out, /demo/i);

      // Token mode is active: unauthenticated API calls are rejected, the header works.
      const denied = await fetch(`${url}/api/healthz`);
      assert.equal(denied.status, 401);
      await denied.arrayBuffer();
      const allowed = await fetch(`${url}/api/healthz`, { headers: { "x-jackfield-token": token } });
      assert.equal(allowed.status, 200);
      const body = await allowed.json();
      assert.equal(body.ok, true);
      await sleep(200);
      assert.ok(!state.out.includes(token), `stdout must never echo the token: ${state.out}`);
      assert.ok(!state.err.includes(token), `stderr must never echo the token: ${state.err}`);
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
  });

  test("--token on the command line is not echoed in the banner", { timeout: 30000 }, async () => {
    const token = `flag-${crypto.randomBytes(8).toString("hex")}`;
    const dataDir = path.join(workDir, "data-flag-token");
    const { child, state } = launchBundle(bundleFile, ["--demo", "--no-open", "--port", "0", "--data", dataDir, "--token", token], {
      cwd: workDir,
    });
    try {
      await waitForUrl(state);
      await sleep(400);
      assert.ok(!state.out.includes(token), `stdout must not echo --token: ${state.out}`);
      assert.ok(!state.err.includes(token), `stderr must not echo the token: ${state.err}`);
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
  });

  test("remote bind without a token generates one, prints the full URL once, and enforces it", { timeout: 30000 }, async () => {
    const dataDir = path.join(workDir, "data-remote");
    const { child, state } = launchBundle(bundleFile, ["--demo", "--no-open", "--port", "0", "--host", "0.0.0.0", "--data", dataDir], {
      cwd: workDir,
    });
    try {
      const { url } = await waitForUrl(state);
      // The banner can print a moment before the socket accepts connections; wait until it answers.
      const ready = await waitFor(
        async () => {
          try {
            const probe = await fetch(`${url}/api/healthz`);
            await probe.arrayBuffer();
            return probe.status;
          } catch {
            return null;
          }
        },
        { timeout: 10000, interval: 100, label: "remote-bind server to accept connections" }
      );
      assert.equal(ready, 401, "unauthenticated API call must be 401 in token mode");
      const match = state.out.match(/\?token=([A-Za-z0-9_-]+)/);
      assert.ok(match, `banner should print the one-time URL with ?token= for a non-loopback bind: ${state.out}`);
      const token = match[1];
      assert.ok(token.length >= 16, `generated token should be long enough, got ${token.length} chars`);
      assert.equal(state.out.split(token).length - 1, 1, "the generated token should be printed exactly once");
      assert.match(state.out, /token required/i, "banner should state that a token is required");

      // The API is locked until the generated token is presented.
      const healthDenied = await fetch(`${url}/api/healthz`);
      assert.equal(healthDenied.status, 401, "unauthenticated API call must be 401 in token mode");
      await healthDenied.arrayBuffer();
      const stateDenied = await fetch(`${url}/api/state`);
      assert.equal(stateDenied.status, 401);
      await stateDenied.arrayBuffer();

      const allowed = await fetch(`${url}/api/healthz`, { headers: { "x-jackfield-token": token } });
      assert.equal(allowed.status, 200, "generated token via X-Jackfield-Token should grant access");
      const health = await allowed.json();
      assert.equal(health.ok, true);
      assert.equal(health.name, "jackfield");

      // The printed ?token= URL exchanges for the session cookie.
      const exchange = await fetch(`${url}/?token=${encodeURIComponent(token)}`, { redirect: "manual" });
      assert.equal(exchange.status, 303, `expected 303 from the ?token= exchange, got ${exchange.status}`);
      await exchange.arrayBuffer();
      const cookies = typeof exchange.headers.getSetCookie === "function" ? exchange.headers.getSetCookie() : [exchange.headers.get("set-cookie") || ""];
      assert.ok(cookies.some((c) => /^jf_token=/.test(c) && /HttpOnly/i.test(c) && /SameSite=Strict/i.test(c)), "exchange should set an HttpOnly SameSite=Strict jf_token cookie");
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
  });

  test("a second copy on an already-used port exits 1 with a clear message", { timeout: 30000 }, async () => {
    const dataA = path.join(workDir, "data-holder");
    const dataB = path.join(workDir, "data-contender");
    const { child, state } = launchBundle(bundleFile, ["--demo", "--no-open", "--port", "0", "--data", dataA], { cwd: workDir });
    try {
      const { url, port } = await waitForUrl(state);
      await waitForHealth(url);
      const contender = spawnSync(NODE, [bundleFile, "--demo", "--no-open", "--port", String(port), "--data", dataB], {
        cwd: workDir,
        encoding: "utf8",
        timeout: 15000,
        env: cleanEnv(),
      });
      assert.equal(
        contender.status,
        1,
        `expected exit 1 when the port is taken, got ${contender.status}; stdout=${contender.stdout}; stderr=${contender.stderr}`
      );
      assert.match(contender.stderr, /already in use/i, `stderr should explain the conflict: ${contender.stderr}`);
      assert.ok(contender.stderr.includes(String(port)), `stderr should name the port: ${contender.stderr}`);
      assert.match(contender.stderr, /--port/, "stderr should suggest picking another port");
      assert.ok(!/local\s+http/.test(contender.stdout), "a failed start must not print a listening banner");
      assert.equal(state.exited, false, "the first copy should keep running");
      const still = await fetch(`${url}/api/healthz`);
      assert.equal(still.status, 200);
      await still.arrayBuffer();
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
  });

  test("without --data the bundle stores state in ./jackfield-data under the working directory", { timeout: 30000 }, async () => {
    const cwd = path.join(workDir, "default-cwd");
    fs.mkdirSync(cwd, { recursive: true });
    const { child, state } = launchBundle(bundleFile, ["--demo", "--no-open", "--port", "0"], { cwd });
    try {
      const { url } = await waitForUrl(state);
      await waitForHealth(url);
      const defaultDir = path.join(cwd, "jackfield-data");
      assert.ok(fs.existsSync(path.join(defaultDir, "jackfield.db")), "the SQLite file should be created in ./jackfield-data");
      await sleep(150);
      assert.ok(state.out.includes(defaultDir), `banner should show the absolute data directory: ${state.out}`);
      const snapshot = await (await fetch(`${url}/api/state`)).json();
      assert.equal(snapshot.meta.mode, "demo");
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
    assert.ok(!fs.existsSync(path.join(workDir, "jackfield-data")), "nothing should be written to the launch directory of other tests");
  });
});

// SPEC §4: `node src/cli.js [options]` and `node jackfield.js [options]` behave the same.
describe("source CLI src/cli.js", { skip }, () => {
  let workDir;
  let bundleFile;

  before(() => {
    workDir = makeTempDir("jackfield-src-cli-");
    bundleFile = path.join(workDir, "jackfield.js");
    fs.copyFileSync(BUNDLE_PATH, bundleFile);
  });

  after(() => {
    safeRm(workDir);
  });

  test("--help and --version match the single-file bundle byte for byte", { timeout: 30000 }, () => {
    for (const args of [["--help"], ["-h"], ["--version"], ["-v"]]) {
      const src = spawnSync(NODE, [CLI_PATH, ...args], { cwd: workDir, encoding: "utf8", timeout: 15000, env: cleanEnv() });
      const bundle = spawnSync(NODE, [bundleFile, ...args], { cwd: workDir, encoding: "utf8", timeout: 15000, env: cleanEnv() });
      assert.equal(src.status, 0, `src/cli.js ${args.join(" ")} exited ${src.status}: ${src.stderr}`);
      assert.equal(src.status, bundle.status, `${args.join(" ")}: exit status should match the bundle`);
      assert.equal(src.stdout, bundle.stdout, `${args.join(" ")}: stdout should match the bundle`);
      assert.equal(src.stderr, "", `${args.join(" ")}: nothing should be written to stderr`);
    }
    assert.ok(!fs.existsSync(path.join(workDir, "jackfield-data")), "printing help or version must not create a data directory");
  });

  test("unknown flags and bad values exit 2 with the same stderr as the bundle", { timeout: 40000 }, () => {
    for (const args of [["--bogus-flag"], ["--port", "not-a-number", "--demo"], ["--port"], ["--demo=yes"]]) {
      const src = spawnSync(NODE, [CLI_PATH, ...args], { cwd: workDir, encoding: "utf8", timeout: 15000, env: cleanEnv() });
      const bundle = spawnSync(NODE, [bundleFile, ...args], { cwd: workDir, encoding: "utf8", timeout: 15000, env: cleanEnv() });
      assert.equal(src.status, 2, `src/cli.js ${args.join(" ")}: expected exit 2, got ${src.status}; stderr=${src.stderr}`);
      assert.equal(src.stdout, "", `src/cli.js ${args.join(" ")}: nothing should be printed to stdout`);
      assert.equal(src.stderr, bundle.stderr, `src/cli.js ${args.join(" ")}: stderr should match the bundle`);
      assert.match(src.stderr, /--help/, "the error should point at --help");
    }
    assert.ok(!fs.existsSync(path.join(workDir, "jackfield-data")), "rejected invocations must not create a data directory");
  });

  test("node src/cli.js --demo --no-open --port 0 --data <tmp> serves healthz and demo state, then stops", { timeout: 30000 }, async () => {
    const dataDir = path.join(workDir, "data-src-demo");
    const { child, state } = launchBundle(CLI_PATH, ["--demo", "--no-open", "--port", "0", "--data", dataDir], { cwd: workDir });
    try {
      const { url, port } = await waitForUrl(state);
      assert.ok(port > 0 && port < 65536, `expected an ephemeral port in the banner, got ${port}`);

      const healthRes = await waitForHealth(url);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.ok, true);
      assert.equal(health.name, "jackfield");

      const stateRes = await fetch(`${url}/api/state`);
      assert.equal(stateRes.status, 200);
      const snapshot = await stateRes.json();
      assert.equal(snapshot.meta.mode, "demo");
      assert.equal(snapshot.meta.demo, true);
      assert.ok(snapshot.engines.some((e) => e.kind === "demo" && e.status.online), "demo engine should be online");
      assert.ok(snapshot.pipelines.length >= 5, "starter pipelines should be seeded");
      assert.ok(Array.isArray(snapshot.runs));

      assert.ok(fs.existsSync(path.join(dataDir, "jackfield.db")), "the SQLite database should live in --data");
      assert.match(state.out, /jackfield/);
      assert.match(state.out, /demo/i);
    } finally {
      await killChild(child);
    }
    assert.ok(state.exited, "server process should exit after being stopped");
  });
});
