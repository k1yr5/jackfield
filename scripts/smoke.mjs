#!/usr/bin/env node
// Smoke test for the single-file jackfield.js build (docs/SPEC.md §4, §8, §10).
// Usage: node scripts/smoke.mjs [--port 18180]
// Runs `jackfield.js --help`, starts a demo server against a throwaway data dir, checks the
// core routes and assets, submits a text-input starter pipeline (then the TTS and image
// starters with their artifacts), polls them to succeeded, kills the server and removes the
// data dir. Zero dependencies; exits 1 on the first failure.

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

  const ver = spawnSync(process.execPath, [ENTRY, "--version"], { cwd: ROOT, encoding: "utf8", timeout: 10000 });
  const verLine = (ver.stdout || "").trim();
  if (ver.status !== 0 || !/^jackfield \d+\.\d+\.\d+/.test(verLine)) {
    fail(`node jackfield.js --version exited ${ver.status} with ${JSON.stringify(verLine.slice(0, 120))}`);
    return 1;
  }
  console.log(`ok   --version ${verLine}`);

  for (const bad of [["--bogus"], ["--port", "abc"], ["--port", "70000"], ["--port"]]) {
    const r = spawnSync(process.execPath, [ENTRY, ...bad], { cwd: ROOT, encoding: "utf8", timeout: 10000 });
    if (r.status !== 2 || (r.stdout || "").trim() !== "" || (r.stderr || "").trim() === "") {
      fail(`node jackfield.js ${bad.join(" ")} -> exit ${r.status}, stdout ${JSON.stringify((r.stdout || "").trim().slice(0, 80))}, stderr ${JSON.stringify((r.stderr || "").trim().slice(0, 80))} (expected exit 2, empty stdout, non-empty stderr)`);
      return 1;
    }
  }
  console.log("ok   bad CLI arguments exit 2 with empty stdout and a stderr message");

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

  // Hardening headers (SPEC §8: same security headers + CSP on every served page/asset).
  {
    const { res } = await get("/");
    const h = (name) => res.headers.get(name) || "";
    const expected = [
      ["x-content-type-options", "nosniff"],
      ["referrer-policy", "no-referrer"],
      ["x-frame-options", "DENY"],
    ];
    for (const [name, value] of expected) {
      if (h(name).toLowerCase() !== value.toLowerCase()) {
        fail(`GET / header ${name} is "${h(name)}" (expected "${value}")`);
        return 1;
      }
    }
    const csp = h("content-security-policy");
    if (!csp.includes("default-src 'self'") || !csp.includes("frame-ancestors 'none'")) {
      fail(`GET / Content-Security-Policy is missing default-src 'self' / frame-ancestors 'none': "${csp}"`);
      return 1;
    }
    if (!h("permissions-policy")) {
      fail("GET / is missing Permissions-Policy");
      return 1;
    }
    console.log("ok   security headers + CSP on GET /");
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

  // SPEC §8: uploads take a raw body with the file's own content type and artifacts come back
  // as the same bytes with the download headers; unsupported types are refused with 415 JSON.
  const wav = Buffer.alloc(52);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(wav.length - 44, 40);
  const uploadRes = await fetch(base + "/api/uploads?name=" + encodeURIComponent("smoke clip.wav"), {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: wav,
  });
  const uploadBody = await uploadRes.text();
  let uploaded = null;
  try { uploaded = JSON.parse(uploadBody).artifact; } catch { /* reported below */ }
  if (uploadRes.status !== 201 || !uploaded || !/^art_[0-9a-f]+$/.test(uploaded.id || "") || uploaded.kind !== "upload" || uploaded.mime !== "audio/wav" || uploaded.name !== "smoke clip.wav" || uploaded.bytes !== wav.length || !/^[0-9a-f]{64}$/.test(uploaded.sha256 || "") || uploaded.url !== `/api/artifacts/${uploaded.id}`) {
    fail(`POST /api/uploads -> ${uploadRes.status} ${uploadBody.slice(0, 200)} (expected 201 upload artifact for "smoke clip.wav")`);
    return 1;
  }
  const served = await fetch(base + uploaded.url);
  const servedBytes = Buffer.from(await served.arrayBuffer());
  const servedHeaders = served.headers;
  if (served.status !== 200 || !servedBytes.equals(wav)) {
    fail(`GET ${uploaded.url} -> ${served.status} (${servedBytes.length} bytes, expected the ${wav.length} uploaded bytes)`);
    return 1;
  }
  if ((servedHeaders.get("content-type") || "").toLowerCase() !== "audio/wav" || servedHeaders.get("content-length") !== String(wav.length)) {
    fail(`GET ${uploaded.url} headers content-type="${servedHeaders.get("content-type")}" content-length="${servedHeaders.get("content-length")}"`);
    return 1;
  }
  const cache = (servedHeaders.get("cache-control") || "").toLowerCase();
  const inlineDisp = servedHeaders.get("content-disposition") || "";
  if (cache !== "private, max-age=3600" || inlineDisp !== 'inline; filename="smoke clip.wav"') {
    fail(`GET ${uploaded.url} headers cache-control="${cache}" content-disposition="${inlineDisp}"`);
    return 1;
  }
  const dlRes = await fetch(base + uploaded.url + "?download=1");
  await dlRes.arrayBuffer();
  const dlDisp = dlRes.headers.get("content-disposition") || "";
  if (dlRes.status !== 200 || dlDisp !== 'attachment; filename="smoke clip.wav"') {
    fail(`GET ${uploaded.url}?download=1 -> ${dlRes.status} content-disposition="${dlDisp}" (expected attachment)`);
    return 1;
  }
  // Names with characters outside printable ASCII keep an ASCII fallback plus an RFC 5987
  // filename* copy on the served artifact, so browsers save the real name.
  const uniName = "caf\u00e9 memo.wav";
  const uniRes = await fetch(base + "/api/uploads?name=" + encodeURIComponent(uniName), {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: wav,
  });
  const uniBody = await uniRes.text();
  let uniArt = null;
  try { uniArt = JSON.parse(uniBody).artifact; } catch { /* reported below */ }
  if (uniRes.status !== 201 || !uniArt || uniArt.name !== uniName || !/^art_[0-9a-f]+$/.test(uniArt.id || "")) {
    fail(`POST /api/uploads (unicode name) -> ${uniRes.status} ${uniBody.slice(0, 200)} (expected 201 artifact named ${JSON.stringify(uniName)})`);
    return 1;
  }
  const uniStar = `; filename*=UTF-8''caf%C3%A9%20memo.wav`;
  const uniInline = await fetch(base + uniArt.url);
  await uniInline.arrayBuffer();
  const uniInlineDisp = uniInline.headers.get("content-disposition") || "";
  if (uniInline.status !== 200 || uniInlineDisp !== `inline; filename="caf_ memo.wav"${uniStar}`) {
    fail(`GET ${uniArt.url} (unicode name) -> ${uniInline.status} content-disposition="${uniInlineDisp}"`);
    return 1;
  }
  const uniDl = await fetch(base + uniArt.url + "?download=1");
  await uniDl.arrayBuffer();
  const uniDlDisp = uniDl.headers.get("content-disposition") || "";
  if (uniDl.status !== 200 || uniDlDisp !== `attachment; filename="caf_ memo.wav"${uniStar}`) {
    fail(`GET ${uniArt.url}?download=1 (unicode name) -> ${uniDl.status} content-disposition="${uniDlDisp}"`);
    return 1;
  }
  const badUpload = await fetch(base + "/api/uploads?name=smoke.html", { method: "POST", headers: { "Content-Type": "text/html" }, body: "<script>alert(1)</script>" });
  const badUploadBody = await badUpload.text();
  let badUploadJson = null;
  try { badUploadJson = JSON.parse(badUploadBody); } catch { /* not JSON */ }
  if (badUpload.status !== 415 || !badUploadJson || typeof badUploadJson.error !== "string") {
    fail(`POST /api/uploads (text/html) -> ${badUpload.status} ${badUploadBody.slice(0, 120)} (expected 415 JSON {error})`);
    return 1;
  }
  const missingArtifact = await fetch(base + "/api/artifacts/art_smokedoesnotexist");
  const missingArtifactType = (missingArtifact.headers.get("content-type") || "").toLowerCase();
  await missingArtifact.text();
  if (missingArtifact.status !== 404 || !missingArtifactType.includes("application/json")) {
    fail(`GET /api/artifacts/art_smokedoesnotexist -> ${missingArtifact.status} ${missingArtifactType} (expected 404 JSON)`);
    return 1;
  }
  console.log(`ok   upload -> ${uploaded.id} (${wav.length} bytes audio/wav), inline/download headers and 415/404 replies, unicode ${uniArt.id} with filename* inline/attachment`);

  // SPEC §8: POST /api/runs refuses an unknown pipeline with 404 and a missing required input
  // with 400 whose message names the input label; neither may create a run.
  const unknownRun = await fetch(base + "/api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pipelineId: "pip_smokedoesnotexist", inputs: {} }) });
  const unknownRunBody = await unknownRun.text();
  let unknownRunJson = null;
  try { unknownRunJson = JSON.parse(unknownRunBody); } catch { /* not JSON */ }
  if (unknownRun.status !== 404 || !unknownRunJson || typeof unknownRunJson.error !== "string") {
    fail(`POST /api/runs (unknown pipeline) -> ${unknownRun.status} ${unknownRunBody.slice(0, 120)} (expected 404 JSON {error})`);
    return 1;
  }

  // SPEC §8: GET /api/stream is SSE - `event: hello` on connect, then one `run` event per
  // run change. Open the stream before the run starts so the final event cannot be missed.
  const sseAbort = new AbortController();
  const sseRes = await fetch(base + "/api/stream", { signal: sseAbort.signal, headers: { Accept: "text/event-stream" } });
  const sseType = (sseRes.headers.get("content-type") || "").toLowerCase();
  if (sseRes.status !== 200 || !sseType.includes("text/event-stream")) {
    await sseRes.body?.cancel().catch(() => {});
    fail(`GET /api/stream -> ${sseRes.status} ${sseType || "(no content-type)"} (expected 200 text/event-stream)`);
    return 1;
  }
  const sseReader = sseRes.body.getReader();
  const sseDecoder = new TextDecoder();
  const sseEvents = [];
  let sseBuffer = "";
  const ssePump = (async () => {
    try {
      for (;;) {
        const { value, done } = await sseReader.read();
        if (done) break;
        sseBuffer += sseDecoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        let cut;
        while ((cut = sseBuffer.indexOf("\n\n")) !== -1) {
          const block = sseBuffer.slice(0, cut);
          sseBuffer = sseBuffer.slice(cut + 2);
          const event = (block.match(/^event: ?(.*)$/m) || [])[1] || "message";
          const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
          sseEvents.push({ event, data });
        }
      }
    } catch {
      // Aborted by the caller once the assertions below are done.
    }
  })();
  async function waitForSse(predicate, timeoutMs, what) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const hit = sseEvents.find(predicate);
      if (hit) return hit;
      await sleep(25);
    }
    fail(`GET /api/stream did not deliver ${what} within ${timeoutMs} ms (saw: ${sseEvents.map((e) => e.event).join(", ") || "nothing"})`);
    return null;
  }
  const helloEvent = await waitForSse((e) => e.event === "hello", 3000, "event: hello");
  if (!helloEvent) return 1;
  let hello = null;
  try { hello = JSON.parse(helloEvent.data); } catch { /* reported below */ }
  if (!hello || typeof hello.version !== "string" || hello.mode !== "demo") {
    fail(`event: hello carried unexpected data: ${helloEvent.data.slice(0, 200)} (expected {version, mode:"demo"})`);
    return 1;
  }
  console.log(`ok   GET /api/stream event: hello version=${hello.version} mode=${hello.mode}`);

  // HEAD /api/stream is a cheap liveness probe: 200, event-stream type, empty body, and it
  // must not take a client slot (the cap block below still fits 23 more streams beside hello).
  const headStream = await fetch(base + "/api/stream", { method: "HEAD", headers: { Accept: "text/event-stream" } });
  const headStreamType = (headStream.headers.get("content-type") || "").toLowerCase();
  const headStreamBody = await headStream.text();
  if (headStream.status !== 200 || !headStreamType.includes("text/event-stream") || headStreamBody.length !== 0) {
    fail(`HEAD /api/stream -> ${headStream.status} ${headStreamType || "(no content-type)"}, ${headStreamBody.length} body bytes (expected 200 text/event-stream with an empty body)`);
    return 1;
  }
  console.log("ok   HEAD /api/stream: 200 text/event-stream, empty body, no client slot taken");

  // SPEC §8: GET /api/stream caps live connections (24). With the hello stream above already
  // open, 23 more are accepted and the 25th total is refused with 503 JSON {error} and a
  // numeric Retry-After header, never a hang or a dropped socket; closing them frees the slot.
  const extraStreams = [];
  const extraAbort = new AbortController();
  try {
    for (let i = 0; i < 23; i++) {
      const res = await fetch(base + "/api/stream", { signal: extraAbort.signal, headers: { Accept: "text/event-stream" } });
      const type = (res.headers.get("content-type") || "").toLowerCase();
      if (res.status !== 200 || !type.includes("text/event-stream")) {
        await res.body?.cancel().catch(() => {});
        fail(`GET /api/stream live connection ${i + 2} of 24 -> ${res.status} ${type || "(no content-type)"} (expected 200 text/event-stream before the cap)`);
        return 1;
      }
      extraStreams.push(res);
    }
    const over = await fetch(base + "/api/stream", { headers: { Accept: "text/event-stream" } });
    const overType = (over.headers.get("content-type") || "").toLowerCase();
    const retryAfter = over.headers.get("retry-after");
    const overBody = await over.text();
    let overJson = null;
    try { overJson = JSON.parse(overBody); } catch { /* reported below */ }
    const retrySecs = Number(retryAfter);
    const retryOk = typeof retryAfter === "string" && /^\d+$/.test(retryAfter.trim()) && retrySecs >= 1 && retrySecs <= 60;
    if (over.status !== 503 || !overType.includes("application/json") || !overJson || typeof overJson.error !== "string" || !overJson.error.trim() || !retryOk) {
      fail(`GET /api/stream beyond 24 live connections -> ${over.status} ${overType || "(no content-type)"}, Retry-After ${JSON.stringify(retryAfter)}, body ${overBody.slice(0, 160)} (expected 503 JSON {error} with a numeric Retry-After of 1..60 seconds)`);
      return 1;
    }
    extraAbort.abort();
    extraStreams.length = 0;
    let recovered = false;
    const until = Date.now() + 3000;
    while (Date.now() < until) {
      const probeAbort = new AbortController();
      let probe;
      try {
        probe = await fetch(base + "/api/stream", { signal: probeAbort.signal, headers: { Accept: "text/event-stream" } });
      } catch {
        await sleep(50);
        continue;
      }
      const probeType = (probe.headers.get("content-type") || "").toLowerCase();
      const accepted = probe.status === 200 && probeType.includes("text/event-stream");
      if (!accepted) await probe.text().catch(() => {});
      probeAbort.abort();
      if (accepted) {
        recovered = true;
        break;
      }
      await sleep(50);
    }
    if (!recovered) {
      fail("GET /api/stream was still refused after the 23 extra streams were closed (expected the slot to free within 3s)");
      return 1;
    }
    console.log(`ok   GET /api/stream cap: 24 live streams accepted, the 25th -> 503 JSON {error} Retry-After ${retrySecs}s, slot freed after close`);
  } finally {
    if (!extraAbort.signal.aborted) extraAbort.abort();
    extraStreams.length = 0;
  }

  const pipeline = pickTextPipeline(state.pipelines);
  if (!pipeline) {
    fail("no text-input starter pipeline found in /api/state");
    return 1;
  }
  // A required input with no default must be refused by name before any run row is created.
  const requiredInput = pipeline.inputs.find((inp) => inp && inp.required !== false && !(inp.default !== undefined && inp.default !== null && String(inp.default).length));
  if (requiredInput) {
    const missingInput = await fetch(base + "/api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pipelineId: pipeline.id, inputs: {} }) });
    const missingInputBody = await missingInput.text();
    let missingInputJson = null;
    try { missingInputJson = JSON.parse(missingInputBody); } catch { /* not JSON */ }
    if (missingInput.status !== 400 || !missingInputJson || typeof missingInputJson.error !== "string" || !missingInputJson.error.includes(requiredInput.label || requiredInput.key)) {
      fail(`POST /api/runs (missing "${requiredInput.label || requiredInput.key}") -> ${missingInput.status} ${missingInputBody.slice(0, 160)} (expected 400 naming the input)`);
      return 1;
    }
  }
  // SPEC §8: an unknown pipeline is a 404 JSON error and leaves no run row behind.
  const beforeUnknown = await api("/api/runs?limit=100", undefined, 200);
  const unknownPipeRes = await fetch(base + "/api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pipelineId: "pip_smoke_does_not_exist", inputs: {} }) });
  const unknownPipeType = unknownPipeRes.headers.get("content-type") || "";
  const unknownPipeBody = await unknownPipeRes.text();
  let unknownPipeJson = null;
  try { unknownPipeJson = JSON.parse(unknownPipeBody); } catch { /* not JSON */ }
  if (unknownPipeRes.status !== 404 || !unknownPipeType.includes("application/json") || !unknownPipeJson || typeof unknownPipeJson.error !== "string" || !unknownPipeJson.error) {
    fail(`POST /api/runs (unknown pipeline) -> ${unknownPipeRes.status} ${unknownPipeBody.slice(0, 160)} (expected 404 JSON {error})`);
    return 1;
  }
  const afterUnknown = await api("/api/runs?limit=100", undefined, 200);
  if (!Array.isArray(beforeUnknown.runs) || !Array.isArray(afterUnknown.runs) || afterUnknown.runs.length !== beforeUnknown.runs.length) {
    fail(`POST /api/runs (unknown pipeline) changed the run list: ${(beforeUnknown.runs || []).length} -> ${(afterUnknown.runs || []).length}`);
    return 1;
  }
  console.log("ok   POST /api/runs unknown pipeline 404 JSON {error}, run list unchanged");
  // SPEC §8: an unknown run id is a 404 JSON error on read, cancel and delete.
  for (const [method, path, label] of [
    ["GET", "/api/runs/run_smoke_does_not_exist", "GET unknown run"],
    ["POST", "/api/runs/run_smoke_does_not_exist/cancel", "POST cancel unknown run"],
    ["DELETE", "/api/runs/run_smoke_does_not_exist", "DELETE unknown run"],
  ]) {
    const res = await fetch(base + path, { method });
    const type = res.headers.get("content-type") || "";
    const body = await res.text();
    let json = null;
    try { json = JSON.parse(body); } catch { /* not JSON */ }
    if (res.status !== 404 || !type.includes("application/json") || !json || typeof json.error !== "string" || !json.error) {
      fail(`${label} -> ${res.status} ${body.slice(0, 160)} (expected 404 JSON {error})`);
      return 1;
    }
  }
  console.log("ok   GET/cancel/DELETE unknown run -> 404 JSON {error}");
  // SPEC ��8: JSON request bodies are capped at 512 KB. Exactly 524288 bytes is still parsed
  // (and then fails pipeline validation with 400 JSON), 524289 bytes is refused with 413 JSON
  // before parsing; neither may create a pipeline.
  {
    const { body: stateBefore } = await get("/api/state");
    const pipelinesBefore = ((JSON.parse(stateBefore) || {}).pipelines || []).length;
    const boundary = (n) => '{"name":"' + "x".repeat(n - 11) + '"}';
    const atLimitBody = boundary(524288);
    if (Buffer.byteLength(atLimitBody) !== 524288) {
      fail(`body boundary fixture is ${Buffer.byteLength(atLimitBody)} bytes (expected 524288)`);
      return 1;
    }
    const sendJsonBody = async (payload) => {
      const res = await fetch(base + "/api/pipelines", { method: "POST", headers: { "Content-Type": "application/json" }, body: payload });
      const type = res.headers.get("content-type") || "";
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, type, json, text };
    };
    const atLimit = await sendJsonBody(atLimitBody);
    if (atLimit.status !== 400 || !atLimit.type.includes("application/json") || !atLimit.json || typeof atLimit.json.error !== "string" || !atLimit.json.error) {
      fail(`POST /api/pipelines 524288-byte JSON body -> ${atLimit.status} ${atLimit.text.slice(0, 160)} (expected 400 JSON {error})`);
      return 1;
    }
    const pastLimit = await sendJsonBody(boundary(524289));
    if (pastLimit.status !== 413 || !pastLimit.type.includes("application/json") || !pastLimit.json || typeof pastLimit.json.error !== "string" || !/too large/i.test(pastLimit.json.error)) {
      fail(`POST /api/pipelines 524289-byte JSON body -> ${pastLimit.status} ${pastLimit.text.slice(0, 160)} (expected 413 JSON {error} mentioning too large)`);
      return 1;
    }
    const { body: stateAfter } = await get("/api/state");
    const pipelinesAfter = ((JSON.parse(stateAfter) || {}).pipelines || []).length;
    if (pipelinesAfter !== pipelinesBefore) {
      fail(`JSON body boundary probes changed the pipeline count: ${pipelinesBefore} -> ${pipelinesAfter}`);
      return 1;
    }
    console.log(`ok   JSON body limit: 524288 bytes parsed -> 400 JSON {error}, 524289 bytes -> 413 JSON {error}, pipelines unchanged (${pipelinesBefore})`);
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
  // SPEC §8: newest first, limit default 30 / max 100, limit must be a number, pipelineId filter is exact.
  if (history.runs.some((r) => !r || r.pipelineId !== pipeline.id)) {
    fail(`GET /api/runs?pipelineId=${pipeline.id} returned a run of another pipeline`);
    return 1;
  }
  const limited = await api("/api/runs?limit=1", undefined, 200);
  if (!Array.isArray(limited.runs) || limited.runs.length !== 1 || limited.runs[0].id !== runId) {
    fail(`GET /api/runs?limit=1 -> ${JSON.stringify((limited.runs || []).map((r) => r && r.id))} (expected only newest run ${runId})`);
    return 1;
  }
  const capped = await api("/api/runs?limit=500", undefined, 200);
  if (!Array.isArray(capped.runs) || capped.runs.length > 100) {
    fail(`GET /api/runs?limit=500 returned ${(capped.runs || []).length} runs (expected at most 100)`);
    return 1;
  }
  const badLimit = await fetch(base + "/api/runs?limit=abc");
  const badLimitType = badLimit.headers.get("content-type") || "";
  let badLimitJson = null;
  try { badLimitJson = await badLimit.json(); } catch { /* not JSON */ }
  if (badLimit.status !== 400 || !badLimitType.includes("application/json") || !badLimitJson || typeof badLimitJson.error !== "string" || !badLimitJson.error) {
    fail(`GET /api/runs?limit=abc -> ${badLimit.status} ${badLimitType} (expected 400 JSON {error})`);
    return 1;
  }
  console.log(`ok   GET /api/runs filter: pipelineId exact (${history.runs.length} run(s)), limit=1 newest ${runId}, limit=500 capped at ${capped.runs.length}, limit=abc 400 JSON`);
  const finalEvent = await waitForSse((e) => {
    if (e.event !== "run") return false;
    try { const data = JSON.parse(e.data); return data && data.id === runId && data.status === "succeeded"; } catch { return false; }
  }, 5000, `a run event for ${runId} with status "succeeded"`);
  if (!finalEvent) return 1;
  const finalData = JSON.parse(finalEvent.data);
  if (!finalData.output || finalData.output.kind !== run.output.kind || (finalData.steps || []).length !== steps.length) {
    fail(`final SSE run event for ${runId} does not match GET /api/runs/:id (output=${JSON.stringify(finalData.output)} steps=${(finalData.steps || []).length})`);
    return 1;
  }
  const runEventCount = sseEvents.filter((e) => {
    if (e.event !== "run") return false;
    try { return JSON.parse(e.data).id === runId; } catch { return false; }
  }).length;
  sseAbort.abort();
  await Promise.race([ssePump, sleep(1000)]);
  console.log(`ok   GET /api/stream sent hello + ${runEventCount} run events for ${runId}, final status succeeded`);
  console.log(`ok   run ${runId} "${pipeline.name}" succeeded (${steps.length} steps, ${run.durationMs ?? "?"} ms, output=${run.output.kind})`);

  // SPEC §8: a finished run cannot be cancelled (409 JSON {error}), and DELETE /api/runs/:id
  // answers {ok:true} after which the run is gone (404 JSON on GET).
  const cancelDone = await fetch(base + `/api/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
  const cancelDoneBody = await cancelDone.text();
  let cancelDoneJson = null;
  try { cancelDoneJson = JSON.parse(cancelDoneBody); } catch { /* reported below */ }
  if (cancelDone.status !== 409 || !cancelDoneJson || typeof cancelDoneJson.error !== "string") {
    fail(`POST /api/runs/${runId}/cancel on a finished run -> ${cancelDone.status} ${cancelDoneBody.slice(0, 120)} (expected 409 JSON {error})`);
    return 1;
  }
  const delRun = await api(`/api/runs/${encodeURIComponent(runId)}`, { method: "DELETE" }, 200);
  if (delRun.ok !== true) {
    fail(`DELETE /api/runs/${runId} -> ${JSON.stringify(delRun)} (expected {ok:true})`);
    return 1;
  }
  const goneRun = await fetch(base + `/api/runs/${encodeURIComponent(runId)}`);
  const goneRunType = (goneRun.headers.get("content-type") || "").toLowerCase();
  await goneRun.text();
  if (goneRun.status !== 404 || !goneRunType.includes("application/json")) {
    fail(`GET /api/runs/${runId} after DELETE -> ${goneRun.status} ${goneRunType} (expected 404 JSON)`);
    return 1;
  }
  console.log(`ok   cancel on finished run ${runId} 409, DELETE run 200 {ok:true} then GET 404 JSON`);

  // SPEC §8: a TTS starter emits a real audio artifact, and DELETE /api/runs/:id also removes
  // the run's artifact rows and files (the artifact URL answers 404 JSON afterwards).
  const voicePipeline = (state.pipelines || []).find((p) => p && Array.isArray(p.steps) && p.steps.some((s) => s && s.type === "tts") && Array.isArray(p.inputs) && p.inputs.every((inp) => inp && inp.type === "text") && p.inputs.some((inp) => inp.required !== false));
  if (voicePipeline) {
    const voiceInputs = {};
    for (const inp of voicePipeline.inputs) {
      if (inp.default !== undefined && inp.default !== null && String(inp.default).length) voiceInputs[inp.key] = String(inp.default);
      else if (inp.required !== false) voiceInputs[inp.key] = `Smoke audio input for ${inp.label || inp.key}.`;
    }
    const voiceStarted = await api("/api/runs", { method: "POST", body: JSON.stringify({ pipelineId: voicePipeline.id, inputs: voiceInputs }) }, 202);
    const voiceRunId = voiceStarted.run && voiceStarted.run.id;
    if (!voiceRunId) {
      fail("POST /api/runs on the audio starter did not return a run id");
      return 1;
    }
    let voiceRun = voiceStarted.run;
    const voiceDeadline = Date.now() + 25000;
    while (Date.now() < voiceDeadline) {
      if (["succeeded", "failed", "cancelled"].includes(voiceRun.status)) break;
      await sleep(150);
      voiceRun = (await api(`/api/runs/${encodeURIComponent(voiceRunId)}`, undefined, 200)).run;
    }
    const ttsStep = (voiceRun.steps || []).find((s) => s && s.type === "tts");
    const artifactId = ttsStep && ttsStep.output && ttsStep.output.artifactId;
    const voiceOutputOk = voiceRun.output && (voiceRun.output.kind === "audio" ? voiceRun.output.artifactId === artifactId : voiceRun.output.kind === "text" && String(voiceRun.output.text || "").length > 0);
    if (voiceRun.status !== "succeeded" || !ttsStep || ttsStep.status !== "done" || ttsStep.output?.kind !== "audio" || ttsStep.output?.mime !== "audio/wav" || !/^art_[0-9a-f]+$/.test(artifactId || "") || !voiceOutputOk) {
      fail(`run ${voiceRunId} (${voicePipeline.name}) -> ${voiceRun.status}, tts step ${JSON.stringify(ttsStep && ttsStep.output)}, output ${JSON.stringify(voiceRun.output)} ${voiceRun.error || ""} (expected succeeded with a done tts step carrying an audio/wav artifact)`);
      return 1;
    }
    const artRes = await fetch(base + `/api/artifacts/${artifactId}`);
    const artBuf = Buffer.from(await artRes.arrayBuffer());
    const artDisp = artRes.headers.get("content-disposition") || "";
    const artType = (artRes.headers.get("content-type") || "").toLowerCase();
    if (artRes.status !== 200 || !artType.startsWith("audio/wav") || artBuf.length <= 44 || artBuf.subarray(0, 4).toString("latin1") !== "RIFF" || !/^inline;\s*filename="[^"]+\.wav"/i.test(artDisp)) {
      fail(`GET /api/artifacts/${artifactId} -> ${artRes.status} ${artType} ${artBuf.length} bytes, magic ${artBuf.subarray(0, 4).toString("latin1")}, disposition ${artDisp} (expected 200 audio/wav RIFF inline .wav)`);
      return 1;
    }
    const delVoice = await api(`/api/runs/${encodeURIComponent(voiceRunId)}`, { method: "DELETE" }, 200);
    if (delVoice.ok !== true) {
      fail(`DELETE /api/runs/${voiceRunId} -> ${JSON.stringify(delVoice)} (expected {ok:true})`);
      return 1;
    }
    const goneArt = await fetch(base + `/api/artifacts/${artifactId}`);
    const goneArtType = (goneArt.headers.get("content-type") || "").toLowerCase();
    await goneArt.text();
    if (goneArt.status !== 404 || !goneArtType.includes("application/json")) {
      fail(`GET /api/artifacts/${artifactId} after DELETE of run ${voiceRunId} -> ${goneArt.status} ${goneArtType} (expected 404 JSON: run artifacts are removed with the run)`);
      return 1;
    }
    console.log(`ok   audio run ${voiceRunId} "${voicePipeline.name}" succeeded -> ${artifactId} (${artBuf.length} bytes audio/wav RIFF), DELETE run removes it (artifact 404 JSON)`);
  } else {
    console.log("skip no builtin starter with a tts step found");
  }

  // SPEC §8: an image starter stores its generated picture as an artifact served inline with an
  // image content type, and DELETE /api/runs/:id removes that artifact with the run.
  const imagePipeline = (state.pipelines || []).find((p) => p && Array.isArray(p.steps) && p.steps.some((s) => s && s.type === "image") && Array.isArray(p.inputs) && p.inputs.every((inp) => inp && inp.type === "text") && p.inputs.some((inp) => inp.required !== false));
  if (imagePipeline) {
    const imageInputs = {};
    for (const inp of imagePipeline.inputs) {
      if (inp.default !== undefined && inp.default !== null && String(inp.default).length) imageInputs[inp.key] = String(inp.default);
      else if (inp.required !== false) imageInputs[inp.key] = `Smoke image input for ${inp.label || inp.key}.`;
    }
    const imageStarted = await api("/api/runs", { method: "POST", body: JSON.stringify({ pipelineId: imagePipeline.id, inputs: imageInputs }) }, 202);
    const imageRunId = imageStarted.run && imageStarted.run.id;
    if (!imageRunId) {
      fail("POST /api/runs on the image starter did not return a run id");
      return 1;
    }
    let imageRun = imageStarted.run;
    const imageDeadline = Date.now() + 25000;
    while (Date.now() < imageDeadline) {
      if (["succeeded", "failed", "cancelled"].includes(imageRun.status)) break;
      await sleep(150);
      imageRun = (await api(`/api/runs/${encodeURIComponent(imageRunId)}`, undefined, 200)).run;
    }
    const imageStep = (imageRun.steps || []).find((s) => s && s.type === "image");
    const imageArtifactId = imageStep && imageStep.output && imageStep.output.artifactId;
    const imageOutputOk = imageRun.output && (imageRun.output.kind === "image" ? imageRun.output.artifactId === imageArtifactId : imageRun.output.kind === "text" && String(imageRun.output.text || "").length > 0);
    if (imageRun.status !== "succeeded" || !imageStep || imageStep.status !== "done" || imageStep.output?.kind !== "image" || imageStep.output?.mime !== "image/svg+xml" || !/^art_[0-9a-f]+$/.test(imageArtifactId || "") || !imageOutputOk) {
      fail(`run ${imageRunId} (${imagePipeline.name}) -> ${imageRun.status}, image step ${JSON.stringify(imageStep && imageStep.output)}, output ${JSON.stringify(imageRun.output)} ${imageRun.error || ""} (expected succeeded with a done image step carrying an image/svg+xml artifact)`);
      return 1;
    }
    const imgRes = await fetch(base + `/api/artifacts/${imageArtifactId}`);
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    const imgText = imgBuf.toString("utf8");
    const imgDisp = imgRes.headers.get("content-disposition") || "";
    const imgType = (imgRes.headers.get("content-type") || "").toLowerCase();
    if (imgRes.status !== 200 || !imgType.startsWith("image/svg+xml") || !/^\s*<svg[\s>]/i.test(imgText) || /<script\b/i.test(imgText) || !/^inline;\s*filename="[^"]+\.svg"/i.test(imgDisp)) {
      fail(`GET /api/artifacts/${imageArtifactId} -> ${imgRes.status} ${imgType} ${imgBuf.length} bytes, disposition ${imgDisp} (expected 200 image/svg+xml inline .svg without <script>)`);
      return 1;
    }
    const delImage = await api(`/api/runs/${encodeURIComponent(imageRunId)}`, { method: "DELETE" }, 200);
    if (delImage.ok !== true) {
      fail(`DELETE /api/runs/${imageRunId} -> ${JSON.stringify(delImage)} (expected {ok:true})`);
      return 1;
    }
    const goneImg = await fetch(base + `/api/artifacts/${imageArtifactId}`);
    const goneImgType = (goneImg.headers.get("content-type") || "").toLowerCase();
    await goneImg.text();
    if (goneImg.status !== 404 || !goneImgType.includes("application/json")) {
      fail(`GET /api/artifacts/${imageArtifactId} after DELETE of run ${imageRunId} -> ${goneImg.status} ${goneImgType} (expected 404 JSON: run artifacts are removed with the run)`);
      return 1;
    }
    console.log(`ok   image run ${imageRunId} "${imagePipeline.name}" succeeded -> ${imageArtifactId} (${imgBuf.length} bytes image/svg+xml), DELETE run removes it (artifact 404 JSON)`);
  } else {
    console.log("skip no builtin starter with an image step found");
  }

  // SPEC §4/§8: with --token, API requests without a valid credential are refused with 401 JSON,
  // header/bearer credentials work, and the ?token= exchange sets the HttpOnly SameSite=Strict
  // jf_token cookie (never the raw secret) and redirects to the clean URL. The startup banner
  // never echoes a token supplied through --token.
  await stopServer();
  if (dataDir) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // Best effort on Windows.
    }
    dataDir = null;
  }
  await sleep(100);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-smoke-token-"));
  const token = `smoke-token-${process.pid}-${Date.now().toString(36)}`;
  serverLog = "";
  child = spawn(process.execPath, [ENTRY, "--demo", "--no-open", "--port", String(port), "--data", dataDir, "--token", token], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.on("data", (chunk) => { serverLog += chunk; });
  child.stderr.on("data", (chunk) => { serverLog += chunk; });

  let tokenUp = false;
  const tokenDeadline = Date.now() + 15000;
  while (Date.now() < tokenDeadline) {
    if (child.exitCode !== null) {
      fail(`token server exited early with code ${child.exitCode}`);
      return 1;
    }
    try {
      const res = await fetch(base + "/api/healthz");
      await res.text();
      if (res.status === 401) {
        tokenUp = true;
        break;
      }
    } catch {
      // server not listening yet
    }
    await sleep(150);
  }
  if (!tokenUp) {
    fail(`token server did not answer /api/healthz with 401 within 15s on ${base}`);
    return 1;
  }

  const unauth = await fetch(base + "/api/healthz");
  const unauthType = (unauth.headers.get("content-type") || "").toLowerCase();
  const unauthText = await unauth.text();
  let unauthJson = null;
  try { unauthJson = JSON.parse(unauthText); } catch { /* reported below */ }
  if (unauth.status !== 401 || !unauthType.includes("application/json") || !unauthJson || typeof unauthJson.error !== "string" || !unauthJson.error.length) {
    fail(`GET /api/healthz without a token -> ${unauth.status} ${unauthType} ${unauthText.slice(0, 120)} (expected 401 JSON {error})`);
    return 1;
  }
  const wrongTok = await fetch(base + "/api/healthz", { headers: { "X-Jackfield-Token": token + "-wrong" } });
  const wrongType = (wrongTok.headers.get("content-type") || "").toLowerCase();
  const wrongText = await wrongTok.text();
  let wrongJson = null;
  try { wrongJson = JSON.parse(wrongText); } catch { /* reported below */ }
  if (wrongTok.status !== 401 || !wrongType.includes("application/json") || !wrongJson || typeof wrongJson.error !== "string") {
    fail(`GET /api/healthz with a wrong X-Jackfield-Token -> ${wrongTok.status} ${wrongType} ${wrongText.slice(0, 120)} (expected 401 JSON {error})`);
    return 1;
  }
  const tokHeader = await fetch(base + "/api/healthz", { headers: { "X-Jackfield-Token": token } });
  const tokHeaderType = (tokHeader.headers.get("content-type") || "").toLowerCase();
  const tokHeaderText = await tokHeader.text();
  let tokHealth = null;
  try { tokHealth = JSON.parse(tokHeaderText); } catch { /* reported below */ }
  if (tokHeader.status !== 200 || !tokHeaderType.includes("application/json") || !tokHealth || tokHealth.ok !== true || tokHealth.name !== "jackfield") {
    fail(`GET /api/healthz with X-Jackfield-Token -> ${tokHeader.status} ${tokHeaderType} ${tokHeaderText.slice(0, 120)} (expected 200 JSON {ok:true,name:"jackfield"})`);
    return 1;
  }
  const tokBearer = await fetch(base + "/api/state", { headers: { Authorization: `Bearer ${token}` } });
  const tokBearerText = await tokBearer.text();
  let tokState = null;
  try { tokState = JSON.parse(tokBearerText); } catch { /* reported below */ }
  if (tokBearer.status !== 200 || !tokState || !tokState.meta || tokState.meta.mode !== "demo") {
    fail(`GET /api/state with Authorization: Bearer -> ${tokBearer.status} ${tokBearerText.slice(0, 120)} (expected 200 JSON demo state)`);
    return 1;
  }
  const login = await fetch(base + "/?token=" + encodeURIComponent(token), { redirect: "manual" });
  await login.text();
  const setCookie = login.headers.get("set-cookie") || "";
  const cookiePair = setCookie.split(";")[0].trim();
  if (login.status !== 303 || login.headers.get("location") !== "/" || !/^jf_token=[^;]+$/.test(cookiePair) || cookiePair === `jf_token=${token}` || !/;\s*HttpOnly/i.test(setCookie) || !/;\s*SameSite=Strict/i.test(setCookie) || !/;\s*Path=\//i.test(setCookie)) {
    fail(`GET /?token=... -> ${login.status} Location ${login.headers.get("location")}, Set-Cookie ${setCookie.slice(0, 160)} (expected 303 to / with an HttpOnly SameSite=Strict Path=/ jf_token cookie that is not the raw secret)`);
    return 1;
  }
  const cookieHome = await fetch(base + "/", { headers: { Cookie: cookiePair } });
  const cookieHomeType = (cookieHome.headers.get("content-type") || "").toLowerCase();
  const cookieHomeBody = await cookieHome.text();
  const cookieHealth = await fetch(base + "/api/healthz", { headers: { Cookie: cookiePair } });
  const cookieHealthText = await cookieHealth.text();
  let cookieHealthJson = null;
  try { cookieHealthJson = JSON.parse(cookieHealthText); } catch { /* reported below */ }
  if (cookieHome.status !== 200 || !cookieHomeType.includes("text/html") || cookieHomeBody.length < 100 || cookieHealth.status !== 200 || !cookieHealthJson || cookieHealthJson.ok !== true) {
    fail(`cookie-authenticated GET / -> ${cookieHome.status} ${cookieHomeType} (${cookieHomeBody.length} bytes), GET /api/healthz -> ${cookieHealth.status} ${cookieHealthText.slice(0, 120)} (expected 200 HTML and 200 {ok:true})`);
    return 1;
  }
  await stopServer();
  if (serverLog.includes(token)) {
    fail("startup output echoed the token passed through --token");
    return 1;
  }
  console.log("ok   token mode: 401 JSON without/with a wrong token, 200 with X-Jackfield-Token and Bearer, ?token= 303 + HttpOnly SameSite=Strict jf_token cookie (not the raw secret), banner hides --token");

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
