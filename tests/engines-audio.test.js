"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const {
  apiBase,
  buildMultipart,
  transcribe,
  speak,
  listModels,
  DEFAULT_TIMEOUT_MS,
  LIST_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
} = require("../src/engines/audio.js");

// ---------------------------------------------------------------------------
// Helpers: local mock HTTP server + multipart parser
// ---------------------------------------------------------------------------

async function withServer(handler, fn) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const record = { method: req.method, url: req.url, headers: req.headers, body };
      requests.push(record);
      try {
        handler(req, res, body, record);
      } catch (err) {
        res.statusCode = 500;
        res.end("mock handler error: " + err.message);
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  try {
    return await fn(origin, requests);
  } finally {
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

function delayedReply(res, ms, reply) {
  const timer = setTimeout(() => {
    if (!res.writableEnded && !res.destroyed) reply();
  }, ms);
  res.on("close", () => clearTimeout(timer));
}

async function closedOrigin() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

function parseMultipart(body, boundary) {
  const delim = Buffer.from("--" + boundary);
  const parts = [];
  let pos = body.indexOf(delim);
  while (pos !== -1) {
    const start = pos + delim.length;
    if (body.slice(start, start + 2).toString("latin1") === "--") break;
    const next = body.indexOf(delim, start);
    if (next === -1) break;
    let chunk = body.slice(start, next);
    assert.equal(chunk.slice(0, 2).toString("latin1"), "\r\n", "part starts with CRLF");
    assert.equal(
      chunk.slice(chunk.length - 2).toString("latin1"),
      "\r\n",
      "part ends with CRLF"
    );
    chunk = chunk.slice(2, chunk.length - 2);
    const sep = chunk.indexOf("\r\n\r\n");
    assert.ok(sep > 0, "part has header/body separator");
    const head = chunk.slice(0, sep).toString("utf8");
    const content = chunk.slice(sep + 4);
    const headers = {};
    for (const line of head.split("\r\n")) {
      const idx = line.indexOf(":");
      headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    const disp = headers["content-disposition"] || "";
    const name = (disp.match(/name="([^"]*)"/) || [])[1];
    const filename = (disp.match(/filename="([^"]*)"/) || [])[1];
    parts.push({ headers, name, filename, content, text: content.toString("utf8") });
    pos = next;
  }
  return parts;
}

function boundaryOf(contentType) {
  const m = /^multipart\/form-data; boundary=([^\s;]+)$/.exec(contentType || "");
  assert.ok(m, "content-type is multipart/form-data with a boundary: " + contentType);
  return m[1];
}

const SAMPLE_WAV = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from("WAVEfmt "),
  Buffer.from([0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x40, 0x1f, 0x00, 0x00]),
  Buffer.from([0x00, 0x7d, 0x00, 0x00, 0x02, 0x00, 0x10, 0x00]),
  Buffer.from("data"),
  Buffer.from([0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0x7f, 0x01, 0x80, 0x00, 0x00, 0x10, 0x00, 0xf0, 0xff]),
  Buffer.from([0x00, 0x01, 0x0d, 0x0a, 0x2d, 0x2d, 0x0a, 0x9c]), // bytes that look like line breaks
]);

// ---------------------------------------------------------------------------
// buildMultipart
// ---------------------------------------------------------------------------

test("buildMultipart: random boundary, fields, file bytes, filename and mime", () => {
  const fileBuffer = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x0d, 0x0a, 0x2d, 0x2d, 0x41]);
  const a = buildMultipart(
    { model: "whisper-1", language: "en" },
    { fieldName: "file", buffer: fileBuffer, filename: "memo.wav", mime: "audio/wav" }
  );
  const b = buildMultipart({ model: "whisper-1" }, { buffer: fileBuffer, filename: "memo.wav", mime: "audio/wav" });

  assert.ok(Buffer.isBuffer(a.body), "body is a Buffer");
  assert.match(a.contentType, /^multipart\/form-data; boundary=----jackfield-[0-9a-f]{32}$/);
  const boundaryA = boundaryOf(a.contentType);
  const boundaryB = boundaryOf(b.contentType);
  assert.notEqual(boundaryA, boundaryB, "each call picks a fresh random boundary");
  assert.ok(a.body.includes(Buffer.from("--" + boundaryA)), "body opens with boundary");
  assert.ok(a.body.includes(Buffer.from("--" + boundaryA + "--\r\n")), "body closes with boundary");
  assert.equal(a.body.toString("latin1").endsWith("--" + boundaryA + "--\r\n"), true, "closing boundary ends with CRLF");

  const parts = parseMultipart(a.body, boundaryA);
  assert.equal(parts.length, 3);
  const model = parts.find((p) => p.name === "model");
  assert.equal(model.text, "whisper-1");
  assert.equal(model.filename, undefined);
  assert.equal(model.headers["content-type"], undefined);
  const language = parts.find((p) => p.name === "language");
  assert.equal(language.text, "en");
  const filePart = parts.find((p) => p.name === "file");
  assert.equal(filePart.filename, "memo.wav");
  assert.equal(filePart.headers["content-type"], "audio/wav");
  assert.deepEqual(filePart.content, fileBuffer, "binary file bytes survive byte-for-byte");
  assert.ok(a.body.includes(fileBuffer), "raw file bytes appear inside the body");
  assert.ok(a.body.includes(Buffer.from('filename="memo.wav"')));

  // Default field name is "file"; undefined/null fields are skipped; numbers are stringified.
  const c = buildMultipart(
    { model: "m", temperature: 0, skipMe: undefined, alsoSkip: null },
    { buffer: fileBuffer, filename: "x.bin", mime: "application/octet-stream" }
  );
  const partsC = parseMultipart(c.body, boundaryOf(c.contentType));
  assert.deepEqual(partsC.map((p) => p.name), ["model", "temperature", "file"]);
  assert.equal(partsC[1].text, "0");

  // Quotes and newlines in names/filenames cannot break the headers.
  const d = buildMultipart(
    { "we\"ird": "v" },
    { fieldName: "file", buffer: fileBuffer, filename: "ev\"il\r\nX: y.wav", mime: "audio/wav" }
  );
  const partsD = parseMultipart(d.body, boundaryOf(d.contentType));
  assert.equal(partsD[0].name, "we%22ird");
  assert.equal(partsD[1].filename, "ev%22il X: y.wav");
  assert.equal(partsD[1].headers["x"], undefined);

  // Tabs, NULs and other control characters are flattened too.
  const e = buildMultipart(
    { model: "m" },
    { buffer: fileBuffer, filename: "tab\there\x00\x7f.wav", mime: "audio/wav" }
  );
  const partsE = parseMultipart(e.body, boundaryOf(e.contentType));
  assert.deepEqual(partsE.map((p) => p.name), ["model", "file"]);
  assert.equal(partsE[1].filename, "tab here .wav");
  const headerBlock = e.body.subarray(0, e.body.indexOf("\r\n\r\n")).toString("latin1");
  assert.equal(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(headerBlock), false, "no raw control characters in part headers");

  // Missing file part is a programming error.
  assert.throws(() => buildMultipart({ model: "m" }, null), /file/i);
  assert.throws(() => buildMultipart({ model: "m" }, { filename: "a.wav" }), /buffer/i);
});

test("buildMultipart: file mime is reduced to a plain type/subtype and cannot inject part headers", () => {
  const fileBytes = Buffer.from("RIFFdata");
  const ok = buildMultipart(
    { model: "m" },
    { buffer: fileBytes, filename: "a.wav", mime: "Audio/WAV; charset=binary" }
  );
  let parts = parseMultipart(ok.body, boundaryOf(ok.contentType));
  assert.equal(parts[1].headers["content-type"], "audio/wav");
  assert.deepEqual(parts[1].content, fileBytes);

  const rejected = [
    "audio/wav\r\nX-Injected: yes",
    "audio/wav\nX-Injected: yes",
    "audio/wav\r\n\tX-Injected: yes",
    "text/plain\r\n\r\nnot-a-file",
    "audio: /wav",
    "not a mime",
    "",
    null,
    undefined,
  ];
  for (const evil of rejected) {
    const r = buildMultipart({ model: "m" }, { buffer: fileBytes, filename: "a.wav", mime: evil });
    parts = parseMultipart(r.body, boundaryOf(r.contentType));
    assert.equal(parts.length, 2, "mime " + JSON.stringify(evil));
    assert.equal(parts[1].headers["content-type"], "application/octet-stream", "mime " + JSON.stringify(evil));
    assert.equal(parts[1].headers["x-injected"], undefined, "no injected header for " + JSON.stringify(evil));
    assert.deepEqual(parts[1].content, fileBytes, "file bytes untouched for " + JSON.stringify(evil));
    const rawHead = r.body.subarray(0, r.body.indexOf("\r\n\r\n")).toString("latin1");
    assert.equal(/\r\nX-Injected/i.test(rawHead), false);
  }
});

test("buildMultipart: boundary is re-drawn when a random candidate occurs in the file bytes or a field value", () => {
  const crypto = require("node:crypto");
  const realRandomBytes = crypto.randomBytes;
  const candidate = (byte) => "----jackfield-" + String(byte).padStart(2, "0").repeat(16);
  const special = (byte) => Buffer.alloc(16, byte);
  const fileBytes = Buffer.from("RIFF payload " + "x".repeat(8), "utf8");

  try {
    // First candidate (0x00) occurs in the file bytes, second (0x01) in a field value, third is clean.
    const payloadWithFirst = Buffer.concat([fileBytes, Buffer.from("\r\n--" + candidate(0) + "\r\n", "latin1"), Buffer.from([0x00, 0xff])]);
    const calls = [];
    const plan = [special(0), special(1), special(2)];
    crypto.randomBytes = (n) => {
      calls.push(n);
      return plan[Math.min(calls.length - 1, plan.length - 1)];
    };
    const out = buildMultipart(
      { model: "whisper-1", language: "en", note: "keeps --" + candidate(1) + "-- inline" },
      { buffer: payloadWithFirst, filename: "memo.wav", mime: "audio/wav" }
    );
    assert.equal(calls.length, 3, "two colliding candidates were rejected before the clean one");
    const boundary = boundaryOf(out.contentType);
    assert.equal(boundary, candidate(2));
    assert.equal(out.body.includes(Buffer.from("--" + candidate(0))), true, "payload keeps its own delimiter-like bytes");
    const parts = parseMultipart(out.body, boundary);
    assert.deepEqual(parts.map((p) => p.name), ["model", "language", "note", "file"]);
    assert.equal(parts[1].text, "en");
    assert.equal(parts[2].text, "keeps --" + candidate(1) + "-- inline");
    assert.deepEqual(parts[3].content, payloadWithFirst, "file bytes survive byte-for-byte");

    // A payload that matches every candidate is refused with a clear error instead of a corrupt body.
    crypto.randomBytes = () => special(0);
    const alwaysCollides = Buffer.from("--" + candidate(0) + "\r\n", "latin1");
    assert.throws(
      () => buildMultipart({ model: "m" }, { buffer: alwaysCollides, filename: "a.wav", mime: "audio/wav" }),
      /boundary/i
    );
    assert.throws(
      () => buildMultipart({ model: "--" + candidate(0) }, { buffer: fileBytes, filename: "a.wav", mime: "audio/wav" }),
      /boundary/i
    );
    // File bytes still win over a clean prefix: only the actual "--boundary" delimiter counts.
    const harmless = buildMultipart({ model: "m" }, { buffer: Buffer.from(candidate(3), "latin1"), filename: "a.wav", mime: "audio/wav" });
    assert.equal(boundaryOf(harmless.contentType), candidate(0), "a boundary-looking string without the leading dashes is not a collision");
    assert.deepEqual(parseMultipart(harmless.body, candidate(0))[1].content, Buffer.from(candidate(3), "latin1"));
  } finally {
    crypto.randomBytes = realRandomBytes;
  }
});

test("buildMultipart: filenames are reduced to their base name before they reach the part header", () => {
  const bytes = Buffer.from("RIFFdata");
  const nameFor = (filename, mime = "audio/wav") => {
    const out = buildMultipart({ model: "m" }, { buffer: bytes, filename, mime });
    const parts = parseMultipart(out.body, boundaryOf(out.contentType));
    assert.deepEqual(parts[1].content, bytes);
    return parts[1].filename;
  };
  assert.equal(nameFor("C:\\Users\\me\\memo.wav"), "memo.wav");
  assert.equal(nameFor("C:\\fakepath\\voice memo.wav"), "voice memo.wav");
  assert.equal(nameFor("../../secret/memo.wav"), "memo.wav");
  assert.equal(nameFor("/abs/path/clip.mp3", "audio/mpeg"), "clip.mp3");
  assert.equal(nameFor("..\\..\\memo.ogg"), "memo.ogg");
  assert.equal(nameFor("dir/"), "audio.wav", "a bare directory falls back to the mime default name");
  assert.equal(nameFor("C:\\dir\\", "audio/mpeg"), "audio.mp3");
  assert.equal(nameFor("weird\\x\r\nX-Injected: y.wav"), "x X-Injected: y.wav");
  assert.equal(nameFor("../../.."), "audio.wav", "dot-only base names fall back too");
  assert.equal(nameFor("C:\\dir\\..", "audio/mpeg"), "audio.mp3");

  // The same sanitising applies to transcripts: engines receive only the leaf filename.
  return withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "ok" }));
    },
    async (origin, requests) => {
      await transcribe({
        engine: { url: origin },
        model: "whisper-1",
        file: { buffer: bytes, filename: "C:\\fakepath\\voice memo.wav", mime: "audio/wav" },
      });
      const parts = parseMultipart(requests[0].body, boundaryOf(requests[0].headers["content-type"]));
      const filePart = parts.find((p) => p.name === "file");
      assert.equal(filePart.filename, "voice memo.wav");
      assert.deepEqual(filePart.content, bytes);
    }
  );
});

test("constants: default timeouts follow the spec", () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 60000);
  assert.equal(LIST_TIMEOUT_MS, 4000);
  assert.equal(MAX_TIMEOUT_MS, 2147483647);
});

// ---------------------------------------------------------------------------
// transcribe
// ---------------------------------------------------------------------------

test("transcribe: multipart POST with file, model and language to /v1/audio/transcriptions", async () => {
  await withServer(
    (req, res, body) => {
      if (req.method === "POST" && req.url === "/v1/audio/transcriptions") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "Hello from the mock whisper server." }));
      } else {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      }
    },
    async (origin, requests) => {
      const result = await transcribe({
        engine: { kind: "stt", url: origin },
        model: "whisper-large-v3",
        file: { buffer: SAMPLE_WAV, filename: "voice memo.wav", mime: "audio/wav" },
        language: "en",
      });
      assert.deepEqual(result, { text: "Hello from the mock whisper server.", model: "whisper-large-v3" });
      assert.equal(requests.length, 1);
      const req = requests[0];
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/audio/transcriptions");

      const contentType = req.headers["content-type"];
      const boundary = boundaryOf(contentType);
      assert.equal(req.body.includes(Buffer.from("--" + boundary)), true);

      const parts = parseMultipart(req.body, boundary);
      assert.deepEqual(parts.map((p) => p.name), ["model", "language", "file"]);
      assert.equal(parts[0].text, "whisper-large-v3");
      assert.equal(parts[1].text, "en");
      assert.equal(parts[2].filename, "voice memo.wav");
      assert.equal(parts[2].headers["content-type"], "audio/wav");
      assert.deepEqual(parts[2].content, SAMPLE_WAV);
      assert.ok(req.body.includes(SAMPLE_WAV), "file bytes are present in the raw body");
      assert.equal(Number(req.headers["content-length"]), req.body.length);
    }
  );
});

