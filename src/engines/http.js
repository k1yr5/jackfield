// Tiny fetch helpers shared by the engine adapters. Node >= 22 built-in fetch only.
// Errors are short human-readable messages; URLs are redacted (no credentials/query).

"use strict";

function joinUrl(base, pathPart) {
  const b = String(base || "").replace(/\/+$/, "");
  const p = String(pathPart || "").replace(/^\/+/, "");
  if (!p) return b;
  return b + "/" + p;
}

function safeUrl(url) {
  try {
    const u = new URL(String(url));
    return u.protocol + "//" + u.host + u.pathname.replace(/\/+$/, "");
  } catch {
    return "the configured address";
  }
}

function snippet(text, max = 200) {
  const s = String(text === undefined || text === null ? "" : text).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function errorFromBody(status, statusText, bodyText) {
  let detail = "";
  if (bodyText) {
    try {
      const j = JSON.parse(bodyText);
      const raw = j && (j.error || j.message || j.detail || (j.error && j.error.message));
      if (typeof raw === "string") detail = raw;
      else if (raw && typeof raw === "object" && typeof raw.message === "string") detail = raw.message;
    } catch {
      detail = bodyText;
    }
  }
  detail = snippet(detail, 160);
  return detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}${statusText ? " " + statusText : ""}`;
}

// Largest delay AbortSignal.timeout accepts as a plain 32-bit signed timer (about 24.8 days).
// Bigger values overflow to a 1 ms timer or make AbortSignal.timeout throw a RangeError, which the
// catch below would misreport as an unreachable engine, so clamp every caller in one place.
const MAX_TIMEOUT_MS = 2147483647;

function isTimeout(err) {
  const name = err && err.name;
  return name === "TimeoutError" || name === "AbortError" || (err && err.code === "ABORT_ERR");
}

async function rawFetch(url, { method = "GET", headers = {}, body, timeoutMs = 60000, label = "engine" } = {}) {
  const requested = Number(timeoutMs) || 60000;
  const ms = Math.min(MAX_TIMEOUT_MS, Math.max(50, requested));
  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(ms), redirect: "error" });
  } catch (err) {
    if (isTimeout(err)) {
      const e = new Error(`The ${label} at ${safeUrl(url)} did not answer within ${ms} ms.`);
      e.code = "ETIMEOUT";
      throw e;
    }
    const e = new Error(`Could not reach the ${label} at ${safeUrl(url)}. Is it running?`);
    e.code = "ECONNREFUSED";
    e.cause = err;
    throw e;
  }
  return res;
}

function tooBigError(message) {
  const e = new Error(message);
  e.code = "ETOOBIG";
  return e;
}

// Read a response body without ever holding more than `maxBytes` in memory: a declared
// Content-Length over the cap is rejected up front, and a streamed body is cancelled as soon
// as the running byte count crosses the cap. `tooBig(totalBytes)` builds the error to throw.
async function readCapped(res, maxBytes, tooBig) {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    try {
      await res.body?.cancel();
    } catch {
      // ignore
    }
    throw tooBig(declared);
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        throw tooBig(total);
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  return Buffer.concat(chunks, total);
}

async function fetchJson(url, { method = "GET", headers = {}, body, json, timeoutMs = 60000, label = "engine", maxBytes = 16 * 1024 * 1024 } = {}) {
  const h = { Accept: "application/json", ...headers };
  let payload = body;
  if (json !== undefined) {
    h["Content-Type"] = h["Content-Type"] || "application/json";
    payload = JSON.stringify(json);
  }
  const res = await rawFetch(url, { method, headers: h, body: payload, timeoutMs, label });
  let text = "";
  try {
    const buf = await readCapped(res, maxBytes, (n) => tooBigError(`The ${label} replied with more data than expected (${n} bytes).`));
    text = buf.toString("utf8");
  } catch (err) {
    if (err && err.code === "ETOOBIG") throw err;
    if (isTimeout(err)) throw new Error(`The ${label} at ${safeUrl(url)} stopped answering while sending its reply.`);
    throw new Error(`The ${label} at ${safeUrl(url)} closed the connection before replying.`);
  }
  if (!res.ok) {
    const e = new Error(`${label} returned ${errorFromBody(res.status, res.statusText, text)}`);
    e.status = res.status;
    throw e;
  }
  if (!text) return { status: res.status, headers: res.headers, json: null, text: "" };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`The ${label} at ${safeUrl(url)} sent a reply that is not JSON.`);
  }
  return { status: res.status, headers: res.headers, json: parsed, text };
}

async function fetchBuffer(url, { method = "GET", headers = {}, body, json, timeoutMs = 60000, label = "engine", maxBytes = 64 * 1024 * 1024 } = {}) {
  const h = { ...headers };
  let payload = body;
  if (json !== undefined) {
    h["Content-Type"] = h["Content-Type"] || "application/json";
    payload = JSON.stringify(json);
  }
  const res = await rawFetch(url, { method, headers: h, body: payload, timeoutMs, label });
  if (!res.ok) {
    let text = "";
    try {
      const cap = Math.min(Number(maxBytes) || 0, 64 * 1024);
      text = (await readCapped(res, cap, (n) => tooBigError(`The ${label} replied with more data than expected (${n} bytes).`))).toString("utf8");
    } catch {
      // ignore
    }
    const e = new Error(`${label} returned ${errorFromBody(res.status, res.statusText, text)}`);
    e.status = res.status;
    throw e;
  }
  let buf;
  try {
    buf = await readCapped(res, maxBytes, (n) => tooBigError(`The ${label} replied with a file that is too large (${n} bytes).`));
  } catch (err) {
    if (err && err.code === "ETOOBIG") throw err;
    if (isTimeout(err)) throw new Error(`The ${label} at ${safeUrl(url)} stopped answering while sending its reply.`);
    throw new Error(`The ${label} at ${safeUrl(url)} closed the connection before replying.`);
  }
  return {
    status: res.status,
    headers: res.headers,
    contentType: (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase(),
    buffer: buf,
  };
}

module.exports = { joinUrl, safeUrl, snippet, errorFromBody, rawFetch, fetchJson, fetchBuffer, MAX_TIMEOUT_MS };
