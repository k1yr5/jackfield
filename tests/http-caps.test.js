"use strict";

// SR-002 regression tests: src/engines/http.js must cap response bodies while streaming, not
// after buffering the whole reply in memory. Every test talks to a real local HTTP server.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { fetchJson, fetchBuffer, MAX_TIMEOUT_MS } = require("../src/engines/http.js");

async function withServer(handler, fn) {
  const server = http.createServer((req, res) => {
    res.on("error", () => {});
    Promise.resolve()
      .then(() => handler(req, res))
      .catch(() => {
        try {
          res.destroy();
        } catch {
          // ignore
        }
      });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(url);
  } finally {
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

// Endless chunked response; records how many bytes were actually handed to the socket.
function endlessBody(res, chunkSize, contentType) {
  let closed = false;
  let written = 0;
  res.on("close", () => {
    closed = true;
  });
  res.writeHead(200, { "Content-Type": contentType });
  const chunk = Buffer.alloc(chunkSize, 0x61);
  const pump = () => {
    while (!closed) {
      written += chunk.length;
      if (!res.write(chunk)) {
        res.once("drain", pump);
        return;
      }
    }
  };
  pump();
  return () => written;
}

test("http caps: fetchJson rejects an oversized chunked reply before the whole body is sent", async () => {
  let sent = () => 0;
  await withServer(
    (req, res) => {
      sent = endlessBody(res, 64 * 1024, "application/json");
    },
    async (url) => {
      const err = await fetchJson(url, { label: "engine", maxBytes: 256 * 1024, timeoutMs: 5000 }).then(
        () => null,
        (e) => e
      );
      assert.ok(err, "expected the oversized reply to be rejected");
      assert.equal(err.code, "ETOOBIG");
      assert.match(err.message, /engine replied with more data than expected \(\d+ bytes\)/);
      // Give the server a moment to observe the cancelled request, then check it was cut short.
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.ok(sent() < 4 * 1024 * 1024, `server kept streaming ${sent()} bytes after the cap`);
    }
  );
});

test("http caps: fetchJson rejects a declared Content-Length over the cap without reading the body", async () => {
  let closed = false;
  await withServer(
    (req, res) => {
      res.on("close", () => {
        closed = true;
      });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "5000000" });
      res.flushHeaders();
      res.write('{"partial":');
      // Never finish the body: the helper must reject from the header alone.
    },
    async (url) => {
      const err = await fetchJson(url, { label: "engine", maxBytes: 1024, timeoutMs: 3000 }).then(
        () => null,
        (e) => e
      );
      assert.ok(err, "expected the oversized declared reply to be rejected");
      assert.equal(err.code, "ETOOBIG");
      assert.match(err.message, /more data than expected \(5000000 bytes\)/);
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(closed, true, "the response body should have been cancelled");
    }
  );
});

test("http caps: fetchJson measures the limit in bytes, not UTF-16 code units", async () => {
  // 38 characters but 68 UTF-8 bytes.
  const body = JSON.stringify({ t: "é".repeat(30) });
  assert.equal(body.length, 38);
  assert.equal(Buffer.byteLength(body), 68);
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(body);
    },
    async (url) => {
      const err = await fetchJson(url, { label: "engine", maxBytes: 50, timeoutMs: 3000 }).then(
        () => null,
        (e) => e
      );
      assert.ok(err, "68-byte reply must not fit under a 50-byte cap");
      assert.equal(err.code, "ETOOBIG");
      assert.match(err.message, /\(68 bytes\)/);
      // The same body under a byte-sized cap that fits still parses.
      const ok = await fetchJson(url, { label: "engine", maxBytes: 68, timeoutMs: 3000 });
      assert.deepEqual(ok.json, { t: "é".repeat(30) });
    }
  );
});

test("http caps: fetchBuffer rejects an oversized chunked file before the whole body is sent", async () => {
  let sent = () => 0;
  await withServer(
    (req, res) => {
      sent = endlessBody(res, 64 * 1024, "image/png");
    },
    async (url) => {
      const err = await fetchBuffer(url, { label: "engine", maxBytes: 256 * 1024, timeoutMs: 5000 }).then(
        () => null,
        (e) => e
      );
      assert.ok(err, "expected the oversized file to be rejected");
      assert.equal(err.code, "ETOOBIG");
      assert.match(err.message, /engine replied with a file that is too large \(\d+ bytes\)/);
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.ok(sent() < 4 * 1024 * 1024, `server kept streaming ${sent()} bytes after the cap`);
    }
  );
});

test("http caps: fetchBuffer caps a hostile error body and still reports the HTTP status", async () => {
  // 200 chunks of 16 KB = 3.2 MB of chunked error text; only the first 64 KB may be read.
  const total = 200 * 16 * 1024;
  let sent = 0;
  await withServer(
    (req, res) => {
      res.writeHead(500, { "Content-Type": "text/html" });
      const chunk = Buffer.alloc(16 * 1024, 0x65);
      let left = 200;
      const pump = () => {
        if (res.destroyed || res.writableEnded) return;
        if (left-- <= 0) {
          res.end();
          return;
        }
        sent += chunk.length;
        res.write(chunk);
        setImmediate(pump);
      };
      pump();
    },
    async (url) => {
      const err = await fetchBuffer(url, { label: "engine", maxBytes: 1024 * 1024, timeoutMs: 5000 }).then(
        () => null,
        (e) => e
      );
      assert.ok(err, "expected HTTP 500 to reject");
      assert.equal(err.status, 500);
      assert.equal(err.message, "engine returned HTTP 500 Internal Server Error");
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.ok(sent < total, `server sent the whole ${total}-byte error body instead of being cut off`);
    }
  );
});

test("http caps: small JSON and binary replies still come through", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/json") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end('{"ok":true}');
      } else {
        res.writeHead(200, { "Content-Type": "audio/wav; charset=binary" });
        res.end(Buffer.from([0x52, 0x49, 0x46, 0x46]));
      }
    },
    async (url) => {
      const j = await fetchJson(url + "/json", { label: "engine" });
      assert.deepEqual(j.json, { ok: true });
      const b = await fetchBuffer(url + "/bin", { label: "engine" });
      assert.equal(b.contentType, "audio/wav");
      assert.deepEqual([...b.buffer], [0x52, 0x49, 0x46, 0x46]);
    }
  );
});

test("http caps: oversized timeoutMs values are clamped instead of breaking the timer", async () => {
  // SR-017 regression: values above 2^31-1 ms used to overflow to a 1 ms timer or make
  // AbortSignal.timeout throw a RangeError, which rawFetch misreported as an offline engine.
  assert.equal(MAX_TIMEOUT_MS, 2147483647);
  let requests = 0;
  await withServer(
    (req, res) => {
      requests += 1;
      setTimeout(() => {
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      }, 140);
    },
    async (url) => {
      for (const timeoutMs of [1e12, Infinity, 2147483648, "9007199254740991"]) {
        const out = await fetchJson(url, { label: "engine", timeoutMs });
        assert.deepEqual(out.json, { ok: true }, `timeoutMs ${String(timeoutMs)} should still reach the engine`);
      }
      assert.equal(requests, 4);
      // Normal timeouts still apply after the clamp.
      const err = await fetchJson(url, { label: "engine", timeoutMs: 60 }).then(
        () => null,
        (e) => e
      );
      assert.ok(err, "a 60 ms timeout must still reject a 140 ms reply");
      assert.equal(err.code, "ETIMEOUT");
    }
  );
});