test("transcribe: language is omitted when absent or blank", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "ok" }));
    },
    async (origin, requests) => {
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      await transcribe({ engine: { url: origin }, model: "whisper-1", file });
      await transcribe({ engine: { url: origin }, model: "whisper-1", file, language: "" });
      await transcribe({ engine: { url: origin }, model: "whisper-1", file, language: null });
      await transcribe({ engine: { url: origin }, model: "whisper-1", file, language: "de" });
      assert.equal(requests.length, 4);

      const names = (req) => parseMultipart(req.body, boundaryOf(req.headers["content-type"])).map((p) => p.name);
      assert.deepEqual(names(requests[0]), ["model", "file"]);
      assert.equal(requests[0].body.includes(Buffer.from('name="language"')), false);
      assert.deepEqual(names(requests[1]), ["model", "file"]);
      assert.deepEqual(names(requests[2]), ["model", "file"]);
      assert.deepEqual(names(requests[3]), ["model", "language", "file"]);
      const langPart = parseMultipart(requests[3].body, boundaryOf(requests[3].headers["content-type"])).find(
        (p) => p.name === "language"
      );
      assert.equal(langPart.text, "de");
    }
  );
});

test("transcribe: language 'auto' is sent as an omitted field, real codes are trimmed", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "ok" }));
    },
    async (origin, requests) => {
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      for (const language of ["auto", "AUTO", " Auto ", "auto-detect"]) {
        await transcribe({ engine: { url: origin }, model: "whisper-1", file, language });
      }
      await transcribe({ engine: { url: origin }, model: "whisper-1", file, language: "  fr  " });
      assert.equal(requests.length, 5);

      const parts = (req) => parseMultipart(req.body, boundaryOf(req.headers["content-type"]));
      // "auto" is not a language code: omitting the field is what every server understands as auto-detect.
      for (let i = 0; i < 3; i++) {
        assert.deepEqual(parts(requests[i]).map((p) => p.name), ["model", "file"], JSON.stringify(requests[i].body.toString("utf8")).slice(0, 80));
        assert.equal(requests[i].body.includes(Buffer.from('name="language"')), false);
      }
      // Only the exact word "auto" is special; anything else is passed through (trimmed).
      assert.equal(parts(requests[3]).find((p) => p.name === "language").text, "auto-detect");
      assert.equal(parts(requests[4]).find((p) => p.name === "language").text, "fr");
    }
  );
});

test("transcribe: locale tags are reduced to the primary language code servers accept", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "ok" }));
    },
    async (origin, requests) => {
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      const cases = [
        ["en-US", "en"],
        ["EN", "en"],
        ["zh_CN", "zh"],
        ["pt-br", "pt"],
        ["yue-Hant-HK", "yue"],
        ["es-419", "es"],
      ];
      for (const [language] of cases) {
        await transcribe({ engine: { url: origin }, model: "whisper-1", file, language });
      }
      // Non-locale values are passed through trimmed, exactly as before.
      await transcribe({ engine: { url: origin }, model: "whisper-1", file, language: "english" });
      await transcribe({ engine: { url: origin }, model: "whisper-1", file, language: " en_US.UTF-8 " });
      assert.equal(requests.length, cases.length + 2);

      const parts = (req) => parseMultipart(req.body, boundaryOf(req.headers["content-type"]));
      cases.forEach(([input, expected], i) => {
        const part = parts(requests[i]).find((p) => p.name === "language");
        assert.ok(part, "language field sent for " + input);
        assert.equal(part.text, expected, input);
      });
      assert.equal(parts(requests[cases.length]).find((p) => p.name === "language").text, "english");
      assert.equal(parts(requests[cases.length + 1]).find((p) => p.name === "language").text, "en_US.UTF-8");
    }
  );
});

test("transcribe: non-string language values are omitted instead of stringified into the form", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "ok" }));
    },
    async (origin, requests) => {
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      // Before: 42 -> "42", ["en"] -> "en", {code:"en"} -> "[object Object]", true -> "true".
      const junk = [42, 0, true, false, ["en"], ["auto"], { code: "en" }, [["fr"]]];
      for (const language of junk) {
        await transcribe({ engine: { url: origin }, model: "whisper-1", file, language });
      }
      await transcribe({ engine: { url: origin }, model: "whisper-1", file, language: "de" });
      assert.equal(requests.length, junk.length + 1);

      const parse = (req) => parseMultipart(req.body, boundaryOf(req.headers["content-type"]));
      for (let i = 0; i < junk.length; i++) {
        assert.deepEqual(parse(requests[i]).map((p) => p.name), ["model", "file"], JSON.stringify(junk[i]));
        assert.equal(requests[i].body.includes(Buffer.from('name="language"')), false, JSON.stringify(junk[i]));
      }
      assert.equal(parse(requests[junk.length]).find((p) => p.name === "language").text, "de");
    }
  );
});

test("transcribe: base url with /v1, without /v1, with a path prefix and trailing slash", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: req.url }));
    },
    async (origin, requests) => {
      const file = { buffer: SAMPLE_WAV, filename: "clip.wav", mime: "audio/wav" };
      const cases = [
        [`${origin}`, "/v1/audio/transcriptions"],
        [`${origin}/`, "/v1/audio/transcriptions"],
        [`${origin}/v1`, "/v1/audio/transcriptions"],
        [`${origin}/v1/`, "/v1/audio/transcriptions"],
        [`${origin}/openai`, "/openai/v1/audio/transcriptions"],
        [`${origin}/openai/`, "/openai/v1/audio/transcriptions"],
        [`${origin}/proxy/openai/v1`, "/proxy/openai/v1/audio/transcriptions"],
        [`${origin}/proxy/openai/v1/`, "/proxy/openai/v1/audio/transcriptions"],
      ];
      for (const [url, expectedPath] of cases) {
        const out = await transcribe({ engine: { url }, model: "whisper-1", file });
        assert.equal(out.text, expectedPath, "url " + url);
      }
      assert.deepEqual(
        requests.map((r) => r.url),
        cases.map((c) => c[1])
      );
    }
  );
});

test("transcribe: errors map to clear Error messages (status, snippet <= 200, invalid JSON, missing text)", async () => {
  let mode = "long-error";
  await withServer(
    (req, res) => {
      if (mode === "long-error") {
        res.writeHead(502, { "Content-Type": "text/plain" });
        res.end("upstream exploded: " + "x".repeat(5000));
      } else if (mode === "json-error") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "model whisper-1 not loaded" } }));
      } else if (mode === "bad-json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("<html>not json at all</html>");
      } else if (mode === "empty") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("");
      } else if (mode === "no-text") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    },
    async (origin) => {
      const engine = { url: origin };
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };

      await assert.rejects(transcribe({ engine, model: "whisper-1", file }), (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /502/);
        assert.match(err.message, /upstream exploded/);
        const afterColon = err.message.split(": ").slice(1).join(": ");
        assert.ok(afterColon.length <= 200, "body snippet stays within 200 chars, got " + afterColon.length);
        assert.equal(err.message.includes("x".repeat(250)), false, "body is truncated");
        return true;
      });

      mode = "json-error";
      await assert.rejects(
        transcribe({ engine, model: "whisper-1", file }),
        (err) => err instanceof Error && /400/.test(err.message) && /model whisper-1 not loaded/.test(err.message)
      );

      mode = "bad-json";
      await assert.rejects(
        transcribe({ engine, model: "whisper-1", file }),
        (err) => err instanceof Error && /not JSON/i.test(err.message)
      );

      mode = "empty";
      await assert.rejects(transcribe({ engine, model: "whisper-1", file }), /invalid JSON/i);

      mode = "no-text";
      await assert.rejects(transcribe({ engine, model: "whisper-1", file }), /text/i);
    }
  );
});

test("transcribe: a 200 reply carrying an error payload surfaces the engine's reason, including validation lists (bounded to 200 chars)", async () => {
  let payload = null;
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    },
    async (origin) => {
      const engine = { url: origin };
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      const call = () => transcribe({ engine, model: "whisper-1", file });

      payload = { error: "model store is busy" };
      await assert.rejects(call(), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "transcribe: the engine reported an error: model store is busy");
        return true;
      });

      payload = { detail: "whisper model not loaded" };
      await assert.rejects(call(), /reported an error: whisper model not loaded$/);

      payload = { error: { message: "nested reason", code: 7 } };
      await assert.rejects(call(), /reported an error: nested reason$/);

      payload = { error: { detail: "inner detail" }, detail: "outer detail" };
      await assert.rejects(call(), /reported an error: inner detail$/);

      payload = { detail: { message: "detail message" } };
      await assert.rejects(call(), /reported an error: detail message$/);

      payload = { error: "e".repeat(5000), detail: "ignored fallback" };
      await assert.rejects(call(), (err) => {
        const reason = err.message.replace(/^transcribe: the engine reported an error: /, "");
        assert.ok(reason.length <= 200, "reason snippet stays within 200 chars, got " + reason.length);
        assert.equal(err.message.includes("e".repeat(250)), false, "reason is truncated");
        assert.equal(err.message.includes("ignored fallback"), false, "first reason wins");
        return true;
      });

      // FastAPI-style validation lists: object entries are joined in order, junk entries skipped.
      payload = { detail: [{ loc: ["body", "language"], msg: "unsupported language", type: "value_error" }, { msg: "second problem" }] };
      await assert.rejects(call(), /reported an error: unsupported language; second problem$/);

      payload = { error: [{ message: "first" }, null, 42, "bare", ["nested"], { type: "missing" }, { inner: { msg: "too deep" } }, { msg: " third " }] };
      await assert.rejects(call(), /reported an error: first; third$/);

      payload = { error: [], detail: [{ msg: "detail list wins" }] };
      await assert.rejects(call(), /reported an error: detail list wins$/);

      payload = { error: { msg: "top-level msg key" } };
      await assert.rejects(call(), /reported an error: top-level msg key$/);

      payload = { detail: Array.from({ length: 60 }, (_, i) => ({ msg: `problem ${i} ` + "p".repeat(20) })) };
      await assert.rejects(call(), (err) => {
        const reason = err.message.replace(/^transcribe: the engine reported an error: /, "");
        assert.ok(reason.length <= 200, "joined reason snippet stays within 200 chars, got " + reason.length);
        assert.match(reason, /^problem 0 /);
        assert.equal(err.message.includes("problem 59"), false, "list is truncated");
        return true;
      });

      // No usable reason (nested code-only error, blank or non-string values, list entries without
      // text of their own) keeps the generic message.
      for (const bad of [
        { error: { code: 5 } },
        { error: "   ", detail: "" },
        { error: 42, detail: ["x"] },
        { detail: [{ type: "missing" }, null, 7, ["x"], { loc: ["body", "file"] }] },
      ]) {
        payload = bad;
        await assert.rejects(call(), /did not include text$/);
      }

      // A real transcript always wins, even when the reply also carries an error field.
      payload = { text: "the real transcript", error: "harmless warning" };
      const ok = await call();
      assert.deepEqual(ok, { text: "the real transcript", model: "whisper-1" });

      payload = { text: "", error: "no speech detected" };
      const blank = await call();
      assert.deepEqual(blank, { text: "", model: "whisper-1" });
    }
  );
});

test("transcribe: empty file, missing file, missing model and unreachable engine reject", async () => {
  const origin = await closedOrigin();
  const engine = { url: origin };
  await assert.rejects(
    transcribe({ engine, model: "whisper-1", file: { buffer: Buffer.alloc(0), filename: "a.wav", mime: "audio/wav" } }),
    /buffer/i
  );
  await assert.rejects(transcribe({ engine, model: "whisper-1" }), /file/i);
  await assert.rejects(
    transcribe({ engine, model: "", file: { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" } }),
    /model/i
  );
  await assert.rejects(
    transcribe({ engine, model: "whisper-1", file: { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" }, timeoutMs: 3000 }),
    (err) => err instanceof Error && /could not reach/i.test(err.message) && !/whisper-1/.test(err.message)
  );
  await assert.rejects(
    transcribe({ engine: { url: "" }, model: "whisper-1", file: { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" } }),
    /URL/i
  );
});

test("transcribe: honours timeoutMs", async () => {
  await withServer(
    (req, res) => {
      // The slow transcript lands after 2.5 s; the 80 ms budget must reject long before it.
      // The 2 s ceiling leaves room for a busy event loop while still failing if the timeout is ignored.
      delayedReply(res, 2500, () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "too late" }));
      });
    },
    async (origin) => {
      const started = Date.now();
      await assert.rejects(
        transcribe({
          engine: { url: origin },
          model: "whisper-1",
          file: { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" },
          timeoutMs: 80,
        }),
        (err) => err instanceof Error && /did not answer within 80 ms/.test(err.message)
      );
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 2000, "rejects before the slow transcript arrives, took " + elapsed + " ms");
    }
  );
});

// ---------------------------------------------------------------------------
// speak
// ---------------------------------------------------------------------------

test("speak: JSON POST to /v1/audio/speech with default voice and audio/wav response", async () => {
  await withServer(
    (req, res, body) => {
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(SAMPLE_WAV);
    },
    async (origin, requests) => {
      const out = await speak({
        engine: { kind: "tts", url: origin },
        model: "tts-1",
        text: "Good morning, operator.",
      });
      assert.ok(Buffer.isBuffer(out.audio));
      assert.deepEqual(out.audio, SAMPLE_WAV);
      assert.equal(out.mime, "audio/wav");
      assert.equal(out.model, "tts-1");

      assert.equal(requests.length, 1);
      const req = requests[0];
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/audio/speech");
      assert.match(req.headers["content-type"], /^application\/json/);
      assert.deepEqual(JSON.parse(req.body.toString("utf8")), {
        model: "tts-1",
        input: "Good morning, operator.",
        voice: "alloy",
      });
    }
  );
});

test("speak: voice override (and blank voice falls back to alloy)", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.end(Buffer.concat([Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00])]));
    },
    async (origin, requests) => {
      const engine = { url: origin + "/v1" };
      const a = await speak({ engine, model: "kokoro", text: "One", voice: "af_heart" });
      assert.equal(a.mime, "audio/mpeg");
      assert.equal(a.model, "kokoro");
      assert.deepEqual(JSON.parse(requests[0].body.toString("utf8")), {
        model: "kokoro",
        input: "One",
        voice: "af_heart",
      });
      assert.equal(requests[0].url, "/v1/audio/speech");

      await speak({ engine, model: "kokoro", text: "Two", voice: "  " });
      assert.equal(JSON.parse(requests[1].body.toString("utf8")).voice, "alloy");
      await speak({ engine, model: "kokoro", text: "Three", voice: null });
      assert.equal(JSON.parse(requests[2].body.toString("utf8")).voice, "alloy");
    }
  );
});

