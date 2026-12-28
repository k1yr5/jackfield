"use strict";

// Tests for src/artifacts.js: artifact + upload file storage (docs/SPEC.md §5, §8).
// Uses a temp data dir and an in-memory store that mirrors the store.js artifacts contract.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const {
  createArtifacts,
  createArtifactStore,
  ARTIFACTS_DIRNAME,
  ARTIFACT_ID_RE,
  MAX_UPLOAD_MB,
  MAX_UPLOAD_BYTES,
  MAX_ARTIFACT_MB,
  MAX_ARTIFACT_BYTES,
  MIME_EXT,
  IMAGE_UPLOAD_MIMES,
  normalizeMime,
  extForMime,
  kindForMime,
  isArtifactId,
  isAllowedUploadMime,
  sanitizeName,
  validateUpload,
  sha256Hex,
  contentDisposition,
} = require("../src/artifacts.js");

// The real SQLite store (src/store.js) is the integration target; tolerate it being absent.
let createStore = null;
try {
  ({ createStore } = require("../src/store.js"));
} catch {
  createStore = null;
}

// ---------------------------------------------------------------------------
// helpers

function createFakeStore() {
  const rows = new Map();
  const calls = { add: [], get: [], del: [], byRun: [] };
  let tick = 0;
  return {
    rows,
    calls,
    addArtifact(input) {
      calls.add.push(Object.assign({}, input));
      const id = input.id || "art_" + crypto.randomBytes(5).toString("hex");
      if (rows.has(id)) throw new Error("duplicate artifact id: " + id);
      const row = {
        id,
        runId: input.runId === undefined ? null : input.runId,
        stepId: input.stepId === undefined ? null : input.stepId,
        kind: input.kind,
        mime: input.mime,
        name: input.name,
        path: input.path,
        bytes: input.bytes,
        sha256: input.sha256,
        width: input.width === undefined ? null : input.width,
        height: input.height === undefined ? null : input.height,
        durationSec: input.durationSec === undefined ? null : input.durationSec,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString(),
      };
      rows.set(id, row);
      return Object.assign({}, row);
    },
    getArtifact(id) {
      calls.get.push(id);
      const row = rows.get(id);
      return row ? Object.assign({}, row) : null;
    },
    listArtifactsByRun(runId) {
      calls.byRun.push(runId);
      return [...rows.values()].filter((r) => r.runId === runId).map((r) => Object.assign({}, r));
    },
    deleteArtifact(id) {
      calls.del.push(id);
      return rows.delete(id);
    },
  };
}

