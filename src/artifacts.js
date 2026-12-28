"use strict";

// Artifact + upload file storage (docs/SPEC.md §2, §5, §8).
//
// Files live under <dataDir>/artifacts/<id>.<ext>; metadata lives in the store's `artifacts`
// table. All filesystem operations are synchronous (the store is synchronous too).
//
// Public surface:
//   createArtifacts({ dataDir, store }) -> instance (alias: createArtifactStore)
//     saveBuffer({ buffer, mime, kind?, name?, runId?, stepId?, width?, height?, durationSec? })
//         -> stored artifact row (id, path, bytes, sha256, ...); any mime, 64 MB cap (413)
//     saveUpload({ buffer, mime, name }) -> row with kind "upload" (validated: 413 / 415 / 400)
//     read(id) -> { ...row, buffer, mime, name, path } (path = absolute file path) or null
//     filePath(idOrRow) -> absolute path or null
//     remove(id) -> boolean (alias: deleteArtifact)
//     removeByRun(runId) -> number of artifacts removed
//     dir, dataDir
//   Pure helpers: extForMime, normalizeMime, kindForMime, isArtifactId, isAllowedUploadMime,
//   sanitizeName, validateUpload, sha256Hex, contentDisposition, MIME_EXT, ARTIFACT_ID_RE,
//   MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, MAX_ARTIFACT_BYTES, MAX_ARTIFACT_MB, MAX_NAME_CHARS,
//   IMAGE_UPLOAD_MIMES, ARTIFACTS_DIRNAME.
//
// Safety rules:
//   - ids must match /^art_[a-z0-9]{6,32}$/; read/remove/filePath reject anything else before
//     touching the store or the filesystem (path-traversal ids -> null / false).
//   - row.path is only trusted when it resolves inside <dataDir>/artifacts; otherwise the
//     canonical <dataDir>/artifacts/<id>.<ext> path is used.
//   - orphan files or rows without files are tolerated: reads return null, removals succeed.
//   - runId/stepId are stored as non-blank trimmed strings (finite numbers are folded to text);
//     blank or structured values become null, so no row carries a reference removeByRun cannot
//     match (the store would otherwise stringify them to "", "[object Object]" or "true").
//   - sanitized names are well-formed UTF-16 (unpaired surrogates become U+FFFD) and the
//     exported IMAGE_UPLOAD_MIMES set is a read-only view.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ARTIFACTS_DIRNAME = "artifacts";
const MAX_UPLOAD_MB = 20;
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
// Generated artifacts (engine outputs saved through saveBuffer) get a larger hard cap than uploads.
const MAX_ARTIFACT_MB = 64;
const MAX_ARTIFACT_BYTES = MAX_ARTIFACT_MB * 1024 * 1024;
const MAX_NAME_CHARS = 80;
const DEFAULT_NAME = "file";
const ARTIFACT_ID_RE = /^art_[a-z0-9]{6,32}$/;

// Uploads: audio/* plus these image types (SPEC §8). `image/jpg` is not image/jpeg.
// Exposed as a read-only Set view: Object.freeze alone would not stop `.add()` on a Set.
const IMAGE_UPLOAD_MIME_LIST = ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/gif"];

function readOnlySet(values) {
  const target = new Set(values);
  const deny = () => {
    throw new TypeError("image upload mime table is read-only");
  };
  const view = new Proxy(target, {
    get(t, prop) {
      if (prop === "add" || prop === "delete" || prop === "clear") return deny;
      const value = Reflect.get(t, prop, t);
      return typeof value === "function" ? value.bind(t) : value;
    },
  });
  return Object.freeze(view);
}

const IMAGE_UPLOAD_MIMES = readOnlySet(IMAGE_UPLOAD_MIME_LIST);
// Concrete audio/<subtype> only: "audio/*", "audio/", "audio/../x" and "audio/a..b" are rejected.
const AUDIO_MIME_RE = /^audio\/(?!.*\.\.)[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;

// mime -> file extension for stored artifacts. Unknown mimes store as ".bin".
const MIME_EXT = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/gif": "gif",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/vnd.wave": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/opus": "opus",
  "audio/pcm": "pcm",
  "audio/l16": "pcm",
});