test("speak: mime comes from content-type (params stripped) and defaults to audio/wav when missing", async () => {
  let variant = "wav";
  await withServer(
    (req, res) => {
      if (variant === "wav") {
        res.writeHead(200, { "Content-Type": "audio/wav" });
      } else if (variant === "wav-charset") {
        res.writeHead(200, { "Content-Type": "audio/wav; charset=binary" });
      } else if (variant === "mpeg") {
        res.writeHead(200, { "Content-Type": "audio/mpeg" });
      } else if (variant === "ogg-upper") {
        res.writeHead(200, { "Content-Type": "Audio/OGG" });
      } else if (variant === "none") {
        res.writeHead(200);
      } else if (variant === "empty-ct") {
        res.setHeader("Content-Type", "");
        res.writeHead(200);
      }
      res.end(SAMPLE_WAV);
    },
    async (origin) => {
      const call = () => speak({ engine: { url: origin }, model: "tts-1", text: "hello" });
      variant = "wav";
      assert.equal((await call()).mime, "audio/wav");
      variant = "wav-charset";
      assert.equal((await call()).mime, "audio/wav");
      variant = "mpeg";
      const mp3 = await call();
      assert.equal(mp3.mime, "audio/mpeg");
      assert.deepEqual(mp3.audio, SAMPLE_WAV);
      variant = "ogg-upper";
      assert.equal((await call()).mime, "audio/ogg");
      variant = "none";
      assert.equal((await call()).mime, "audio/wav");
      variant = "empty-ct";
      assert.equal((await call()).mime, "audio/wav");
    }
  );
});

test("speak: canonical audio mime allowlist (aliases fold, unknown/generic types are sniffed, never copied raw)", async () => {
  const MP3_ID3 = Buffer.concat([Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x11, 0x22])]);
  const MP3_FRAME = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00]);
  const OGG = Buffer.from("OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00", "latin1");
  const FLAC = Buffer.from("fLaC\x00\x00\x00\x22", "latin1");
  const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
  const MP4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypM4A ", "latin1"), Buffer.from([0, 0, 0, 0])]);
  const RANDOM = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09]);

  // [content-type (null = header omitted), body, expected mime]
  const cases = [
    ["audio/x-wav", SAMPLE_WAV, "audio/wav"],
    ["audio/wave", SAMPLE_WAV, "audio/wav"],
    ["audio/vnd.wave; charset=binary", SAMPLE_WAV, "audio/wav"],
    ["audio/mp3", MP3_ID3, "audio/mpeg"],
    ["AUDIO/MP3", MP3_ID3, "audio/mpeg"],
    ["audio/x-flac", FLAC, "audio/flac"],
    ["audio/flac", FLAC, "audio/flac"],
    ["audio/m4a", MP4, "audio/mp4"],
    ["audio/x-m4a", MP4, "audio/mp4"],
    ["audio/mp4", MP4, "audio/mp4"],
    ["application/ogg", OGG, "audio/ogg"],
    ["audio/opus", OGG, "audio/opus"],
    ["audio/pcm", Buffer.from([1, 2, 3, 4]), "audio/pcm"],
    ["audio/l16", Buffer.from([1, 2, 3, 4]), "audio/pcm"],
    ["audio/x-pcm", Buffer.from([1, 2, 3, 4]), "audio/pcm"],
    ["audio/x-l16; rate=24000", Buffer.from([1, 2, 3, 4]), "audio/pcm"],
    ["audio/aac", Buffer.from([0x21, 0x10, 0x04, 0x60]), "audio/aac"],
    // Unknown audio subtypes: sniff the bytes, else fall back to audio/wav.
    ["audio/x-weird", SAMPLE_WAV, "audio/wav"],
    ["audio/x-weird", MP3_ID3, "audio/mpeg"],
    ["audio/x-weird", RANDOM, "audio/wav"],
    // Missing or generic content-type: sniff the container from the first bytes.
    [null, SAMPLE_WAV, "audio/wav"],
    [null, MP3_ID3, "audio/mpeg"],
    [null, MP3_FRAME, "audio/mpeg"],
    [null, OGG, "audio/ogg"],
    [null, FLAC, "audio/flac"],
    [null, WEBM, "audio/webm"],
    [null, MP4, "audio/mp4"],
    [null, RANDOM, "audio/wav"],
    ["application/octet-stream", MP3_ID3, "audio/mpeg"],
    ["application/octet-stream", OGG, "audio/ogg"],
    ["application/octet-stream", RANDOM, "audio/wav"],
    ["binary/octet-stream", FLAC, "audio/flac"],
  ];

  let current = cases[0];
  await withServer(
    (req, res) => {
      if (current[0] === null) res.writeHead(200);
      else res.writeHead(200, { "Content-Type": current[0] });
      res.end(current[1]);
    },
    async (origin) => {
      for (const c of cases) {
        current = c;
        const out = await speak({ engine: { url: origin }, model: "tts-1", text: "hello" });
        assert.equal(out.mime, c[2], `content-type ${JSON.stringify(c[0])} -> ${c[2]}`);
        assert.deepEqual(out.audio, c[1], "audio bytes are passed through untouched");
        assert.equal(out.model, "tts-1");
      }
    }
  );
});

test("speak: AAC replies are recognised (aliases and ADTS/ADIF sniffing) and extra MIME aliases fold to canonical types", async () => {
  const ADTS_AAC = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc, 0x21, 0x10, 0x04, 0x60]);
  const ADIF_AAC = Buffer.from("ADIF\x00\x00\x00\x00header-bytes", "latin1");
  const SHORT_AAC = Buffer.from([0xff, 0xf1, 0x50, 0x80]); // shorter than an ADTS header: not trusted
  const RESERVED_RATE = Buffer.from([0xff, 0xf1, 0x7c, 0x80, 0x02, 0x1f, 0xfc]); // sample-rate index 0xF is forbidden
  const MP3_ID3 = Buffer.concat([Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x11, 0x22])]);
  const cases = [
    ["audio/x-aac", ADTS_AAC, "audio/aac"],
    ["AUDIO/X-AAC; charset=binary", ADTS_AAC, "audio/aac"],
    ["audio/aacp", ADTS_AAC, "audio/aac"],
    ["audio/aac", SAMPLE_WAV, "audio/aac"], // a declared known audio type is trusted, like before
    ["audio/mp4a-latm", ADTS_AAC, "audio/aac"], // unknown audio subtype -> sniffed
    [null, ADTS_AAC, "audio/aac"],
    ["application/octet-stream", ADTS_AAC, "audio/aac"],
    [null, ADIF_AAC, "audio/aac"],
    ["audio/x-weird", ADIF_AAC, "audio/aac"],
    // Short or reserved-rate buffers are neither AAC nor MPEG audio (layer bits 00), so they default to wav.
    [null, SHORT_AAC, "audio/wav"],
    ["application/octet-stream", RESERVED_RATE, "audio/wav"],
    // Additional real-world aliases for the other formats fold onto their canonical type.
    ["audio/x-mpeg", MP3_ID3, "audio/mpeg"],
    ["audio/x-mp3", MP3_ID3, "audio/mpeg"],
    ["audio/mpeg3", Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00]), "audio/mpeg"],
    ["audio/x-mpeg-3", MP3_ID3, "audio/mpeg"],
    ["audio/mpg", MP3_ID3, "audio/mpeg"],
    ["audio/x-ogg", Buffer.from("OggS\x00\x02", "latin1"), "audio/ogg"],
    ["audio/x-opus", Buffer.from("OggS\x00\x02", "latin1"), "audio/opus"],
    ["audio/x-wave", SAMPLE_WAV, "audio/wav"],
    ["audio/x-pn-wav", SAMPLE_WAV, "audio/wav"],
  ];

  let current = cases[0];
  await withServer(
    (req, res) => {
      if (current[0] === null) res.writeHead(200);
      else res.writeHead(200, { "Content-Type": current[0] });
      res.end(current[1]);
    },
    async (origin) => {
      for (const c of cases) {
        current = c;
        const out = await speak({ engine: { url: origin }, model: "tts-1", text: "hello" });
        assert.equal(out.mime, c[2], `content-type ${JSON.stringify(c[0])} with ${c[1].length}-byte body -> ${c[2]}`);
        assert.deepEqual(out.audio, c[1], "audio bytes are passed through untouched");
        assert.equal(out.model, "tts-1");
      }
    }
  );
});

test("speak: explicit non-audio content types are rejected with the type and a bounded preview", async () => {
  let mode = "html";
  const cases = {
    html: { type: "text/html; charset=utf-8", body: "<html><body>Bad gateway from proxy</body></html>" },
    json: { type: "application/json", body: JSON.stringify({ error: { message: "voice missing" } }) },
    svg: { type: "image/svg+xml", body: "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>" },
    png: { type: "image/png", body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]) },
    video: { type: "video/mp4", body: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom", "latin1"), Buffer.from([0, 0, 0, 0])]) },
    long: { type: "text/plain", body: "upstream says: " + "z".repeat(5000) },
  };
  await withServer(
    (req, res) => {
      const c = cases[mode];
      res.writeHead(200, { "Content-Type": c.type });
      res.end(c.body);
    },
    async (origin) => {
      const call = () => speak({ engine: { url: origin }, model: "tts-1", text: "hello" });

      await assert.rejects(call(), (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /text\/html/);
        assert.match(err.message, /instead of audio/);
        assert.match(err.message, /Bad gateway from proxy/);
        return true;
      });
      mode = "json";
      await assert.rejects(call(), (err) => /application\/json/.test(err.message) && /voice missing/.test(err.message));
      mode = "svg";
      await assert.rejects(call(), (err) => /image\/svg\+xml/.test(err.message) && /instead of audio/.test(err.message));
      mode = "png";
      await assert.rejects(call(), (err) => {
        // Binary bodies are not echoed as text; the message ends after the type.
        assert.match(err.message, /image\/png instead of audio$/);
        assert.equal(err.message.includes("\ufffd"), false);
        return true;
      });
      mode = "video";
      await assert.rejects(call(), /video\/mp4 instead of audio/);
      mode = "long";
      await assert.rejects(call(), (err) => {
        assert.match(err.message, /text\/plain instead of audio: upstream says:/);
        const preview = err.message.split("instead of audio: ")[1] || "";
        assert.ok(preview.length <= 200, "preview stays within 200 chars, got " + preview.length);
        assert.equal(preview.includes("z".repeat(250)), false, "preview is truncated");
        return true;
      });
    }
  );
});

test("speak: base url with prefix and trailing slash", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(SAMPLE_WAV);
    },
    async (origin, requests) => {
      const cases = [
        [origin, "/v1/audio/speech"],
        [origin + "/", "/v1/audio/speech"],
        [origin + "/v1", "/v1/audio/speech"],
        [origin + "/v1/", "/v1/audio/speech"],
        [origin + "/tts", "/tts/v1/audio/speech"],
        [origin + "/tts/v1", "/tts/v1/audio/speech"],
        [origin + "/tts/v1/", "/tts/v1/audio/speech"],
      ];
      for (const [url] of cases) {
        await speak({ engine: { url }, model: "tts-1", text: "hi" });
      }
      assert.deepEqual(
        requests.map((r) => r.url),
        cases.map((c) => c[1])
      );
    }
  );
});

test("transcribe/speak/listModels tolerate pasted endpoint URLs, query strings, fragments and uppercase /V1", async () => {
  await withServer(
    (req, res) => {
      if (req.method === "POST" && req.url.endsWith("/audio/transcriptions")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "heard: " + req.url }));
      } else if (req.method === "POST" && req.url.endsWith("/audio/speech")) {
        res.writeHead(200, { "Content-Type": "audio/wav" });
        res.end(SAMPLE_WAV);
      } else if (req.method === "GET" && req.url.endsWith("/v1/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "m1" }] }));
      } else {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "wrong path: " + req.url }));
      }
    },
    async (origin, requests) => {
      const file = { buffer: SAMPLE_WAV, filename: "clip.wav", mime: "audio/wav" };

      const transcribeCases = [
        [`${origin}/v1/audio/transcriptions`, "/v1/audio/transcriptions"],
        [`${origin}/v1/audio/transcriptions/`, "/v1/audio/transcriptions"],
        [`${origin}/whisper/v1/audio/transcriptions`, "/whisper/v1/audio/transcriptions"],
        [`${origin}/whisper/audio/transcriptions?copied=1`, "/whisper/v1/audio/transcriptions"],
        [`${origin}/V1/Audio/Transcriptions#frag`, "/v1/audio/transcriptions"],
        [`${origin}/audio/v1/audio/transcriptions`, "/audio/v1/audio/transcriptions"],
        [`${origin}/proxy/V1/`, "/proxy/v1/audio/transcriptions"],
      ];
      for (const [url, expectedPath] of transcribeCases) {
        const out = await transcribe({ engine: { url }, model: "whisper-1", file });
        assert.equal(out.text, "heard: " + expectedPath, "transcribe url " + url);
        assert.equal(requests[requests.length - 1].url, expectedPath, "transcribe path for " + url);
      }

      const speakCases = [
        [`${origin}/v1/audio/speech`, "/v1/audio/speech"],
        [`${origin}/v1/audio/speech/`, "/v1/audio/speech"],
        [`${origin}/tts/v1/audio/speech`, "/tts/v1/audio/speech"],
        [`${origin}/tts/audio/speech?copied=1`, "/tts/v1/audio/speech"],
        [`${origin}/tts/V1/audio/speech#frag`, "/tts/v1/audio/speech"],
        [`${origin}/tts/`, "/tts/v1/audio/speech"],
      ];
      for (const [url, expectedPath] of speakCases) {
        const out = await speak({ engine: { url }, model: "tts-1", text: "hi" });
        assert.equal(out.mime, "audio/wav", "speak url " + url);
        assert.equal(requests[requests.length - 1].url, expectedPath, "speak path for " + url);
      }

      const listCases = [
        [`${origin}/v1/models`, "/v1/models"],
        [`${origin}/v1/models/`, "/v1/models"],
        [`${origin}/stt/v1/models?copied=1`, "/stt/v1/models"],
        [`${origin}/stt/models#list`, "/stt/v1/models"],
        [`${origin}/stt/V1/`, "/stt/v1/models"],
      ];
      for (const [url, expectedPath] of listCases) {
        assert.deepEqual(await listModels({ url }, "stt"), { models: [{ id: "m1" }] }, "listModels url " + url);
        assert.equal(requests[requests.length - 1].url, expectedPath, "listModels path for " + url);
      }

      const expectedPaths = [
        ...transcribeCases.map((c) => c[1]),
        ...speakCases.map((c) => c[1]),
        ...listCases.map((c) => c[1]),
      ];
      assert.deepEqual(requests.map((r) => r.url), expectedPaths);

      // A URL consisting only of an endpoint suffix leaves no base to talk to.
      await assert.rejects(transcribe({ engine: { url: "/audio/transcriptions" }, model: "whisper-1", file }), /URL/i);
      await assert.rejects(speak({ engine: { url: "/audio/speech" }, model: "tts-1", text: "hi" }), /URL/i);
      await assert.rejects(listModels({ url: "/models" }, "tts"), /URL/i);
    }
  );
});