function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-artifacts-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = createFakeStore();
  const artifacts = createArtifacts({ dataDir, store });
  return { dataDir, store, artifacts, dir: path.join(dataDir, ARTIFACTS_DIRNAME) };
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function listFiles(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

const BAD_IDS = [
  "../../etc/passwd",
  "..\\..\\etc\\passwd",
  "/etc/passwd",
  "art_",
  "art_abc",
  "art_abc12", // 5 chars after prefix: too short
  "ART_abc123",
  "art_ABC123",
  "art_abc-123",
  "art_abc123/../../x",
  "art_abc123\\..\\x",
  "art_abc123\n",
  "art_abc123 ",
  " art_abc123",
  "art_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", // 33 chars: too long
  "art_abc123.png",
  "abc123",
  "",
  null,
  undefined,
  123,
  {},
  ["art_abc123"],
];

// ---------------------------------------------------------------------------
// mime -> extension

describe("extForMime", () => {
  test("maps the supported artifact mimes", () => {
    const cases = [
      ["image/png", "png"],
      ["image/jpeg", "jpg"],
      ["image/webp", "webp"],
      ["image/svg+xml", "svg"],
      ["image/gif", "gif"],
      ["audio/wav", "wav"],
      ["audio/x-wav", "wav"],
      ["audio/mpeg", "mp3"],
      ["audio/ogg", "ogg"],
      ["audio/webm", "webm"],
      ["audio/flac", "flac"],
      ["audio/x-flac", "flac"],
    ];
    for (const [mime, ext] of cases) assert.equal(extForMime(mime), ext, mime);
  });

  test("unknown or missing mimes fall back to bin", () => {
    for (const mime of [
      "application/octet-stream",
      "text/plain",
      "application/pdf",
      "video/mp4",
      "audio/x-made-up",
      "",
      null,
      undefined,
      42,
    ]) {
      assert.equal(extForMime(mime), "bin", String(mime));
    }
  });

  test("ignores case and mime parameters", () => {
    assert.equal(extForMime("IMAGE/PNG; charset=binary"), "png");
    assert.equal(extForMime("Audio/MPEG; bitrate=128"), "mp3");
    assert.equal(extForMime(" image/svg+xml ; charset=utf-8 "), "svg");
    assert.equal(normalizeMime("Audio/WAV; codecs=1"), "audio/wav");
    assert.equal(normalizeMime(undefined), "");
  });

  test("MIME_EXT table and exported table agree", () => {
    assert.equal(MIME_EXT["image/png"], "png");
    assert.equal(MIME_EXT["audio/mpeg"], "mp3");
    assert.equal(MIME_EXT["image/svg+xml"], "svg");
    assert.equal(Object.isFrozen(MIME_EXT), true);
  });

  test("kindForMime derives audio/image/artifact", () => {
    assert.equal(kindForMime("image/png"), "image");
    assert.equal(kindForMime("image/svg+xml"), "image");
    assert.equal(kindForMime("audio/wav"), "audio");
    assert.equal(kindForMime("application/pdf"), "artifact");
  });
});

// ---------------------------------------------------------------------------
// sanitizeName

describe("sanitizeName", () => {
  test("strips directories and traversal segments", () => {
    assert.equal(sanitizeName("../../etc/passwd"), "passwd");
    assert.equal(sanitizeName("C:\\Users\\k\\Pictures\\photo.png"), "photo.png");
    assert.equal(sanitizeName("/var/tmp/"), "tmp");
    assert.equal(sanitizeName("a/b/../c.wav"), "c.wav");
    assert.equal(sanitizeName("..\\..\\evil.svg"), "evil.svg");
    assert.equal(sanitizeName("folder/sub/report final.pdf"), "report final.pdf");
  });

  test("strips control and format characters", () => {
    assert.equal(sanitizeName("bad\u0000name\u001f\u007f.png"), "badname.png");
    assert.equal(sanitizeName("line\nbreak\r\t.wav"), "linebreak.wav");
    assert.equal(sanitizeName("zero\u200bwidth\u202ename.png"), "zerowidthname.png");
  });

  test("removes traversal dots and unsafe punctuation", () => {
    assert.equal(sanitizeName("..hidden..png"), "hidden.png");
    assert.equal(sanitizeName("a....b.txt"), "a.b.txt");
    assert.equal(sanitizeName('we<ir>d:"|?*;`.png'), "weird.png");
    for (const raw of ["..", ".", "...", "....", "", "   ", null, undefined, "/", "\\", "a/..", "a/."]) {
      const out = sanitizeName(raw);
      assert.equal(out, "file", JSON.stringify(raw));
    }
  });

  test("keeps unicode letters and normalizes to NFC", () => {
    assert.equal(sanitizeName("café_日本語_привет_مرحبا.png"), "café_日本語_привет_مرحبا.png");
    assert.equal(sanitizeName("résumé final (2).wav"), "résumé final (2).wav");
    assert.equal(sanitizeName("e\u0301cole.txt"), "\u00e9cole.txt");
    assert.equal(sanitizeName("音频 文件.flac"), "音频 文件.flac");
  });

  test("replaces unpaired surrogates so names are always well-formed", () => {
    assert.equal(sanitizeName("memo\ud800.png"), "memo\ufffd.png");
    assert.equal(sanitizeName("\udc00\ud800"), "\ufffd\ufffd");
    assert.equal(sanitizeName("ok\u{1F600}.png").isWellFormed(), true);

    for (const raw of ["a\ud800b.wav", "\udfff", "x\ud83d.png", "\ud83d\ude00\ud800.wav", "/dir/\ud800.svg"]) {
      const out = sanitizeName(raw);
      assert.equal(out.isWellFormed(), true, JSON.stringify(raw));
      assert.equal(JSON.parse(JSON.stringify(out)), out);
      assert.ok(Array.from(out).length <= 80);
      assert.doesNotThrow(() => encodeURIComponent(out));
    }
  });

  test("collapses whitespace and tidies dots around the extension", () => {
    assert.equal(sanitizeName("  spaced   out  .png"), "spaced out.png");
    assert.equal(sanitizeName("file .png"), "file.png");
    assert.equal(sanitizeName(".hidden.png."), "hidden.png");
  });

  test("avoids reserved Windows device names", () => {
    assert.equal(sanitizeName("CON.txt"), "_CON.txt");
    assert.equal(sanitizeName("nul"), "_nul");
    assert.equal(sanitizeName("lpt1.wav"), "_lpt1.wav");
    assert.equal(sanitizeName("console.txt"), "console.txt");
  });

  test("reserved device names cannot hide behind a space and multiple dots", () => {
    // Windows drops trailing spaces/dots of a name component, so "con .tar.gz" is device CON
    // with extensions, exactly like "con.tar.gz" or "con .txt".
    assert.equal(sanitizeName("con .tar.gz"), "_con .tar.gz");
    assert.equal(sanitizeName("NUL .a.b"), "_NUL .a.b");
    assert.equal(sanitizeName("com1 ...x.y.zip"), "_com1 .x.y.zip");
    assert.equal(sanitizeName("lpt9 . .wav"), "_lpt9.wav");
    assert.equal(sanitizeName("dir/prn .a.b"), "_prn .a.b");
    // Non-reserved words that merely start with one are untouched.
    assert.equal(sanitizeName("console .a.b"), "console .a.b");
    assert.equal(sanitizeName("com10 .a.b"), "com10 .a.b");
    assert.equal(sanitizeName("auxiliary .notes.md"), "auxiliary .notes.md");
  });

  test("limits names to 80 characters and keeps the extension", () => {
    const long = sanitizeName("a".repeat(200) + ".png");
    assert.equal(long.length, 80);
    assert.ok(long.endsWith(".png"));
    assert.equal(long, "a".repeat(76) + ".png");

    const longUnicode = sanitizeName("日".repeat(120) + ".wav");
    assert.equal(Array.from(longUnicode).length, 80);
    assert.ok(longUnicode.endsWith(".wav"));

    // Astral characters are never split in half.
    const emoji = sanitizeName("\u{1F600}".repeat(100) + ".png");
    assert.ok(Array.from(emoji).length <= 80);
    assert.equal(emoji.isWellFormed(), true);
    assert.ok(emoji.endsWith(".png"));

    // A long "extension" is not treated as an extension and is simply truncated.
    const weird = sanitizeName("x." + "y".repeat(100));
    assert.ok(Array.from(weird).length <= 80);

    // Longer real extensions still fit: 75 + ".jpeg" = 80, 75 + ".webp" = 80.
    assert.equal(sanitizeName("b".repeat(80) + ".jpeg"), "b".repeat(75) + ".jpeg");
    assert.equal(sanitizeName("c".repeat(75) + ".webp"), "c".repeat(75) + ".webp");
    assert.equal(sanitizeName("d".repeat(76) + ".webp"), "d".repeat(75) + ".webp");
  });

  test("output never carries separators or double dots", () => {
    const samples = [
      "../../etc/passwd",
      "a\\b/c\\\\d.png",
      "....//....//x.svg",
      "café/../.ssh/id_rsa",
      "report\u0000/../../final.pdf",
    ];
    for (const raw of samples) {
      const out = sanitizeName(raw);
      assert.ok(out.length > 0, raw);
      assert.ok(!out.includes("/"), raw + " -> " + out);
      assert.ok(!out.includes("\\"), raw + " -> " + out);
      assert.ok(!out.includes(".."), raw + " -> " + out);
      assert.ok(Array.from(out).length <= 80, raw);
    }
  });

  test("uses a custom fallback when given", () => {
    assert.equal(sanitizeName("", "upload.bin"), "upload.bin");
    assert.equal(sanitizeName("..", "audio.wav"), "audio.wav");
    assert.equal(sanitizeName("ok.wav", "upload.bin"), "ok.wav");
  });

  test("sanitizes the fallback with the same rules", () => {
    // A caller-supplied fallback (e.g. derived from a free-form kind) is cleaned too.
    assert.equal(sanitizeName("", "../../evil/note\u0000.txt"), "note.txt");
    assert.equal(sanitizeName("..", "a".repeat(200) + ".png"), "a".repeat(76) + ".png");
    assert.equal(sanitizeName("", "b".repeat(90) + ".jpeg"), "b".repeat(75) + ".jpeg");
    assert.equal(sanitizeName("", ".."), "file");
    assert.equal(sanitizeName("", "/\\"), "file");
    assert.equal(sanitizeName("", "con"), "_con");
    // Unpaired surrogates in the fallback become U+FFFD rather than throwing later.
    assert.equal(sanitizeName("", "\uD800"), "\uFFFD");
    // A non-empty, already-clean fallback is untouched; the real name still wins.
    assert.equal(sanitizeName("", "image.webp"), "image.webp");
    assert.equal(sanitizeName("real.svg", "fallback.png"), "real.svg");
  });

  test("holds its invariants for arbitrary input and fallback text", () => {
    const pieces = ["a", "Z", "0", ".", "..", "...", "/", "\\", "\u0000", "\u001f", "\u007f", "\u200b", "\uD800", "\uDC00", "\u{1F600}", "é", "日", " ", "\t", "\n", ":", "*", "?", "\"", "<", ">", "|", ";", "`", "con", "nul", "_", "-"];
    let seed = 0x1234567;
    const rand = (n) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    for (let i = 0; i < 600; i++) {
      let raw = "";
      const len = rand(120);
      for (let j = 0; j < len; j++) raw += pieces[rand(pieces.length)];
      let fb = "";
      const fbLen = rand(30);
      for (let j = 0; j < fbLen; j++) fb += pieces[rand(pieces.length)];
      for (const out of [sanitizeName(raw), sanitizeName(raw, fb)]) {
        assert.equal(typeof out, "string");
        assert.ok(out.length > 0);
        assert.equal(out.isWellFormed(), true);
        assert.ok(Array.from(out).length <= 80, JSON.stringify(out));
        assert.ok(!out.includes("/") && !out.includes("\\"), JSON.stringify(out));
        assert.ok(!out.includes(".."), JSON.stringify(out));
        assert.ok(!/^[.\s]|[.\s]$/.test(out), JSON.stringify(out));
        assert.ok(!/[\u0000-\u001f\u007f]/.test(out), JSON.stringify(out));
        assert.ok(!/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(out.split(".")[0]), JSON.stringify(out));
        assert.ok(!/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(out.split(".")[0].replace(/[.\s]+$/g, "")), JSON.stringify(out));
      }
    }
  });

  test("reserved device names stay within 80 characters after truncation", () => {
    // A reserved first segment exposed by truncation must not push the name past 80 code points.
    const con = sanitizeName("CON." + "a".repeat(100) + ".gz");
    assert.equal(Array.from(con).length, 80);
    assert.ok(con.startsWith("_CON."), con);
    assert.ok(con.endsWith(".gz"), con);

    const com1 = sanitizeName("com1." + "b".repeat(120) + ".png");
    assert.equal(Array.from(com1).length, 80);
    assert.ok(com1.startsWith("_com1."), com1);
    assert.ok(com1.endsWith(".png"), com1);

    assert.equal(sanitizeName("CON.tar.gz"), "_CON.tar.gz");
    assert.equal(sanitizeName("nul." + "c".repeat(200)), "_nul." + "c".repeat(75));
    // Same through the fallback path.
    const viaFallback = sanitizeName("", "CON." + "d".repeat(100) + ".wav");
    assert.equal(Array.from(viaFallback).length, 80);
    assert.ok(viaFallback.startsWith("_CON."), viaFallback);
  });
});

// ---------------------------------------------------------------------------
// validateUpload

describe("validateUpload", () => {
  test("accepts audio/* and the allowed image types", () => {
    const cases = [
      ["audio/wav", "upload.wav"],
      ["audio/x-wav", "upload.wav"],
      ["audio/mpeg", "upload.mp3"],
      ["audio/ogg", "upload.ogg"],
      ["audio/webm", "upload.webm"],
      ["audio/flac", "upload.flac"],
      ["audio/x-custom-codec", "upload.bin"],
      ["image/png", "upload.png"],
      ["image/jpeg", "upload.jpg"],
      ["image/webp", "upload.webp"],
      ["image/svg+xml", "upload.svg"],
      ["image/gif", "upload.gif"],
    ];
    for (const [mime, fallbackName] of cases) {
      const v = validateUpload({ mime, size: 1024 });
      assert.equal(v.mime, mime);
      assert.equal(v.size, 1024);
      assert.equal(v.name, fallbackName);
    }
  });

  test("normalizes mime case/parameters and sanitizes the name", () => {
    const v = validateUpload({ mime: "Audio/WAV; codecs=1", size: 10, name: "../../etc/My Memo.wav" });
    assert.deepEqual(v, { mime: "audio/wav", size: 10, name: "My Memo.wav" });
    assert.equal(validateUpload({ mime: "image/svg+xml; charset=utf-8", size: 1 }).mime, "image/svg+xml");
  });

  test("accepts bytes as a Buffer, typed array, ArrayBuffer or a number", () => {
    assert.equal(validateUpload({ mime: "audio/ogg", bytes: Buffer.alloc(12) }).size, 12);
    assert.equal(validateUpload({ mime: "audio/ogg", bytes: new Uint8Array([1, 2, 3]) }).size, 3);
    assert.equal(validateUpload({ mime: "audio/ogg", bytes: new ArrayBuffer(9) }).size, 9);
    // A view with a non-zero byteOffset counts only its own bytes, not the whole backing store.
    const backing = new ArrayBuffer(32);
    assert.equal(validateUpload({ mime: "audio/ogg", bytes: new Uint8Array(backing, 8, 5) }).size, 5);
    assert.equal(validateUpload({ mime: "audio/ogg", bytes: new DataView(backing, 4, 6) }).size, 6);
    assert.equal(validateUpload({ mime: "audio/ogg", bytes: 7 }).size, 7);
    assert.equal(validateUpload({ mime: "audio/ogg", size: 7, name: "a.ogg" }).name, "a.ogg");
    // Oversized views are still capped at 20 MB.
    assert.throws(
      () => validateUpload({ mime: "audio/ogg", bytes: new Uint8Array(MAX_UPLOAD_BYTES + 1) }),
      (err) => err.status === 413
    );
    // Strings and plain objects are not byte containers; their "length" is not a file size.
    for (const bytes of ["abc", { length: 5 }, [], true, null, false]) {
      assert.throws(
        () => validateUpload({ mime: "audio/ogg", bytes }),
        (err) => err.status === 400,
        JSON.stringify(bytes)
      );
    }
  });

  test("rejects disallowed types with status 415", () => {
    const bad = [
      "text/plain",
      "application/json",
      "application/octet-stream",
      "application/pdf",
      "video/mp4",
      "image/bmp",
      "image/tiff",
      "image/jpg",
      "image/avif",
      "audio/*",
      "audio/",
      "audio/../x",
      "audio/a..b",
      "audio/..wav",
      "audio/...",
      "audio/wav/evil",
      "audio/wav extra",
      "image/png/evil",
      "",
      "   ",
      undefined,
      null,
    ];
    for (const mime of bad) {
      assert.throws(
        () => validateUpload({ mime, size: 10 }),
        (err) => {
          assert.ok(err instanceof Error, String(mime));
          assert.equal(err.status, 415, String(mime));
          assert.ok(err.message.length > 0);
          return true;
        },
        String(mime)
      );
    }
  });

  test("enforces the 20 MB cap with status 413", () => {
    assert.equal(MAX_UPLOAD_MB, 20);
    assert.equal(MAX_UPLOAD_BYTES, 20 * 1024 * 1024);
    assert.equal(validateUpload({ mime: "audio/wav", size: MAX_UPLOAD_BYTES }).size, MAX_UPLOAD_BYTES);
    assert.throws(
      () => validateUpload({ mime: "audio/wav", size: MAX_UPLOAD_BYTES + 1 }),
      (err) => err.status === 413 && /too large/i.test(err.message)
    );
    assert.throws(
      () => validateUpload({ mime: "image/png", size: MAX_UPLOAD_BYTES + 100 }),
      (err) => err.status === 413
    );
    assert.throws(
      () => validateUpload({ mime: "image/png", bytes: Buffer.alloc(MAX_UPLOAD_BYTES + 1) }),
      (err) => err.status === 413
    );
  });

  test("rejects empty or missing sizes with status 400", () => {
    for (const input of [
      { mime: "audio/wav", size: 0 },
      { mime: "audio/wav", size: -1 },
      { mime: "audio/wav" },
      { mime: "audio/wav", size: "abc" },
      { mime: "audio/wav", size: NaN },
      { mime: "audio/wav", size: 1.5 },
      null,
    ]) {
      assert.throws(
        () => validateUpload(input),
        (err) => err instanceof Error && (err.status === 400 || err.status === 415)
      );
    }
  });

  test("isAllowedUploadMime mirrors the rules", () => {
    assert.equal(isAllowedUploadMime("audio/wav; charset=binary"), true);
    assert.equal(isAllowedUploadMime("image/svg+xml"), true);
    assert.equal(isAllowedUploadMime("image/jpg"), false);
    assert.equal(isAllowedUploadMime("audio/*"), false);
    assert.equal(isAllowedUploadMime("audio/a..b"), false);
    assert.equal(isAllowedUploadMime("audio/x-custom-codec"), true);
    assert.equal(isAllowedUploadMime("text/plain"), false);
  });

  test("IMAGE_UPLOAD_MIMES is a read-only set of the five allowed image types", () => {
    assert.equal(Object.isFrozen(IMAGE_UPLOAD_MIMES), true);
    assert.equal(IMAGE_UPLOAD_MIMES instanceof Set, true);
    assert.deepEqual(
      [...IMAGE_UPLOAD_MIMES].sort(),
      ["image/gif", "image/jpeg", "image/png", "image/svg+xml", "image/webp"]
    );
    assert.equal(IMAGE_UPLOAD_MIMES.size, 5);
    assert.equal(IMAGE_UPLOAD_MIMES.has("image/png"), true);
    assert.equal(IMAGE_UPLOAD_MIMES.has("image/bmp"), false);

    // A plain frozen Set can still be mutated with .add(); this view refuses.
    for (const method of ["add", "delete", "clear"]) {
      assert.throws(() => IMAGE_UPLOAD_MIMES[method]("image/bmp"), TypeError, method);
    }
    assert.equal(IMAGE_UPLOAD_MIMES.size, 5);
    assert.equal(isAllowedUploadMime("image/bmp"), false);
    assert.equal(isAllowedUploadMime("image/png"), true);
  });
});

// ---------------------------------------------------------------------------
// saveBuffer

describe("saveBuffer", () => {
  test("writes <dataDir>/artifacts/<id>.<ext>, stores the row and returns the record", (t) => {
    const { dataDir, store, artifacts } = setup(t);
    const buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const out = artifacts.saveBuffer({
      buffer,
      mime: "image/png",
      kind: "image",
      name: "poster.png",
      runId: "run_0123456789",
      stepId: "step_1",
      width: 768,
      height: 512,
    });

    assert.ok(out && typeof out === "object");
    assert.match(out.id, ARTIFACT_ID_RE);
    assert.equal(out.kind, "image");
    assert.equal(out.mime, "image/png");
    assert.equal(out.name, "poster.png");
    assert.equal(out.bytes, buffer.length);
    assert.equal(out.sha256, sha256(buffer));
    assert.equal(out.sha256.length, 64);
    assert.equal(out.runId, "run_0123456789");
    assert.equal(out.stepId, "step_1");
    assert.equal(out.width, 768);
    assert.equal(out.height, 512);
    assert.equal(out.durationSec, null);

    const expectedPath = path.join(dataDir, "artifacts", out.id + ".png");
    assert.ok(fs.existsSync(expectedPath), "file exists at <dataDir>/artifacts/<id>.png");
    assert.deepEqual(fs.readFileSync(expectedPath), buffer);
    assert.equal(store.rows.get(out.id).path, "artifacts/" + out.id + ".png");

    assert.equal(store.calls.add.length, 1);
    const stored = store.calls.add[0];
    assert.equal(stored.id, out.id);
    assert.equal(stored.kind, "image");
    assert.equal(stored.mime, "image/png");
    assert.equal(stored.name, "poster.png");
    assert.equal(stored.bytes, buffer.length);
    assert.equal(stored.sha256, sha256(buffer));
    assert.equal(stored.runId, "run_0123456789");
    assert.equal(stored.stepId, "step_1");
    assert.equal(stored.width, 768);
    assert.equal(stored.height, 512);
    assert.equal(stored.durationSec, null);
    assert.equal(stored.path, "artifacts/" + out.id + ".png");
  });

  test("audio artifacts keep durationSec and the right extension", (t) => {
    const { dataDir, artifacts } = setup(t);
    const wav = Buffer.from("RIFF....WAVEfmt ");
    const out = artifacts.saveBuffer({
      buffer: wav,
      mime: "audio/wav",
      kind: "audio",
      name: "speech_1.wav",
      runId: "run_abc123",
      stepId: "speech_1",
      durationSec: 2.5,
    });
    assert.match(out.id, /^art_[a-z0-9]{10}$/);
    assert.equal(out.sha256, sha256(wav));
    assert.equal(out.durationSec, 2.5);
    assert.equal(out.width, null);
    assert.equal(out.height, null);
    assert.ok(fs.existsSync(path.join(dataDir, "artifacts", out.id + ".wav")));
  });

  test("extension follows the mime table, unknown mimes store as .bin", (t) => {
    const { dir, artifacts } = setup(t);
    const cases = [
      ["image/jpeg", "jpg"],
      ["image/webp", "webp"],
      ["image/svg+xml", "svg"],
      ["audio/mpeg", "mp3"],
      ["audio/ogg", "ogg"],
      ["audio/webm", "webm"],
      ["audio/flac", "flac"],
      ["application/x-unknown", "bin"],
      ["text/plain", "bin"],
    ];
    for (const [mime, ext] of cases) {
      const out = artifacts.saveBuffer({ buffer: Buffer.from("data:" + mime), mime, kind: "artifact", name: "x" });
      assert.ok(fs.existsSync(path.join(dir, out.id + "." + ext)), mime + " -> ." + ext);
    }
    const noMime = artifacts.saveBuffer({ buffer: Buffer.from("raw"), kind: "artifact", name: "raw" });
    assert.equal(noMime.mime, "application/octet-stream");
    assert.ok(fs.existsSync(path.join(dir, noMime.id + ".bin")));
  });

  test("derives kind and default name when omitted and sanitizes names", (t) => {
    const { artifacts, dir } = setup(t);
    const img = artifacts.saveBuffer({ buffer: Buffer.from("svg"), mime: "image/svg+xml" });
    assert.equal(img.kind, "image");
    assert.equal(img.name, "image.svg");

    const aud = artifacts.saveBuffer({ buffer: Buffer.from("wav"), mime: "audio/wav", kind: "audio" });
    assert.equal(aud.name, "audio.wav");

    const sneaky = artifacts.saveBuffer({
      buffer: Buffer.from("wav"),
      mime: "audio/wav",
      kind: "audio",
      name: "../../evil/na\u0000me.wav",
    });
    assert.equal(sneaky.name, "name.wav");
    // The file on disk is always named from the new id, never from the display name.
    assert.deepEqual(listFiles(dir).sort(), listFiles(dir).filter((f) => /^art_[a-z0-9]+\.(svg|wav)$/.test(f)).sort());
    assert.ok(!fs.existsSync(path.join(path.dirname(dir), "evil")));
  });

  test("a free-form kind cannot leak into unsafe or oversized default names", (t) => {
    const { artifacts, dir } = setup(t);
    const sneaky = artifacts.saveBuffer({ buffer: Buffer.from("x"), mime: "image/png", kind: "../../etc/pass\u0000wd" });
    assert.equal(sneaky.kind, "../../etc/pass\u0000wd");
    assert.equal(sneaky.name, "passwd.png");
    assert.ok(fs.existsSync(path.join(dir, sneaky.id + ".png")));

    const huge = artifacts.saveBuffer({ buffer: Buffer.from("x"), mime: "audio/wav", kind: "k".repeat(200), name: "" });
    assert.equal(huge.name, "k".repeat(76) + ".wav");
    assert.equal(Array.from(huge.name).length, 80);

    const junk = artifacts.saveBuffer({ buffer: Buffer.from("x"), mime: "audio/wav", kind: "..", name: ".." });
    assert.equal(junk.name, "wav"); // dot-only text collapses and loses its leading dot
    assert.ok(fs.existsSync(path.join(dir, junk.id + ".wav")));
  });

  test("mime is normalized before it is stored", (t) => {
    const { artifacts, dir } = setup(t);
    const out = artifacts.saveBuffer({ buffer: Buffer.from("<svg/>"), mime: "Image/SVG+XML; charset=utf-8", kind: "image", name: "x.svg" });
    assert.equal(out.mime, "image/svg+xml");
    assert.ok(fs.existsSync(path.join(dir, out.id + ".svg")));
  });

  test("accepts Uint8Array and ArrayBuffer views", (t) => {
    const { artifacts } = setup(t);
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const out = artifacts.saveBuffer({ buffer: bytes, mime: "audio/wav", kind: "audio", name: "a.wav" });
    assert.equal(out.bytes, 5);
    assert.equal(out.sha256, sha256(Buffer.from(bytes)));
    const read = artifacts.read(out.id);
    assert.deepEqual(read.buffer, Buffer.from(bytes));

    // A view with a non-zero byteOffset must only cover its own slice.
    const backing = new Uint8Array([9, 9, 7, 8, 9, 9]);
    const view = new Uint8Array(backing.buffer, 2, 2);
    const sliced = artifacts.saveBuffer({ buffer: view, mime: "audio/wav", kind: "audio", name: "b.wav" });
    assert.deepEqual(artifacts.read(sliced.id).buffer, Buffer.from([7, 8]));
  });

  test("creates a missing data dir lazily", (t) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-artifacts-"));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const dataDir = path.join(base, "nested", "data dir");
    const store = createFakeStore();
    const artifacts = createArtifactStore({ dataDir, store });
    assert.equal(fs.existsSync(dataDir), false);
    const out = artifacts.saveBuffer({ buffer: Buffer.from("hi"), mime: "audio/wav", kind: "audio", name: "a.wav" });
    assert.ok(fs.existsSync(path.join(dataDir, "artifacts", out.id + ".wav")));
  });

  test("rejects non-buffer input with a TypeError", (t) => {
    const { artifacts, dir } = setup(t);
    for (const buffer of ["text", 123, null, undefined, {}, [1, 2, 3]]) {
      assert.throws(() => artifacts.saveBuffer({ buffer, mime: "audio/wav", name: "a.wav" }), TypeError);
    }
    assert.deepEqual(listFiles(dir), []);
  });

  test("removes the file again when the store rejects the row", (t) => {
    const { dataDir, dir } = setup(t);
    const store = createFakeStore();
    store.addArtifact = () => {
      throw new Error("FOREIGN KEY constraint failed");
    };
    const artifacts = createArtifacts({ dataDir, store });
    assert.throws(
      () => artifacts.saveBuffer({ buffer: Buffer.from("abc"), mime: "audio/wav", kind: "audio", name: "a.wav", runId: "run_missing" }),
      /FOREIGN KEY/
    );
    assert.deepEqual(listFiles(dir), []);
  });

  test("numeric metadata is coerced conservatively", (t) => {
    const { artifacts, store } = setup(t);
    const out = artifacts.saveBuffer({
      buffer: Buffer.from("x"),
      mime: "image/png",
      kind: "image",
      name: "m.png",
      width: "640",
      height: 480,
      durationSec: "abc",
    });
    assert.equal(out.width, 640);
    assert.equal(out.height, 480);
    assert.equal(out.durationSec, null);

    const odd = artifacts.saveBuffer({
      buffer: Buffer.from("x"),
      mime: "image/png",
      kind: "image",
      name: "o.png",
      width: true,
      height: [],
      durationSec: "  ",
    });
    assert.equal(odd.width, null);
    assert.equal(odd.height, null);
    assert.equal(odd.durationSec, null);
    assert.equal(store.calls.add[1].width, null);
  });

  test("normalizes runId/stepId so every stored reference stays sweepable", (t) => {
    const { artifacts, store } = setup(t);
    const clean = artifacts.saveBuffer({
      buffer: Buffer.from("x"),
      mime: "audio/wav",
      kind: "audio",
      name: "a.wav",
      runId: "  run_trim01  ",
      stepId: " speak ",
    });
    assert.equal(clean.runId, "run_trim01");
    assert.equal(clean.stepId, "speak");
    assert.equal(store.calls.add[0].runId, "run_trim01");

    // Blank, structured and non-finite references become null instead of "", "[object Object]"
    // or "true", which removeByRun could never match.
    const junkRefs = ["", "   ", "\t\n", null, undefined, true, false, {}, ["run_1"], NaN, Infinity, -Infinity, () => "run_1"];
    for (const junk of junkRefs) {
      const row = artifacts.saveBuffer({
        buffer: Buffer.from("x"),
        mime: "audio/wav",
        kind: "audio",
        name: "j.wav",
        runId: junk,
        stepId: junk,
      });
      assert.equal(row.runId, null, "runId " + String(junk));
      assert.equal(row.stepId, null, "stepId " + String(junk));
    }
    assert.equal(store.rows.size, 1 + junkRefs.length);
    for (const row of store.rows.values()) {
      if (row.runId === null) continue;
      assert.equal(typeof row.runId, "string");
      assert.equal(row.runId.trim(), row.runId);
    }

    // Finite numbers are folded to text exactly like the store's String() coercion would.
    const numeric = artifacts.saveBuffer({ buffer: Buffer.from("x"), mime: "audio/wav", kind: "audio", name: "n.wav", runId: 42, stepId: 0 });
    assert.equal(numeric.runId, "42");
    assert.equal(numeric.stepId, "0");
    assert.equal(store.calls.add[store.calls.add.length - 1].runId, "42");
  });

  test("generated artifacts are capped at 64 MB with status 413", (t) => {
    const { artifacts, store, dir } = setup(t);
    assert.equal(MAX_ARTIFACT_MB, 64);
    assert.equal(MAX_ARTIFACT_BYTES, 64 * 1024 * 1024);
    assert.ok(MAX_ARTIFACT_BYTES > MAX_UPLOAD_BYTES);

    assert.throws(
      () => artifacts.saveBuffer({ buffer: Buffer.alloc(MAX_ARTIFACT_BYTES + 1), mime: "audio/wav", kind: "audio", name: "huge.wav" }),
      (err) => err instanceof Error && err.status === 413 && /too large/i.test(err.message)
    );
    // Nothing is written and no row is created for a rejected artifact.
    assert.equal(store.calls.add.length, 0);
    assert.equal(store.rows.size, 0);
    assert.deepEqual(listFiles(dir), []);
  });

  test("an artifact exactly at the 64 MB cap is accepted", (t) => {
    const { artifacts, dir } = setup(t);
    const out = artifacts.saveBuffer({
      buffer: Buffer.alloc(MAX_ARTIFACT_BYTES, 3),
      mime: "image/png",
      kind: "image",
      name: "big.png",
      width: 4096,
      height: 4096,
    });
    assert.equal(out.bytes, MAX_ARTIFACT_BYTES);
    assert.equal(out.sha256, sha256Hex(Buffer.alloc(MAX_ARTIFACT_BYTES, 3)));
    assert.equal(fs.statSync(path.join(dir, out.id + ".png")).size, MAX_ARTIFACT_BYTES);
  });

  test("two saves never collide and the sha256 matches node:crypto", (t) => {
    const { artifacts, dir } = setup(t);
    const a = artifacts.saveBuffer({ buffer: Buffer.from("hello"), mime: "audio/wav", kind: "audio", name: "a.wav" });
    const b = artifacts.saveBuffer({ buffer: Buffer.from("hello"), mime: "audio/wav", kind: "audio", name: "a.wav" });
    assert.notEqual(a.id, b.id);
    assert.equal(a.sha256, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    assert.equal(a.sha256, b.sha256);
    assert.equal(listFiles(dir).filter((f) => f.endsWith(".tmp")).length, 0);
    assert.equal(listFiles(dir).length, 2);
    assert.equal(sha256Hex(Buffer.from("hello")), a.sha256);
  });
});

// ---------------------------------------------------------------------------
// saveUpload

describe("saveUpload", () => {
  test("stores uploads with kind upload and a sanitized name", (t) => {
    const { artifacts, store, dir } = setup(t);
    const buffer = Buffer.from("RIFF fake wav bytes");
    const out = artifacts.saveUpload({ buffer, mime: "audio/wav", name: "../../My Voice Memo (1).wav" });
    assert.match(out.id, ARTIFACT_ID_RE);
    assert.equal(out.kind, "upload");
    assert.equal(out.mime, "audio/wav");
    assert.equal(out.name, "My Voice Memo (1).wav");
    assert.equal(out.bytes, buffer.length);
    assert.equal(out.sha256, sha256(buffer));
    assert.equal(out.runId, null);
    assert.equal(out.stepId, null);
    assert.ok(fs.existsSync(path.join(dir, out.id + ".wav")));
    assert.equal(store.rows.size, 1);
  });

  test("falls back to upload.<ext> when no name is given", (t) => {
    const { artifacts } = setup(t);
    const out = artifacts.saveUpload({ buffer: Buffer.from("<svg/>"), mime: "image/svg+xml" });
    assert.equal(out.name, "upload.svg");
    assert.equal(out.kind, "upload");
    assert.equal(out.mime, "image/svg+xml");
  });

  test("rejects bad types and oversized files without writing anything", (t) => {
    const { artifacts, store, dir } = setup(t);
    assert.throws(
      () => artifacts.saveUpload({ buffer: Buffer.from("hi"), mime: "text/plain", name: "notes.txt" }),
      (err) => err.status === 415
    );
    assert.throws(
      () => artifacts.saveUpload({ buffer: Buffer.alloc(MAX_UPLOAD_BYTES + 1), mime: "audio/wav", name: "huge.wav" }),
      (err) => err.status === 413
    );
    assert.throws(
      () => artifacts.saveUpload({ buffer: Buffer.alloc(0), mime: "audio/wav", name: "empty.wav" }),
      (err) => err.status === 400
    );
    assert.equal(store.rows.size, 0);
    assert.equal(store.calls.add.length, 0);
    assert.deepEqual(listFiles(dir), []);
  });

  test("stores well-formed names even when the client name has unpaired surrogates", (t) => {
    const { artifacts, store } = setup(t);
    const out = artifacts.saveUpload({ buffer: Buffer.from("RIFF"), mime: "audio/wav", name: "memo\ud800final.wav" });
    assert.equal(out.name, "memo\ufffdfinal.wav");
    assert.equal(out.name.isWellFormed(), true);
    assert.equal(JSON.parse(JSON.stringify(store.rows.get(out.id))).name, "memo\ufffdfinal.wav");
    const got = artifacts.read(out.id);
    assert.equal(got.name, "memo\ufffdfinal.wav");
    assert.doesNotThrow(() => contentDisposition(got.name));
    assert.equal(contentDisposition(got.name), 'inline; filename="memo_final.wav"; filename*=UTF-8\'\'memo%EF%BF%BDfinal.wav');
  });

  test("accepts a file exactly at the 20 MB cap", (t) => {
    const { artifacts, dir } = setup(t);
    const out = artifacts.saveUpload({ buffer: Buffer.alloc(MAX_UPLOAD_BYTES, 7), mime: "image/png", name: "max.png" });
    assert.equal(out.bytes, MAX_UPLOAD_BYTES);
    assert.equal(fs.statSync(path.join(dir, out.id + ".png")).size, MAX_UPLOAD_BYTES);
  });
});

// ---------------------------------------------------------------------------
// read

describe("read", () => {
  test("returns buffer, mime, name and absolute path", (t) => {
    const { artifacts, dataDir } = setup(t);
    const buffer = Buffer.from("RIFF....WAVE");
    const saved = artifacts.saveBuffer({
      buffer,
      mime: "audio/wav",
      kind: "audio",
      name: "speech.wav",
      runId: "run_1",
      stepId: "speak",
      durationSec: 3,
    });
    const got = artifacts.read(saved.id);
    assert.ok(got);
    assert.equal(got.id, saved.id);
    assert.deepEqual(got.buffer, buffer);
    assert.equal(got.mime, "audio/wav");
    assert.equal(got.name, "speech.wav");
    assert.equal(got.path, path.join(dataDir, "artifacts", saved.id + ".wav"));
    assert.equal(path.isAbsolute(got.path), true);
    assert.equal(Buffer.isBuffer(got.buffer), true);
    assert.equal(got.durationSec, 3);
  });

  test("returns null for unknown ids", (t) => {
    const { artifacts, store } = setup(t);
    assert.equal(artifacts.read("art_ffffffffffff"), null);
    assert.equal(store.calls.get.length, 1);
  });

  test("rejects traversal-shaped and malformed ids without hitting the store", (t) => {
    const { artifacts, store } = setup(t);
    for (const id of BAD_IDS) {
      assert.equal(artifacts.read(id), null, JSON.stringify(id));
    }
    assert.deepEqual(store.calls.get, []);
    // Even a valid-looking row cannot be reached through a malformed id.
    assert.equal(isArtifactId("art_abc123"), true);
    assert.equal(isArtifactId("../../etc/passwd"), false);
    assert.equal(isArtifactId("art_abc12345678901234567890123456789012"), false); // 32+ chars after prefix
  });

  test("never reads outside the artifacts directory", (t) => {
    const { dataDir, artifacts, store } = setup(t);
    const secret = path.join(dataDir, "secret.txt");
    fs.writeFileSync(secret, "top secret");
    const id = "art_abc1234567";
    store.addArtifact({
      id,
      runId: null,
      stepId: null,
      kind: "upload",
      mime: "audio/wav",
      name: "x.wav",
      path: "../secret.txt",
      bytes: 10,
      sha256: "0".repeat(64),
    });
    // No file exists at the canonical location, so the tampered row.path is ignored.
    assert.equal(artifacts.read(id), null);
    assert.equal(artifacts.filePath(id), path.join(dataDir, "artifacts", id + ".wav"));

    // An absolute path outside the artifacts dir is ignored as well.
    store.rows.get(id).path = secret;
    assert.equal(artifacts.read(id), null);

    // A sibling directory sharing the name prefix ("artifacts-evil") is outside too.
    const sibling = path.join(dataDir, "artifacts-evil");
    fs.mkdirSync(sibling, { recursive: true });
    const decoy = path.join(sibling, id + ".wav");
    fs.writeFileSync(decoy, "not yours");
    store.rows.get(id).path = decoy;
    assert.equal(artifacts.read(id), null);
    assert.equal(artifacts.filePath(id), path.join(dataDir, "artifacts", id + ".wav"));
    // Removal cleans up the row and the canonical location only, never the sibling decoy.
    assert.equal(artifacts.remove(id), true);
    assert.equal(store.rows.has(id), false);
    assert.ok(fs.existsSync(decoy));
  });

  test("tolerates a row whose file is missing (orphan row)", (t) => {
    const { artifacts, dir } = setup(t);
    const saved = artifacts.saveBuffer({ buffer: Buffer.from("abc"), mime: "image/png", kind: "image", name: "a.png" });
    fs.unlinkSync(path.join(dir, saved.id + ".png"));
    assert.equal(artifacts.read(saved.id), null);
    assert.equal(artifacts.filePath(saved.id), path.join(dir, saved.id + ".png"));
  });

  test("treats rows whose stored path cannot be read as orphans instead of throwing", (t) => {
    const { dataDir, artifacts, store } = setup(t);
    const addRow = (id, rowPath) =>
      store.addArtifact({
        id,
        runId: null,
        stepId: null,
        kind: "upload",
        mime: "image/png",
        name: "x.png",
        path: rowPath,
        bytes: 3,
        sha256: "0".repeat(64),
      });

    // A path inside the artifacts dir that the OS rejects outright (NUL byte) must read as null.
    const nul = "art_badnul0001";
    addRow(nul, "artifacts/bad\u0000name.png");
    let got;
    assert.doesNotThrow(() => {
      got = artifacts.read(nul);
    });
    assert.equal(got, null);
    assert.equal(artifacts.filePath(nul), path.join(dataDir, "artifacts", nul + ".png"));
    assert.equal(artifacts.remove(nul), true);
    assert.equal(store.rows.has(nul), false);

    // An overlong name (ENAMETOOLONG on POSIX, ENOENT/ENAMETOOLONG on Windows) reads as null too.
    const long = "art_toolong001";
    addRow(long, "artifacts/" + "a".repeat(400) + ".png");
    assert.equal(artifacts.read(long), null);
    assert.equal(artifacts.remove(long), true);

    // A directory sitting where the file should be is an orphan as well.
    const dirRow = "art_dirrow0001";
    fs.mkdirSync(path.join(dataDir, "artifacts", dirRow + ".png"), { recursive: true });
    addRow(dirRow, "artifacts/" + dirRow + ".png");
    assert.equal(artifacts.read(dirRow), null);
    assert.equal(artifacts.remove(dirRow), true);
    assert.equal(store.rows.has(dirRow), false);
  });

  test("tolerates stray files without rows (orphan files)", (t) => {
    const { artifacts, store, dir } = setup(t);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "art_orphan1234.png"), Buffer.from("stray"));
    fs.writeFileSync(path.join(dir, "leftover.tmp"), Buffer.from("tmp"));

    assert.equal(artifacts.read("art_orphan1234"), null);
    assert.equal(artifacts.remove("art_orphan1234"), false);
    assert.ok(fs.existsSync(path.join(dir, "art_orphan1234.png")), "stray file is left alone");

    const saved = artifacts.saveBuffer({ buffer: Buffer.from("real"), mime: "audio/wav", kind: "audio", name: "real.wav" });
    assert.deepEqual(artifacts.read(saved.id).buffer, Buffer.from("real"));
    assert.equal(store.rows.size, 1);
    assert.equal(artifacts.read("art_0000000000a"), null);
  });
});

