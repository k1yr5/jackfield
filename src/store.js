// SQLite persistence for jackfield (node:sqlite, Node >= 22.5). See docs/SPEC.md §5.
// Synchronous, zero dependencies. All JSON columns are exposed parsed.

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS engines (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  config TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pipelines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  builtin INTEGER NOT NULL DEFAULT 0,
  inputs TEXT NOT NULL DEFAULT '[]',
  steps TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  pipeline_id TEXT NOT NULL,
  pipeline_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  inputs TEXT NOT NULL DEFAULT '{}',
  steps TEXT NOT NULL DEFAULT '[]',
  output TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_pipeline ON runs(pipeline_id);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  step_id TEXT,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  width INTEGER,
  height INTEGER,
  duration_sec REAL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

function newId(prefix) {
  return prefix + crypto.randomBytes(5).toString("hex");
}

function parseJson(text, fallback) {
  if (text === null || text === undefined || text === "") return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function toJson(value) {
  return JSON.stringify(value === undefined ? null : value);
}

// Object-shaped JSON columns (engine config, run inputs) accept records only; arrays, scalars
// and null normalize to {} so readers can rely on the documented shape.
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Optional numeric metrics: absent, empty/whitespace strings, non-finite numbers and non-number
// values (booleans, arrays, objects) become null; 0 is kept and numeric strings are honoured.
function optNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function nowIso() {
  return new Date().toISOString();
}

// Timestamps are ISO-8601 text: optional ones normalize absent, null and empty values to null and
// store anything else as text, so a numeric value can never land in a TEXT timestamp column as an
// SQLite INTEGER (which would break text ordering and comparisons against real ISO stamps).
function optTimestamp(value) {
  if (value === undefined || value === null) return null;
  const text = String(value);
  return text === "" ? null : text;
}

function mapEngine(r) {
  if (!r) return null;
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    url: r.url,
    enabled: Boolean(r.enabled),
    config: parseJson(r.config, {}),
    createdAt: r.created_at,
  };
}

function mapPipeline(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    builtin: Boolean(r.builtin),
    inputs: parseJson(r.inputs, []),
    steps: parseJson(r.steps, []),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapRun(r) {
  if (!r) return null;
  return {
    id: r.id,
    pipelineId: r.pipeline_id,
    pipelineName: r.pipeline_name,
    status: r.status,
    inputs: parseJson(r.inputs, {}),
    steps: parseJson(r.steps, []),
    output: r.output === null || r.output === undefined ? null : parseJson(r.output, null),
    error: r.error === null || r.error === undefined ? null : r.error,
    createdAt: r.created_at,
    startedAt: r.started_at === undefined ? null : r.started_at,
    endedAt: r.ended_at === undefined ? null : r.ended_at,
    durationMs: r.duration_ms === undefined || r.duration_ms === null ? null : r.duration_ms,
  };
}

function mapArtifact(r) {
  if (!r) return null;
  return {
    id: r.id,
    runId: r.run_id === undefined ? null : r.run_id,
    stepId: r.step_id === undefined ? null : r.step_id,
    kind: r.kind,
    mime: r.mime,
    name: r.name,
    path: r.path,
    bytes: r.bytes,
    sha256: r.sha256,
    width: r.width === undefined ? null : r.width,
    height: r.height === undefined ? null : r.height,
    durationSec: r.duration_sec === undefined ? null : r.duration_sec,
    createdAt: r.created_at,
  };
}

function createStore({ dbPath = ":memory:" } = {}) {
  const isMemory = dbPath === ":memory:";
  let db = null;
  let closed = false;

  function openDb() {
    if (!isMemory) {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true, mode: 0o700 });
      // Pre-create the database file with owner-only permissions; SQLite keeps the mode of an
      // existing file. Mode is ignored on Windows, and only applies when the file is created.
      try {
        for (const suffix of ["", "-wal", "-shm"]) {
          fs.closeSync(fs.openSync(dbPath + suffix, "a", 0o600));
        }
      } catch {
        // fall through; DatabaseSync reports the real error below
      }
    }
    const handle = new DatabaseSync(dbPath);
    if (!isMemory) {
      try {
        handle.exec("PRAGMA journal_mode = WAL;");
      } catch {
        // some filesystems refuse WAL; the default journal still works
      }
    }
    handle.exec("PRAGMA foreign_keys = ON;");
    handle.exec("PRAGMA busy_timeout = 5000;");
    handle.exec(SCHEMA);
    if (!isMemory) {
      // WAL/SHM sidecar files are created by SQLite with the default umask; tighten best-effort.
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          fs.chmodSync(dbPath + suffix, 0o600);
        } catch {
          // sidecar not created yet or chmod unsupported on this platform
        }
      }
    }
    return handle;
  }

  db = openDb();

  // Read-modify-write updates run inside one immediate write transaction: another process
  // sharing the database file (e.g. a CLI command next to a running server) cannot commit
  // between our SELECT and UPDATE, so its changes are merged instead of silently overwritten.
  // When the connection already holds a transaction (callers that manage one through _db),
  // the update simply joins it.
  function writeTransaction(fn) {
    if (db.isTransaction) return fn();
    if (typeof db.isTransaction !== "boolean") {
      // Older Node builds lack the isTransaction getter: probe for a caller-managed transaction
      // so nested updates still join it instead of failing on a nested BEGIN.
      try {
        db.exec("BEGIN IMMEDIATE");
        db.exec("ROLLBACK");
      } catch (err) {
        if (/within a transaction/i.test(String(err && err.message))) return fn();
        throw err;
      }
    }
    db.exec("BEGIN IMMEDIATE");
    let result;
    try {
      result = fn();
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // transaction already closed
      }
      throw err;
    }
    try {
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // transaction already closed
      }
      throw err;
    }
    return result;
  }

  // Strictly increasing ISO stamp per table: a new or updated row never lands on (or behind) the
  // latest stamp already stored, so "most recently updated/created first" ordering and change
  // detection stay reliable even when several writes land in the same millisecond. Must be read
  // inside the write transaction (or on the owning connection) so concurrent writers cannot pick
  // the same stamp. Artifact and run rows may carry explicit legacy stamps (free text or bare
  // numeric text) that Date.parse would read as an absurd year; for those tables only plausible
  // stamps near the current time steer the clock, so one odd value cannot drag every later row
  // along with it.
  const STAMP_SKEW_MS = 24 * 60 * 60 * 1000;
  function nextStamp(table, column, { plausibleOnly = false } = {}) {
    const latest = db.prepare(`SELECT MAX(${column}) AS ts FROM ${table}`).get();
    const latestMs = latest && latest.ts ? Date.parse(latest.ts) : NaN;
    const now = Date.now();
    const usable = Number.isFinite(latestMs) && (!plausibleOnly || Math.abs(latestMs - now) < STAMP_SKEW_MS);
    return new Date(usable && latestMs >= now ? latestMs + 1 : now).toISOString();
  }

  const store = {
    // ---------- engines ----------
    listEngines() {
      // rowid keeps registration order when engines are added within the same millisecond.
      return db.prepare("SELECT * FROM engines ORDER BY created_at ASC, rowid ASC").all().map(mapEngine);
    },
    getEngine(id) {
      return mapEngine(db.prepare("SELECT * FROM engines WHERE id = ?").get(String(id)));
    },
    addEngine({ id, kind, name, url = "", config = {}, enabled = true } = {}) {
      // kind is required: without it the row would be persisted with the literal string
      // "undefined", which no caller can ever match against a real engine kind.
      if (typeof kind !== "string" || kind.trim() === "") {
        throw new TypeError("addEngine: kind is required");
      }
      const eid = id || newId("eng_");
      const createdAt = nowIso();
      db.prepare("INSERT INTO engines (id, kind, name, url, enabled, config, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        eid,
        String(kind),
        String(name || kind),
        String(url || ""),
        enabled ? 1 : 0,
        toJson(isRecord(config) ? config : {}),
        createdAt
      );
      return store.getEngine(eid);
    },
    updateEngine(id, patch = {}) {
      return writeTransaction(() => {
        const existing = store.getEngine(id);
        if (!existing) return null;
        const next = {
          name: patch.name !== undefined ? String(patch.name) : existing.name,
          url: patch.url !== undefined ? String(patch.url) : existing.url,
          enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled,
          config: patch.config !== undefined ? (isRecord(patch.config) ? patch.config : {}) : existing.config,
        };
        db.prepare("UPDATE engines SET name = ?, url = ?, enabled = ?, config = ? WHERE id = ?").run(
          next.name,
          next.url,
          next.enabled ? 1 : 0,
          toJson(next.config),
          String(id)
        );
        return store.getEngine(id);
      });
    },
    deleteEngine(id) {
      const res = db.prepare("DELETE FROM engines WHERE id = ?").run(String(id));
      return Number(res.changes) > 0;
    },

    // ---------- pipelines ----------
    listPipelines() {
      // builtin first, then most recently updated. Ties on updated_at are broken by insertion
      // order: builtins seeded together keep their authored order (rowid ASC), while user
      // pipelines created together list newest first (-rowid ASC).
      return db
        .prepare("SELECT * FROM pipelines ORDER BY builtin DESC, updated_at DESC, CASE WHEN builtin = 1 THEN rowid ELSE -rowid END ASC")
        .all()
        .map(mapPipeline);
    },
    getPipeline(id) {
      return mapPipeline(db.prepare("SELECT * FROM pipelines WHERE id = ?").get(String(id)));
    },
    addPipeline({ id, name, description = "", inputs = [], steps = [], builtin = false } = {}) {
      const pid = id || newId("pip_");
      // Stamping and inserting in the same immediate transaction means a concurrent add in
      // another process cannot commit a newer stamp between our read and our insert.
      return writeTransaction(() => {
        const ts = nextStamp("pipelines", "updated_at");
        db.prepare("INSERT INTO pipelines (id, name, description, builtin, inputs, steps, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
          pid,
          String(name || "Untitled pipeline"),
          String(description || ""),
          builtin ? 1 : 0,
          toJson(Array.isArray(inputs) ? inputs : []),
          toJson(Array.isArray(steps) ? steps : []),
          ts,
          ts
        );
        return store.getPipeline(pid);
      });
    },
    updatePipeline(id, patch = {}) {
      return writeTransaction(() => {
        const existing = store.getPipeline(id);
        if (!existing) return null;
        const next = {
          name: patch.name !== undefined ? String(patch.name) : existing.name,
          description: patch.description !== undefined ? String(patch.description) : existing.description,
          builtin: patch.builtin !== undefined ? Boolean(patch.builtin) : existing.builtin,
          inputs: patch.inputs !== undefined ? (Array.isArray(patch.inputs) ? patch.inputs : []) : existing.inputs,
          steps: patch.steps !== undefined ? (Array.isArray(patch.steps) ? patch.steps : []) : existing.steps,
        };
        // updatedAt must move strictly forward — even when add + update land in the same
        // millisecond, or a sibling pipeline was touched in that same millisecond — so change
        // detection and "most recently updated first" ordering stay reliable. The maximum is
        // read inside the write transaction, so two processes can never pick the same stamp.
        const ts = nextStamp("pipelines", "updated_at");
        db.prepare("UPDATE pipelines SET name = ?, description = ?, builtin = ?, inputs = ?, steps = ?, updated_at = ? WHERE id = ?").run(
          next.name,
          next.description,
          next.builtin ? 1 : 0,
          toJson(next.inputs),
          toJson(next.steps),
          ts,
          String(id)
        );
        return store.getPipeline(id);
      });
    },
    deletePipeline(id) {
      const res = db.prepare("DELETE FROM pipelines WHERE id = ?").run(String(id));
      return Number(res.changes) > 0;
    },
    seedIfEmpty(starters = []) {
      // All-or-nothing, and the emptiness check happens inside the write transaction: two
      // connections racing on first start can never both decide the table is empty and seed it
      // twice (the second BEGIN IMMEDIATE waits for the first commit, then sees the rows).
      // A starter that fails to serialize must not leave a half-seeded table behind (a partial
      // table counts as non-empty and would block seeding on the next start).
      // The starters are stamped newest-first at or just before the seeding instant (never in the
      // future), so updated_at DESC keeps their authored order even across a millisecond boundary.
      let added = 0;
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db.prepare("SELECT COUNT(*) AS n FROM pipelines").get();
        if (row && Number(row.n) > 0) {
          db.exec("COMMIT");
          return 0;
        }
        const list = Array.from(starters);
        const base = Date.now();
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          const ts = new Date(base - i).toISOString();
          db.prepare("INSERT INTO pipelines (id, name, description, builtin, inputs, steps, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
            newId("pip_"),
            String(s.name || "Untitled pipeline"),
            String(s.description || ""),
            1,
            toJson(Array.isArray(s.inputs) ? s.inputs : []),
            toJson(Array.isArray(s.steps) ? s.steps : []),
            ts,
            ts
          );
          added += 1;
        }
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // transaction already closed
        }
        throw err;
      }
      return added;
    },

    // ---------- runs ----------
    addRun(run = {}) {
      const id = run.id || newId("run_");
      const explicitCreatedAt = run.createdAt ? String(run.createdAt) : null;
      // Stamp allocation and insert share one immediate transaction so concurrent adds in other
      // processes are stamped strictly after rows that commit before them.
      return writeTransaction(() => {
        const createdAt = explicitCreatedAt ?? nextStamp("runs", "created_at", { plausibleOnly: true });
        db.prepare(
          "INSERT INTO runs (id, pipeline_id, pipeline_name, status, inputs, steps, output, error, created_at, started_at, ended_at, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).run(
          id,
          String(run.pipelineId || ""),
          String(run.pipelineName || ""),
          String(run.status || "queued"),
          toJson(isRecord(run.inputs) ? run.inputs : {}),
          toJson(Array.isArray(run.steps) ? run.steps : []),
          run.output === undefined || run.output === null ? null : toJson(run.output),
          run.error === undefined || run.error === null ? null : String(run.error),
          createdAt,
          optTimestamp(run.startedAt),
          optTimestamp(run.endedAt),
          optNumber(run.durationMs)
        );
        return store.getRun(id);
      });
    },
    updateRun(id, patch = {}) {
      return writeTransaction(() => {
        const existing = store.getRun(id);
        if (!existing) return null;
        const next = { ...existing };
        if (patch.pipelineName !== undefined) next.pipelineName = String(patch.pipelineName);
        if (patch.status !== undefined) next.status = String(patch.status);
        if (patch.inputs !== undefined) next.inputs = isRecord(patch.inputs) ? patch.inputs : {};
        if (patch.steps !== undefined) next.steps = Array.isArray(patch.steps) ? patch.steps : [];
        if (patch.output !== undefined) next.output = patch.output;
        if (patch.error !== undefined) next.error = patch.error === null ? null : String(patch.error);
        if (patch.startedAt !== undefined) next.startedAt = optTimestamp(patch.startedAt);
        if (patch.endedAt !== undefined) next.endedAt = optTimestamp(patch.endedAt);
        if (patch.durationMs !== undefined) next.durationMs = optNumber(patch.durationMs);
        db.prepare(
          "UPDATE runs SET pipeline_name = ?, status = ?, inputs = ?, steps = ?, output = ?, error = ?, started_at = ?, ended_at = ?, duration_ms = ? WHERE id = ?"
        ).run(
          next.pipelineName,
          next.status,
          toJson(next.inputs),
          toJson(next.steps),
          next.output === null || next.output === undefined ? null : toJson(next.output),
          next.error === null || next.error === undefined ? null : String(next.error),
          optTimestamp(next.startedAt),
          optTimestamp(next.endedAt),
          optNumber(next.durationMs),
          String(id)
        );
        return store.getRun(id);
      });
    },
    getRun(id) {
      return mapRun(db.prepare("SELECT * FROM runs WHERE id = ?").get(String(id)));
    },
    listRuns({ limit = 50, pipelineId = null } = {}) {
      // Finite limits are truncated and clamped to 1..500 (a fractional LIMIT bound makes
      // SQLite fail with "datatype mismatch"); anything non-numeric falls back to 50. Only
      // real numbers and non-empty numeric strings count: booleans, arrays and objects (which
      // Number() would happily coerce, e.g. true -> 1) are not limits.
      let raw = NaN;
      if (typeof limit === "number") raw = limit;
      else if (typeof limit === "string" && limit.trim() !== "") raw = Number(limit);
      const lim = Number.isFinite(raw) ? Math.min(500, Math.max(1, Math.trunc(raw))) : 50;
      // rowid DESC keeps newest-first true for runs created within the same millisecond.
      // Any non-null pipelineId is a real filter, including "" (runs recorded without a pipeline).
      const rows =
        pipelineId !== null && pipelineId !== undefined
          ? db.prepare("SELECT * FROM runs WHERE pipeline_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(String(pipelineId), lim)
          : db.prepare("SELECT * FROM runs ORDER BY created_at DESC, rowid DESC LIMIT ?").all(lim);
      return rows.map(mapRun);
    },
    deleteRun(id) {
      const res = db.prepare("DELETE FROM runs WHERE id = ?").run(String(id));
      return Number(res.changes) > 0;
    },

    // ---------- artifacts ----------
    addArtifact(meta = {}) {
      const id = meta.id || newId("art_");
      const explicitCreatedAt = meta.createdAt ? String(meta.createdAt) : null;
      return writeTransaction(() => {
        const createdAt = explicitCreatedAt ?? nextStamp("artifacts", "created_at", { plausibleOnly: true });
        db.prepare(
          "INSERT INTO artifacts (id, run_id, step_id, kind, mime, name, path, bytes, sha256, width, height, duration_sec, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).run(
          id,
          meta.runId === undefined || meta.runId === null ? null : String(meta.runId),
          meta.stepId === undefined || meta.stepId === null ? null : String(meta.stepId),
          String(meta.kind || "file"),
          String(meta.mime || "application/octet-stream"),
          String(meta.name || ""),
          String(meta.path || ""),
          optNumber(meta.bytes) ?? 0,
          String(meta.sha256 || ""),
          optNumber(meta.width),
          optNumber(meta.height),
          optNumber(meta.durationSec),
          createdAt
        );
        return store.getArtifact(id);
      });
    },
    getArtifact(id) {
      return mapArtifact(db.prepare("SELECT * FROM artifacts WHERE id = ?").get(String(id)));
    },
    listArtifactsByRun(runId) {
      return db.prepare("SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at ASC, rowid ASC").all(String(runId)).map(mapArtifact);
    },
    deleteArtifact(id) {
      const res = db.prepare("DELETE FROM artifacts WHERE id = ?").run(String(id));
      return Number(res.changes) > 0;
    },

    // ---------- settings ----------
    getSetting(key) {
      const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(String(key));
      return row ? row.value : null;
    },
    setSetting(key, value) {
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(key), String(value));
      return true;
    },

    // Reopens the connection after close(), keeping the same store object so components
    // holding a reference to it (server, runner, artifacts) can keep working.
    reopen() {
      if (!closed) return false;
      db = openDb();
      closed = false;
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        db.close();
      } catch {
        // ignore double close
      }
    },
    get _db() {
      return db;
    },
  };

  return store;
}

module.exports = { createStore, newId };
