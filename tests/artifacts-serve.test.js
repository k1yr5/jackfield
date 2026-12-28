"use strict";

// SR-003 regression suite: GET /api/artifacts/:id must only ever emit an allowlisted
// image/audio Content-Type, must render only those types inline, and must always carry the
// sandbox CSP + nosniff + same-origin CORP. Anything else is served as an attachment with
// application/octet-stream, whatever the stored mime says and whatever `?download` asks for.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer, get, safeRm, hasRunner } = require("./helpers.js");

const skip = !hasRunner() ? "runner modules are not on main yet" : false;

function baseType(res) {
  return (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
}

describe("artifact serving allowlist (SR-003)", { skip }, () => {
  let srv;
  const saved = {};

  before(async () => {
    srv = await startServer();
    for (const [key, input] of Object.entries({
      html: { buffer: Buffer.from("<script>alert(1)</script>"), mime: "text/html", kind: "artifact", name: "evil.html" },
      js: { buffer: Buffer.from("alert(1)"), mime: "application/javascript", kind: "artifact", name: "evil.js" },
      xhtml: { buffer: Buffer.from("<html/>"), mime: "application/xhtml+xml", kind: "artifact", name: "evil.xhtml" },
      unknownAudio: { buffer: Buffer.from("RIFF"), mime: "audio/x-weird", kind: "audio", name: "odd.bin" },
      aliasJpg: { buffer: Buffer.from([0xff, 0xd8, 0xff]), mime: "image/jpg", kind: "image", name: "photo.jpg" },
      aliasWav: { buffer: Buffer.from("RIFF"), mime: "audio/x-wav", kind: "audio", name: "memo.wav" },
      png: { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mime: "image/png", kind: "image", name: "pic.png" },
      svg: { buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), mime: "image/svg+xml", kind: "image", name: "art.svg" },
      wav: { buffer: Buffer.from("RIFF....WAVE"), mime: "audio/wav", kind: "audio", name: "voice.wav" },
      mp3: { buffer: Buffer.from("ID3"), mime: "audio/mpeg", kind: "audio", name: "voice.mp3" },
    })) {
      saved[key] = srv.app.artifacts.saveBuffer(input);
    }
  });

  after(async () => {
    if (srv) await srv.close();
  });

  it("serves stored script/document types as octet-stream attachments with CORP + sandbox CSP", async () => {
    const expected = {
      html: "<script>alert(1)</script>",
      js: "alert(1)",
      xhtml: "<html/>",
    };
    for (const key of ["html", "js", "xhtml"]) {
      const art = saved[key];
      const res = await get(srv.base, `/api/artifacts/${art.id}`);
      assert.equal(res.status, 200, key);
      assert.equal(baseType(res), "application/octet-stream", `${key} must not echo its stored mime`);
      assert.match(res.headers.get("content-disposition") || "", /^attachment;\s*filename="/, `${key} must download`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
      assert.match(res.headers.get("content-security-policy") || "", /default-src 'none'/);
      assert.match(res.headers.get("content-security-policy") || "", /sandbox/);
      assert.equal(res.text, expected[key], `${key} bytes should round-trip unchanged`);
    }
  });

  it("keeps unknown audio subtypes downloadable, never inline", async () => {
    const art = saved.unknownAudio;
    for (const suffix of ["", "?download=1"]) {
      const res = await get(srv.base, `/api/artifacts/${art.id}${suffix}`);
      assert.equal(res.status, 200);
      assert.equal(baseType(res), "application/octet-stream");
      assert.match(res.headers.get("content-disposition") || "", /^attachment;\s*filename="/);
    }
  });

  it("folds legacy aliases to canonical allowlisted types and renders them inline", async () => {
    const jpg = await get(srv.base, `/api/artifacts/${saved.aliasJpg.id}`);
    assert.equal(baseType(jpg), "image/jpeg");
    assert.match(jpg.headers.get("content-disposition") || "", /^inline;\s*filename="photo\.jpg"/);
    const wav = await get(srv.base, `/api/artifacts/${saved.aliasWav.id}`);
    assert.equal(baseType(wav), "audio/wav");
    assert.match(wav.headers.get("content-disposition") || "", /^inline;\s*filename="memo\.wav"/);
  });

  it("renders allowlisted image and audio inline and switches to attachment on ?download=1", async () => {
    for (const [key, mime, name] of [
      ["png", "image/png", "pic.png"],
      ["svg", "image/svg+xml", "art.svg"],
      ["wav", "audio/wav", "voice.wav"],
      ["mp3", "audio/mpeg", "voice.mp3"],
    ]) {
      const art = saved[key];
      const inline = await get(srv.base, `/api/artifacts/${art.id}`);
      assert.equal(inline.status, 200, key);
      assert.equal(baseType(inline), mime, key);
      assert.match(inline.headers.get("content-disposition") || "", new RegExp(`^inline;\\s*filename="${name.replace(".", "\\.")}"`), key);
      assert.equal(inline.headers.get("cross-origin-resource-policy"), "same-origin", key);
      assert.equal(inline.headers.get("x-content-type-options"), "nosniff", key);
      const dl = await get(srv.base, `/api/artifacts/${art.id}?download=1`);
      assert.equal(baseType(dl), mime, key);
      assert.match(dl.headers.get("content-disposition") || "", /^attachment;/, key);
    }
  });

  it("an uploaded SVG keeps its type and inline disposition; an uploaded unknown audio subtype is downgraded", async () => {
    const svg = await fetch(`${srv.base}/api/uploads?name=x.svg`, {
      method: "POST",
      headers: { "Content-Type": "image/svg+xml" },
      body: "<svg xmlns='http://www.w3.org/2000/svg'/>",
    });
    assert.equal(svg.status, 201);
    const { artifact } = await svg.json();
    const got = await get(srv.base, `/api/artifacts/${artifact.id}`);
    assert.equal(baseType(got), "image/svg+xml");
    assert.match(got.headers.get("content-disposition") || "", /^inline;\s*filename="x\.svg"/);
    assert.equal(got.headers.get("cross-origin-resource-policy"), "same-origin");

    const odd = await fetch(`${srv.base}/api/uploads?name=odd.bin`, {
      method: "POST",
      headers: { "Content-Type": "audio/x-weird" },
      body: Buffer.from("RIFF"),
    });
    assert.equal(odd.status, 201);
    const oddArt = (await odd.json()).artifact;
    const served = await get(srv.base, `/api/artifacts/${oddArt.id}`);
    assert.equal(baseType(served), "application/octet-stream");
    assert.match(served.headers.get("content-disposition") || "", /^attachment;/);
  });
});