test("speak: errors for non-2xx (with snippet), empty audio, blank text and unreachable engine", async () => {
  let mode = "err400";
  await withServer(
    (req, res) => {
      if (mode === "err400") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "voice 'nope' does not exist; " + "y".repeat(600) }));
      } else if (mode === "err500") {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("synthesis crashed");
      } else if (mode === "empty") {
        res.writeHead(200, { "Content-Type": "audio/wav" });
        res.end(Buffer.alloc(0));
      } else if (mode === "nocontent") {
        res.writeHead(204);
        res.end();
      }
    },
    async (origin, requests) => {
      const engine = { url: origin };
      await assert.rejects(speak({ engine, model: "tts-1", text: "hi", voice: "nope" }), (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /400/);
        assert.match(err.message, /voice 'nope' does not exist/);
        const afterColon = err.message.split(": ").slice(1).join(": ");
        assert.ok(afterColon.length <= 200, "snippet <= 200 chars, got " + afterColon.length);
        assert.equal(err.message.includes("y".repeat(250)), false);
        return true;
      });

      mode = "err500";
      await assert.rejects(
        speak({ engine, model: "tts-1", text: "hi" }),
        (err) => err instanceof Error && /500/.test(err.message) && /synthesis crashed/.test(err.message)
      );

      const before = requests.length;
      mode = "empty";
      await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), /empty audio/i);
      mode = "nocontent";
      await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), /empty audio/i);

      // Local validation rejects before any request is sent.
      await assert.rejects(speak({ engine, model: "tts-1", text: "   " }), /text/i);
      await assert.rejects(speak({ engine, model: "", text: "hi" }), /model/i);
      assert.equal(requests.length, before + 2, "no requests sent for blank text/model");
    }
  );

  const dead = await closedOrigin();
  await assert.rejects(speak({ engine: { url: dead }, model: "tts-1", text: "hi", timeoutMs: 3000 }), (err) => {
    return err instanceof Error && /could not reach/i.test(err.message);
  });
  await assert.rejects(speak({ engine: { url: "" }, model: "tts-1", text: "hi" }), /URL/i);
});

test("speak: honours timeoutMs", async () => {
  await withServer(
    (req, res) => {
      delayedReply(res, 2500, () => {
        res.writeHead(200, { "Content-Type": "audio/wav" });
        res.end(SAMPLE_WAV);
      });
    },
    async (origin) => {
      const started = Date.now();
      await assert.rejects(
        speak({ engine: { url: origin }, model: "tts-1", text: "slow", timeoutMs: 80 }),
        (err) => err instanceof Error && /did not answer within 80 ms/.test(err.message)
      );
      assert.ok(
        Date.now() - started < 2000,
        "rejects before the slow speech arrives, took " + (Date.now() - started) + " ms"
      );
    }
  );
});

// ---------------------------------------------------------------------------
// listModels
// ---------------------------------------------------------------------------

test("listModels: GET <base>/v1/models mapped to {id}, filter none, all url variants", async () => {
  await withServer(
    (req, res) => {
      if (req.method === "GET" && req.url.endsWith("/v1/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: "whisper-1", object: "model" },
              { id: "whisper-large-v3" },
              { id: "distil-whisper" },
              { id: "whisper-1" },
              { id: "" },
              { nope: true },
            ],
          })
        );
      } else {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      }
    },
    async (origin, requests) => {
      const expected = [{ id: "whisper-1" }, { id: "whisper-large-v3" }, { id: "distil-whisper" }];
      const cases = [
        [origin, "/v1/models"],
        [origin + "/", "/v1/models"],
        [origin + "/v1", "/v1/models"],
        [origin + "/v1/", "/v1/models"],
        [origin + "/whisper", "/whisper/v1/models"],
        [origin + "/whisper/v1", "/whisper/v1/models"],
      ];
      for (const [url] of cases) {
        const out = await listModels({ url }, "stt");
        assert.deepEqual(out, { models: expected }, "url " + url);
      }
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        cases.map((c) => `GET ${c[1]}`)
      );
    }
  );
});

test("listModels: accepts alternate list shapes ({models:[...]}, bare array, name/model keys)", async () => {
  let payload = { models: [{ name: "sherpa-stt" }, { model: "parakeet" }] };
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    },
    async (origin) => {
      assert.deepEqual(await listModels({ url: origin }, "stt"), {
        models: [{ id: "sherpa-stt" }, { id: "parakeet" }],
      });
      payload = ["tts-1", "tts-1-hd"];
      assert.deepEqual(await listModels({ url: origin }, "tts"), {
        models: [{ id: "tts-1" }, { id: "tts-1-hd" }],
      });
    }
  );
});

test("listModels: fallback on 404, server error, invalid JSON and empty list", async () => {
  let mode = "404";
  await withServer(
    (req, res) => {
      if (mode === "404") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      } else if (mode === "500") {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("boom");
      } else if (mode === "bad-json") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html>hello</html>");
      } else if (mode === "empty") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [] }));
      }
    },
    async (origin) => {
      const engine = { kind: "stt", url: origin };
      for (const m of ["404", "500", "bad-json", "empty"]) {
        mode = m;
        assert.deepEqual(await listModels(engine, "stt"), { models: [{ id: "whisper-1" }] }, m + " stt");
        assert.deepEqual(await listModels(engine, "tts"), { models: [{ id: "tts-1" }] }, m + " tts");
      }
    }
  );
});

test("listModels: capability names are matched case-insensitively and trimmed for the fallback id", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    },
    async (origin) => {
      // Before: only the exact lowercase "tts" picked tts-1; "TTS" / " tts " fell back to whisper-1.
      for (const capability of ["tts", "TTS", "Tts", " tts "]) {
        assert.deepEqual(await listModels({ kind: "stt", url: origin }, capability), { models: [{ id: "tts-1" }] }, capability);
      }
      for (const capability of ["stt", "STT", " stt "]) {
        assert.deepEqual(await listModels({ kind: "tts", url: origin }, capability), { models: [{ id: "whisper-1" }] }, capability);
      }
      // Missing/blank capability still reads the engine kind, now trimmed and case-insensitive too.
      for (const capability of [undefined, "", "   ", null]) {
        assert.deepEqual(await listModels({ kind: "tts", url: origin }, capability), { models: [{ id: "tts-1" }] }, String(capability));
      }
      assert.deepEqual(await listModels({ kind: " TTS ", url: origin }), { models: [{ id: "tts-1" }] });
      // A configured model still wins over any spelling of the capability default.
      assert.deepEqual(await listModels({ kind: "stt", url: origin, config: { model: "kokoro" } }, "TTS"), {
        models: [{ id: "kokoro" }],
      });
    }
  );
});

test("listModels: unreachable engine rejects so status checks and discovery do not report it online", async () => {
  const dead = await closedOrigin();
  for (const cap of ["stt", "tts"]) {
    await assert.rejects(listModels({ url: dead }, cap), (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /could not reach/i);
      assert.equal(err.code, "ECONNREFUSED");
      return true;
    });
  }
  // An explicit config.model does not hide an unreachable engine either.
  await assert.rejects(listModels({ url: dead, config: { model: "pinned" } }, "tts"), /could not reach/i);
});

test("registry: unreachable audio engines go offline; answering servers without /v1/models stay online", async () => {
  const registry = require("../src/engines/registry.js");
  const dead = await closedOrigin();

  const offlineStt = await registry.refreshEngine({ id: "eng_a", kind: "stt", url: dead, config: {} }, { timeoutMs: 400 });
  assert.equal(offlineStt.online, false);
  assert.match(String(offlineStt.error), /could not reach/i);
  const offlineTts = await registry.refreshEngine({ id: "eng_b", kind: "tts", url: dead, config: {} }, { timeoutMs: 400 });
  assert.equal(offlineTts.online, false);

  await withServer(
    (req, res) => {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    },
    async (origin) => {
      const stt = await registry.refreshEngine({ id: "eng_c", kind: "stt", url: origin, config: {} }, { timeoutMs: 400 });
      assert.equal(stt.online, true);
      assert.equal(stt.error, null);
      assert.deepEqual(stt.models, [{ id: "whisper-1" }]);

      const tts = await registry.refreshEngine(
        { id: "eng_d", kind: "tts", url: origin, config: { model: "kokoro" } },
        { timeoutMs: 400 }
      );
      assert.equal(tts.online, true);
      assert.deepEqual(tts.models, [{ id: "kokoro" }]);
    }
  );
});

test("listModels: explicit engine.config.model override", async () => {
  let mode = "404";
  await withServer(
    (req, res) => {
      if (mode === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "listed-a" }, { id: "listed-b" }] }));
      } else {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end("{}");
      }
    },
    async (origin) => {
      // On failure the configured model replaces the capability default.
      mode = "404";
      assert.deepEqual(await listModels({ url: origin, config: { model: " whisper-large-v3 " } }, "stt"), {
        models: [{ id: "whisper-large-v3" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { model: "kokoro-v1" } }, "tts"), {
        models: [{ id: "kokoro-v1" }],
      });
      // Without a capability, engine.kind decides the default; config.model still wins.
      assert.deepEqual(await listModels({ kind: "tts", url: origin, config: {} }), {
        models: [{ id: "tts-1" }],
      });
      assert.deepEqual(await listModels({ kind: "stt", url: origin, config: {} }), {
        models: [{ id: "whisper-1" }],
      });

      // On success the configured model stays available, ahead of the listed ones.
      mode = "ok";
      assert.deepEqual(await listModels({ url: origin, config: { model: "kokoro-v1" } }, "tts"), {
        models: [{ id: "kokoro-v1" }, { id: "listed-a" }, { id: "listed-b" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { model: "listed-b" } }, "tts"), {
        models: [{ id: "listed-a" }, { id: "listed-b" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: {} }, "stt"), {
        models: [{ id: "listed-a" }, { id: "listed-b" }],
      });
    }
  );
});

test("listModels: engine.config.defaultModel is honoured alongside config.model (runner default stays visible)", async () => {
  let mode = "404";
  await withServer(
    (req, res) => {
      if (mode === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "whisper-base" }, { id: "listed-a" }] }));
      } else if (mode === "empty") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
      } else {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end("{}");
      }
    },
    async (origin) => {
      // whisper.cpp answers 404 on /v1/models: the runner would run steps with defaultModel,
      // so the fallback list must name that model instead of whisper-1 / tts-1.
      mode = "404";
      assert.deepEqual(await listModels({ url: origin, config: { defaultModel: " whisper-large-v3 " } }, "stt"), {
        models: [{ id: "whisper-large-v3" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { defaultModel: "kokoro" } }, "tts"), {
        models: [{ id: "kokoro" }],
      });
      assert.deepEqual(await listModels({ kind: "tts", url: origin, config: { defaultModel: "kokoro" } }), {
        models: [{ id: "kokoro" }],
      });
      // config.model stays the explicit override (first); defaultModel follows, deduplicated.
      assert.deepEqual(await listModels({ url: origin, config: { model: "pinned", defaultModel: "fallback" } }, "stt"), {
        models: [{ id: "pinned" }, { id: "fallback" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { model: "same", defaultModel: " same " } }, "tts"), {
        models: [{ id: "same" }],
      });
      // "auto", blank and non-string values are not model ids (the runner ignores them too).
      for (const cfg of [
        { defaultModel: "auto" },
        { defaultModel: "AUTO" },
        { defaultModel: "  " },
        { defaultModel: 42 },
        { defaultModel: null },
        { defaultModel: ["kokoro"] },
      ]) {
        assert.deepEqual(
          await listModels({ url: origin, config: cfg }, "stt"),
          { models: [{ id: "whisper-1" }] },
          JSON.stringify(cfg)
        );
      }
      assert.deepEqual(await listModels({ url: origin, config: { model: "auto", defaultModel: "whisper-base" } }, "stt"), {
        models: [{ id: "whisper-base" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { defaultModel: "auto" } }, "tts"), {
        models: [{ id: "tts-1" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { defaultModel: "" } }, "stt"), {
        models: [{ id: "whisper-1" }],
      });

      // An empty list is treated like a missing endpoint.
      mode = "empty";
      assert.deepEqual(await listModels({ url: origin, config: { defaultModel: "kokoro" } }, "tts"), {
        models: [{ id: "kokoro" }],
      });

      // On success, configured models are kept ahead of the listed ones without duplicates.
      mode = "ok";
      assert.deepEqual(await listModels({ url: origin, config: { defaultModel: "whisper-base" } }, "stt"), {
        models: [{ id: "whisper-base" }, { id: "listed-a" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { model: "pinned", defaultModel: "whisper-base" } }, "stt"), {
        models: [{ id: "pinned" }, { id: "whisper-base" }, { id: "listed-a" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { defaultModel: "listed-a" } }, "stt"), {
        models: [{ id: "whisper-base" }, { id: "listed-a" }],
      });
      assert.deepEqual(await listModels({ url: origin, config: { defaultModel: "auto" } }, "stt"), {
        models: [{ id: "whisper-base" }, { id: "listed-a" }],
      });
    }
  );
});

test("listModels: honours the short timeout and rejects when the engine does not answer in time", async () => {
  await withServer(
    (req, res) => {
      delayedReply(res, 2500, () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "late-model" }] }));
      });
    },
    async (origin) => {
      const isTimeout = (ms) => (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, new RegExp("did not answer within " + ms + " ms"));
        assert.equal(err.code, "ETIMEOUT");
        return true;
      };

      const started = Date.now();
      await assert.rejects(listModels({ url: origin }, "stt", { timeoutMs: 80 }), isTimeout(80));
      assert.ok(
        Date.now() - started < 2000,
        "rejects before a late model list arrives, took " + (Date.now() - started) + " ms"
      );

      const started2 = Date.now();
      await assert.rejects(listModels({ url: origin, config: { model: "pinned" } }, "tts", { timeoutMs: 80 }), isTimeout(80));
      assert.ok(Date.now() - started2 < 2000, "second call took " + (Date.now() - started2) + " ms");
    }
  );

  // A missing URL is a configuration error, not "the server has no /v1/models": it rejects
  // so an engine that can never answer is not reported online with fallback models.
  await assert.rejects(listModels(null, "tts"), /no URL configured/i);
  await assert.rejects(listModels({ url: "" }, "stt"), /no URL configured/i);
});

