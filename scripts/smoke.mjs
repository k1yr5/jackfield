#!/usr/bin/env node
// Smoke test for the single-file jackfield.js build (docs/SPEC.md §4, §8, §10).
// Usage: node scripts/smoke.mjs [--port 18180]
// Runs `jackfield.js --help`, starts a demo server against a throwaway data dir, checks the
// core routes and assets, submits a text-input starter pipeline, polls it to succeeded, kills
// the server and removes the data dir. Zero dependencies; exits 1 on the first failure.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = path.join(ROOT, "jackfield.js");
const args = process.argv.slice(2);
let port = 18180;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port") {
    port = Number(args[++i]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      console.error("smoke: --port needs an integer 1..65535");
      process.exit(2);
    }
  } else {
    console.error("smoke: unknown argument " + args[i]);
    process.exit(2);
  }
}

const base = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let child = null;
let dataDir = null;
let serverLog = "";

function fail(message) {
  console.error("FAIL " + message);
  if (serverLog.trim()) console.error("--- server output ---\n" + serverLog.trim().slice(-3000));
}

async function get(pathname, expect = 200) {
  const res = await fetch(base + pathname, { redirect: "manual" });
  const body = await res.text();
  if (res.status !== expect) throw new Error(`GET ${pathname} -> ${res.status} (expected ${expect}): ${body.slice(0, 200)}`);
  return { res, body };
}