const CONTROL_OR_FORMAT_RE = /[\p{Cc}\p{Cf}]/gu;
const UNSAFE_FILENAME_CHARS_RE = /[<>:"/\\|?*;`]/g;
const RESERVED_WINDOWS_NAME_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const SIMPLE_EXT_RE = /^\.[A-Za-z0-9]{1,12}$/;
// read() treats these filesystem failures as "no readable file behind the row" (orphan row):
// missing path parts, directories instead of files, and names the OS refuses outright.
const ORPHAN_READ_CODES = new Set(["ENOENT", "ENOTDIR", "EISDIR", "ENAMETOOLONG", "ELOOP", "ERR_INVALID_ARG_VALUE"]);

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** Lowercase mime without parameters: "Audio/WAV; codecs=1" -> "audio/wav". */
function normalizeMime(mime) {
  if (typeof mime !== "string") return "";
  return mime.split(";")[0].trim().toLowerCase();
}

function extForMime(mime) {
  const m = normalizeMime(mime);
  return hasOwn(MIME_EXT, m) ? MIME_EXT[m] : "bin";
}

function kindForMime(mime) {
  const m = normalizeMime(mime);
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  return "artifact";
}

function isAllowedUploadMime(mime) {
  const m = normalizeMime(mime);
  return IMAGE_UPLOAD_MIMES.has(m) || AUDIO_MIME_RE.test(m);
}

function isArtifactId(id) {
  return typeof id === "string" && ARTIFACT_ID_RE.test(id);
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function toBuffer(value, label) {
  if (Buffer.isBuffer(value)) return value;
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  throw new TypeError((label || "value") + " must be a Buffer");
}

function finiteOrNull(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Normalize a run/step reference. Non-blank strings are trimmed; finite numbers are folded to
 * text (mirroring the store's String() coercion); everything else (blank strings, booleans,
 * objects, arrays, NaN) becomes null. Blank ids used to be stored as "" or "[object Object]",
 * which removeByRun can never match, so those rows and their files leaked forever.
 */
function refOrNull(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function truncateCodePoints(str, max) {
  const chars = Array.from(str);
  if (chars.length <= max) return str;
  return chars.slice(0, max).join("");
}

function cleanName(name) {
  let s = typeof name === "string" ? name : name === null || name === undefined ? "" : String(name);
  // Unpaired surrogates become U+FFFD first: the result must be well-formed UTF-16 so it can
  // be JSON-encoded, stored in SQLite and passed to encodeURIComponent without throwing.
  s = s.toWellFormed().normalize("NFC");
  s = s.replace(CONTROL_OR_FORMAT_RE, "");

  // Keep only the final path segment, whatever the separator or platform.
  const segments = s.split(/[\\/]+/).filter((part) => part.length > 0);
  s = segments.length > 0 ? segments[segments.length - 1] : "";

  s = s.replace(UNSAFE_FILENAME_CHARS_RE, "");
  s = s.replace(/\.{2,}/g, "."); // no ".." anywhere
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/^[.\s]+|[.\s]+$/g, ""); // no leading/trailing dots or spaces
  if (!s) return "";

  // Split off a simple extension so truncation keeps it.
  const dot = s.lastIndexOf(".");
  let base = s;
  let ext = "";
  if (dot > 0) {
    const candidate = s.slice(dot);
    if (SIMPLE_EXT_RE.test(candidate)) {
      base = s.slice(0, dot);
      ext = candidate;
    }
  }
  base = base.replace(/[.\s]+$/g, "");
  if (!base) base = DEFAULT_NAME;

  // Test the first dot-separated segment too ("CON.tar.gz" is reserved on Windows) and do it
  // before truncation, so the "_" prefix is counted against the 80-character limit. Windows
  // ignores trailing dots/spaces in a name component, so "con .tar.gz" is as reserved as
  // "con.tar.gz": trim the segment before comparing.
  const firstSegment = (text) => text.split(".")[0].replace(/[.\s]+$/g, "");
  if (RESERVED_WINDOWS_NAME_RE.test(firstSegment(base))) base = "_" + base;

  const total = Array.from(base).length + Array.from(ext).length;
  if (total > MAX_NAME_CHARS) {
    const budget = Math.max(1, MAX_NAME_CHARS - Array.from(ext).length);
    base = truncateCodePoints(base, budget).replace(/[.\s]+$/g, "");
    if (!base) base = DEFAULT_NAME;
  }

  const out = (base + ext).replace(/^[.\s]+|[.\s]+$/g, "");
  if (!out || out === "." || out === "..") return "";
  if (RESERVED_WINDOWS_NAME_RE.test(firstSegment(out))) return "_" + out;
  return out;
}

/**
 * Make a filename safe for storage metadata and Content-Disposition headers.
 * Strips directories (both separators), control/format characters, traversal dots and
 * unsafe punctuation; keeps unicode letters; limits to 80 code points (keeping a simple
 * extension when possible). Falls back to `fallback` when nothing usable remains, cleaned
 * by the same rules (so a caller-supplied fallback can never smuggle in separators, control
 * characters or more than 80 code points); a fallback that cleans to nothing becomes "file".
 */
function sanitizeName(name, fallback) {
  const cleaned = cleanName(name);
  if (cleaned) return cleaned;
  const fbSource = typeof fallback === "string" && fallback.length > 0 ? fallback : DEFAULT_NAME;
  return cleanName(fbSource) || DEFAULT_NAME;
}

/**
 * Validate upload metadata per SPEC §8: allowed mimes (audio/*, image/png|jpeg|webp|svg+xml|gif)
 * and the 20 MB cap. Throws an Error with `.status` 415 (type), 413 (too large) or 400 (empty /
 * invalid metadata). Returns the normalized `{ mime, size, name }`.
 */
function validateUpload(input) {
  const opts = input && typeof input === "object" ? input : {};
  const mime = normalizeMime(opts.mime !== undefined ? opts.mime : opts.contentType);

  let size = opts.size;
  if (size === undefined && opts.bytes !== undefined) {
    if (typeof opts.bytes === "number") size = opts.bytes;
    else if (opts.bytes instanceof ArrayBuffer) size = opts.bytes.byteLength;
    else if (ArrayBuffer.isView(opts.bytes)) size = opts.bytes.byteLength;
  }
  // Accept numeric strings ("123") but nothing stranger.
  if (typeof size === "string" && /^\d+$/.test(size.trim())) size = Number(size.trim());

  if (!mime) throw httpError(415, "Missing file type.");
  if (!isAllowedUploadMime(mime)) {
    throw httpError(
      415,
      "Unsupported file type. Allowed: audio/*, image/png, image/jpeg, image/webp, image/svg+xml, image/gif."
    );
  }
  if (typeof size !== "number" || !Number.isFinite(size) || !Number.isInteger(size) || size < 0) {
    throw httpError(400, "Missing or invalid file size.");
  }
  if (size === 0) throw httpError(400, "File is empty.");
  if (size > MAX_UPLOAD_BYTES) {
    throw httpError(413, "File is too large (max " + MAX_UPLOAD_MB + " MB).");
  }

  return { mime, size, name: sanitizeName(opts.name, "upload." + extForMime(mime)) };
}

/** Content-Disposition value for GET /api/artifacts/:id (inline by default, attachment on download). */
function contentDisposition(name, options) {
  const download = !!(options && options.download);
  const safe = sanitizeName(name, DEFAULT_NAME);
  const ascii = safe.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_") || DEFAULT_NAME;
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return (download ? "attachment" : "inline") + '; filename="' + ascii + "\"; filename*=UTF-8''" + encoded;
}

function createArtifacts(options) {
  const opts = options && typeof options === "object" ? options : {};
  if (typeof opts.dataDir !== "string" || opts.dataDir.trim() === "") {
    throw new TypeError("createArtifacts: dataDir is required");
  }
  const store = opts.store;
  if (
    !store ||
    typeof store.addArtifact !== "function" ||
    typeof store.getArtifact !== "function" ||
    typeof store.deleteArtifact !== "function"
  ) {
    throw new TypeError("createArtifacts: store with addArtifact/getArtifact/deleteArtifact is required");
  }

  const root = path.resolve(opts.dataDir);
  const dir = path.join(root, ARTIFACTS_DIRNAME);
  const dirPrefix = dir.endsWith(path.sep) ? dir : dir + path.sep;

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  function newId() {
    for (let i = 0; i < 8; i++) {
      const id = "art_" + crypto.randomBytes(5).toString("hex");
      if (!store.getArtifact(id)) return id;
    }
    // Practically unreachable; a longer random id still matches ARTIFACT_ID_RE.
    return "art_" + crypto.randomBytes(12).toString("hex");
  }

  function canonicalPath(id, mime) {
    return path.join(dir, id + "." + extForMime(mime));
  }

  // Resolve a stored row's file path, never leaving <dataDir>/artifacts. Paths containing a NUL
  // byte can never name a file, so they are ignored like an empty path (canonical fallback).
  function resolveRowPath(row) {
    const fallback = canonicalPath(row.id, row.mime);
    if (typeof row.path !== "string" || row.path === "" || row.path.includes("\u0000")) return fallback;
    const candidate = path.isAbsolute(row.path) ? path.resolve(row.path) : path.resolve(root, row.path);
    if (!candidate.startsWith(dirPrefix)) return fallback;
    return candidate;
  }

  function saveBuffer(input) {
    const o = input && typeof input === "object" ? input : {};
    const buffer = toBuffer(o.buffer, "saveBuffer: buffer");
    if (buffer.length > MAX_ARTIFACT_BYTES) {
      throw httpError(413, "Artifact is too large (max " + MAX_ARTIFACT_MB + " MB).");
    }
    const mime = normalizeMime(o.mime) || "application/octet-stream";
    const ext = extForMime(mime);
    const kind = typeof o.kind === "string" && o.kind.trim() !== "" ? o.kind.trim() : kindForMime(mime);
    const name = sanitizeName(o.name, kind + "." + ext);
    const id = newId();
    const rel = ARTIFACTS_DIRNAME + "/" + id + "." + ext;
    const abs = path.join(dir, id + "." + ext);
    const sha256 = sha256Hex(buffer);

    ensureDir();
    const tmp = abs + ".tmp";
    try {
      fs.writeFileSync(tmp, buffer, { mode: 0o600 });
      fs.renameSync(tmp, abs);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // nothing to clean up
      }
      throw err;
    }

    let row;
    try {
      row = store.addArtifact({
        id,
        runId: refOrNull(o.runId),
        stepId: refOrNull(o.stepId),
        kind,
        mime,
        name,
        path: rel,
        bytes: buffer.length,
        sha256,
        width: finiteOrNull(o.width),
        height: finiteOrNull(o.height),
        durationSec: finiteOrNull(o.durationSec),
      });
      if (!row || typeof row !== "object") throw new Error("store.addArtifact did not return a record");
    } catch (err) {
      try {
        fs.unlinkSync(abs);
      } catch {
        // orphan cleanup is best effort
      }
      throw err;
    }
    return row;
  }

  function saveUpload(input) {
    const o = input && typeof input === "object" ? input : {};
    const buffer = toBuffer(o.buffer, "saveUpload: buffer");
    const checked = validateUpload({ mime: o.mime, size: buffer.length, name: o.name });
    return saveBuffer({
      buffer,
      mime: checked.mime,
      kind: "upload",
      name: checked.name,
      runId: null,
      stepId: null,
    });
  }

  function read(id) {
    if (!isArtifactId(id)) return null;
    const row = store.getArtifact(id);
    if (!row) return null;
    const abs = resolveRowPath(row);
    let buffer;
    try {
      buffer = fs.readFileSync(abs);
    } catch (err) {
      if (err && ORPHAN_READ_CODES.has(err.code)) return null;
      throw err;
    }
    const mime = normalizeMime(row.mime) || "application/octet-stream";
    const name =
      typeof row.name === "string" && row.name !== "" ? row.name : row.id + "." + extForMime(mime);
    return Object.assign({}, row, { buffer, mime, name, path: abs });
  }

  function filePath(idOrRow) {
    if (typeof idOrRow === "string") {
      if (!isArtifactId(idOrRow)) return null;
      const row = store.getArtifact(idOrRow);
      return row ? resolveRowPath(row) : null;
    }
    if (idOrRow && typeof idOrRow === "object" && isArtifactId(idOrRow.id)) {
      return resolveRowPath(idOrRow);
    }
    return null;
  }

  function unlinkQuiet(abs) {
    try {
      fs.unlinkSync(abs);
    } catch {
      // Orphan files are tolerated; deletion never fails because a file is already gone.
    }
  }

  function remove(id) {
    if (!isArtifactId(id)) return false;
    const row = store.getArtifact(id);
    if (!row) return false;
    const abs = resolveRowPath(row);
    store.deleteArtifact(id);
    unlinkQuiet(abs);
    return true;
  }

  function removeByRun(runId) {
    // Uploads carry runId null: never treat a missing run id as "all uploads". A numeric or
    // space-padded id is normalized the same way saveBuffer stores it.
    const ref = refOrNull(runId);
    if (ref === null) return 0;
    if (typeof store.listArtifactsByRun !== "function") {
      throw new TypeError("removeByRun: store.listArtifactsByRun is required");
    }
    const rows = store.listArtifactsByRun(ref) || [];
    let removed = 0;
    for (const row of rows) {
      if (!row || !isArtifactId(row.id)) continue;
      const abs = resolveRowPath(row);
      store.deleteArtifact(row.id);
      unlinkQuiet(abs);
      removed++;
    }
    return removed;
  }

  return {
    dataDir: root,
    dir,
    saveBuffer,
    saveUpload,
    read,
    filePath,
    remove,
    deleteArtifact: remove,
    removeByRun,
  };
}

module.exports = {
  createArtifacts,
  createArtifactStore: createArtifacts,
  ARTIFACTS_DIRNAME,
  ARTIFACT_ID_RE,
  MAX_UPLOAD_MB,
  MAX_UPLOAD_BYTES,
  MAX_ARTIFACT_MB,
  MAX_ARTIFACT_BYTES,
  MAX_NAME_CHARS,
  IMAGE_UPLOAD_MIMES,
  MIME_EXT,
  normalizeMime,
  extForMime,
  kindForMime,
  isArtifactId,
  isAllowedUploadMime,
  isAllowedMime: isAllowedUploadMime,
  sanitizeName,
  validateUpload,
  sha256Hex,
  contentDisposition,
  httpError,
};