test("listModels: a timeout or dropped connection while the body is streaming rejects instead of falling back", async () => {
  let calls = 0;
  await withServer(
    (req, res) => {
      calls++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"data": [{"id": "partial');
      if (calls === 2) {
        // Second request: the connection drops after the headers and part of the JSON.
        const timer = setTimeout(() => res.destroy(), 20);
        res.on("close", () => clearTimeout(timer));
      }
      // First request never ends: the body stalls until the timeout aborts it.
    },
    async (origin) => {
      const started = Date.now();
      await assert.rejects(listModels({ url: origin }, "tts", { timeoutMs: 80 }), (err) => {
        assert.ok(err instanceof Error);
        // One timeout budget covers the whole request: under load the 80 ms abort can fire
        // before the headers finish resolving (rawFetch wording) or while the partial body is
        // being read (fetchJson wording). Both are the same ETIMEOUT, and neither falls back.
        assert.match(
          err.message,
          / (?:did not answer within 80 ms|stopped answering while sending its reply)\.$/
        );
        assert.equal(err.code, "ETIMEOUT");
        return true;
      });
      assert.ok(Date.now() - started < 2000, "rejects before the stalled body completes, took " + (Date.now() - started) + " ms");

      await assert.rejects(listModels({ url: origin }, "stt", { timeoutMs: 2000 }), (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /closed the connection before replying/);
        assert.equal(err.code, "ECONNRESET");
        return true;
      });
    }
  );
});

test("URL validation: missing, wrong-scheme and malformed engine URLs fail fast before any request", async () => {
  const file = { buffer: Buffer.from("RIFF....WAVE"), filename: "clip.wav", mime: "audio/wav" };
  const cases = [
    [{ url: "" }, /no URL configured/i],
    [{}, /no URL configured/i],
    [{ url: "   " }, /no URL configured/i],
    [{ url: "localhost:8880" }, /must start with http:\/\/ or https:\/\//i],
    [{ url: "127.0.0.1:8880/v1" }, /must start with http:\/\/ or https:\/\//i],
    [{ url: "ftp://127.0.0.1:8880" }, /must start with http:\/\/ or https:\/\//i],
    [{ url: "file:///etc/passwd" }, /must start with http:\/\/ or https:\/\//i],
    [{ url: "http://" }, /must start with http:\/\/ or https:\/\/|not a valid address/i],
    [{ url: "http://exa mple.com:8880" }, /not a valid address/i],
    [{ url: "http://[::1" }, /not a valid address/i],
  ];
  for (const [engine, pattern] of cases) {
    await assert.rejects(transcribe({ engine, model: "whisper-1", file }), pattern, "transcribe " + JSON.stringify(engine));
    await assert.rejects(speak({ engine, model: "tts-1", text: "hello" }), pattern, "speak " + JSON.stringify(engine));
    await assert.rejects(listModels(engine, "stt"), pattern, "listModels " + JSON.stringify(engine));
  }
});

test("URL validation: URLs with embedded credentials are rejected with a clear message and no request", async () => {
  const file = { buffer: Buffer.from("RIFF....WAVE"), filename: "clip.wav", mime: "audio/wav" };
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "should not be reached" }));
    },
    async (origin, requests) => {
      const withCreds = origin.replace("http://", "http://user:secret@");
      const pattern = /must not include a username or password/i;
      const engines = [
        { url: withCreds },
        { url: withCreds + "/v1" },
        { url: withCreds + "/tts/v1/" },
        { url: origin.replace("http://", "http://user@") + "/v1" },
      ];
      for (const engine of engines) {
        await assert.rejects(transcribe({ engine, model: "whisper-1", file }), pattern, "transcribe " + engine.url);
        await assert.rejects(speak({ engine, model: "tts-1", text: "hello" }), pattern, "speak " + engine.url);
        await assert.rejects(listModels(engine, "tts"), pattern, "listModels " + engine.url);
      }
      assert.equal(requests.length, 0, "no request is sent for a URL with credentials");
      // The error never echoes the secret.
      await assert.rejects(
        speak({ engine: { url: withCreds }, model: "tts-1", text: "hello" }),
        (err) => err instanceof Error && !/secret/.test(err.message)
      );
    }
  );
});

test("listModels: engine.config.timeoutMs applies when options are omitted, an explicit timeoutMs wins", async () => {
  await withServer(
    (req, res) => {
      delayedReply(res, 2500, () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "late-model" }] }));
      });
    },
    async (origin) => {
      const isTimeout = (ms) => (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, new RegExp("did not answer within " + ms + " ms"));
        assert.equal(err.code, "ETIMEOUT");
        return true;
      };

      const started = Date.now();
      await assert.rejects(listModels({ url: origin, config: { timeoutMs: 80 } }, "stt"), isTimeout(80));
      await assert.rejects(listModels({ url: origin, config: { timeoutMs: "80" } }, "tts"), isTimeout(80));
      assert.ok(
        Date.now() - started < 2000,
        "configured list timeout is honoured without options, took " + (Date.now() - started) + " ms"
      );

      // A per-call option overrides a larger configured value in either direction.
      await assert.rejects(
        listModels({ url: origin, config: { timeoutMs: 5000 } }, "stt", { timeoutMs: 80 }),
        isTimeout(80)
      );
      // Junk configured values are ignored in favour of the explicit option.
      await assert.rejects(
        listModels({ url: origin, config: { timeoutMs: "soon" } }, "tts", { timeoutMs: 80 }),
        isTimeout(80)
      );
    }
  );
});

// ---------------------------------------------------------------------------
// Configured timeouts
// ---------------------------------------------------------------------------

test("transcribe/speak: engine.config.timeoutMs applies when timeoutMs is omitted, an explicit timeoutMs wins", async () => {
  await withServer(
    (req, res) => {
      delayedReply(res, 2500, () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "too late" }));
      });
    },
    async (origin) => {
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      const timedOut = (ms) => (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, new RegExp("did not answer within " + ms + " ms"));
        return true;
      };

      const started = Date.now();
      await assert.rejects(
        transcribe({ engine: { url: origin, config: { timeoutMs: 80 } }, model: "whisper-1", file }),
        timedOut(80)
      );
      await assert.rejects(
        speak({ engine: { url: origin, config: { timeoutMs: 80 } }, model: "tts-1", text: "hi" }),
        timedOut(80)
      );
      assert.ok(
        Date.now() - started < 2000,
        "configured timeout is honoured by both adapters, took " + (Date.now() - started) + " ms"
      );

      // Explicit timeoutMs overrides a larger configured value; junk config values are ignored.
      await assert.rejects(
        transcribe({ engine: { url: origin, config: { timeoutMs: 5000 } }, model: "whisper-1", file, timeoutMs: 80 }),
        timedOut(80)
      );
      await assert.rejects(
        speak({ engine: { url: origin, config: { timeoutMs: 5000 } }, model: "tts-1", text: "hi", timeoutMs: 80 }),
        timedOut(80)
      );
      await assert.rejects(
        speak({ engine: { url: origin, config: { timeoutMs: "soon" } }, model: "tts-1", text: "hi", timeoutMs: 80 }),
        timedOut(80)
      );
    }
  );
});

test("transcribe/speak: a timeout while the reply body is still streaming aborts with a clear Error", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/v1/audio/transcriptions") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write('{"text": "partial transcript that never finishes');
      } else {
        res.writeHead(200, { "Content-Type": "audio/wav" });
        res.write(SAMPLE_WAV.subarray(0, 12));
      }
      // Never end the response: headers arrive, the body stalls.
    },
    async (origin) => {
      const isStalled = (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /stopped answering while sending its reply/);
        return true;
      };

      const started = Date.now();
      await assert.rejects(
        transcribe({
          engine: { url: origin },
          model: "whisper-1",
          file: { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" },
          timeoutMs: 80,
        }),
        isStalled
      );
      assert.ok(Date.now() - started < 2000, "transcribe rejects before the stalled body completes, took " + (Date.now() - started) + " ms");

      const started2 = Date.now();
      await assert.rejects(
        speak({ engine: { url: origin }, model: "tts-1", text: "stalled", timeoutMs: 80 }),
        isStalled
      );
      assert.ok(Date.now() - started2 < 2000, "speak rejects before the stalled body completes, took " + (Date.now() - started2) + " ms");
    }
  );
});

test("transcribe/speak/listModels: positive sub-millisecond timeouts hit the 50 ms http floor instead of the 60 s default", async () => {
  await withServer(
    (req, res) => {
      // Same slow reply for every route: any adapter that ignored the timeout would wait long here.
      delayedReply(res, 3000, () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "too late", data: [{ id: "late-model" }] }));
      });
    },
    async (origin) => {
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      const timedOutAt50 = (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /did not answer within 50 ms/);
        assert.equal(err.code, "ETIMEOUT");
        return true;
      };

      const started = Date.now();
      // 0.5 ms must not round down to 0 and be read as "no timeout given".
      await assert.rejects(transcribe({ engine: { url: origin }, model: "whisper-1", file, timeoutMs: 0.5 }), timedOutAt50);
      await assert.rejects(speak({ engine: { url: origin }, model: "tts-1", text: "hi", timeoutMs: 0.5 }), timedOutAt50);
      await assert.rejects(listModels({ url: origin }, "stt", { timeoutMs: 0.5 }), timedOutAt50);
      // Numeric strings, values just under 1 ms and engine.config.timeoutMs take the same path.
      await assert.rejects(transcribe({ engine: { url: origin }, model: "whisper-1", file, timeoutMs: "0.5" }), timedOutAt50);
      await assert.rejects(speak({ engine: { url: origin }, model: "tts-1", text: "hi", timeoutMs: 0.99 }), timedOutAt50);
      await assert.rejects(listModels({ url: origin, config: { timeoutMs: 0.5 } }, "tts"), timedOutAt50);
      await assert.rejects(
        transcribe({ engine: { url: origin, config: { timeoutMs: 0.5 } }, model: "whisper-1", file }),
        timedOutAt50
      );
      await assert.rejects(speak({ engine: { url: origin, config: { timeoutMs: "0.5" } }, model: "tts-1", text: "hi" }), timedOutAt50);
      assert.ok(
        Date.now() - started < 2600,
        "every call rejects at the floor, well before the slow reply, took " + (Date.now() - started) + " ms"
      );
    }
  );
});

test("timeouts: booleans, arrays, objects and blank strings are not treated as millisecond values", async () => {
  const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
  // Replies arrive after 130 ms: a junk value misread as a tiny timeout would hit the 50 ms floor and fail.
  await withServer(
    (req, res) => {
      delayedReply(res, 130, () => {
        if (req.url === "/v1/models") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "listed-a" }] }));
        } else if (req.url === "/v1/audio/speech") {
          res.writeHead(200, { "Content-Type": "audio/wav" });
          res.end(SAMPLE_WAV);
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ text: "made it" }));
        }
      });
    },
    async (origin) => {
      const junk = [true, [10], "   "];
      for (const value of junk) {
        const engine = { url: origin, config: { timeoutMs: value } };
        assert.equal((await transcribe({ engine, model: "whisper-1", file })).text, "made it", "transcribe config " + JSON.stringify(value));
        assert.equal((await speak({ engine, model: "tts-1", text: "hi" })).mime, "audio/wav", "speak config " + JSON.stringify(value));
        assert.deepEqual(await listModels(engine, "stt"), { models: [{ id: "listed-a" }] }, "listModels config " + JSON.stringify(value));
        assert.equal((await transcribe({ engine: { url: origin }, model: "whisper-1", file, timeoutMs: value })).text, "made it", "transcribe option " + JSON.stringify(value));
        assert.equal((await speak({ engine: { url: origin }, model: "tts-1", text: "hi", timeoutMs: value })).mime, "audio/wav", "speak option " + JSON.stringify(value));
        assert.deepEqual(
          await listModels({ url: origin }, "tts", { timeoutMs: value }),
          { models: [{ id: "listed-a" }] },
          "listModels option " + JSON.stringify(value)
        );
      }
    }
  );

  // A junk explicit value falls through to a valid configured timeout; a junk configured value
  // falls through to a valid explicit one; padded numeric strings still count.
  await withServer(
    (req, res) => {
      delayedReply(res, 3000, () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "too late", data: [{ id: "late" }] }));
      });
    },
    async (origin) => {
      const timedOutAt = (ms) => (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, new RegExp("did not answer within " + ms + " ms"));
        return true;
      };
      const started = Date.now();
      await assert.rejects(transcribe({ engine: { url: origin, config: { timeoutMs: 80 } }, model: "whisper-1", file, timeoutMs: true }), timedOutAt(80));
      await assert.rejects(speak({ engine: { url: origin, config: { timeoutMs: 80 } }, model: "tts-1", text: "hi", timeoutMs: [5] }), timedOutAt(80));
      await assert.rejects(listModels({ url: origin, config: { timeoutMs: 80 } }, "stt", { timeoutMs: {} }), timedOutAt(80));
      await assert.rejects(transcribe({ engine: { url: origin, config: { timeoutMs: [5000] } }, model: "whisper-1", file, timeoutMs: 80 }), timedOutAt(80));
      await assert.rejects(speak({ engine: { url: origin, config: { timeoutMs: { ms: 5000 } } }, model: "tts-1", text: "hi", timeoutMs: 80 }), timedOutAt(80));
      await assert.rejects(listModels({ url: origin, config: { timeoutMs: true } }, "tts", { timeoutMs: 80 }), timedOutAt(80));
      await assert.rejects(speak({ engine: { url: origin }, model: "tts-1", text: "hi", timeoutMs: " 80 " }), timedOutAt(80));
      assert.ok(
        Date.now() - started < 2600,
        "every call rejects at its 80 ms timeout, long before the slow reply, took " + (Date.now() - started) + " ms"
      );
    }
  );
});

test("redirects from the audio engine are refused and the multipart upload is never re-sent", async () => {
  let redirectTo = "";
  let mode = "307";
  await withServer(
    (req, res) => {
      res.writeHead(Number(mode), { Location: redirectTo });
      res.end();
    },
    async (origin) => {
      await withServer(
        (req, res) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ text: "should never be reached", data: [{ id: "x" }] }));
        },
        async (target, targetRequests) => {
          redirectTo = target + "/v1/audio/transcriptions";
          const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
          for (const status of ["307", "308", "301", "302"]) {
            mode = status;
            await assert.rejects(transcribe({ engine: { url: origin }, model: "whisper-1", file }), (err) => err instanceof Error);
            await assert.rejects(speak({ engine: { url: origin }, model: "tts-1", text: "hi" }), (err) => err instanceof Error);
            await assert.rejects(listModels({ url: origin }, "stt"), (err) => err instanceof Error);
          }
          assert.equal(targetRequests.length, 0, "no request (and no upload body) follows the redirect");
        }
      );
    }
  );
});

test("declared oversized replies are rejected up front with ETOOBIG (transcribe 16 MB, speak 64 MB)", async () => {
  const oversize = String(70 * 1024 * 1024);
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": req.url === "/v1/audio/speech" ? "audio/wav" : "application/json", "Content-Length": oversize });
      res.flushHeaders();
      // Never send the body: the adapter must reject from the declared length alone.
    },
    async (origin) => {
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      const started = Date.now();
      await assert.rejects(transcribe({ engine: { url: origin }, model: "whisper-1", file, timeoutMs: 5000 }), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.code, "ETOOBIG");
        assert.match(err.message, /more data than expected/i);
        return true;
      });
      await assert.rejects(speak({ engine: { url: origin }, model: "tts-1", text: "hi", timeoutMs: 5000 }), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.code, "ETOOBIG");
        assert.match(err.message, /too large/i);
        return true;
      });
      assert.ok(Date.now() - started < 4000, "both reject without waiting for the body or the timeout, took " + (Date.now() - started) + " ms");
    }
  );
});

// ---------------------------------------------------------------------------
// Defaults and untested branches
// ---------------------------------------------------------------------------