async function api(pathname, options, expect) {
  const res = await fetch(base + pathname, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options && options.headers) },
  });
  const body = await res.text();
  if (res.status !== expect) throw new Error(`${(options && options.method) || "GET"} ${pathname} -> ${res.status} (expected ${expect}): ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

async function stopServer() {
  if (!child) return;
  const proc = child;
  child = null;
  if (proc.exitCode === null) {
    proc.kill();
    await Promise.race([
      new Promise((resolve) => proc.once("exit", resolve)),
      sleep(3000),
    ]);
    if (proc.exitCode === null) {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      else proc.kill("SIGKILL");
    }
  }
}

async function cleanup() {
  await stopServer();
  if (dataDir) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // Temp dir cleanup is best effort on Windows (file handles can linger briefly).
    }
    dataDir = null;
  }
}

function pickTextPipeline(pipelines) {
  const textOnly = (p) => Array.isArray(p.inputs) && p.inputs.every((inp) => inp && inp.type === "text");
  return (
    pipelines.find((p) => textOnly(p) && p.inputs.some((inp) => inp.type === "text")) ||
    pipelines.find((p) => textOnly(p) && p.inputs.length === 0) ||
    null
  );
}

async function main() {
  if (!fs.existsSync(ENTRY)) {
    fail("jackfield.js is missing at the repo root (run `npm run build`)");
    return 1;
  }

  const help = spawnSync(process.execPath, [ENTRY, "--help"], { cwd: ROOT, encoding: "utf8", timeout: 10000 });
  if (help.status !== 0) {
    fail(`node jackfield.js --help exited ${help.status}: ${(help.stderr || help.stdout || "").trim().slice(0, 300)}`);
    return 1;
  }
  console.log("ok   --help exit 0");

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-smoke-"));
  child = spawn(process.execPath, [ENTRY, "--demo", "--no-open", "--port", String(port), "--data", dataDir], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.on("data", (chunk) => { serverLog += chunk; });
  child.stderr.on("data", (chunk) => { serverLog += chunk; });

  let health = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      fail(`demo server exited early with code ${child.exitCode}`);
      return 1;
    }
    try {
      const res = await fetch(base + "/api/healthz");
      if (res.ok) {
        health = await res.json();
        break;
      }
    } catch {
      // server not listening yet
    }
    await sleep(150);
  }
  if (!health) {
    fail(`demo server did not answer /api/healthz within 15s on ${base}`);
    return 1;
  }
  if (health.ok !== true || health.name !== "jackfield") {
    fail("unexpected /api/healthz body: " + JSON.stringify(health));
    return 1;
  }
  console.log(`ok   /api/healthz ${health.version || ""}`.trim());

  const state = await api("/api/state", undefined, 200);
  if (!state.meta || state.meta.mode !== "demo") {
    fail("/api/state meta.mode is not demo: " + JSON.stringify(state.meta));
    return 1;
  }
  if (!Array.isArray(state.pipelines) || state.pipelines.length < 1) {
    fail("/api/state returned no pipelines");
    return 1;
  }
  if (!Array.isArray(state.engines) || state.engines.length < 1) {
    fail("/api/state returned no engines");
    return 1;
  }
  console.log(`ok   /api/state mode=demo pipelines=${state.pipelines.length} engines=${state.engines.length}`);

  const assets = [
    ["/", (type) => type.includes("text/html")],
    ["/assets/app.js", (type) => type.includes("javascript")],
    ["/assets/app.css", (type) => type.includes("text/css")],
    ["/assets/icon.svg", (type) => type.includes("svg")],
  ];
  for (const [pathname, typeOk] of assets) {
    const { res, body } = await get(pathname);
    const type = res.headers.get("content-type") || "";
    if (!body.length) {
      fail(`GET ${pathname} returned an empty body`);
      return 1;
    }
    if (!typeOk(type.toLowerCase())) {
      fail(`GET ${pathname} has unexpected content-type: ${type}`);
      return 1;
    }
    if (pathname.startsWith("/assets/")) {
      const cache = res.headers.get("cache-control") || "";
      if (!cache.toLowerCase().includes("no-cache")) {
        fail(`GET ${pathname} is missing Cache-Control: no-cache (got "${cache}")`);
        return 1;
      }
    }
    console.log(`ok   GET ${pathname} (${body.length} bytes)`);
  }

  // The served UI must be the bytes of the current generated bundle (src/ui/bundle.js), so a
  // stale jackfield.js cannot pass smoke with an old page or stylesheet.
  const bundle = createRequire(import.meta.url)(path.join(ROOT, "src", "ui", "bundle.js"));
  const expectedBodies = [
    ["/", bundle.html],
    ["/assets/app.js", bundle.js],
    ["/assets/app.css", bundle.css],
    ["/assets/icon.svg", bundle.icon],
  ];
  for (const [pathname, expected] of expectedBodies) {
    const { body } = await get(pathname);
    if (body !== String(expected)) {
      fail(`GET ${pathname} (${Buffer.byteLength(body)} bytes) differs from src/ui/bundle.js (${Buffer.byteLength(String(expected))} bytes) - rebuild jackfield.js`);
      return 1;
    }
  }
  console.log("ok   served page and assets match src/ui/bundle.js");

  // SPEC §8: favicon is 204, unknown /api/* is 404 JSON {error}, unknown pages are 404 text/plain.
  const fav = await fetch(base + "/favicon.ico", { redirect: "manual" });
  await fav.text();
  if (fav.status !== 204) {
    fail(`GET /favicon.ico -> ${fav.status} (expected 204)`);
    return 1;
  }
  const missingApi = await fetch(base + "/api/smoke-does-not-exist");
  const missingApiType = (missingApi.headers.get("content-type") || "").toLowerCase();
  const missingApiBody = await missingApi.text();
  let missingApiJson = null;
  try { missingApiJson = JSON.parse(missingApiBody); } catch { /* not JSON */ }
  if (missingApi.status !== 404 || !missingApiType.includes("application/json") || !missingApiJson || typeof missingApiJson.error !== "string") {
    fail(`GET /api/smoke-does-not-exist -> ${missingApi.status} ${missingApiType} ${missingApiBody.slice(0, 120)} (expected 404 JSON {error})`);
    return 1;
  }
  const missingPage = await fetch(base + "/smoke-does-not-exist");
  const missingPageType = (missingPage.headers.get("content-type") || "").toLowerCase();
  await missingPage.text();
  if (missingPage.status !== 404 || !missingPageType.includes("text/plain")) {
    fail(`GET /smoke-does-not-exist -> ${missingPage.status} ${missingPageType} (expected 404 text/plain)`);
    return 1;
  }
  console.log("ok   /favicon.ico 204, unknown API 404 JSON, unknown page 404 text/plain");

  // SPEC §8: non-GET on a known route is 405 JSON with an Allow header naming the valid methods.
  const notAllowed = await fetch(base + "/api/healthz", { method: "PUT" });
  const notAllowedType = (notAllowed.headers.get("content-type") || "").toLowerCase();
  const notAllowedAllow = notAllowed.headers.get("allow") || "";
  const notAllowedBody = await notAllowed.text();
  let notAllowedJson = null;
  try { notAllowedJson = JSON.parse(notAllowedBody); } catch { /* not JSON */ }
  if (notAllowed.status !== 405 || !notAllowedType.includes("application/json") || !/\bGET\b/.test(notAllowedAllow) || !notAllowedJson || typeof notAllowedJson.error !== "string") {
    fail(`PUT /api/healthz -> ${notAllowed.status} ${notAllowedType} Allow="${notAllowedAllow}" ${notAllowedBody.slice(0, 120)} (expected 405 JSON {error} + Allow)`);
    return 1;
  }
  console.log(`ok   PUT /api/healthz 405 Allow: ${notAllowedAllow}`);

  const pipeline = pickTextPipeline(state.pipelines);
  if (!pipeline) {
    fail("no text-input starter pipeline found in /api/state");
    return 1;
  }
  const inputs = {};
  for (const inp of pipeline.inputs) {
    if (inp.default !== undefined && inp.default !== null && String(inp.default).length) inputs[inp.key] = String(inp.default);
    else if (inp.required !== false) inputs[inp.key] = `Smoke test input for ${inp.label || inp.key}.`;
  }
  const started = await api("/api/runs", { method: "POST", body: JSON.stringify({ pipelineId: pipeline.id, inputs }) }, 202);
  if (!started.run || !started.run.id) {
    fail("POST /api/runs did not return a run id");
    return 1;
  }
  const runId = started.run.id;
  let run = started.run;
  const runDeadline = Date.now() + 25000;
  while (Date.now() < runDeadline) {
    if (["succeeded", "failed", "cancelled"].includes(run.status)) break;
    await sleep(150);
    run = (await api(`/api/runs/${encodeURIComponent(runId)}`, undefined, 200)).run;
  }
  if (run.status !== "succeeded") {
    fail(`run ${runId} (${pipeline.name}) on "${pipeline.id}" ended ${run.status}: ${run.error || "no error message"}`);
    return 1;
  }
  if (!run.output || typeof run.output !== "object" || !run.output.kind) {
    fail(`run ${runId} (${pipeline.name}) succeeded without an output object: ${JSON.stringify(run.output)}`);
    return 1;
  }
  if (run.output.kind === "text" && !String(run.output.text || "").length) {
    fail(`run ${runId} (${pipeline.name}) succeeded with an empty text output`);
    return 1;
  }
  const steps = Array.isArray(run.steps) ? run.steps : [];
  if (steps.length !== (pipeline.steps || []).length || steps.some((s) => !s || s.status !== "done")) {
    fail(`run ${runId} (${pipeline.name}) step records do not match the pipeline: ${JSON.stringify(steps.map((s) => s && s.status))}`);
    return 1;
  }
  const history = await api(`/api/runs?pipelineId=${encodeURIComponent(pipeline.id)}`, undefined, 200);
  if (!Array.isArray(history.runs) || !history.runs.some((r) => r && r.id === runId && r.status === "succeeded")) {
    fail(`run ${runId} is missing from GET /api/runs?pipelineId=${pipeline.id}`);
    return 1;
  }
  console.log(`ok   run ${runId} "${pipeline.name}" succeeded (${steps.length} steps, ${run.durationMs ?? "?"} ms, output=${run.output.kind})`);

  await cleanup();
  console.log("smoke: PASS");
  return 0;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  fail(err && err.message ? err.message : String(err));
  code = 1;
} finally {
  await cleanup();
}
process.exit(code);
