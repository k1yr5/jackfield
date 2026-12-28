# jackfield threat model

Honest security posture for jackfield v0.1.x: what we protect, who we protect it from, where the
trust boundaries are, and what we deliberately do **not** defend against.

This document is normative for the code in `src/`. Where a control is described as *specified*
it is part of the engineering contract (`docs/SPEC.md` §8) and is verified in review as the
corresponding file lands; findings and gaps are tracked in the security review notes for each
shift.

Review status at the time of writing (commit `0e2e738`, eighth review pass): `src/server.js`,
`src/cli.js`, `src/artifacts.js`, `src/store.js`, `src/engines/http.js`, `src/engines/registry.js`,
all six engine adapters (`registry.js`, `ollama.js`, `openai.js`, `audio.js`, `comfyui.js`,
`a1111.js`), the runner (`src/runner.js`, `src/template.js`), the demo engines (`src/demo.js`),
the static shell (`src/ui/index.html`, `src/ui/app.css`) and the packaging files are on `main`
and have been reviewed. Fixed and verified: `SR-001` (opaque session cookie), `SR-004`
(`?token=` restricted to GET/HEAD), `SR-005` (token page renders with its own CSP), `SR-006`
(malformed percent-encoding answers 404, not 500), `SR-007` (data/artifact directories are
created `0700`, artifact files and the SQLite database with its WAL/SHM sidecars are `0600` on
POSIX, `09cd715`), `SR-008` (`saveBuffer` rejects generated artifacts over 64 MB,
`src/artifacts.js`), `SR-011` (the audio adapter routes every request through `http.js`, so
redirects are rejected and response caps apply), `SR-012` (the ComfyUI/A1111 `localFetch`
fallbacks were removed in `51585b1`; every request in both adapters now goes through `http.js`),
`SR-003` (artifact responses serve only an allow-listed image/audio type inline, everything else
as `application/octet-stream` + `attachment`, with `Cross-Origin-Resource-Policy: same-origin`,
`9f1e5bc`) and `SR-014` (the runner caps engine text at 100,000 characters and model names at 80
characters, and clamps engine-returned image dimensions/seed, `0bac8b2`). `SR-013` is fixed at
the adapter layer: ComfyUI derives the image type from magic bytes and accepts only PNG/JPEG/GIF/
WebP (`1e29f6d`), and `speak()` folds known audio types onto a canonical allowlist, sniffs
missing/generic types and rejects explicit non-audio replies (`00c8ca8`). `SR-009` is fixed
(`904b4b3`): the container healthcheck probes `/api/healthz` from Node with the token read from
`JACKFIELD_TOKEN` (never on a command line), the image creates `/data` with mode `0700`, and
`scripts/install.sh` passes `--https-only` to GNU wget; the residual is that there is still no
checksum/signature verification (TOFU on `raw.githubusercontent.com`) and BusyBox wget has no
`--https-only`. Still open: `SR-002`
(engine response caps in `http.js` are enforced only after the whole body is buffered; all
adapters inherit this), the residual of `SR-013` (`runner.js` still stores `result.mime`
unconstrained and `artifacts.saveBuffer` accepts any mime — no shipped adapter can now produce a
non-image/non-audio mime and the serving allow-list makes an unexpected type a download, so this
is defense in depth), and `SR-010`: **`src/ui/app.js` is still not on `main`** — `src/ui/bundle.js`
ships `js` of length 0, `/assets/app.js` is an empty 200, so the browser UI has no behaviour and
every rendering claim in §4.4 remains unverified until that file lands and is reviewed. Details
and line references are in the review notes (`security-findings.md`).

Re-checked at `0e2e738` (after `ea814cc`, `a4d58b4`, `904b4b3`..`0e2e738`): `SR-002` is still
open exactly as described (`src/engines/http.js` `res.text()` / `res.arrayBuffer()` before the
cap check; `redirect: "error"` and the 50 ms timeout floor unchanged). `SR-010` is still open:
`src/ui/app.js` has never been committed and `src/ui/bundle.js` still exports `js` of length 0.
`SR-009` is fixed as described above (residual: no checksum verification). The newer commits
only tightened input handling: `audio.js` rejects a missing, wrong-scheme or malformed engine
URL before any request, the Ollama/OpenAI adapters report empty HTTP replies as short errors
using `safeUrl()`, `server.js` allows STT `language` up to 80 characters (still a bounded
`optString`), `demo.js` markdown cleanup uses bounded single-pass regexes over already-capped
text, and the UI wording/icon changes are static HTML/SVG with no script.