test("buildMultipart: argument validation, default part names and mime-derived filenames", () => {
  assert.throws(() => buildMultipart({}, null), /a file part \{buffer, filename, mime\} is required/);
  assert.throws(() => buildMultipart({}, { filename: "a.wav" }), /file\.buffer must be a Buffer or Uint8Array/);
  assert.throws(() => buildMultipart({}, { buffer: "not-a-buffer" }), /file\.buffer must be a Buffer or Uint8Array/);

  // Nothing but the bytes: part name defaults to "file", filename to audio.wav, mime to octet-stream.
  const bare = buildMultipart(null, { buffer: SAMPLE_WAV });
  const bareParts = parseMultipart(bare.body, boundaryOf(bare.contentType));
  assert.equal(bareParts.length, 1);
  assert.equal(bareParts[0].name, "file");
  assert.equal(bareParts[0].filename, "audio.wav");
  assert.equal(bareParts[0].headers["content-type"], "application/octet-stream");
  assert.ok(bareParts[0].content.equals(SAMPLE_WAV));

  // The file part name is drawn from the file object, falling back to "file" when it is blank/unsafe.
  const named = buildMultipart({ model: "m" }, { fieldName: "\t", filename: "\n", mime: "AUDIO/OGG; codecs=opus", buffer: Buffer.from("abc") });
  const namedParts = parseMultipart(named.body, boundaryOf(named.contentType));
  assert.equal(namedParts[1].name, "file");
  assert.equal(namedParts[1].filename, "audio.ogg");
  assert.equal(namedParts[1].headers["content-type"], "audio/ogg");

  // A mime-derived filename per container.
  const expected = [
    ["audio/wav", "audio.wav"],
    ["audio/mpeg", "audio.mp3"],
    ["audio/mp3", "audio.mp3"],
    ["audio/ogg", "audio.ogg"],
    ["audio/opus", "audio.ogg"],
    ["audio/webm", "audio.webm"],
    ["audio/flac", "audio.flac"],
    ["audio/x-flac", "audio.flac"],
    ["audio/mp4", "audio.m4a"],
    ["audio/m4a", "audio.m4a"],
    ["audio/x-m4a", "audio.m4a"],
    ["audio/aac", "audio.aac"],
    ["application/octet-stream", "audio.wav"],
  ];
  for (const [mime, filename] of expected) {
    const built = buildMultipart({}, { buffer: Buffer.from("x"), mime });
    const parts = parseMultipart(built.body, boundaryOf(built.contentType));
    assert.equal(parts[0].filename, filename, "filename for " + mime);
    assert.equal(parts[0].headers["content-type"], mime === "application/octet-stream" ? "application/octet-stream" : mime);
  }

  // Blank/unsafe field names are dropped, null/undefined fields are skipped, other values are stringified.
  const messy = buildMultipart(
    { "\r\n": "drop", "": "drop", "\t": "drop", ok: 1, flag: false, nil: null, undef: undefined },
    { buffer: Buffer.from("x") }
  );
  const messyParts = parseMultipart(messy.body, boundaryOf(messy.contentType));
  assert.deepEqual(messyParts.slice(0, -1).map((p) => [p.name, p.text]), [["ok", "1"], ["flag", "false"]]);
});

test("transcribe: Uint8Array upload, mime-derived filename and null/blank model or bad buffer before any request", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "ok" }));
    },
    async (origin, requests) => {
      // A plain Uint8Array (not a Buffer) with no filename: accepted, filename derived from the mime.
      const view = new Uint8Array(SAMPLE_WAV.buffer, SAMPLE_WAV.byteOffset, SAMPLE_WAV.length);
      assert.equal(Buffer.isBuffer(view), false);
      const out = await transcribe({ engine: { url: origin }, model: "whisper-1", file: { buffer: view, mime: "audio/ogg" } });
      assert.deepEqual(out, { text: "ok", model: "whisper-1" });
      const first = parseMultipart(requests[0].body, boundaryOf(requests[0].headers["content-type"]));
      assert.equal(first[1].filename, "audio.ogg");
      assert.equal(first[1].headers["content-type"], "audio/ogg");
      assert.ok(first[1].content.equals(SAMPLE_WAV), "file bytes survive the Uint8Array view");

      // No filename and no mime: octet-stream part named audio.wav.
      await transcribe({ engine: { url: origin }, model: "whisper-1", file: { buffer: SAMPLE_WAV } });
      const second = parseMultipart(requests[1].body, boundaryOf(requests[1].headers["content-type"]));
      assert.equal(second[1].filename, "audio.wav");
      assert.equal(second[1].headers["content-type"], "application/octet-stream");

      // Validation failures never reach the network.
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      for (const model of [undefined, null, "", "   "]) {
        await assert.rejects(transcribe({ engine: { url: origin }, model, file }), /transcribe: model is required/);
      }
      await assert.rejects(transcribe({ engine: { url: origin }, model: "whisper-1", file: { filename: "a.wav" } }), /file buffer is empty or missing/);
      await assert.rejects(transcribe({ engine: { url: origin }, model: "whisper-1", file: { buffer: "text" } }), /file buffer is empty or missing/);
      assert.equal(requests.length, 2, "invalid calls made no request");
    }
  );
});

test("transcribe: file mime is inferred from the filename extension when the caller omits it", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "hello" }));
    },
    async (origin, requests) => {
      const cases = [
        // [file, expected part filename, expected part content-type]
        [{ buffer: SAMPLE_WAV, filename: "Memo.WAV" }, "Memo.WAV", "audio/wav"],
        [{ buffer: SAMPLE_WAV, filename: "voice-note.mp3" }, "voice-note.mp3", "audio/mpeg"],
        [{ buffer: SAMPLE_WAV, filename: "rec.mpga" }, "rec.mpga", "audio/mpeg"],
        [{ buffer: SAMPLE_WAV, filename: "C:\\fakepath\\call.m4a" }, "call.m4a", "audio/mp4"],
        [{ buffer: SAMPLE_WAV, filename: "call.mp4" }, "call.mp4", "audio/mp4"],
        [{ buffer: SAMPLE_WAV, filename: "clip.ogg" }, "clip.ogg", "audio/ogg"],
        [{ buffer: SAMPLE_WAV, filename: "clip.oga" }, "clip.oga", "audio/ogg"],
        [{ buffer: SAMPLE_WAV, filename: "clip.opus" }, "clip.opus", "audio/ogg"],
        [{ buffer: SAMPLE_WAV, filename: "clip.webm" }, "clip.webm", "audio/webm"],
        [{ buffer: SAMPLE_WAV, filename: "clip.flac" }, "clip.flac", "audio/flac"],
        [{ buffer: SAMPLE_WAV, filename: "clip.aac" }, "clip.aac", "audio/aac"],
        [{ buffer: SAMPLE_WAV, filename: "clip.pcm" }, "clip.pcm", "audio/pcm"],
        // Blank or unusable mime values do not hide the extension.
        [{ buffer: SAMPLE_WAV, filename: "note.wav", mime: "" }, "note.wav", "audio/wav"],
        [{ buffer: SAMPLE_WAV, filename: "note.mp3", mime: "not a mime" }, "note.mp3", "audio/mpeg"],
        [{ buffer: SAMPLE_WAV, filename: "note.ogg", mime: "audio/wav\r\nX-Evil: 1" }, "note.ogg", "audio/ogg"],
        // An explicit usable mime always wins over the extension.
        [{ buffer: SAMPLE_WAV, filename: "misnamed.mp3", mime: "audio/wav" }, "misnamed.mp3", "audio/wav"],
        // Unknown, missing or dot-only extensions keep the generic octet-stream default.
        [{ buffer: SAMPLE_WAV, filename: "memo.xyz" }, "memo.xyz", "application/octet-stream"],
        [{ buffer: SAMPLE_WAV, filename: "memo." }, "memo.", "application/octet-stream"],
        [{ buffer: SAMPLE_WAV, filename: "memo" }, "memo", "application/octet-stream"],
        [{ buffer: SAMPLE_WAV, filename: ".mp3" }, ".mp3", "application/octet-stream"],
        // Dots in directory names are never read as an extension.
        [{ buffer: SAMPLE_WAV, filename: "recordings.v2/note" }, "note", "application/octet-stream"],
      ];
      for (let i = 0; i < cases.length; i++) {
        const [file, filename, type] = cases[i];
        const out = await transcribe({ engine: { url: origin }, model: "whisper-1", file });
        assert.deepEqual(out, { text: "hello", model: "whisper-1" });
        const parts = parseMultipart(requests[i].body, boundaryOf(requests[i].headers["content-type"]));
        assert.equal(parts.length, 2, "only model + file for case " + i);
        assert.equal(parts[1].filename, filename, "filename for case " + i);
        assert.equal(parts[1].headers["content-type"], type, "part mime for case " + i);
        assert.ok(parts[1].content.equals(SAMPLE_WAV), "bytes untouched for case " + i);
      }
      assert.equal(requests.length, cases.length);
    }
  );
});

test("speak: missing request fields are rejected before any request", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(SAMPLE_WAV);
    },
    async (origin, requests) => {
      for (const model of [undefined, null, "", "   "]) {
        await assert.rejects(speak({ engine: { url: origin }, model, text: "hi" }), /speak: model is required/);
      }
      for (const text of [undefined, null, "", "   ", 42, { a: 1 }]) {
        await assert.rejects(speak({ engine: { url: origin }, model: "tts-1", text }), /speak: text is required/);
      }
      assert.equal(requests.length, 0, "invalid calls made no request");
    }
  );
});

test("listModels: unexpected JSON shapes and unusable entries fall back or are skipped", async () => {
  let reply = null;
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply));
    },
    async (origin) => {
      const engine = { url: origin };
      // Shapes that carry no usable list fall back to the capability default.
      for (const shape of [{}, { data: "nope" }, { data: null }, { data: {} }, { data: [] }, { models: {} }, { models: [] }, 42, "text", null, true]) {
        reply = shape;
        assert.deepEqual(await listModels(engine, "stt"), { models: [{ id: "whisper-1" }] }, "stt fallback for " + JSON.stringify(shape));
        assert.deepEqual(await listModels(engine, "tts"), { models: [{ id: "tts-1" }] }, "tts fallback for " + JSON.stringify(shape));
      }

      // Junk entries, blank ids and duplicates are dropped; a usable list is returned as-is (no filtering).
      reply = { data: [{}, null, 42, [], { id: "  " }, { id: " real-a ", name: "dup" }, "real-a", { name: "by-name" }, { model: "by-model" }, { id: 99 }] };
      assert.deepEqual(await listModels(engine, "stt"), { models: [{ id: "real-a" }, { id: "by-name" }, { id: "by-model" }] });
      assert.deepEqual(await listModels(engine, "tts"), { models: [{ id: "real-a" }, { id: "by-name" }, { id: "by-model" }] });
    }
  );
});

test("speak: tiny, RIFF-WebP and unknown-subtype bodies still resolve to an audio mime", async () => {
  let contentType = null;
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      const headers = contentType === null ? {} : { "Content-Type": contentType };
      res.writeHead(200, headers);
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };
      const cases = [
        // Too short to sniff: falls back to audio/wav.
        ["application/octet-stream", Buffer.from([0x41]), "audio/wav"],
        ["application/octet-stream", Buffer.from([0x41, 0x42]), "audio/wav"],
        ["application/octet-stream", Buffer.from([0x41, 0x42, 0x43]), "audio/wav"],
        // RIFF container that is WebP (an image), not WAVE: not sniffed as audio -> default.
        ["application/octet-stream", Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBP"), Buffer.from("VP8 ")]), "audio/wav"],
        // Unknown audio/* subtype with unrecognisable bytes -> default audio/wav, never echoed raw.
        ["audio/x-made-up; charset=binary", Buffer.from([0x01, 0x02, 0x03, 0x04]), "audio/wav"],
      ];
      for (const [type, bytes, expected] of cases) {
        contentType = type;
        body = bytes;
        const out = await speak({ engine, model: "tts-1", text: "hi" });
        assert.equal(out.mime, expected, "mime for " + type + " / " + bytes.length + " bytes");
        assert.ok(out.audio.equals(bytes));
      }
    }
  );
});

test("speak: text error bodies with a missing, generic or unknown Content-Type are rejected instead of saved as audio/wav", async () => {
  let contentType = null;
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      const headers = contentType === null ? {} : { "Content-Type": contentType };
      res.writeHead(200, headers);
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };
      const jsonError = JSON.stringify({ error: { message: "model kokoro is not loaded" } });
      const html = "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>";
      const cases = [
        // No content type at all: JSON and HTML error pages must not become audio/wav.
        [null, jsonError, "text", /model kokoro is not loaded/],
        [null, html, "text", /502 Bad Gateway/],
        [null, "upstream proxy failed\n", "text", /upstream proxy failed/],
        // Generic binary type with a text body.
        ["application/octet-stream", jsonError, "application/octet-stream", /model kokoro is not loaded/],
        ["binary/octet-stream", html, "binary/octet-stream", /502 Bad Gateway/],
        // Unknown audio subtype with a text body.
        ["audio/x-made-up", jsonError, "audio/x-made-up", /model kokoro is not loaded/],
        // Padding before the error page does not hide it, and the preview stays bounded.
        [null, "   \n\t" + "z".repeat(5000), "text", null],
      ];
      for (const [type, text, label, previewPattern] of cases) {
        contentType = type;
        body = Buffer.from(text, "utf8");
        await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, new RegExp("replied with " + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " instead of audio"));
          const preview = err.message.split("instead of audio: ")[1] || "";
          assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview present, got " + preview.length);
          if (previewPattern) assert.match(preview, previewPattern);
          assert.equal(preview.includes("z".repeat(250)), false, "long text replies are truncated");
          return true;
        });
      }

      // Binary audio with the same generic/missing types is still accepted as before.
      contentType = null;
      body = SAMPLE_WAV;
      assert.equal((await speak({ engine, model: "tts-1", text: "hi" })).mime, "audio/wav");
      contentType = "application/octet-stream";
      body = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00]);
      assert.equal((await speak({ engine, model: "tts-1", text: "hi" })).mime, "audio/mpeg");
      contentType = "application/octet-stream";
      body = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
      assert.equal((await speak({ engine, model: "tts-1", text: "hi" })).mime, "audio/wav");
    }
  );
});

