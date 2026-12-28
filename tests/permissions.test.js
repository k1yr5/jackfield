"use strict";

// SR-007: data/artifact directories and files must not be world-readable on POSIX hosts.
// File modes are a no-op on Windows, so the assertions run only on POSIX platforms.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createStore } = require("../src/store.js");
const { createArtifacts } = require("../src/artifacts.js");
const { createJackfield } = require("../src/server.js");

const posixOnly = { skip: process.platform === "win32" ? "POSIX file modes" : false };

function modeOf(target) {
  return fs.statSync(target).mode & 0o777;
}

function withTmp(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jf-perm-"));
  try {
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("store creates its directory 0700 and database files 0600", posixOnly, () => {
  withTmp((root) => {
    const dataDir = path.join(root, "nested", "data");
    const dbPath = path.join(dataDir, "jackfield.db");
    const store = createStore({ dbPath });
    try {
      store.setSetting("probe", "1");
      assert.equal(modeOf(dataDir), 0o700, "data directory");
      assert.equal(modeOf(dbPath), 0o600, "database file");
      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = dbPath + suffix;
        if (fs.existsSync(sidecar)) assert.equal(modeOf(sidecar), 0o600, "database" + suffix);
      }
    } finally {
      store.close();
    }
  });
});

test("artifacts directory is 0700 and stored buffers are 0600", posixOnly, () => {
  withTmp((root) => {
    const dataDir = path.join(root, "data");
    const store = createStore({ dbPath: path.join(dataDir, "jackfield.db") });
    try {
      const artifacts = createArtifacts({ dataDir, store });
      const saved = artifacts.saveBuffer({
        buffer: Buffer.from("RIFF\u0000\u0000\u0000\u0000WAVEfmt ", "latin1"),
        mime: "audio/wav",
        kind: "audio",
        name: "tone.wav",
      });
      const file = path.join(dataDir, saved.path);
      assert.equal(modeOf(path.join(dataDir, "artifacts")), 0o700, "artifacts directory");
      assert.equal(modeOf(file), 0o600, "stored artifact file");
    } finally {
      store.close();
    }
  });
});

test("server data directory is created 0700", posixOnly, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jf-perm-"));
  try {
    const dataDir = path.join(root, "srv", "data");
    const app = createJackfield({ port: 0, demo: true, dataDir });
    try {
      assert.equal(modeOf(dataDir), 0o700, "server data directory");
    } finally {
      await app.stop();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