// ---------------------------------------------------------------------------
// remove / removeByRun

describe("remove and removeByRun", () => {
  test("remove deletes the row and the file", (t) => {
    const { artifacts, store, dir } = setup(t);
    const saved = artifacts.saveBuffer({ buffer: Buffer.from("x"), mime: "image/png", kind: "image", name: "a.png" });
    const file = path.join(dir, saved.id + ".png");
    assert.equal(fs.existsSync(file), true);
    assert.equal(artifacts.remove(saved.id), true);
    assert.equal(fs.existsSync(file), false);
    assert.equal(store.rows.has(saved.id), false);
    assert.equal(artifacts.remove(saved.id), false);
    assert.equal(artifacts.deleteArtifact(saved.id), false);
    assert.equal(artifacts.read(saved.id), null);
  });

  test("remove rejects malformed ids before touching the store", (t) => {
    const { artifacts, store } = setup(t);
    for (const id of BAD_IDS) {
      assert.equal(artifacts.remove(id), false, JSON.stringify(id));
    }
    assert.deepEqual(store.calls.get, []);
    assert.deepEqual(store.calls.del, []);
  });

  test("remove succeeds when the file is already gone", (t) => {
    const { artifacts, store, dir } = setup(t);
    const saved = artifacts.saveBuffer({ buffer: Buffer.from("x"), mime: "audio/wav", kind: "audio", name: "a.wav" });
    fs.unlinkSync(path.join(dir, saved.id + ".wav"));
    assert.equal(artifacts.remove(saved.id), true);
    assert.equal(store.rows.has(saved.id), false);
  });

  test("removeByRun removes only that run's artifacts", (t) => {
    const { artifacts, store, dir } = setup(t);
    const a1 = artifacts.saveBuffer({ buffer: Buffer.from("1"), mime: "audio/wav", kind: "audio", name: "a1.wav", runId: "run_1", stepId: "s1" });
    const a2 = artifacts.saveBuffer({ buffer: Buffer.from("2"), mime: "image/svg+xml", kind: "image", name: "a2.svg", runId: "run_1", stepId: "s2" });
    const b1 = artifacts.saveBuffer({ buffer: Buffer.from("3"), mime: "audio/wav", kind: "audio", name: "b1.wav", runId: "run_2", stepId: "s1" });
    const up = artifacts.saveUpload({ buffer: Buffer.from("4"), mime: "audio/wav", name: "up.wav" });
    fs.writeFileSync(path.join(dir, "art_stray123456.wav"), Buffer.from("stray"));

    assert.equal(artifacts.removeByRun("run_1"), 2);
    assert.equal(fs.existsSync(path.join(dir, a1.id + ".wav")), false);
    assert.equal(fs.existsSync(path.join(dir, a2.id + ".svg")), false);
    assert.equal(store.rows.has(a1.id), false);
    assert.equal(store.rows.has(a2.id), false);

    assert.ok(fs.existsSync(path.join(dir, b1.id + ".wav")));
    assert.ok(fs.existsSync(path.join(dir, up.id + ".wav")));
    assert.equal(store.rows.has(b1.id), true);
    assert.equal(store.rows.has(up.id), true);
    assert.ok(fs.existsSync(path.join(dir, "art_stray123456.wav")));

    assert.equal(artifacts.removeByRun("run_1"), 0);
    assert.equal(artifacts.removeByRun("run_unknown"), 0);
  });

  test("removeByRun normalizes the run id the same way saveBuffer stores it", (t) => {
    const { artifacts, store, dir } = setup(t);
    const trimmed = artifacts.saveBuffer({ buffer: Buffer.from("1"), mime: "audio/wav", kind: "audio", name: "a.wav", runId: "  run_pad01  ", stepId: "s1" });
    assert.equal(trimmed.runId, "run_pad01");
    const numeric = artifacts.saveBuffer({ buffer: Buffer.from("2"), mime: "audio/wav", kind: "audio", name: "b.wav", runId: 42, stepId: "s2" });
    assert.equal(numeric.runId, "42");
    const zero = artifacts.saveBuffer({ buffer: Buffer.from("3"), mime: "audio/wav", kind: "audio", name: "c.wav", runId: 0 });
    assert.equal(zero.runId, "0");
    const blank = artifacts.saveBuffer({ buffer: Buffer.from("4"), mime: "audio/wav", kind: "audio", name: "d.wav", runId: "   " });
    assert.equal(blank.runId, null);

    // Padded and numeric ids reach the row saved under the normalized id.
    assert.equal(artifacts.removeByRun(" run_pad01 "), 1);
    assert.equal(store.rows.has(trimmed.id), false);
    assert.equal(fs.existsSync(path.join(dir, trimmed.id + ".wav")), false);
    assert.equal(artifacts.removeByRun(42), 1);
    assert.equal(store.rows.has(numeric.id), false);
    assert.equal(artifacts.removeByRun("0"), 1);
    assert.equal(store.rows.has(zero.id), false);
    assert.equal(artifacts.removeByRun(String(zero.runId)), 0);

    // Rows saved without a usable run id are never swept, and never match a junk argument.
    for (const bogus of [null, undefined, "", "   ", true, false, {}, [], NaN, Infinity]) {
      assert.equal(artifacts.removeByRun(bogus), 0, String(bogus));
    }
    assert.equal(store.rows.has(blank.id), true);
    assert.equal(artifacts.read(blank.id).buffer.toString(), "4");
    assert.deepEqual(store.calls.byRun, ["run_pad01", "42", "0", "0"]);
  });

  test("removeByRun tolerates a missing file and ignores uploads", (t) => {
    const { artifacts, dir } = setup(t);
    const a1 = artifacts.saveBuffer({ buffer: Buffer.from("1"), mime: "audio/wav", kind: "audio", name: "a1.wav", runId: "run_9", stepId: "s1" });
    fs.unlinkSync(path.join(dir, a1.id + ".wav"));
    const up = artifacts.saveUpload({ buffer: Buffer.from("u"), mime: "audio/wav", name: "up.wav" });

    assert.equal(artifacts.removeByRun("run_9"), 1);
    for (const bogus of [null, undefined, "", 42, {}]) {
      assert.equal(artifacts.removeByRun(bogus), 0);
    }
    // Uploads (runId null) must never be swept by a run deletion.
    assert.equal(artifacts.read(up.id).buffer.toString(), "u");
  });
});