test("speak: a JSON or HTML error page sent as 200 with a declared audio type is rejected, not saved as audio", async () => {
  let contentType = "audio/wav";
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": contentType });
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };
      const jsonError = JSON.stringify({ error: { message: "upstream model crashed" } });
      const html = "<html><body>502 Bad Gateway</body></html>";
      const cases = [
        ["audio/wav", jsonError, /upstream model crashed/],
        ["audio/x-wav; charset=binary", html, /502 Bad Gateway/],
        ["audio/mpeg", "upstream proxy failed\n", /upstream proxy failed/],
        ["audio/ogg", "Service Unavailable", /Service Unavailable/],
        ["audio/flac", "   \n" + "q".repeat(4000), null],
      ];
      for (const [type, text, previewPattern] of cases) {
        contentType = type;
        body = Buffer.from(text, "utf8");
        await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /replied with audio\/[a-z0-9+-]+ instead of audio/);
          const preview = err.message.split("instead of audio: ")[1] || "";
          assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview present");
          if (previewPattern) assert.match(preview, previewPattern);
          return true;
        });
      }

      // A declared type that matches what the bytes sniff as is trusted even when the first
      // bytes read as text ("ID3" is printable); an error page starting with "ID3" but no valid
      // ID3v2 header is rejected above as text.
      const ID3_TAGGED = Buffer.concat([Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from([0xff, 0xfb, 0x90, 0x64])]);
      contentType = "audio/x-mpeg";
      body = ID3_TAGGED;
      const tagged = await speak({ engine, model: "tts-1", text: "hi" });
      assert.equal(tagged.mime, "audio/mpeg");
      assert.deepEqual(tagged.audio, ID3_TAGGED);

      // Raw PCM may legitimately be all-printable bytes and is never treated as a text error.
      contentType = "audio/pcm";
      body = Buffer.from("abcdefgh", "latin1");
      const pcm = await speak({ engine, model: "tts-1", text: "hi" });
      assert.equal(pcm.mime, "audio/pcm");
      assert.equal(pcm.audio.toString("latin1"), "abcdefgh");

      // Binary containers keep being accepted under their declared type.
      contentType = "audio/wav";
      body = SAMPLE_WAV;
      assert.equal((await speak({ engine, model: "tts-1", text: "hi" })).mime, "audio/wav");
      contentType = "audio/aac";
      body = SAMPLE_WAV;
      assert.equal((await speak({ engine, model: "tts-1", text: "hi" })).mime, "audio/aac");
    }
  );
});

test("speak: tiny printable error bodies under a declared audio type are rejected with a preview, not saved as audio", async () => {
  let contentType = "audio/wav";
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": contentType });
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };
      // Shorter than the 4-byte generic sniff floor: "{}", "[]", a lone token or a blank line are
      // still valid JSON / plain-text error replies, never audio, when the server claims a
      // container audio type for them.
      const cases = [
        ["audio/wav", "{}"],
        ["audio/wav", "[]"],
        ["audio/wav", "x"],
        ["audio/x-wav; charset=binary", "{}\n"],
        ["audio/mpeg", "no\n"],
        ["audio/ogg", "no"],
        ["audio/aac", "{}"],
      ];
      for (const [type, text] of cases) {
        contentType = type;
        body = Buffer.from(text, "utf8");
        await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /replied with audio\/[a-z0-9+-]+ instead of audio: /, "reject with preview for " + JSON.stringify(text));
          const preview = err.message.split("instead of audio: ")[1] || "";
          assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview present");
          return true;
        });
      }

      // Real short non-printable audio and raw PCM are untouched: sniffed headers or declared
      // PCM bytes still pass through.
      contentType = "audio/mpeg";
      body = Buffer.from([0xff, 0xfb, 0x90]);
      const frame = await speak({ engine, model: "tts-1", text: "hi" });
      assert.equal(frame.mime, "audio/mpeg");
      assert.ok(frame.audio.equals(body));

      contentType = "audio/pcm";
      body = Buffer.from("{}", "latin1");
      const pcm = await speak({ engine, model: "tts-1", text: "hi" });
      assert.equal(pcm.mime, "audio/pcm");
      assert.equal(pcm.audio.toString("latin1"), "{}");

      // Generic/missing types keep the previous fallback for one-to-three byte bodies.
      contentType = "application/octet-stream";
      body = Buffer.from([0x41]);
      const generic = await speak({ engine, model: "tts-1", text: "hi" });
      assert.equal(generic.mime, "audio/wav");
      assert.ok(generic.audio.equals(body));
    }
  );
});

test("speak: non-Latin UTF-8 error text under a missing, generic or declared audio type is rejected, not saved as audio", async () => {
  let contentType = null;
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      const headers = contentType === null ? {} : { "Content-Type": contentType };
      res.writeHead(200, headers);
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };
      const zhJson = JSON.stringify({ error: "模型未加载，请稍后重试" });
      const jaHtml = "<html><body>音声エンジンが応答しません</body></html>";
      const cases = [
        // No content type: UTF-8 JSON / HTML error pages in other scripts are still text.
        [null, zhJson, /模型未加载/],
        [null, jaHtml, /音声エンジン/],
        ["application/octet-stream", "خطأ في الخادم", /خطأ في الخادم/],
        // Declared container audio type with a non-Latin text body: not audio.
        ["audio/wav", zhJson, /模型未加载/],
        ["audio/mpeg", "音声エラー\n", /音声エラー/],
        // Older audio labels with a non-Latin error page.
        ["audio/ogg", "錯誤：無法連線", /錯誤：無法連線/],
      ];
      for (const [type, text, previewPattern] of cases) {
        contentType = type;
        body = Buffer.from(text, "utf8");
        await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
          assert.ok(err instanceof Error);
          assert.match(
            err.message,
            /replied with (?:text|application\/octet-stream|binary\/octet-stream|audio\/[a-z0-9+-]+) instead of audio: /,
            JSON.stringify(text)
          );
          const preview = err.message.split("instead of audio: ")[1] || "";
          assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview present");
          assert.match(preview, previewPattern);
          return true;
        });
      }

      // A long text page whose 512-byte inspection window ends in the middle of a multi-byte
      // character is still recognised as text, and the preview stays bounded.
      contentType = null;
      body = Buffer.from("错".repeat(400), "utf8");
      assert.ok(body.length > 512 && body[511] >= 0x80, "window cuts through a UTF-8 sequence");
      await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
        assert.match(err.message, /replied with text instead of audio: 错错错/);
        const preview = err.message.split("instead of audio: ")[1] || "";
        assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview for a long UTF-8 page");
        return true;
      });

      // A long multi-byte page whose 2048-byte preview window cuts through a character keeps a
      // readable preview instead of falling back to Latin-1 mojibake for the whole page.
      contentType = null;
      body = Buffer.from("错".repeat(800), "utf8");
      assert.ok(body.length > 2048 && body[2047] >= 0x80, "preview window cuts through a UTF-8 sequence");
      await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
        assert.match(err.message, /replied with text instead of audio: 错错错/);
        const preview = err.message.split("instead of audio: ")[1] || "";
        assert.ok(preview.startsWith("错".repeat(20)), "preview stays readable UTF-8, got " + JSON.stringify(preview.slice(0, 20)));
        assert.equal(preview.includes("\u00e9"), false, "no Latin-1 mojibake in the preview");
        assert.ok(preview.length <= 200, "preview stays bounded");
        return true;
      });

      // Bytes that are not valid UTF-8 remain binary audio under a generic type.
      contentType = "application/octet-stream";
      body = Buffer.from([0xc3, 0x28, 0xff, 0xfe, 0x00, 0x41, 0x42, 0x43]);
      const binary = await speak({ engine, model: "tts-1", text: "hi" });
      assert.equal(binary.mime, "audio/wav");
      assert.ok(binary.audio.equals(body));

      // A real WAV under its declared type is untouched.
      contentType = "audio/wav";
      body = SAMPLE_WAV;
      assert.equal((await speak({ engine, model: "tts-1", text: "hi" })).mime, "audio/wav");
    }
  );
});

test("transcribe/speak/listModels clamp very large timeouts to a safe maximum instead of failing as unreachable", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "listed-a" }] }));
      } else if (req.url === "/v1/audio/speech") {
        res.writeHead(200, { "Content-Type": "audio/wav" });
        res.end(SAMPLE_WAV);
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "clamped ok" }));
      }
    },
    async (origin, requests) => {
      // AbortSignal.timeout rejects delays above 2^32-1 ms (http.js would report that as
      // "Could not reach ...") and turns 2^31..2^32-1 ms into a 1 ms timer, so huge values are
      // clamped to the largest delay that still works as intended (2^31-1 ms) instead of
      // failing as unreachable or timing out immediately.
      const engine = { url: origin, config: {} };
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      for (const huge of [2147483647, 2147483648, 4294967296, 1e15, 1e300, "9007199254740991"]) {
        assert.deepEqual(
          await transcribe({ engine, model: "whisper-1", file, timeoutMs: huge }),
          { text: "clamped ok", model: "whisper-1" },
          "transcribe " + huge
        );
        const spoken = await speak({ engine, model: "tts-1", text: "hi", timeoutMs: huge });
        assert.equal(spoken.mime, "audio/wav", "speak " + huge);
        assert.equal(spoken.audio.equals(SAMPLE_WAV), true, "speak audio " + huge);
        assert.deepEqual(await listModels(engine, "stt", { timeoutMs: huge }), { models: [{ id: "listed-a" }] }, "listModels " + huge);
      }
      // The same guard applies when the huge value comes from engine.config.timeoutMs.
      for (const huge of [1e15, 4294967296, "9007199254740991"]) {
        const configured = { url: origin, config: { timeoutMs: huge } };
        assert.equal((await transcribe({ engine: configured, model: "whisper-1", file })).text, "clamped ok", "transcribe config " + huge);
        assert.equal((await speak({ engine: configured, model: "tts-1", text: "hi" })).mime, "audio/wav", "speak config " + huge);
        assert.deepEqual(await listModels(configured, "tts"), { models: [{ id: "listed-a" }] }, "listModels config " + huge);
      }
      // Non-finite numbers are still treated as unset and fall through to the adapter default,
      // never as a 1 ms timer.
      for (const junk of [Infinity, -Infinity, NaN]) {
        assert.equal((await transcribe({ engine, model: "whisper-1", file, timeoutMs: junk })).text, "clamped ok");
        assert.equal((await speak({ engine, model: "tts-1", text: "hi", timeoutMs: junk })).mime, "audio/wav");
        assert.deepEqual(await listModels(engine, "stt", { timeoutMs: junk }), { models: [{ id: "listed-a" }] });
      }
      assert.equal(requests.length, 36);
      assert.equal(MAX_TIMEOUT_MS, 2147483647);
    }
  );
});

test("buildMultipart: plain Uint8Array buffers and offset views are sent byte for byte", () => {
  // A view that starts part-way into a larger backing buffer: only the view's bytes may be sent.
  const backing = new Uint8Array(64);
  for (let i = 0; i < backing.length; i++) backing[i] = (i * 7 + 3) & 0xff;
  backing.set([0x0d, 0x0a, 0x2d, 0x2d, 0x0a, 0x0d], 12); // CRLF--CRLF inside the bytes
  const view = backing.subarray(9, 41);
  assert.equal(Buffer.isBuffer(view), false, "plain Uint8Array, not a Buffer");
  const built = buildMultipart(
    { model: "whisper-1" },
    { fieldName: "file", buffer: view, filename: "raw.bin", mime: "application/octet-stream" }
  );
  const boundary = boundaryOf(built.contentType);
  const parts = parseMultipart(built.body, boundary);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].name, "model");
  assert.equal(parts[0].text, "whisper-1");
  assert.equal(parts[1].name, "file");
  assert.equal(parts[1].filename, "raw.bin");
  assert.equal(parts[1].headers["content-type"], "application/octet-stream");
  assert.equal(parts[1].content.length, 32);
  assert.ok(parts[1].content.equals(Buffer.from(view)), "view bytes arrive unchanged");
  assert.ok(!parts[1].content.equals(Buffer.from(backing)), "bytes outside the view are not sent");
  assert.equal(built.body.toString("latin1").endsWith("--" + boundary + "--\r\n"), true, "closing boundary intact");

  // A plain Uint8Array view over a Node Buffer's pooled memory behaves the same.
  const pool = Buffer.from("xxxxPAYLOAD-yyyy");
  const pooled = new Uint8Array(pool.buffer, pool.byteOffset + 4, 8);
  assert.equal(Buffer.isBuffer(pooled), false);
  const second = buildMultipart(null, { buffer: pooled, mime: "audio/mpeg" });
  const secondParts = parseMultipart(second.body, boundaryOf(second.contentType));
  assert.equal(secondParts.length, 1);
  assert.equal(secondParts[0].content.toString("utf8"), "PAYLOAD-");
  assert.equal(secondParts[0].name, "file");
  assert.equal(secondParts[0].filename, "audio.mp3");
  assert.equal(secondParts[0].headers["content-type"], "audio/mpeg");
});

test("URL validation: URLs that fail to parse (bad port, broken host) reject as 'not a valid address'", async () => {
  const file = { buffer: SAMPLE_WAV, filename: "clip.wav", mime: "audio/wav" };
  const cases = [
    "http://127.0.0.1:99999",
    "http://127.0.0.1:notaport",
    "http://127.0.0.1:8880:80",
    "http://host%zz:8880/tts",
    "http://[2001:db8::1:8880",
    "http://exa%20mple.com:8880",
    "http://[::1]x:8880",
  ];
  for (const url of cases) {
    await assert.rejects(transcribe({ engine: { url }, model: "whisper-1", file }), (err) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, "The audio engine URL is not a valid address.", "transcribe " + url);
      return true;
    });
    await assert.rejects(speak({ engine: { url }, model: "tts-1", text: "hi" }), (err) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, "The audio engine URL is not a valid address.", "speak " + url);
      return true;
    });
    await assert.rejects(listModels({ url }, "tts"), (err) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, "The audio engine URL is not a valid address.", "listModels " + url);
      return true;
    });
  }
});

test("speak: tiny printable error bodies under an unrecognised audio/* type are rejected, not saved as audio", async () => {
  let contentType = null;
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": contentType });
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };
      // Unknown audio labels get the same tiny-text protection as known container types:
      // "{}", "no" and a single token are error replies, never one-to-three byte clips.
      const cases = [
        ["audio/x-made-up", "{}"],
        ["audio/x-made-up", "[]"],
        ["audio/x-made-up", "x"],
        ["audio/x-made-up; charset=binary", "no\n"],
        ["AUDIO/X-UNKNOWN", "{}\n"],
        ["audio/x-custom; codecs=opus", "no"],
      ];
      for (const [type, text] of cases) {
        contentType = type;
        body = Buffer.from(text, "utf8");
        await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /replied with audio\/x-[a-z-]+ instead of audio: /, JSON.stringify(text));
          const preview = err.message.split("instead of audio: ")[1] || "";
          assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview present");
          return true;
        });
      }

      // Short non-printable bytes under an unknown audio type are still treated as audio.
      contentType = "audio/x-made-up";
      body = Buffer.from([0x01, 0x02, 0x03]);
      const short = await speak({ engine, model: "tts-1", text: "hi" });
      assert.equal(short.mime, "audio/wav");
      assert.ok(short.audio.equals(body));

      // Generic/missing declarations keep the 4-byte sniff floor for one-to-three byte bodies.
      for (const type of [null, "application/octet-stream"]) {
        await withServer(
          (req, res) => {
            if (type === null) res.writeHead(200);
            else res.writeHead(200, { "Content-Type": type });
            res.end(Buffer.from([0x78, 0x79, 0x7a]));
          },
          async (genericOrigin) => {
            const out = await speak({ engine: { url: genericOrigin }, model: "tts-1", text: "hi" });
            assert.equal(out.mime, "audio/wav", "short body for " + type);
            assert.equal(out.audio.toString("latin1"), "xyz");
          }
        );
      }
    }
  );
});