Re-checked at `d12d0f5` (after `ab07d6d`, `b0ea31c`, `290ac0f`, `d12d0f5`): the open items above
are unchanged — `http.js` still buffers with `res.text()` / `res.arrayBuffer()` before applying
its caps, `src/ui/bundle.js` still ships `js` of length 0 and `src/ui/app.js` is still absent,
and `SR-009` / the `SR-013` residual are untouched. The newer commits only tightened input
handling: `audio.js` `normalizeMime` accepts a plain `type/subtype` token pair and falls back on
control characters or anything else, the Ollama/OpenAI `timeoutFor` helpers ignore non-numeric
values instead of coercing them, the server applies text defaults for empty optional inputs,
answers `GET /api/engines/discover` with 405 + `Allow: POST`, and builds `inputPreview` from the
artifact name alone; `demo.js` added only bounded, anchored reply-routing regexes.

## 1. What jackfield is (and is not)

jackfield is a single-user, local-first HTTP workbench on Node.js >= 22.5 with zero npm
dependencies. It stores engines, pipelines, runs and artifacts in a SQLite file plus a
`artifacts/` directory under `--data`, and talks HTTP to engine endpoints on loopback or wherever
the operator points them. It has no accounts, no cloud component, no telemetry and no outbound
connection except to configured engine URLs and the fixed localhost discovery probe list.

Consequences that shape the whole model:

- **The token is admin.** Anything that can authenticate to the HTTP API can change engine URLs
  (and therefore make the server fetch arbitrary HTTP endpoints), run pipelines, read every run
  and artifact, and delete data. There is no separate "read-only" or "configure engines" scope.
- **There is no security boundary inside one jackfield instance** between people who share a
  token or a browser profile. Multi-user isolation is a non-goal.
- **The server is not a sandbox for models or engines.** Engine processes, model weights and
  whatever an engine does with prompts are outside jackfield's control.

## 2. Assets

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Prompts, system prompts, pipeline definitions, text inputs | SQLite `pipelines` / `runs` tables | Private user content; can contain pasted secrets or personal text |
| Uploaded audio and images | `<data>/artifacts/<id>.<ext>`, SQLite `artifacts` rows | Private voice memos, photos, documents |
| Run outputs and artifacts (text, WAV, PNG, SVG, …) | SQLite `runs` / `artifacts`, `artifacts/` dir | Engine outputs derived from the above; transcripts can be sensitive |
| Engine configuration: URLs, names, `config` (including ComfyUI `workflowJson`), cached model lists | SQLite `engines` table, `/api/engines`, `/api/state` | Describes the local network; config can contain private workflow JSON |
| Run history (inputs, step records, errors, previews) | SQLite `runs` table, `/api/runs*`, `/api/stream` | Reveals what the user has been doing |
| The shared token / session cookie | CLI flag or env, `jf_token` cookie, `?token=` login URL | Grants full admin over the instance |
| Local engine services (Ollama, whisper, TTS, ComfyUI, A1111) | Loopback ports; may be unauthenticated | jackfield is read-only toward them; reaching them is a capability |
| The data directory itself | `--data` (default `./jackfield-data`) | Database + artifacts; file permissions are the only at-rest protection |

## 3. Actors and assumptions

| Actor | Capability | In scope? |
| --- | --- | --- |
| Random internet client | Can reach the host only if the operator binds to a non-loopback address or publishes a port | Yes, when exposed |
| LAN attacker | Same, once the port is reachable from the LAN | Yes, when exposed |
| Malicious web page open in the user's browser | Can send cross-origin requests to `127.0.0.1` / `localhost`, attempt DNS rebinding, CSRF form posts, top-level navigations | Yes — the main reason for the Host guard, `SameSite=Strict`, CSP and no CORS |
| Compromised or hostile engine endpoint | Returns arbitrary status codes, headers, sizes and bodies to the server (e.g. a ComfyUI or TTS endpoint that streams a huge body, answers with `text/html`, or redirects elsewhere) | Yes — engines are semi-trusted at best |
| Other local users on the same machine | Can read world-readable files, see command lines, connect to loopback ports | Partly — loopback has no auth unless `--token` is set; file modes matter |
| Operator making a mistake | `--host 0.0.0.0`, pasting the token URL into a chat or bug report, running with `--data` in a shared directory | Yes — the CLI should make the safe path the default and the risky path explicit |
| The user's own engines and models | Receive every prompt, upload and input the user sends through them; can log or leak it | Not defended — out of scope by design |