// ---------------------------------------------------------------------------
// contentDisposition

describe("contentDisposition", () => {
  test("inline by default, attachment on download", () => {
    assert.equal(contentDisposition("clip.wav"), 'inline; filename="clip.wav"; filename*=UTF-8\'\'clip.wav');
    assert.equal(
      contentDisposition("clip.wav", { download: true }),
      'attachment; filename="clip.wav"; filename*=UTF-8\'\'clip.wav'
    );
  });

  test("uses an ASCII fallback plus RFC 5987 encoding for unicode names", () => {
    const value = contentDisposition("café.png");
    assert.match(value, /^inline; filename="caf_\.png"; filename\*=UTF-8''caf%C3%A9\.png$/);
  });

  test("cannot be broken out of with quotes or newlines", () => {
    const value = contentDisposition('evil";\r\nX-Injected: yes.png');
    assert.ok(!/[\r\n]/.test(value));
    assert.equal(value.split('"').length - 1, 2, value);
    assert.match(value, /^inline; filename="[^"]+"; filename\*=UTF-8''/);
    assert.equal(contentDisposition(""), 'inline; filename="file"; filename*=UTF-8\'\'file');
  });

  test("never throws on unpaired surrogates in the filename", () => {
    let value;
    assert.doesNotThrow(() => {
      value = contentDisposition("memo\ud800.png");
    });
    assert.equal(value.isWellFormed(), true);
    assert.equal(value, 'inline; filename="memo_.png"; filename*=UTF-8\'\'memo%EF%BF%BD.png');
    const download = contentDisposition("bad\udfffmemo.wav", { download: true });
    assert.equal(download, 'attachment; filename="bad_memo.wav"; filename*=UTF-8\'\'bad%EF%BF%BDmemo.wav');
  });
});