test("speak: legacy-encoded (Latin-1/Windows-1252 and UTF-16) error pages are rejected, not saved as audio", async () => {
  let contentType = null;
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      const headers = contentType === null ? {} : { "Content-Type": contentType };
      res.writeHead(200, headers);
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };
      // ISO-8859-1 / Windows-1252 HTML error page: not valid UTF-8, but clearly text.
      const latin1 = Buffer.from("<!DOCTYPE html><html><body>Erreur : flux audio invalide \x97 r\xe9essayez plus tard.</body></html>", "latin1");
      // Windows-1252 smart quotes / euro sign inside a plain-text error.
      const cp1252 = Buffer.from("upstream error \x93mod\xe8le non charg\xe9\x94 \x80", "latin1");
      // UTF-16 error pages with a byte-order mark.
      const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<html><body>Erreur 502 : moteur indisponible</body></html>", "utf16le")]);
      const utf16be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("<html><body>502 Bad Gateway</body></html>", "utf16le").swap16()]);
      const cases = [
        // Missing, generic and unknown-audio types: text must not become audio/wav.
        [null, latin1, /text instead of audio/, /Erreur : flux audio invalide/],
        ["application/octet-stream", cp1252, /application\/octet-stream instead of audio/, /upstream error/],
        ["audio/x-made-up", latin1, /audio\/x-made-up instead of audio/, /flux audio invalide/],
        // Declared container audio types: still not audio.
        ["audio/wav", latin1, /audio\/wav instead of audio/, /r\xe9essayez plus tard/],
        ["audio/mpeg", cp1252, /audio\/mpeg instead of audio/, /mod\xe8le non charg\xe9/],
        ["audio/wav", utf16le, /audio\/wav instead of audio/, /Erreur 502 : moteur indisponible/],
        ["audio/wav", utf16be, /audio\/wav instead of audio/, /502 Bad Gateway/],
        // UTF-16BE has no MPEG sync pattern, so a generic type reaches the text check too.
        ["application/octet-stream", utf16be, /application\/octet-stream instead of audio/, /502 Bad Gateway/],
      ];
      for (const [type, bytes, labelPattern, previewPattern] of cases) {
        contentType = type;
        body = bytes;
        await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, labelPattern, "label for " + type);
          const preview = err.message.split("instead of audio: ")[1] || "";
          assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview present");
          if (previewPattern) assert.match(preview, previewPattern);
          return true;
        });
      }

      // Non-UTF-8 binary that carries no readable ASCII stays audio: short high-byte runs under a
      // declared type, undefined Windows-1252 control slots, and real containers pass through.
      const binaryCases = [
        ["audio/wav", Buffer.from([0xde, 0xad, 0xbe, 0xef]), "audio/wav"],
        ["audio/x-mpeg", Buffer.from([0xde, 0xad, 0xbe, 0xef]), "audio/mpeg"],
        ["application/octet-stream", Buffer.from([0x80, 0x81, 0x82, 0x83, 0x8d, 0x8f, 0x90, 0x9d]), "audio/wav"],
        ["audio/wav", SAMPLE_WAV, "audio/wav"],
      ];
      for (const [type, bytes, expected] of binaryCases) {
        contentType = type;
        body = bytes;
        const out = await speak({ engine, model: "tts-1", text: "hi" });
        assert.equal(out.mime, expected, "mime for " + type + " / " + bytes.toString("hex"));
        assert.ok(out.audio.equals(bytes));
      }
    }
  );
});

test("speak: UTF-16LE error pages that start with MPEG-frame-like bytes are rejected, not saved as audio", async () => {
  let contentType = null;
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      const headers = contentType === null ? {} : { "Content-Type": contentType };
      res.writeHead(200, headers);
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };
      const page = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
      // "E" (45 00), "A" (41 00), "I" (49 00) and "Q" (51 00) all pass the MPEG frame header checks,
      // so without the byte-order-mark check these pages were sniffed as audio/mpeg.
      const starts = [
        ["Error 500: upstream unavailable", /Error 500: upstream unavailable/],
        ["A502 Bad Gateway", /A502 Bad Gateway/],
        ["Internal error at the speech server", /Internal error/],
        ["Q", /Q/],
      ];
      for (const [text] of starts) {
        assert.equal(sniffPatternForTest(page(text)), true, "fixture really collides with the MPEG frame sync: " + text);
      }

      const cases = [
        ["audio/mpeg", page(starts[0][0]), /audio\/mpeg instead of audio/, starts[0][1]],
        [null, page(starts[1][0]), /text instead of audio/, starts[1][1]],
        ["application/octet-stream", page(starts[2][0]), /application\/octet-stream instead of audio/, starts[2][1]],
        ["audio/x-made-up", page(starts[3][0]), /audio\/x-made-up instead of audio/, starts[3][1]],
        ["audio/mpeg", page("E" + "x".repeat(4000)), /audio\/mpeg instead of audio/, /^Ex{20}/],
      ];
      for (const [type, bytes, labelPattern, previewPattern] of cases) {
        contentType = type;
        body = bytes;
        await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, labelPattern, "label for " + type);
          const preview = err.message.split("instead of audio: ")[1] || "";
          assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview present, got " + preview.length);
          assert.match(preview, previewPattern);
          return true;
        });
      }

      // Real MPEG audio that starts with a frame sync (no UTF-16 text behind it) is untouched.
      contentType = null;
      body = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
      const mp3 = await speak({ engine, model: "tts-1", text: "hi" });
      assert.equal(mp3.mime, "audio/mpeg");
      assert.deepEqual(mp3.audio, body);
    }
  );
});

function sniffPatternForTest(bytes) {
  // Same checks as the adapter: a non-BOM body with these bytes would sniff as audio/mpeg.
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xfe && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c;
}

test("apiBase: pasted endpoint suffixes are stripped from the path only, never from the host name", () => {
  // Host "models" without a port or path: the old whole-string strip cut it down to "http:/".
  assert.equal(apiBase({ url: "http://models" }), "http://models/v1");
  assert.equal(apiBase({ url: "http://models/" }), "http://models/v1");
  assert.equal(apiBase({ url: "http://models?copied=1#x" }), "http://models/v1");
  assert.equal(apiBase({ url: "http://models/models" }), "http://models/v1");
  assert.equal(apiBase({ url: "http://models:8880" }), "http://models:8880/v1");
  assert.equal(apiBase({ url: "http://models:8880/models" }), "http://models:8880/v1");
  assert.equal(apiBase({ url: "https://models/proxy/v1/models" }), "https://models/proxy/v1");
  // Ordinary servers and pasted endpoints keep working exactly as before.
  assert.equal(apiBase({ url: "http://127.0.0.1:8880" }), "http://127.0.0.1:8880/v1");
  assert.equal(apiBase({ url: "http://127.0.0.1:8880/v1/" }), "http://127.0.0.1:8880/v1");
  assert.equal(apiBase({ url: "http://127.0.0.1:8880/models//" }), "http://127.0.0.1:8880/v1");
  assert.equal(apiBase({ url: "http://127.0.0.1:8880/v1/audio/speech" }), "http://127.0.0.1:8880/v1");
  assert.equal(apiBase({ url: "http://127.0.0.1:8880/stt/audio/transcriptions/" }), "http://127.0.0.1:8880/stt/v1");
  assert.equal(apiBase({ url: "http://127.0.0.1:8880/models-cache" }), "http://127.0.0.1:8880/models-cache/v1");
  // An endpoint with no host still reports a missing URL, and a non-http scheme is still refused.
  assert.throws(() => apiBase({ url: "/models" }), /no URL configured/);
  assert.throws(() => apiBase({ url: "localhost:8880/models" }), /must start with http:\/\/ or https:\/\//);
});

test("speak: text starting with ID3 and malformed MPEG headers are not sniffed as MP3 audio", async () => {
  let contentType = null;
  let body = Buffer.alloc(0);
  await withServer(
    (req, res) => {
      if (contentType === null) res.writeHead(200);
      else res.writeHead(200, { "Content-Type": contentType });
      res.end(body);
    },
    async (origin) => {
      const engine = { url: origin };

      // Plain-text error pages that merely begin with the ASCII letters "ID3" are not an ID3v2
      // tag: the header needs version 2..4, flag bits and four syncsafe size bytes.
      const textPages = [
        ["audio/mpeg", "ID3 tags are missing from this reply", /audio\/mpeg instead of audio: ID3 tags are missing/],
        [null, "ID3 not found on this server", /text instead of audio: ID3 not found/],
        ["application/octet-stream", "ID3: unsupported format", /application\/octet-stream instead of audio: ID3: unsupported/],
        ["audio/x-weird", "ID3v2 header expected", /audio\/x-weird instead of audio: ID3v2 header expected/],
      ];
      for (const [type, text, pattern] of textPages) {
        contentType = type;
        body = Buffer.from(text, "utf8");
        await assert.rejects(speak({ engine, model: "tts-1", text: "hi" }), (err) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, pattern, "label for " + text);
          const preview = err.message.split("instead of audio: ")[1] || "";
          assert.ok(preview.length > 0 && preview.length <= 200, "bounded preview present");
          return true;
        });
      }

      // Binary bodies whose first bytes look like a frame sync but carry a forbidden bitrate
      // index (1111) or the reserved sample-rate index (11) are not MPEG audio.
      const badFrames = [
        Buffer.from([0xff, 0xfb, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00]), // bitrate index 1111
        Buffer.from([0xff, 0xfb, 0x0c, 0x00, 0x00, 0x00, 0x00, 0x00]), // sample-rate index 11
        Buffer.from([0xff, 0xf3, 0xfc, 0x00, 0x00, 0x00, 0x00, 0x00]), // both forbidden
        Buffer.from([0xff, 0xfb, 0x90]), // shorter than a frame header
      ];
      for (const type of [null, "application/octet-stream", "audio/x-weird"]) {
        for (const bytes of badFrames) {
          contentType = type;
          body = bytes;
          const out = await speak({ engine, model: "tts-1", text: "hi" });
          assert.equal(out.mime, "audio/wav", `content-type ${JSON.stringify(type)} with ${bytes.toString("hex")}`);
          assert.deepEqual(out.audio, bytes, "bytes are passed through untouched");
        }
      }

      // Valid ID3v2 headers and MPEG frame headers are still recognised, with or without a header.
      const validId3 = Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"), Buffer.from([0x00, 0x11, 0x22])]);
      const validFrame = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);
      for (const [type, bytes, expected] of [
        [null, validId3, "audio/mpeg"],
        ["application/octet-stream", validId3, "audio/mpeg"],
        [null, validFrame, "audio/mpeg"],
        ["audio/x-weird", validFrame, "audio/mpeg"],
      ]) {
        contentType = type;
        body = bytes;
        const out = await speak({ engine, model: "tts-1", text: "hi" });
        assert.equal(out.mime, expected);
        assert.deepEqual(out.audio, bytes);
      }
    }
  );
});

test("error previews never cut an astral character in half (no lone surrogates)", async () => {
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const emoji = "\u{1F600}"; // 2 UTF-16 code units
  let mode = "speak";
  await withServer(
    (req, res) => {
      if (mode === "speak") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        // An emoji straddles the 120-unit preview cut.
        res.end("a".repeat(119) + emoji.repeat(3));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        // An emoji straddles the 199-unit reason cut.
        res.end(JSON.stringify({ error: "\u8bed".repeat(198) + emoji.repeat(3) }));
      }
    },
    async (origin) => {
      await assert.rejects(speak({ engine: { url: origin }, model: "tts-1", text: "hi" }), (err) => {
        const preview = err.message.split("instead of audio: ")[1] || "";
        assert.equal(preview, "a".repeat(119) + "\u2026", "dangling half is dropped, ellipsis kept");
        assert.equal(LONE.test(preview), false);
        assert.ok(preview.length <= 120);
        return true;
      });

      mode = "transcribe";
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      await assert.rejects(transcribe({ engine: { url: origin }, model: "whisper-1", file }), (err) => {
        const reason = err.message.replace(/^transcribe: the engine reported an error: /, "");
        assert.equal(reason, "\u8bed".repeat(198) + "\u2026", "astral character is omitted whole");
        assert.equal(LONE.test(reason), false);
        assert.ok(reason.length <= 200);
        return true;
      });
    }
  );

  // Non-astral text at the boundary is untouched (ellipsis only), and an exact-fit reason keeps no ellipsis.
  await withServer(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "e".repeat(199) }));
    },
    async (origin) => {
      const file = { buffer: SAMPLE_WAV, filename: "a.wav", mime: "audio/wav" };
      await assert.rejects(
        transcribe({ engine: { url: origin }, model: "whisper-1", file }),
        (err) => err.message.endsWith("error: " + "e".repeat(199)) && !err.message.endsWith("\u2026")
      );
    }
  );
});

test("buildMultipart: overlong client filenames are capped without losing the extension or splitting a surrogate pair", () => {
  const bytes = Buffer.from("RIFFdata");
  const filenameOf = (fields, file) => {
    const mp = buildMultipart(fields, file);
    const parts = parseMultipart(mp.body, boundaryOf(mp.contentType));
    const part = parts.find((p) => p.name === "file");
    assert.ok(part, "file part present");
    assert.deepEqual(part.content, bytes, "file bytes are untouched");
    return part.filename;
  };

  // 5000-character name with a common audio extension: stem is cut, .mp3 stays.
  const long = "a".repeat(5000) + ".mp3";
  const capped = filenameOf({ model: "whisper-1" }, { buffer: bytes, filename: long, mime: "audio/mpeg" });
  assert.equal(capped.length, 180);
  assert.equal(capped, "a".repeat(176) + ".mp3");

  // No extension: plain cap at 180.
  assert.equal(
    filenameOf({}, { buffer: bytes, filename: "b".repeat(4000), mime: "audio/wav" }),
    "b".repeat(180)
  );

  // Exactly at the cap: untouched, including the extension.
  const exact = "c".repeat(176) + ".wav";
  assert.equal(filenameOf({}, { buffer: bytes, filename: exact, mime: "audio/wav" }), exact);

  // A dot suffix longer than any real extension counts as part of the stem.
  const longTail = "d".repeat(10) + "." + "e".repeat(300);
  assert.equal(filenameOf({}, { buffer: bytes, filename: longTail, mime: "audio/wav" }), longTail.slice(0, 180));

  // An emoji straddling the 176-unit cut is dropped whole instead of leaving half a character.
  const emojiName = "f".repeat(175) + "\u{1F600}".repeat(10) + ".wav";
  const emojiOut = filenameOf({}, { buffer: bytes, filename: emojiName, mime: "audio/wav" });
  assert.equal(emojiOut, "f".repeat(175) + ".wav");
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/.test(emojiOut), false);

  // Trailing dots/spaces left by the cut are trimmed off the stem.
  const dotted = "g".repeat(190) + "  ..." + ".ogg";
  const dottedOut = filenameOf({}, { buffer: bytes, filename: dotted, mime: "audio/ogg" });
  assert.equal(dottedOut, "g".repeat(176) + ".ogg");

  // Client paths are still reduced to the leaf name before the cap; transcribe() reuses this builder.
  const mp = buildMultipart({ model: "whisper-1" }, { buffer: bytes, filename: "C:\\fakepath\\" + "z".repeat(600) + ".webm", mime: "audio/webm" });
  const part = parseMultipart(mp.body, boundaryOf(mp.contentType)).find((p) => p.name === "file");
  assert.equal(part.filename.length, 180);
  assert.ok(part.filename.endsWith(".webm"));
  assert.ok(part.filename.startsWith("z"));
});