## 4. Trust boundaries and controls

### 4.1 Network exposure: loopback by default

- Default bind is `127.0.0.1:4340`. `--host` / `JACKFIELD_HOST` can change it.
- Binding to a non-loopback address **requires** a token: if none is supplied, the CLI creates a
  random one (`crypto.randomBytes(18).toString("base64url")`), prints the full
  `/?token=...` URL once, and never echoes the token again. `--token` / `JACKFIELD_TOKEN` are
  never echoed in the banner.
- The token is enforced whenever it is set, even on loopback (so a laptop shared with others can
  still be protected).
- `server.maxConnections = 256`, `headersTimeout = 20 s`, `requestTimeout = 30 s`; SSE clients
  are capped at 24 (further connections get `503` + `Retry-After: 5`). JSON bodies are capped at
  512 KB (`413`).
- Putting raw HTTP on a LAN or the internet is not supported; there is no TLS (see §6). Use an
  SSH tunnel or a TLS reverse proxy, and keep the token in `JACKFIELD_TOKEN` or a protected env
  file rather than on the command line (other local users can read `ps` output).

### 4.2 Host header guard (token-less loopback mode)

A browser tricked by a malicious page can send requests to `127.0.0.1:4340`; the `Host` header
is the line of defence against DNS rebinding and "localhost is a different origin" mistakes.

- In token-less mode the `Host` header must be `localhost`, `*.localhost`, `127.x.x.x`,
  `[::1]`, the bound host, or this machine's hostname (port ignored); anything else → `403`,
  including on `/` and `/api/healthz`.
- A missing or malformed `Host` is treated as foreign (`403`), never as "allowed".
- The guard is not a substitute for the token: with a token set, the token is checked on every
  route, including `/`, `/assets/*`, `/api/healthz` and `/api/artifacts/*` (checked before any
  `405`/`404` logic).
- The server never sends CORS headers, never emits `Access-Control-Allow-Origin`, and rejects
  cross-site state changes through `SameSite=Strict` on the cookie plus the absence of any
  ambient credential other than that cookie.

### 4.3 Token gate and session cookie

- Accepted credentials: `jf_token` cookie, `X-Jackfield-Token: <token>` header,
  `Authorization: Bearer <token>`, or `?token=<token>` on a GET.
- `?token=` is accepted only on `GET`/`HEAD`. On a valid exchange the server answers with
  `Set-Cookie: jf_token=<opaque value>; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` and
  `303` to the same URL with the token removed. The cookie value is an opaque session handle
  derived server-side (`HMAC-SHA256("jackfield-cookie-v1", token)`), never the shared secret
  itself; a cookie carrying the raw token is rejected. The value is stable for a given token, so
  rotating the token invalidates every session. `?token=` on any other method is ignored (the
  request is unauthenticated unless a header, Bearer or cookie authenticates it), so the secret
  is never used for state-changing URLs. The redirect target is always a same-origin relative
  path (no scheme, no `//host`), so `?token=` cannot be turned into an open redirect. A wrong
  token sets no cookie and returns `401`. Error bodies never echo the token or request headers.
- Token comparison uses `crypto.timingSafeEqual` on equal-length digests so invalid tokens do
  not leak length or prefix information through timing.
- The token is **not** marked `Secure` by default because the default deployment is plain HTTP
  on loopback. Behind a TLS reverse proxy that terminates TLS, add `Secure` at the proxy or
  keep the token in an `X-Jackfield-Token` header sent by trusted clients.
- The token in a URL can be retained in shell history, browser history, proxy logs or logs of an
  intermediate. The login URL is printed once by the CLI for remote binds; treat it as a
  secret, and rotate the token by restarting with a new one. The UI never writes the token into
  `localStorage`, and `Referrer-Policy: no-referrer` keeps it out of `Referer` headers.
- There is no login rate limit, lockout or audit log: the token has 144 bits of entropy and the
  API is local, so online guessing is not a realistic threat; per-IP throttling would add state
  and failure modes without protecting anything that the token does not already protect.