// ---------------------------------------------------------------------------
// factory

describe("createArtifacts", () => {
  test("requires a dataDir and a store", () => {
    const store = createFakeStore();
    assert.throws(() => createArtifacts(), TypeError);
    assert.throws(() => createArtifacts({}), TypeError);
    assert.throws(() => createArtifacts({ dataDir: "" , store }), TypeError);
    assert.throws(() => createArtifacts({ dataDir: os.tmpdir() }), TypeError);
    assert.throws(() => createArtifacts({ dataDir: os.tmpdir(), store: {} }), TypeError);
  });

  test("exports the alias and exposes dir/dataDir", (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-artifacts-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const artifacts = createArtifactStore({ dataDir, store: createFakeStore() });
    assert.equal(artifacts.dataDir, path.resolve(dataDir));
    assert.equal(artifacts.dir, path.join(path.resolve(dataDir), "artifacts"));
    for (const method of ["saveBuffer", "saveUpload", "read", "filePath", "remove", "deleteArtifact", "removeByRun"]) {
      assert.equal(typeof artifacts[method], "function", method);
    }
  });

  test("filePath resolves rows by id or row object and rejects junk", (t) => {
    const { artifacts, dir } = setup(t);
    const saved = artifacts.saveBuffer({ buffer: Buffer.from("x"), mime: "image/webp", kind: "image", name: "a.webp" });
    assert.equal(artifacts.filePath(saved.id), path.join(dir, saved.id + ".webp"));
    assert.equal(artifacts.filePath(saved), path.join(dir, saved.id + ".webp"));
    assert.equal(artifacts.filePath("art_doesnotexist"), null);
    assert.equal(artifacts.filePath("../../etc/passwd"), null);
    assert.equal(artifacts.filePath(null), null);
    assert.equal(artifacts.filePath({ id: "../x", mime: "image/png" }), null);
  });
});