### 4.4 Browser-side protections in the UI

*Status at `6c3be51`: `src/ui/app.js` is still not on `main` (`src/ui/bundle.js` ships `js` of
length 0, `/assets/app.js` is an empty 200, qa-api F-04), so the page has no client-side
behaviour on `main` and the rendering rules below remain the contract to verify when that file
lands.*

- Every dynamic value — pipeline names, step titles, prompts, engine names, engine kinds, model
  names returned by engines, run outputs, error messages, artifact names, upload filenames — is
  inserted with `textContent` or DOM node APIs. No `innerHTML` / `outerHTML` / `insertAdjacentHTML`
  / `document.write` with server or engine data, no `eval` or `new Function`.
- CSP on the app page: `default-src 'self'; frame-ancestors 'none'` (no `unsafe-eval`, no
  external scripts, styles, fonts or images, no CDN), `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, no `X-Powered-By`. `connect-src`
  allows only `'self'` (the SSE stream is same-origin); `media-src` allows only `'self'` and
  `img-src` allows `'self' data:`. There is no `blob:` source, so previews must be built from
  `data:` URLs or same-origin `/api/artifacts/:id` URLs. Whether the script honours these rules
  is pending `src/ui/app.js` landing on `main` (SR-010); the CSP and headers themselves are in
  place in `src/server.js`.
- The only HTML the server sends is the static app shell and static asset files from the bundle;
  `/api/*` is JSON, errors included.

### 4.5 Uploads

- `POST /api/uploads?name=<filename>` takes the raw request body with the file's `Content-Type`.
  Allowed types: `audio/*` with a concrete, syntactically valid subtype, and `image/png`,
  `image/jpeg`, `image/webp`, `image/svg+xml`, `image/gif`. Anything else → `415`.
- Body size is capped at 20 MB (`413`) while streaming; the server does not buffer an unbounded
  body. Zero-byte uploads → `400`.
- File names are sanitized before they are stored or echoed in headers: directories stripped,
  control/format characters removed, `..` collapsed, Windows reserved device names prefixed,
  length capped at 80 code points (`src/artifacts.js` `sanitizeName`). Artifact ids are
  assigned by the server as `art_[a-f0-9]{10}`; any id not matching `^art_[a-z0-9]{6,32}$` is
  rejected before touching the store or filesystem, and stored paths are only trusted inside
  `<data>/artifacts/` (no path traversal via ids or rows).
- The declared `Content-Type` is client-controlled. It is normalized and checked against the
  allow-list, but content is not sniffed or re-encoded. Uploads are therefore served back as
  `image/*` / `audio/*` bytes with `nosniff` and a sandboxing CSP on artifact responses (see
  §4.6), never as HTML.
- SVG uploads are accepted because the UI displays them in `<img>` (which does not run scripts);
  opening an artifact URL directly is covered by the artifact response policy below (`sandbox`
  CSP, so even a directly opened SVG cannot run script in the app origin).

### 4.6 Artifact responses (`GET /api/artifacts/:id`)

Artifacts come from uploads, engines and built-in demo outputs. Uploaded types are restricted by
the allow-list (§4.5) and each shipped adapter now constrains what it reports as the mime of a
generated artifact: ComfyUI sniffs PNG/JPEG/GIF/WebP magic bytes and never passes through
`image/svg+xml` or other declared types (`1e29f6d`), and the TTS adapter folds known audio types
onto a canonical allowlist, sniffs generic replies and rejects explicit non-audio replies
(`00c8ca8`). The demo engines emit WAV audio and SVG posters by design; the runner still stores
`result.mime` unconstrained and `artifacts.saveBuffer` accepts any mime, so the serving layer
must not trust the stored type. Serving generated bytes inline with a script-capable or
unexpected stored type on the app origin would be stored XSS if a user opens the URL directly.

Controls (in place in `src/server.js:40-62,806-824`, `SR-003` fixed in `9f1e5bc`, verified):

- Artifact responses carry `Content-Security-Policy: default-src 'none'; style-src
  'unsafe-inline'; sandbox`, `X-Content-Type-Options: nosniff` and
  `Cross-Origin-Resource-Policy: same-origin`, so a directly opened SVG or any other artifact is
  sandboxed and cannot run script in the app origin.
- The served `Content-Type` is never the raw stored mime: `servedArtifactMime()` folds
  `image/jpg`, `audio/x-wav` and `audio/wave` onto canonical types, returns a type only from the
  allow-list (PNG, JPEG, WebP, GIF, SVG, WAV/MP3/OGG/WebM/FLAC/MP4/AAC/Opus/PCM) and maps
  everything else — `text/html`, `application/xhtml+xml`, `text/xml`,
  `application/javascript`, unknown media — to `application/octet-stream`.
- `Content-Disposition: inline` only for allow-listed `image/*` and `audio/*`; every other stored
  type is served as `application/octet-stream` with `Content-Disposition: attachment`, and
  `?download=1` always forces `attachment`. Artifact names are ASCII-folded for the quoted
  `filename` parameter.
- Artifact routes require authentication whenever a token is configured (the token check runs
  before routing, so `/api/artifacts/*` answers 401 without credentials).
- Uploaded SVG or HTML-named content is stored with the upload's declared, allow-listed type
  (`image/svg+xml` at worst); no path lets a client store `text/html` and have it rendered.

### 4.7 Outbound HTTP: configured engines and discovery (SSRF)

**By design, the server fetches the engine URLs the operator configures.** Registering or
editing an engine (`POST /api/engines`, `PATCH /api/engines/:id`, refresh, discovery with
`add:true`) makes the server issue HTTP requests to an arbitrary `http://` or `https://` URL,
on loopback, the LAN or the internet. This is the product working as intended: the user tells
jackfield where Ollama, ComfyUI, whisper, Kokoro or a remote endpoint lives. It also means:

- **Anyone holding the token can use jackfield as an HTTP client** toward hosts the jackfield
  process can reach (including `169.254.169.254`-style metadata endpoints or other LAN services),
  and can read error messages and model lists returned by that host. The token is the boundary;
  there is no allow-list of engine hosts because a configurable URL is the feature. Operators who
  expose the token expose this capability with it.
- The only requests to addresses the user did not configure are discovery probes
  (`POST /api/engines/discover`): a fixed list of `127.0.0.1` ports for known engine kinds, with a
  700 ms timeout each. There is no subnet scan, no mDNS/SSDP, no port range, and `--demo` mode
  never contacts real engines. Discovery results are returned only to the authenticated caller
  and are only registered when the caller passes `add:true`.
- Engine requests never carry the jackfield token or any other jackfield credential. They carry
  only the body the pipeline produces (prompt, system prompt, input text, uploaded file).
- The shared engine HTTP helper (`src/engines/http.js`) enforces the timeout on every request,
  rejects redirects outright (`redirect: "error"`), caps response sizes (16 MB JSON, 64 MB
  binary) and produces short `Error` messages from status codes — never raw headers or URLs
  with credentials. Known gap (SR-002): the size caps are checked only after `res.text()` /
  `res.arrayBuffer()` has buffered the whole body, so a hostile engine can still force
  unbounded allocation; the fix is a streaming reader with a byte counter and abort.
- Every engine adapter — `ollama.js`, `openai.js`, `audio.js` (STT/TTS), `comfyui.js` and
  `a1111.js` — routes all of its HTTP calls through `http.js`; there is no other `fetch` path in
  adapters. Each inherits `redirect: "error"` (an engine `307`/`308` is never followed and the
  upload or prompt is not re-sent elsewhere), the timeout covering the whole body read, and the
  response size caps. `SR-011` was fixed in `5e0a959` (audio) and `SR-012` in `51585b1` (the
  ComfyUI/A1111 `localFetch` fallback that omitted `redirect: "error"` and the caps was
  deleted); both verified in code at `cf07eb6`.
- Error messages from engines that are stored in run records are formatted by the runner
  (`formatError`): one line, stack frames dropped, truncated to `<= 400` chars, rendered as
  text. They may still contain text the engine echoed back from the prompt; that is visible
  only to token holders.

### 4.8 Run data, errors and prompts

- Prompt text, inputs, outputs and errors are stored in SQLite and shown in the UI and API.
  Engine-side failures surface as short messages; a hostile engine can echo prompt content in an
  error body, so error text is treated as user-visible content (one line, `<= 400` chars, stack
  frames dropped by `src/runner.js` `formatError`, rendered as text).
- LLM and STT text outputs and engine-returned model names are capped by the runner
  (`SR-014` fixed in `0bac8b2`, verified): `capText` truncates each step's text to `MAX_TEXT` =
  100,000 characters (appending `…`, never splitting a surrogate pair), `capModel` trims and
  truncates engine-returned, explicit, configured and listed model ids to 80 characters, and the
  image step clamps engine-returned width/height/seed to the pipeline ranges. Template and output
  steps cap rendered text the same way, and TTS step outputs keep `text.slice(0, 2000)`. A
  hostile engine can therefore still put up to 100,000 characters per LLM/STT step into a run
  record, every SSE frame for that run and the SQLite file — bounded, but multiplied by the
  steps in a pipeline and the 300 kept runs.
- `GET /api/stream` sends full run objects for every state change to at most 24 authenticated
  clients; it carries what the API already exposes, nothing more. Each client has a
  backpressure guard (writes are skipped above 4 MB queued), which caps slow readers; a single
  run object is bounded by the runner's per-step text cap (`MAX_TEXT`).
- Run history is pruned when a new run starts: finished runs beyond the newest 300 are deleted
  together with their artifacts (`src/server.js`, `MAX_RUNS_KEPT`). A hostile engine can still
  fill those 300 records up to the per-step text cap. There is no background pruning while idle
  and no cap on the number of artifacts created inside runs that are still within the window
  (each generated artifact is capped at 64 MB by `saveBuffer`).

### 4.9 No shell invocation

No code path executes a shell, `child_process.exec`, `execFile`, `spawn` with `shell: true`, or
`eval`. The only child process the CLI may start is the OS browser opener for `--open`, with an
argument list (no shell), and only in loopback + interactive-TTY + non-CI mode. Template
expansion (`render`) is a single-pass string substitution, never code evaluation. Pipelines,
engine names, prompts and workflow JSON are never interpreted by a shell.

### 4.10 Data directory and at-rest protection

- `<data>` holds `jackfield.db` (WAL) and `artifacts/`. Contents are not encrypted: anything that
  can read the directory can read every prompt, upload and output.
- Recommended: run under a dedicated user with a data directory mode `0700` (the systemd unit
  uses `UMask=0077`; the container runs as the unprivileged `node` user with `/data` created
  `0700` as the only writable path, `Dockerfile`). New data and artifact directories are created `0700`, stored artifact files
  `0600`, and the SQLite database with its `-wal`/`-shm` sidecars `0600` on POSIX (`mode` option
  on creation, best-effort `chmod` for the database files; no-op on Windows), so with the plain
  CLI other local users cannot read prompts, uploads or outputs even under umask `022` (SR-007,
  fixed in `09cd715`, verified in `src/artifacts.js:286,326`, `src/store.js:157-185`,
  `src/server.js:361`).
- Upgrading from an earlier 0.1.x build: `mkdir` modes only apply when a directory is created
  and the artifact directory is not `chmod`-ed afterwards, so `<data>` and `<data>/artifacts`
  that already existed with wider modes stay wider (new files inside them are still `0600`).
  Run `chmod 700 <data> <data>/artifacts` once after upgrading, or start with a fresh data
  directory.
- SQLite is opened with `foreign_keys = ON` and parameterized statements; JSON columns are
  serialized, not interpolated into SQL.
- Backups, disk images, swap and crash dumps are outside jackfield's control and may retain
  copies of the data.

## 5. Threats and mitigations at a glance

| Threat | Mitigation | Status |
| --- | --- | --- |
| Malicious page posts to `127.0.0.1:4340` (CSRF) | `SameSite=Strict` cookie, no CORS, JSON content type, token for headers/Bearer, Host guard | In place (`src/server.js`) |
| DNS rebinding reaches the API | Host header guard (token-less mode); cookie is host-scoped in token mode; no CORS | In place (`src/server.js`); edge cases reviewed, see notes |
| Unauthorized API use when token set | Token checked on every route before routing; `timingSafeEqual` compare; opaque HttpOnly cookie (HMAC-derived, never the raw token); `?token=` only on GET/HEAD | In place (`src/server.js`; SR-001, SR-004 fixed in `470de3b`) |
| Token leaks via `?token=` redirect or errors | 303 to same-path URL with token stripped; no echo in errors/banner | In place (`src/server.js`, `src/cli.js`) |
| XSS via pipeline/engine/run/model text in UI | `textContent` only, strict CSP, `nosniff` | Server headers in place; `src/ui/app.js` not on `main` yet (pending review) |
| Stored XSS via artifact (SVG, engine-declared HTML) | Sandbox CSP + `nosniff` + `same-origin` CORP on artifact responses; allow-listed `Content-Type` on serve, inline only for image/audio, everything else octet-stream download; adapters constrain generated types | In place (`src/server.js:40-62,806-824`; SR-003 fixed in `9f1e5bc`; SR-013 fixed at adapter layer, `1e29f6d`, `00c8ca8`; SR-013 residual is defense in depth) |
| Path traversal via artifact ids / `?name=` | Id regex, path containment check, name sanitizer, `Content-Disposition` encoding | In place (`src/artifacts.js`; `src/runner.js` resolves `stt` refs only via `artifacts.read`) |
| Malicious upload (type, size, name) | Mime allow-list, 20 MB streaming cap, empty rejection, name sanitization | In place (`src/artifacts.js`, `src/server.js`) |
| Hostile engine: huge bodies, header abuse | Timeouts, response size caps, capped error strings | Caps applied after full buffering in `http.js` only — streaming caps pending (SR-002, HIGH); all adapters go through `http.js` |
| Hostile engine redirects request elsewhere | `redirect: "error"` in `http.js`, used by every adapter | In place (`src/engines/http.js`; SR-011 fixed in `5e0a959`, SR-012 fixed in `51585b1`) |
| Hostile engine picks artifact mime (`text/html`, `image/svg+xml`) | Artifact CSP `sandbox` + `nosniff` + serve-side allow-list; ComfyUI sniffs raster bytes and TTS rejects non-audio types | In place (SR-003 fixed in `9f1e5bc`; SR-013 fixed at adapter layer, `1e29f6d`, `00c8ca8`; runner still passes `result.mime` through, defense in depth only) |
| Hostile engine returns huge chat/transcript text or model names | Runner caps text output at 100,000 chars and engine-returned model names at 80 chars, clamps image numbers, before storing/broadcasting | In place (`src/runner.js`; SR-014 fixed in `0bac8b2`) |
| SSRF beyond configured engines | Discovery probes are fixed loopback ports only; engine URLs only set by token holder | In place (`src/engines/registry.js`) |
| Resource exhaustion (SSE, connections, body, history, generated artifacts) | 24 SSE clients, 256 connections, 20 s/30 s timeouts, 512 KB JSON body, 300 run history cap, 4 MB per-client SSE queue guard, 64 MB `saveBuffer` cap, 100k-char step text cap | In place (`src/server.js`, `src/artifacts.js`, `src/runner.js`); unbounded engine response buffering pending SR-002 |
| Brute force of token | 144-bit token, no lockout needed; local-first | By design |
| Other local users reading data | Dedicated user, `0700` data/artifact dirs, `0600` artifact files, database and WAL/SHM sidecars, `UMask=0077` in systemd unit, container non-root | In place for directories and files created by this version (SR-007 fixed in `09cd715`, verified); pre-existing directories keep their old modes until `chmod 700` (§4.10) |
| Token in process list / logs | Prefer `JACKFIELD_TOKEN` env or env file; unit file uses `EnvironmentFile`; container healthcheck reads the env var from Node (not argv); banner never echoes; installer uses HTTPS-only redirects where wget supports it | In place (`packaging/jackfield.service`, `src/cli.js`, `Dockerfile`, `scripts/install.sh`; SR-009 fixed in `904b4b3`; no checksum verification yet) |
| Prompt leakage into stored errors | Short error strings (≤ 400 chars, no stack), rendered as text | In place (`http.js` caps engine error echoes; `runner.js` `formatError` verified) |

## 6. Explicit non-goals

These are outside the threat model for 0.1.x. Reports about them are not vulnerabilities:

- **Not a sandbox for models, engines or engine outputs.** Engine processes run with their own
  privileges; prompts and uploads are sent to them in full; a hostile engine can log, alter or
  fabricate outputs, and the user is trusting that engine.
- **No TLS.** Traffic is plain HTTP. Exposing the port beyond loopback without a TLS reverse
  proxy or SSH tunnel is unsupported; TLS termination, HSTS and certificate management belong to
  the proxy.
- **No per-user accounts, roles or multi-tenancy.** One shared token; everyone with it is admin;
  there is no read-only role.
- **No audit log.** Run history is product data, not a security audit trail.
- **No encryption at rest.** The SQLite file and artifacts are plain files protected only by
  filesystem permissions.
- **No protection against a compromised host, browser extension, or malware** running as the
  user: such an attacker can read the data directory, the cookie jar or process memory.
- **No defense against the operator deliberately pointing engines at arbitrary hosts** (see
  §4.7); the token holder is trusted to configure engines.
- **No protection of the user's engines themselves**: jackfield only reads from them; their own
  authentication and exposure are the operator's responsibility.
- **No anti-virus / content scanning / image re-encoding** of uploads or engine outputs.
- **No login rate limiting, CAPTCHA, 2FA or password policy.** The token is a random secret, not
  a user-chosen password.
- **No automatic pruning of old runs beyond the 300 most recent finished runs** (kept for
  history sanity; see `MAX_RUNS_KEPT` in `src/server.js`). Artifacts of pruned runs are removed
  with them; anything older is only removed when the user deletes it. Disk usage for artifacts
  is the operator's responsibility.

## 7. Verify-as-it-lands checklist

For each file that lands on `main`, the security review checks:

- `src/server.js`: token check before routing and before `405`; `timingSafeEqual`; cookie flags
  and opaque value; `?token=` redirect stays on the same path; Host guard edge cases (missing
  Host, trailing dot, uppercase, IPv6-mapped IPv4, port handling); security headers/CSP on every
  response; no CORS; 512 KB JSON cap; upload streaming cap (20 MB) enforced while reading;
  artifact response type/CSP sandboxing; SSE cap and cleanup on disconnect; `maxConnections` and
  timeouts set; no stack traces or tokens in error bodies.
- `src/cli.js`: non-loopback bind without token generates a token and prints the URL once;
  token never echoed in banner; `--open` only in loopback + TTY + non-CI, argument-vector launch
  with no shell; `--data` created with restricted permissions; no token in process arguments
  beyond the user's own `--token`.
- `src/engines/http.js` and adapters: timeouts on every request (including body reads), no
  cross-host redirect following, response size caps, short errors without headers/bodies,
  multipart boundaries from `crypto.randomBytes`, model names treated as untrusted strings.
- `src/engines/registry.js`: `validateEngineInput` requires `http://`/`https://`, rejects other
  schemes, caps `workflowJson`; discovery only probes the fixed loopback list.
- `src/runner.js`: output/error length caps (error: verified, `formatError` ≤ 400 chars, no
  stack; text output: verified, `MAX_TEXT` = 100,000 chars, SR-014 fixed in `0bac8b2`; model
  names: verified, `MAX_MODEL` = 80; engine-returned image width/height/seed clamped), artifact
  id validation for `stt` inputs (verified: resolved through `artifacts.read`, which enforces
  `^art_[a-z0-9]{6,32}$`), artifact kind checks (`audio/` prefix for `stt`, verified),
  engine-declared mime normalization (verified at the adapter layer: ComfyUI/audio constrain the
  mime; the runner still passes `normalizeMime(result.mime)` into `saveBuffer`, which is
  defense in depth behind the serving allow-list, SR-013 residual), model-lookup errors
  surfaced in `run.error` via `formatError` (<= 400 chars, no stack), no stack in `run.error`.
- `src/template.js`: single-pass `render`, own-property lookups only (verified); no ReDoS
  (`/\{\{([^{}]*)\}\}/g`, linear).
- `src/demo.js`: poster SVG contains only clamped numeric dimensions/seed and palette colours,
  never prompt text (verified: prompt is hashed to pick a palette scheme); transcripts and
  chat text are plain strings (rendered as text by the UI).
- `src/store.js`: parameterized SQL only, JSON serialization not interpolation, limits on list
  queries.
- `src/ui/app.js`: **not on `main` at `6c3be51`** — nothing to review yet; `/assets/app.js` is
  an empty 200 and the UI is non-functional until it lands (SR-010, qa-api F-04). When it does:
  no `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval` / `new Function` with dynamic data;
  no token in `localStorage`/`sessionStorage`; SSE reconnect does not leak credentials; object
  URLs revoked; `img-src 'self' data:` respected (no `blob:` previews); artifact ids passed
  through `encodeURIComponent`.
- Tests added for each fixed finding before it is closed.

## 8. Reporting

See `docs/SECURITY.md` (pointer: `SECURITY.md` at the repository root) for how to report a
vulnerability privately and what is in scope.