// ---------------------------------------------------------------------------
// real SQLite store round-trip

describe("with the real SQLite store", () => {
  test(
    "artifacts round-trip through src/store.js",
    { skip: typeof createStore !== "function" && "src/store.js is not present" },
    (t) => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-artifacts-real-"));
      const store = createStore({ dbPath: path.join(dataDir, "jackfield.db") });
      t.after(() => {
        try {
          store.close();
        } catch {
          // already closed
        }
        fs.rmSync(dataDir, { recursive: true, force: true });
      });
      const artifacts = createArtifacts({ dataDir, store });

      const wav = Buffer.from("RIFF-real-store-WAVE");
      const audio = artifacts.saveBuffer({
        buffer: wav,
        mime: "audio/wav",
        kind: "audio",
        name: "speech.wav",
        runId: "run_real0001",
        stepId: "speak",
        durationSec: 1.25,
      });
      assert.match(audio.id, /^art_[0-9a-f]{10}$/);
      assert.equal(audio.sha256, sha256(wav));
      assert.equal(audio.bytes, wav.length);
      assert.equal(audio.durationSec, 1.25);
      assert.equal(audio.width, null);
      assert.equal(audio.height, null);
      assert.equal(typeof audio.createdAt, "string");
      assert.ok(audio.createdAt.length > 0);

      const img = artifacts.saveBuffer({
        buffer: Buffer.from("<svg/>"),
        mime: "image/svg+xml",
        kind: "image",
        name: "poster.svg",
        runId: "run_real0001",
        stepId: "poster",
        width: 640,
        height: 480,
      });
      const upload = artifacts.saveUpload({ buffer: Buffer.from("upload bytes"), mime: "audio/mpeg", name: "../../up memo.mp3" });
      assert.equal(upload.kind, "upload");
      assert.equal(upload.name, "up memo.mp3");
      assert.equal(upload.runId, null);
      assert.equal(upload.stepId, null);
      assert.equal(store.getArtifact(upload.id).name, "up memo.mp3");

      assert.deepEqual(store.listArtifactsByRun("run_real0001").map((r) => r.id).sort(), [audio.id, img.id].sort());
      assert.deepEqual(store.listArtifactsByRun(null), []);

      const got = artifacts.read(audio.id);
      assert.deepEqual(got.buffer, wav);
      assert.equal(got.mime, "audio/wav");
      assert.equal(got.name, "speech.wav");
      assert.equal(got.path, path.join(dataDir, "artifacts", audio.id + ".wav"));
      assert.equal(path.isAbsolute(got.path), true);
      assert.equal(fs.existsSync(path.join(artifacts.dir, img.id + ".svg")), true);
      assert.deepEqual(artifacts.read(img.id).buffer, Buffer.from("<svg/>"));

      assert.equal(artifacts.read("art_0000000000"), null);
      assert.equal(artifacts.read("../../etc/passwd"), null);

      assert.equal(artifacts.removeByRun("run_real0001"), 2);
      assert.equal(store.getArtifact(audio.id), null);
      assert.equal(store.getArtifact(img.id), null);
      assert.equal(fs.existsSync(path.join(artifacts.dir, audio.id + ".wav")), false);
      assert.equal(fs.existsSync(path.join(artifacts.dir, img.id + ".svg")), false);
      assert.equal(artifacts.read(upload.id).buffer.toString(), "upload bytes");

      assert.equal(artifacts.remove(upload.id), true);
      assert.equal(store.getArtifact(upload.id), null);
      assert.equal(artifacts.remove(upload.id), false);
      assert.equal(artifacts.read(upload.id), null);
    }
  );

  test(
    "a reopened database stays in sync with files and rejected uploads never touch disk",
    { skip: typeof createStore !== "function" && "src/store.js is not present" },
    (t) => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-artifacts-real-"));
      const dbPath = path.join(dataDir, "jackfield.db");
      const opened = [];
      const openStore = () => {
        const s = createStore({ dbPath });
        opened.push(s);
        return s;
      };
      t.after(() => {
        for (const s of opened) {
          try {
            s.close();
          } catch {
            // already closed
          }
        }
        fs.rmSync(dataDir, { recursive: true, force: true });
      });

      const store = openStore();
      const artifacts = createArtifacts({ dataDir, store });
      const wav = Buffer.from("RIFF....WAVEfmt ");
      const audio = artifacts.saveBuffer({
        buffer: wav,
        mime: "audio/wav",
        kind: "audio",
        name: "speech_1.wav",
        runId: "run_reopen01",
        stepId: "speech_1",
        durationSec: 2.5,
      });
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="768" height="512"/>');
      const image = artifacts.saveBuffer({
        buffer: svg,
        mime: "Image/SVG+XML; charset=utf-8",
        kind: "image",
        name: "poster.svg",
        runId: "run_reopen01",
        stepId: "draw",
        width: 768,
        height: 512,
      });
      const upload = artifacts.saveUpload({ buffer: Buffer.from("memo bytes"), mime: "audio/mpeg", name: "../../Memo (1).mp3" });
      assert.equal(upload.name, "Memo (1).mp3");
      assert.equal(upload.mime, "audio/mpeg");
      assert.equal(upload.path, "artifacts/" + upload.id + ".mp3");

      // Close and reopen with a fresh store and artifacts instance.
      store.close();
      const store2 = openStore();
      const artifacts2 = createArtifacts({ dataDir, store: store2 });
      const gotImage = artifacts2.read(image.id);
      assert.equal(gotImage.mime, "image/svg+xml");
      assert.equal(gotImage.name, "poster.svg");
      assert.equal(gotImage.width, 768);
      assert.equal(gotImage.height, 512);
      assert.equal(gotImage.durationSec, null);
      assert.equal(gotImage.path, path.join(dataDir, "artifacts", image.id + ".svg"));
      assert.deepEqual(gotImage.buffer, svg);
      assert.deepEqual(artifacts2.read(audio.id).buffer, wav);

      assert.equal(artifacts2.removeByRun("run_reopen01"), 2);
      assert.equal(store2.getArtifact(audio.id), null);
      assert.equal(store2.getArtifact(image.id), null);
      assert.equal(fs.existsSync(path.join(dataDir, "artifacts", audio.id + ".wav")), false);
      assert.equal(fs.existsSync(path.join(dataDir, "artifacts", image.id + ".svg")), false);

      // Uploads survive run deletion and can be removed on their own.
      assert.equal(artifacts2.read(upload.id).buffer.toString(), "memo bytes");
      assert.equal(artifacts2.remove(upload.id), true);
      assert.equal(artifacts2.read(upload.id), null);
      assert.deepEqual(listFiles(path.join(dataDir, "artifacts")), []);

      // Rejected uploads never reach the store or create the artifacts directory.
      store2.close();
      const store3 = openStore();
      const freshDir = path.join(dataDir, "fresh");
      const artifacts3 = createArtifacts({ dataDir: freshDir, store: store3 });
      assert.throws(
        () => artifacts3.saveUpload({ buffer: Buffer.from("<script/>"), mime: "text/html", name: "x.html" }),
        (err) => err.status === 415
      );
      assert.throws(
        () => artifacts3.saveUpload({ buffer: Buffer.alloc(MAX_UPLOAD_BYTES + 1), mime: "audio/wav", name: "big.wav" }),
        (err) => err.status === 413
      );
      assert.throws(
        () => artifacts3.saveUpload({ buffer: Buffer.alloc(0), mime: "image/png", name: "empty.png" }),
        (err) => err.status === 400
      );
      assert.equal(store3.listArtifactsByRun("run_any").length, 0);
      assert.equal(fs.existsSync(path.join(freshDir, "artifacts")), false);
    }
  );

  test(
    "blank, structured and numeric run ids never orphan rows in SQLite",
    { skip: typeof createStore !== "function" && "src/store.js is not present" },
    (t) => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jackfield-artifacts-real-"));
      const store = createStore({ dbPath: path.join(dataDir, "jackfield.db") });
      t.after(() => {
        try {
          store.close();
        } catch {
          // already closed
        }
        fs.rmSync(dataDir, { recursive: true, force: true });
      });
      const artifacts = createArtifacts({ dataDir, store });
      const save = (extra) => artifacts.saveBuffer({ buffer: Buffer.from("x"), mime: "audio/wav", kind: "audio", name: "a.wav", ...extra });

      // The store stringifies whatever it is given; without normalization these became
      // "" / "[object Object]" / "true" rows that no removeByRun call could ever match.
      const blank = save({ runId: "", stepId: "  " });
      const object = save({ runId: {}, stepId: true });
      const array = save({ runId: ["run_1"] });
      assert.equal(blank.runId, null);
      assert.equal(blank.stepId, null);
      assert.equal(object.runId, null);
      assert.equal(object.stepId, null);
      assert.equal(array.runId, null);
      assert.deepEqual(store.listArtifactsByRun(""), []);
      assert.deepEqual(store.listArtifactsByRun("[object Object]"), []);
      assert.deepEqual(store.listArtifactsByRun("true"), []);
      assert.deepEqual(store.listArtifactsByRun("run_1"), []);

      // Padded and numeric ids are stored normalized and swept by the same value.
      const padded = save({ runId: "  run_pad02  ", stepId: " step_2 " });
      const numeric = save({ runId: 42, stepId: 7 });
      assert.equal(padded.runId, "run_pad02");
      assert.equal(padded.stepId, "step_2");
      assert.equal(numeric.runId, "42");
      assert.equal(numeric.stepId, "7");
      assert.equal(store.getArtifact(padded.id).runId, "run_pad02");
      assert.equal(artifacts.removeByRun(" run_pad02 "), 1);
      assert.equal(store.getArtifact(padded.id), null);
      assert.equal(fs.existsSync(path.join(artifacts.dir, padded.id + ".wav")), false);
      assert.equal(artifacts.removeByRun(42), 1);
      assert.equal(store.getArtifact(numeric.id), null);
      assert.equal(fs.existsSync(path.join(artifacts.dir, numeric.id + ".wav")), false);

      // The junk-referenced rows survive only as unreferenced artifacts (never as uploads).
      for (const row of [blank, object, array]) {
        assert.equal(store.getArtifact(row.id).runId, null);
        assert.equal(artifacts.read(row.id).buffer.toString(), "x");
        assert.equal(artifacts.remove(row.id), true);
      }
      assert.deepEqual(fs.readdirSync(artifacts.dir), []);
    }
  );
});
