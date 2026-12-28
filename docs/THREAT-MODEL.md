# jackfield threat model

Honest security posture for jackfield v0.1.x: what we protect, who we protect it from, where the
trust boundaries are, and what we deliberately do **not** defend against.

This document is normative for the code in `src/`. Where a control is described as *specified*
it is part of the engineering contract (`docs/SPEC.md` §8) and is verified in review as the
corresponding file lands; findings and gaps are tracked in the security review notes for each
shift.

Review status at the time of writing (code at `53963c8`, forty-first review pass; deltas re-checked since `96bf43b`: `6374172` openai chat gains an optional top-level `response_format` (`"text"`, `"json_object"` or `"json_schema"` with a non-empty `json_schema.name` and an object `json_schema.schema`; explicit argument wins over `engine.config.responseFormat`, `null` clears, anything else is a fixed-text Error before any request; the error names only a fixed option source, never the value; runner never passes `responseFormat`, so only the JSON round-tripped, 70 KB-capped stored engine config reaches it; pass-through keys are copied with object spread, so a `__proto__` key stays an own data property and the value goes only to the same configured engine URL), `4b8a50d` runner `resolveModel` uses `demoPick` (`demoOn || engine.kind === "demo"`) to choose the demo `listModels(capability)` signature, so a registered live demo engine resolves `demo-text-1` etc. by capability (local demo adapter only, no URL or fetch), and `29bac93`/`3ab8e97`/`53963c8`/`5010aa8`/`76b35e5`/`d47cbab` docs, assets and tests only; before that at `96bf43b`, fortieth review pass; deltas re-checked since `2e6fd77`: `3cbfa28` ollama chat gains an optional top-level `format` (`"json"` trimmed/lowercased or a plain JSON schema object; explicit argument wins over `engine.config.format`, `null` clears, anything else is a fixed-text Error before any request; not a pipeline step field, stored config is JSON round-tripped and capped at 70 KB), `f767b45` registry `refreshEngine` forwards the refresh budget as `{ timeoutMs }` to `listModels` (ollama/openai/audio honour it through their clamped `timeoutFor`; comfyui/a1111 ignore the extra argument; server callers pass fixed 700/2500 ms), `723a506` `seedIfEmpty` runs through `writeTransaction()` and joins a caller-managed transaction (static SQL, `?` bindings, no nested BEGIN), `d8475f7` demo scripted jokes (`smallTalkText` bails above 80 chars, `SMALL_TALK_JOKE` tails `(.+)?` are bounded by that cut, closed literal topic alternations, fallback topic bounded by `trimToWord(..., 48)`, plain text output; `createDemo().chat()` timed 0.3-10 ms on joke-shaped <= 81-char prompts and 12-35 ms on 100k-140k-char prompts), `96bf43b` installer requires `--version` to print exactly one line matching `^jackfield [0-9]+\.[0-9]+\.[0-9]+$` before installing (CI adds `noisy`/`suffix` refusal stubs), `b791a3c` API card drops a duplicate static intro argument, and `8538e54`/`fac6de4`/`d1aff13` plus tests, QA notes and CI fixtures only; before that at `2e6fd77`, thirty-ninth review pass; deltas re-checked since `3d8bbbd`: `538e323` openai `reasoningFromMessage` also recognises `message.thinking` and `thinking`/`reasoning`-typed content parts through an explicit stack (no recursion; the trace text is still only tested for presence and never echoed, a real answer wins), `d5d688b` audio `displaySnippet` drops a dangling high surrogate at the cut boundary of the 199/120-unit error and preview budgets, `cfe1a86` demo comparison shape adds trade-off / pros-and-cons phrasings to `COMPARISON_QUESTION` and `comparisonSides` (bounded lazy patterns over the space-collapsed first line, plain text; 100k-char prompts timed at 1-40 ms), `5af32af` `src/ui/index.html` static `aria-label`, `e3cad22` CI concurrency key (context expressions only, no new secrets/triggers), `9aa3ce2` README and `d1d37ab` docs only, `2e6fd77` and the remaining commits tests and images only; before that at `3d8bbbd`, thirty-eighth review pass; deltas re-checked since `d8439cb`: `3d8bbbd` and `36ca889` tests only (a > 1 MB reasoning-only trace fails with the fixed message and leaks nothing into the run, list, state or stream; `/api/runs` list limit handling; source/bundle CLI parity), `ae98e87` docs only, `3e8bc6b` demo replies to a role recipient open `Dear <role>,` / `Hi team,` via two anchored linear-time regexes and a bounded capture (plain text, no sink; 100k-character prompts timed at 3.8-258 ms), `1959d7d` `warn` toast kind for an engine that registers offline (textContent only, static colour rule), `d3c9bd5`/`299ade5`/`3e99188`/`b4bd99b`/`154db01` tests, docs and screenshots only; before that at `d8439cb`, thirty-seventh review pass; deltas re-checked since `c74c0bc`: `d8439cb` ollama/openai report reasoning-only replies with no answer as fixed-text actionable errors (reads only string `message.thinking` / `reasoning_content` / `reasoning` to test presence; the reasoning text is never echoed; refusals and content_filter keep priority, real answers and plain empty replies unchanged), `c1b222b` installer curl path aborts stalled downloads with `--speed-limit 1024 --speed-time 30` (fixed flags, quoted URL unchanged, wget path untouched), `f4ab5ff` toast classes `is-error` / `is-ok` (textContent only, one static `.toast.is-ok` rule), `d2762bc` / `5096777` tests only, `0f44050` / `dec40de` docs only, `154db01` screenshots only; before that at `c74c0bc`, thirty-sixth review pass; deltas re-checked since `3947a64`: `0c384cc` store stamps and inserts new pipelines, runs and artifacts in one immediate transaction (statements, ids and returned rows unchanged), `a47ac8e` API reference tables and the curl block get captions and region labels for scrolling (static text via the existing DOM helpers), `ed3d000` docs only, `4452737` this document and the review notes, `684872f` demo evaluates bare arithmetic prompts with a small hand-written parser (candidate <= 160 and expression <= 120 characters, no `eval`; lead-in regex timed under 1 ms at 100k characters), `feccc95` CI verifies the healthcheck cookie fallback for a whitespace-padded token, `ed83247`/`a0c0b62` illustrations and credits, `975577b`/`b7cbd2b` tests only, `b55fb38` audio validates ID3v2 and MPEG frame headers before sniffing an undeclared reply as MP3 (stricter, no new input path); before that at `3947a64`, thirty-fifth review pass; deltas re-checked since `2f6a2bd`: `27fb554` runner forwards the configured per-engine timeout (clamped 1..2147483647 ms), `979a2c1`/`a3b3723` assets and credits, `4cb3cc8` docs (the real 100,000-character prompt cap), `4e40fc4` screenshots, `bea8b3b` the skip link focuses `#main` without writing the hash, `7aac8b0`/`fa3bd40` live API test records, `5dda994` demo extracts tasks from pasted notes that end with a question (start-anchored label strip with bounded `{1,30}`, linear; 100k-char prompts stay under 20 ms), `38b9075` credits, `343c7a1` audio infers the transcribe part mime from the filename extension only when the caller sent no usable mime type (explicit mime wins, unknown or dot-only extensions keep the generic default), `342a6b0`/`699c5d7` this document's status, `9c48faa` the Docker HEALTHCHECK falls back to a one-time `/?token=` cookie exchange using the probe's own environment token when that token cannot travel in an HTTP header (the server never logs query strings, a wrong token still fails, CI pins both paths), `9682a38` tests only, `1eab081` stacked runs layout CSS, `fd9fd92` audio ignores non-string language values and trims/lowercases capability names, `677dc08` openai strips chained pasted `/v1/...` endpoint suffixes in one linear pass on the path only (host untouched), `0e37fb1` runner lets image steps run with an empty model when none resolves (LLM/STT/TTS still require one; `generate()` takes no model), `3947a64` screenshots; before that at `2f6a2bd`, thirty-fourth review pass; deltas re-checked since `348e42a`: `e48efda` server header/target tests only, `b4f2375` screenshots, `edf8ee2` audio BOM-prefixed UTF-16 text is never sniffed as MPEG audio, `ff41074` runner tests only, `0a18a4a`/`ec0fe56` assets and docs, `d41240f` demo punctuation-only prompt handling and factual opener wording (plain text), `dc8a974`/`1b1217b` tests only, `df17d6b` openai content-filter error message (fixed text), `2f6a2bd` installer runs the downloaded bundle with `--version` before replacing anything and CI covers it; late `27fb554` runner forwards `engine.config.timeoutMs` (floored, clamped to 1 ms..2^31-1; junk ignored) to chat/transcribe/speak/generate, `979a2c1`/`a3b3723` add two illustrations; before that at `348e42a`, thirty-third review pass; deltas re-checked since `bce0014`: `52ded39` runner test only, `0f6d60c` demo choice-question comparisons, `bf6c9b2` build flag validation, `5d77f8e` compact-rail chip CSS, `348e42a` API boundary test only; before that at `bce0014`, thirty-second review pass; deltas re-checked since `53d9c3e`: `5e735d3`/`be0944c` late from the previous pass, `cba78f3` docs only, `3a662ec`/`6d1c3dd` assets and credits, then `bce0014` in this pass; before that at `53d9c3e`, thirty-first review pass; deltas re-checked since `8792677`: `e222bf0`/`9c0de09` docs and assets only, then `e8fa73f`/`5e63ade`/`c77f4eb`/`ee4bb3e`/`af90b38`/`f22f20c`/`857508c`/`53d9c3e` in this pass; before that at `8792677` plus late `2f89775`/`1e35be4`, thirtieth review pass; deltas re-checked since `5a76e29`: `b368bc6`/`bc33a33`/`7af1297` late from the previous pass, then `744334e`/`1db1908`/`a2d457e`/`80f3d3a`/`3c16e33`/`3690546`/`8792677` in this pass and `2f89775`/`1e35be4` late during the push; before that `47be0c4`/`e01aaa6`/`a0a8636`/`5180c4f`/`b92d506` in the twenty-ninth, `06b7f5d`/`be70848`/`aff6e04`/`85197a1`/`8c90a4d` in the twenty-eighth, `b18c732`/`e670791`/`cc5776b`/`a89b6ed`/`e731abd`/`4fbadc7`/`9ff7593` in the twenty-seventh, `5a36349`/`3054ed3`/`d0276cf` in the twenty-sixth, `80f11a0`/`28dd1f0`/`07c348b`/`e6ef5fe` in the twenty-fifth, `6b06fdc`/`5a33cd0`/`f20f6cf` in the twenty-fourth, `bf26753` earlier, `3abf574`/`f653c10` in the twenty-third, `1046a2f`/`f1820a7` in the twenty-second, `23a97e1` in the twenty-first, `d7d5d47` in the twentieth, `11db72d` in the nineteenth, `fac69a7` in the eighteenth, `274f01a` in the seventeenth, `eec24ae` in the sixteenth, `1c2e852` in the fifteenth, `a4b6d4d` in the fourteenth, `25afea8` in the thirteenth, `77c4c18` in the twelfth and at `68095d1`
in the eleventh): every file in
`src/` — `server.js`, `cli.js`, `artifacts.js`, `store.js`, `engines/http.js`,
`engines/registry.js`, all five engine adapters (`ollama.js`, `openai.js`, `audio.js`,
`comfyui.js`, `a1111.js`), `runner.js`, `template.js`, `demo.js`, the UI
(`ui/index.html`, `ui/app.css` and `ui/app.js`, which landed in `dcdc392`), the bundled output
(`ui/bundle.js`, `jackfield.js`) and the packaging files — is on `main` and has been reviewed.
Fixed and verified: `SR-001` (opaque session cookie), `SR-004` (`?token=` restricted to
GET/HEAD), `SR-005` (token page renders with its own CSP), `SR-006` (malformed percent-encoding
answers 404, not 500), `SR-007` (data/artifact directories are created `0700`, artifact files
and the SQLite database with its WAL/SHM sidecars are `0600` on POSIX, `09cd715`), `SR-008`
(`saveBuffer` rejects generated artifacts over 64 MB, `src/artifacts.js`), `SR-011` (the audio
adapter routes every request through `http.js`, so redirects are rejected and response caps
apply), `SR-012` (the ComfyUI/A1111 `localFetch` fallbacks were removed in `51585b1`; every
request in both adapters now goes through `http.js`), `SR-003` (artifact responses serve only
an allow-listed image/audio type inline, everything else as `application/octet-stream` +
`attachment`, with `Cross-Origin-Resource-Policy: same-origin`, `9f1e5bc`), `SR-014` (the runner
caps engine text at 100,000 characters and model names at 80 characters, and clamps
engine-returned image dimensions/seed, `0bac8b2`), `SR-013` at every layer (ComfyUI
derives the image type from magic bytes and accepts only PNG/JPEG/GIF/WebP, `1e29f6d`;
`speak()` folds known audio types onto a canonical allowlist, sniffs missing/generic types and
rejects explicit non-audio replies, `00c8ca8`; the runner folds any engine-returned mime onto the
canonical audio/image sets it serves and falls back to `audio/wav` or `image/png` otherwise,
`25afea8`), `SR-009` (the container healthcheck probes
`/api/healthz` from Node with the token read from `JACKFIELD_TOKEN`, never on a command line,
`904b4b3`; `/data` is created `0700`; GNU wget in `scripts/install.sh` uses `--https-only`;
residual: still no checksum/signature verification — TOFU on `raw.githubusercontent.com` — and
BusyBox wget has no `--https-only`) and **`SR-010`** (`src/ui/app.js` landed in `dcdc392` and
was reviewed in the ninth pass: no HTML-string sinks, every dynamic value inserted as text, no
token in web storage, artifact ids percent-encoded; details in §4.4), and **`SR-021`** (`src/runner.js`
caps rendered llm/stt/tts/image prompts and negative prompts at 100,000 characters before any
adapter call, `a2d457e`).

**No open finding.** `SR-002` was fixed in `77c4c18`: `src/engines/http.js` now reads every
response body through `readCapped()` — a declared `Content-Length` over the cap is rejected before
any read, a streamed body is cancelled the moment the running byte count crosses the cap
(`fetchJson` 16 MB, `fetchBuffer` 64 MB, error bodies at most 64 KB), and the limit is counted in
bytes, not UTF-16 code units. `SR-013` is now closed end to end: besides the adapter checks,
`src/runner.js` `mediaMime(kind, mime, fallback)` (`25afea8`) folds engine-returned mimes onto
the canonical audio/image sets the server serves (aliases such as `audio/x-wav` → `audio/wav`,
`image/jpg` → `image/jpeg`) and substitutes the kind's default for anything else before
`saveBuffer` and `extForMime` see it; `saveBuffer` itself still stores what it is given
(defense in depth only, covered by the serving allow-list). `SR-021` is fixed in `a2d457e`:
`src/runner.js` applies `capText(render(...), MAX_TEXT)` to the LLM `system`/`prompt`, the STT
audio reference, the TTS text and the image prompt/negative prompt before calling an adapter
(`:934-935, 948, 978, 1005-1007`), matching the template and output steps (`:1055, 1059`). A large
template of repeated references can therefore no longer send a multi-megabyte request body to an
engine; the expanded string is still materialised transiently before truncation, which is a
token-holder-only memory cost. Details and line references are in the review notes
(`security-findings.md`).

Re-checked at `cfb4c8f` (after `bf43a56`, `b9352bc`, `d82a55b`, `b867f9b`, `cfb4c8f`):
`SR-002` is unchanged (`res.text()` at `src/engines/http.js:77`, error-body `res.text()` at
`:109`, `res.arrayBuffer()` at `:119`, caps at `:82`/`:124`; `redirect: "error"` and the 50 ms
timeout floor unchanged). The other deltas are small and safe: `audio.js` now rejects an engine
URL that embeds a username or password with a clear message before any request (such URLs are
refused by `fetch()` anyway, so embedded credentials never worked and nothing is sent);
`demo.js` gist extraction strips list markers and markdown headings line by line with bounded
single-pass regexes over already-capped text; `index.html` only adds `aria-required`,
`aria-expanded` and `tabindex`/`role`/`aria-label` on the static API example; the UI commits
`dcdc392` and `cfb4c8f` are covered in §4.4. `src/engines/http.js`, the adapters' HTTP paths,
`artifacts.js`, `store.js`, `cli.js` and `template.js` did not change after `0e2e738`; the
checks in the eighth pass still hold.

Late deltas landed on `main` while this pass was being pushed (reviewed at `377c272`; this
commit is rebased on top, `5c004af`), no new issues: `server.js` now accepts a JSON body only
when the media type is exactly `application/json` (parameters ignored) rather than a substring
match, which is strictly tighter against cross-site form posts; `runner.js` selects engines
registry-first and passes any preset model through the same 80-character `capModel` (only
store-backed engines and step capability/kind feed the choice); `openai.js` accepts a lone
`{type, text}` content part object as plain text; `demo.js` detects a request on the closing
line with bounded regexes over runner-capped text. The remaining commits in that range are
tests and docs.

Re-checked at `0aef4d5` (tenth pass; after `5c004af`, `6e57a0b`, `9a50d91`, `c64ddb5`, `0aef4d5`):
`SR-002` is unchanged — `src/engines/http.js` has not been modified since `5fb8708`, so the
buffering gap at `:77`, `:109` and `:119` (caps at `:82`, `:124`) remains the one open finding.
The late deltas add no new exposure:
- `6e57a0b` UI: Run again / quick-run prefills are merged into an already-open editor from the
  same validated input-name set (`/^[a-z][a-z0-9_]{0,24}$/`, so no `__proto__` key), still
  rendered through the same text-only DOM builder; the API card wording changed only. Pattern
  scan over `src/ui/app.js` and `build.mjs --check` are clean.
- `9a50d91` LLM adapters: a positive sub-millisecond `timeoutMs` is kept at 1 ms instead of
  rounding to 0, so `http.js` still applies its 50 ms floor; no new target, header or body.
- `c64ddb5` packaging/CI: the systemd unit sets `Environment=JACKFIELD_TOKEN=` as an empty
  default (the CLI treats an empty value as "no token", and `EnvironmentFile=` overrides
  `Environment=` per systemd.exec, so `/etc/jackfield/jackfield.env` stays the secret source);
  the container CI step only asserts the image contents, user, volume, port, env, command and
  healthcheck and that no token is baked in. `5c004af` and `0aef4d5` are documentation.

Re-checked at `68095d1` (eleventh pass; after `0aef4d5` up to `68095d1`): `SR-002` is still
unchanged — `src/engines/http.js` has not been modified since `5fb8708`, so the buffering gap at
`:77`, `:109` and `:119` (caps at `:82`, `:124`; `redirect: "error"` at `:52`; 50 ms timeout floor
at `:49`) remains the one open finding. The deltas add no new exposure:
- `44f9dbf` audio adapter: the multipart boundary is re-drawn until it does not occur inside any
  field value or the file bytes (32 attempts, else a clear error), and the engine only ever sees
  the leaf of a caller-supplied filename (`../../secret.wav` and `C:\fakepath\memo.wav` both go
  out as `secret.wav` / `memo.wav` through the existing `headerSafe` filter). The boundary was
  already 128 random bits; this only removes a theoretical delimiter collision.
- `68095d1` audio adapter: a positive sub-millisecond `timeoutMs` is kept at 1 ms instead of
  rounding to 0, so `http.js` applies its 50 ms floor (same change as `9a50d91` for the LLM
  adapters); no new target, header or body.
- `14e1060` server validation is strictly tighter: `optNumber` accepts only finite JSON numbers
  (no numeric strings, `""` or `null`), `optString` no longer treats `null` as "use the default",
  step ids, step engine kinds, input keys, engine names and `required` must be strings/booleans
  as documented, and `enabled` on engine updates must be a boolean. Token-holders get a clear
  400 for wrongly typed fields; no coercion path into a store row remains.
- `514d1da` `index.html` only adds the initial `is-open` class and `hidden` attribute to the step
  palette (the UI script toggles both); static markup, no script or data.
- `1a2b5b0` `docker-compose.yml` runs the service with a read-only root filesystem and a `/tmp`
  tmpfs, so the `jackfield-data` volume at `/data` is the only persistent writable path; the CI
  step asserts `ReadonlyRootfs` and the `/tmp` tmpfs. Hardening only.
- `db30021` `demo.js` adds `SUMMARY_ONLY` / `isSummaryInstructionOnly`: bounded repetitions
  (`{0,4}` over a word class, `*` over a closed literal alternation) anchored to the whole
  collapsed single-line prompt; timed against 100k-character adversarial inputs (repeated
  " please", "a ", "in bullets ") it finishes in under 20 ms. Output is still a plain string
  stored by the runner. `ff206f7`, `5f162ff`, the CI/build changes and the remaining commits are
  tests and documentation.

Re-checked at `77c4c18` (twelfth pass): **`SR-002` is fixed and verified** — `src/engines/http.js`
adds `tooBigError` / `readCapped(res, maxBytes, tooBig)` and routes `fetchJson` (success and
error replies), `fetchBuffer`'s error body (capped at `min(maxBytes, 64 KB)`) and `fetchBuffer`'s
success path through it. `readCapped` rejects a declared `Content-Length` over the cap before
reading, cancels the body stream as soon as the running byte total exceeds the cap, and keeps at
most `maxBytes` bytes in memory; `ETOOBIG` errors carry the byte count and are rethrown before
the timeout/closed-connection mapping, so the existing wording for timeouts and resets is
unchanged. `redirect: "error"` and the 50 ms timeout floor still hold. `tests/http-caps.test.js`
(6 cases: chunked oversize JSON and buffer rejected before the whole body is sent, declared
`Content-Length` over the cap rejected without reading, multi-byte byte counting, hostile error
body capped while the HTTP status is still reported, small replies pass) passes at HEAD, and
`build.mjs --check` is OK. The only commits between `68095d1` and `77c4c18` are tests
(`c3608a0`, `1a29445`) and a CI quoting/`grep -qx` fix for the read-only-rootfs assertion
(`77c4c18`'s parent); no other runtime code changed.

Re-checked at `25afea8` (thirteenth pass; commits `77c4c18`..`25afea8`): **`SR-013` is fully
fixed and verified.** `25afea8` adds `MEDIA_MIMES` / `MIME_ALIASES` / `mediaMime()` to
`src/runner.js`; the TTS step (`audio/wav` default) and the image step (`image/png` default)
now pass engine-returned mimes through it before `extForMime` and `artifacts.saveBuffer`, so a
mime outside the canonical sets the server will serve can no longer be stored through the
runner. `a470cbf` makes `ollama.js` and `openai.js` reject engine URLs with embedded
`user:pass` before any request, with a fixed message that does not echo the URL (query strings
and fragments are stripped first); the other adapters already did the same or cannot store
such URLs. `fd6e531` adds the release workflow, the scoped package metadata and
`ENTRYPOINT []` in the `Dockerfile` (the image already runs as `USER node`); reviewed under
§4.11. `src/server.js`, `src/engines/http.js`, `src/engines/registry.js`, `src/artifacts.js`,
`src/store.js`, `src/cli.js`, `src/ui/**`, `comfyui.js`, `a1111.js` and `audio.js` are
unchanged since `77c4c18` (`git log 77c4c18..25afea8 -- <paths>` is empty apart from
`ollama.js` / `openai.js`). `node scripts/build.mjs --check` at `25afea8`: OK (17 modules).
`ae95288` is documentation only.

Re-checked at `a4b6d4d` (fourteenth pass; commits `25afea8`..`a4b6d4d`): **no open finding.**
- `src/server.js` `publicEngine()` (`c60b014`) now projects exactly the SPEC §8 `EngineWithStatus`
  keys (`id, kind, name, url, enabled, config, status`); it drops the internal `createdAt` field
  from engine views, so responses carry no more server metadata than before, and `config`/`url`
  remain token-holder configuration echoed back to the token holder only. `383b7f3` seeds the demo
  engine with `{defaultModel: ""}` (same value the runner already treated as "auto").
- `src/engines/audio.js` (`8f2ae84`, `7b87205`): `timeoutFor` accepts only positive finite numbers
  or non-empty numeric strings (booleans/arrays/objects/junk fall back to the default, so a
  hostile config cannot coerce a timeout); new `AUDIO_MIME_ALIASES` entries all fold onto types
  in the server's artifact allow-list (`audio/wav`, `audio/mpeg`, `audio/ogg`, `audio/opus`,
  `audio/aac`, `audio/pcm`). The new AAC sniff (`ADIF` magic or ADTS sync with layer bits `00`,
  at least 7 bytes) cannot overlap the MPEG frame check above it, which requires layer bits
  non-zero. No new target, header or body.
- `src/engines/openai.js` (`ea895bd`): `textPayload` / `collectParts` tolerate `{ value: "..." }`
  text payloads and one or more levels of nested arrays inside `choices[0].message.content`.
  Text parts are plain strings joined in order, capped by the runner like any LLM output. New
  informational note `SR-016`: the recursion in `collectParts` has no depth limit, so a hostile
  engine endpoint that returns deeply nested arrays (that still parse as JSON within the 16 MB
  cap) makes it exceed the call stack; the `RangeError` rejects the adapter promise, the runner
  catches it and the step fails with a short message (`Maximum call stack size exceeded`). No
  crash, hang, leak or partial artifact; an explicit depth cap or iterative flatten would remove
  the noise.
- `src/runner.js` (`b7e5e9c`): when a run is cancelled while `artifacts.saveBuffer` is resolving,
  the freshly saved audio/image artifact is removed again through the artifacts remover
  (`discardArtifact`, best-effort, only the id returned by `saveBuffer` is passed). This closes
  an orphaned-artifact leak on cancel; no new file path or user-controlled argument.
- `src/demo.js` (`2a8ef9a`): new `ACTION_GREETING` regex and reply-routing alternation use only
  bounded repetitions over literal/word-class atoms, anchored at `^` where repeated; no nested
  unbounded quantifier on long prompts. Output is still a plain string.
- `docker-compose.yml` (`bfa71ee`): the `json-file` log driver is bounded at 3 files × 10 MB so a
  long-running or noisy instance cannot fill the host disk with container logs; the systemd unit
  comments now state that `JACKFIELD_DATA` cannot override `--data` (flag wins) and keep the
  token in the root-readable `EnvironmentFile`. `.github/workflows/ci.yml` (`70a3fc6`) adds a
  static packaging-invariant check (reads files, regex assertions, no network, no untrusted
  input in `run:`). `src/ui/index.html` (`4578faa`) adds `disabled` attributes to three action
  buttons and fixes `aria-controls`; static markup only. `src/ui/bundle.js` was rebuilt in sync.
- Re-verified at `a4b6d4d`: `src/engines/http.js` unchanged since `77c4c18` (`readCapped`
  streaming caps, `redirect: "error"` at `:52`, 50 ms floor at `:49`, `safeUrl` redaction);
  `src/server.js` token gate before routing, `constantTimeEquals` + HMAC-derived cookie,
  `?token=` only on GET/HEAD with same-path `Location`, Host guard in token-less mode, artifact
  type allow-list + `sandbox` CSP + `nosniff` + `same-origin` CORP, upload streaming cap all
  unchanged (`a4b6d4d` adds tests `09817ce` covering malformed ids, upload media types, hardening
  limits and remote-bind token). `node scripts/build.mjs --check`: OK (17 modules).

Re-checked at `df29ee4` (fifteenth pass; commits `a4b6d4d`..`df29ee4`): **no open finding.**
`SR-016` remains the only informational note (`src/engines/openai.js:114-123`, `collectParts` has
no depth argument; a depth cap or iterative flatten is still the suggested cleanup). The deltas
add no new exposure:
- `src/demo.js` (`7b5fec3`): new `questionShape()` picks a comparison, factual or advice reply
  shape using three regexes over the collapsed first line. Every alternative is a literal or a
  single word class (`\w*`, `\s+`); the only repeated group is `^(?:(?:so|and|but|then|also|ok(?:ay)?|well)\s+)*`
  over distinct literal leads followed by whitespace, anchored at `^`. Timed against
  100,000-150,000-character adversarial inputs (repeated `so `, `okay `, `ok `, `and `, `vs`,
  `differen`, `how `, `what `) each regex finishes in 1-2 ms. Output is still a plain string
  rendered as text; the transcript wording changes (`k2`, `kLast` fallbacks) only pick fixed
  phrases.
- `.github/workflows/ci.yml` (`094bb41`): `workflow_dispatch` added alongside `push` /
  `pull_request`; the workflow keeps `permissions: contents: read`, uses no repository secrets,
  and its checkout/setup-node actions are SHA-pinned. The new smoke assertion only compares
  `node jackfield.js --version` with `package.json`; a manual run is a maintainer trust
  decision like `SR-015` and grants no extra capability beyond what a branch push already runs.
- `src/ui/index.html` (`ffa47f5`): the editor heading becomes `p.eyebrow` + `h1.sr-only`;
  static markup only, no id, script or attribute change beyond `aria-hidden`. `src/ui/app.css`
  (`df29ee4`): wrapping/overflow rules for run timeline output; no `url()`, no selectors from
  data. `src/ui/bundle.js` / `jackfield.js` rebuilt in sync.
- `5e2320a`, `d6c2c8c`: tests only; `c3fe263`: PNG screenshots; `64153d0`: the fourteenth-pass
  notes in this file.
- Re-verified at `df29ee4`: `src/server.js` token gate (`:911-942`) runs before routing,
  `constantTimeEquals` (`:129`), HMAC-derived cookie (`:890`), `?token=` only on GET/HEAD with a
  same-path `Location`, Host guard in token-less mode (`:879-886`, `:923-926`), artifact
  allow-list + `ARTIFACT_CSP` sandbox + `nosniff` + `same-origin` CORP (`:40-62`, `:825-842`),
  upload `Content-Length` pre-check and streaming cap (`:809-824`), SSE cap
  (`MAX_SSE_CLIENTS = 24`, `:481`), `maxConnections = 256` (`:968`); `src/engines/http.js`
  unchanged since `77c4c18` (`redirect: "error"` at `:52`, `readCapped` streaming caps at
  `:76-125`, `:147-169`); discovery in `src/engines/registry.js:230-237` still probes only the
  fixed `127.0.0.1` list; `src/ui/app.js` unchanged since `6e57a0b`; `src/artifacts.js` id
  pattern `^art_[a-z0-9]{6,32}$` (`:47`) and the 20 MB upload cap (`:40-41`) unchanged.
  `node scripts/build.mjs --check` at `df29ee4`: OK (17 modules).

Late deltas landed on `main` while this pass was being pushed (reviewed at `e0442f8`; these notes
are committed on top), no new issue:
- `3168d3e` `src/engines/ollama.js` / `src/engines/openai.js`: `timeoutFor` now clamps to
  `MAX_TIMEOUT_MS = 2147483647` (largest 32-bit signed timer). Verified in Node at `e0442f8`:
  `AbortSignal.timeout(2147483648)` overflows to a 1 ms timer (`TimeoutOverflowWarning`), and
  `AbortSignal.timeout(1e12)` throws `RangeError`, which `http.js` reports as "Could not reach the
  engine"; the clamp removes both for the LLM adapters. Defense in depth only: `validateEngineInput`
  (`src/engines/registry.js:159-160`) already limits `config.timeoutMs` to 250–600000 ms and
  `src/runner.js` passes no step-level timeout. `audio.js` `timeoutFor`, `comfyui.js` / `a1111.js`
  `resolveTimeout` and `src/engines/http.js:49` still take a caller-supplied value as is —
  unreachable through the HTTP API, programmatic-only, recorded as `SR-017` (INFO) with a suggested
  central clamp in `rawFetch`. A configured `2147483647` ms now really waits about 24.8 days until
  the run is cancelled; that is the value the token holder asked for.
- `f55037f` `src/engines/audio.js`: `listModels` offers `config.model` then `config.defaultModel`
  (trimmed, non-strings and "auto" ignored, deduplicated) ahead of listed ids and as fallback when
  `/v1/models` fails or is empty. Both come from validator-checked engine config (`defaultModel`
  ≤ 80 chars, `registry.js:156-157`), are returned as `{id}` entries rendered as text, and the
  runner caps the model it sends at 80 chars; no new request target or header.
- `e0442f8` `src/ui/index.html:152`: a `sr-only` `h2` heading for the pipeline list; static markup
  only, `src/ui/bundle.js` / `jackfield.js` rebuilt in sync (`build.mjs --check` OK at `e0442f8`).
- Second wave landed while pushing (reviewed at `a0713b2`): **`SR-016` is fixed in `d3e3bcb`.**
  `src/engines/openai.js` `collectParts` now walks nested part arrays with an explicit stack
  (nested arrays pushed back in reverse, so order is preserved) instead of recursing; a malformed
  reply with thousands of nested arrays ends in the normal "without text content" error, and
  `tests/engines-llm.test.js` covers it (47/47 pass at `a0713b2`). `8c8e2ec` `src/demo.js` adds
  framing words to `STOP_WORDS` and extends the two `questionShape` regexes with flat literal
  alternatives (`good\s+(?:way|place|…)`, `best\s+(?:…)`, `explain|describe|tell\s+me\s+about|walk\s+me\s+through`);
  timed at `a0713b2` on 98,000–150,000-character adversarial inputs: 0–3 ms each, still plain
  string output. `4526556` is a `CREDITS.md` line only, `71ac515` adds a documentation PNG,
  `987e406` edits `CHANGELOG.md` / `CONTRIBUTING.md`, `a28ea08` and `a0713b2` are tests only
  (the latter runs a starter through the standalone bundle in a temp dir).
- Third wave, one more packaging commit (`1c2e852`, reviewed at `1c2e852`): `.github/workflows/ci.yml`
  moves its `actions/checkout` / `actions/setup-node` pins to the same full SHAs `publish.yml`
  already uses (`3d3c42e5…` v7.0.1, `8fccf151…` v7.2.0); both were checked against the GitHub
  API tags at review time and match the upstream commits. `scripts/install.sh` computes
  `node_needs_sqlite_flag` from the already-parsed numeric `node_major`/`node_minor` and only
  prefixes its printed "Next steps" with `--experimental-sqlite` on Node 22.5–22.12; the
  `packaging/jackfield.service` change is a comment. No new download source, URL, token handling
  or command construction.

Re-checked at `eec24ae` (sixteenth pass; commits `c9a1b68`..`eec24ae`): **no open finding.**
Only two commits landed after the fifteenth pass and neither changes the trust boundaries:
- `src/ui/app.js` (`eec24ae`): `engineNoteFor()` returns `""` while `state.loaded` is false
  (`:1622`), so no engine hint is computed from an empty engine list; `loadState()` records
  `first = !state.loaded` before `applyState()` sets `state.loaded = true` (`:584-596`, `:606`),
  and `onStateLoaded(opts, firstLoad)` calls `renderSteps()` once on that first load when the
  editor is open on the same pipeline and clean (`:633-638`). `renderSteps()` (`:1786-1804`)
  only clears the container and appends `mk()`/`cableEl()` nodes whose text comes from
  `textContent`; no HTML string sinks were added (the pattern scan for `innerHTML`,
  `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval(`, `new Function`, `localStorage`,
  `sessionStorage`, `srcdoc`, `createObjectURL`, `javascript:`, `window.open`, `location.href`
  over `src/ui/app.js` still returns nothing). `src/ui/bundle.js` and `jackfield.js` are rebuilt
  in sync (`build.mjs --check` OK, 17 modules).
- `ed829dd`: `docs/assets/illustrations/plant.png` and `CREDITS.md` only.
- Re-verified at `eec24ae` (unchanged): `src/server.js` token gate before routing (`:899-907`),
  `constantTimeEquals` (`:129`), HMAC-derived cookie secret (`:890`), `Set-Cookie` with `HttpOnly;
  SameSite=Strict` (`:939`), Host guard in token-less mode (`:878-886`), artifact type allow-list
  and `inline` only for allow-listed types with `ARTIFACT_CSP` sandbox + `nosniff` + same-origin
  CORP (`:40-62`, `:831-842`), SSE client cap (`MAX_SSE_CLIENTS = 24`, `:19`, `:481`),
  `MAX_RUNS_KEPT = 300` (`:26`, `:760-761`), `server.maxConnections = 256` (`:968`).
  `src/engines/http.js`, `src/artifacts.js`, `src/engines/registry.js` and the adapters are
  unchanged since the fifteenth pass.

Addendum (same sixteenth pass, late deltas `6297de4`, `bb63de8`): `6297de4` touches
`tests/runner.test.js` only. `bb63de8` changes `src/demo.js` (demo replies only) and
`docs/DEMO.md`, with tests in `tests/demo.test.js` and the bundle rebuilt. The new
`IMPERATIVE_OPENING` regex and the two clause-scoped `DECLINES_*_CLAUSE` regexes use bounded
repetition (`{0,24}?`, `{0,40}?`, `(?!\bbut\b)`) on user-authored system-prompt text in demo
mode only; no network, filesystem, token, DOM or command surface is involved. Demo output is
still rendered as text by the UI. No new exposure.

Re-checked at `274f01a` (seventeenth pass; commits `883531c`..`274f01a`): **no open finding.**
- `scripts/install.sh` (`274f01a`): new `quote_target()` wraps the installed path in double
  quotes when it contains anything outside `[A-Za-z0-9._/@:+,=-]` and backslash-escapes `\`, `"`,
  `$` and backtick first (`sed -e 's/[\\"$`]/\\&/g'`), which is exactly the set POSIX sh treats
  specially inside double quotes, so a path with spaces, `$(...)`, backticks or newlines prints
  as inert literal text in the next-steps hints. It is display-only; nothing printed is executed
  by the installer, and download, checksum, target resolution and `chmod` are unchanged. The
  final hint now prints the repository URL for the service unit instead of a relative file path.
- `.github/workflows/ci.yml` (`274f01a`): two `need()` assertions on the new helper text plus a
  packaging job check that runs the installer into a path with a space and a path with `$` and
  asserts the printed lines are quoted; no new secrets, permissions, triggers or actions.
- `src/ui/app.js` (`6861d72`, rebuilt `src/ui/bundle.js` + `jackfield.js` in sync,
  `build.mjs --check` OK, 17 modules): SSE events for a tracked run now refresh
  `editor.lastRun` on any route, and returning to the editor reconciles `editor.lastRun` from
  `runCache` before `renderRunStatus()`. `renderRunStatus()` (`:2153-2177`) only appends nodes
  built with `mk()` / `textContent` (status class from the fixed `RUN_STATUS` map, run id
  through `encodeURIComponent`); the sink scan over `src/ui/app.js` still returns zero matches.
  No token, URL, storage or network change.
- `tests/qa-api.test.js` (`9760f27`): test file and comments only (adds a skipped regression test
  for the demo discover `added` field, QA finding F-15, which is a response-shape gap, not a
  security issue).
- `src/server.js`, `src/cli.js`, `src/engines/*`, `src/runner.js`, `src/store.js`,
  `src/artifacts.js`, `src/template.js`, `src/demo.js`, the container files and the service unit
  are unchanged since the sixteenth pass (`git diff --stat eec24ae..274f01a` lists only
  `scripts/install.sh`, `src/demo.js`, `src/ui/app.js`, the two bundles, CI, tests and docs).

Re-checked at `fac69a7` (eighteenth pass; commits `d348668`..`fac69a7`): **no open finding.**
- `src/engines/audio.js` (`fac69a7`): a TTS reply that is all printable text (JSON/HTML/XML error
  page or prose within its first 512 bytes) and was not sniffed as a known audio container is now
  rejected even when the engine omitted `Content-Type`, sent `application/octet-stream`, or
  declared `audio/*`; `looksLikeTextReply()` is a bounded linear scan over at most 512 bytes,
  runs only after `sniffAudioMime()` finds no WAV/OGG/FLAC/WebM/MP4/MP3/AAC signature, and the
  error preview is capped at 120 characters and stored like any other step error (<= 400 chars,
  rendered as text). Real container formats are sniffed first and raw PCM with non-printable
  leading bytes still falls back to `audio/wav` (the runner's `mediaMime()` and the serving
  allow-list are unchanged), so this only tightens what can become an artifact. The converse
  edge (printable-byte raw PCM rejected as text) is a false-negative for headless PCM, not a
  security exposure.
- `src/demo.js` (`11ae03e`): new `QUESTION_LEAD_IN` regex and `stripQuestionLeadIn` /
  `questionCandidate` helpers. The repeated group is a closed literal alternation followed by
  `\s+`, the `about` clause is bounded `{1,80}`, and at most two passes run; timed at `fac69a7`
  against 100k-character adversarial prompts (repeated `a `, `quick `, `i have `, `here is `,
  `the `, `question about `, `question: `) each returned in <= 26 ms. Demo output remains a plain
  string rendered as text.
- `.github/workflows/ci.yml` (`3ce46b7`): the container and Compose jobs now run a stored
  template pipeline and, in the Compose job, upload a small SVG and read it back byte-for-byte.
  The steps use the throwaway CI token only in quoted `-H` arguments to the local container,
  parse replies with `jq -n --arg` / `jq -r`, and never interpolate untrusted output into `run:`
  scripts (all variables are quoted). No new triggers, permissions, secrets or actions.
- `src/ui/index.html` (`caf5fe2`): brand-mark `width`/`height` 30 -> 28 only; `src/ui/app.css`
  (`9fe67ed`): wrapping/overflow rules (`min-width: 0`, `overflow-wrap: anywhere`) for the final
  run output panel, no `url()` or data-driven selectors; bundles rebuilt in sync. `819e4fa`,
  `d348668`, `24ccc49` are tests only; the remaining commits are docs, screenshots and
  illustration PNGs.
- Re-verified at `fac69a7` (unchanged): `src/server.js` token gate before routing,
  `constantTimeEquals`, HMAC-derived cookie, GET/HEAD-only `?token=` with same-path `Location`,
  Host guard in token-less mode, artifact allow-list + `ARTIFACT_CSP` sandbox + `nosniff` +
  same-origin CORP, upload streaming cap, SSE cap and run-history cap; `src/engines/http.js`
  streaming `readCapped` caps and `redirect: "error"`; `src/ui/app.js` sink scan returns zero
  matches; `node scripts/build.mjs --check` OK (17 modules). `SR-016` fixed; `SR-017` (INFO,
  programmatic-only timeout clamp) accepted for 0.1.x.

Addendum (same eighteenth pass, late deltas `9c1d31c`, `ec89b65`): `9c1d31c` only adds
`added: 0` to the demo-mode `POST /api/engines/discover` reply (response-shape parity with live
mode, re-enables the F-15 test; no data or trust-boundary change). `ec89b65` adds demo reply
shaping for live-information and better-to comparison questions: `LIVE_QUESTION` (built from a
joined array) and `COMPARISON_QUESTION` are flat alternations of literals with bounded
`{1,40}` ranges and one `[^?\n]*\bor\b` over a single line; `shape === "live"` / `"comparison"`
branches build plain strings stored by the runner and rendered as text. No network, fs, token,
DOM or command surface; no new exposure. `daa0e91` is CI only (weekly `schedule` trigger on
`ci.yml`; a wget stub on a restricted PATH exercises the installer's wget branch with GNU and
BusyBox help text); no new secrets, permissions, actions or download source.

Re-checked at `11db72d` (nineteenth pass; commits `739721a`..`76b5187`, plus late `11db72d`):
**no open finding.**
- `src/engines/audio.js` (`b7f1afd`): `timeoutFor` now clamps positive values (per-call or
  `engine.config.timeoutMs`) to `MAX_TIMEOUT_MS = 2147483647` and exports the constant, matching
  `ollama.js` / `openai.js`. Before, `AbortSignal.timeout` turned 2^31..2^32-1 ms into a 1 ms
  timer and threw `RangeError` above that, which `http.js` reported as an unreachable engine.
  `tests/engines-audio.test.js` covers 2^31-1, 2^32, 1e15, 1e300, `"9007199254740991"` and the
  non-finite values for `transcribe` / `speak` / `listModels`; 57/57 tests pass for
  `engines-audio`, `http-caps` and `artifacts-serve` at HEAD. `SR-017` now only covers the
  ComfyUI/A1111 `resolveTimeout` helpers and the central clamp in `http.js:49` (programmatic-only,
  INFO, accepted for 0.1.x).
- `scripts/build.mjs` (`e4fdce4`): `--check` now exits 1 when a required UI source
  (`index.html`, `app.css`, `app.js`, `icon.svg`) is missing or empty, in addition to the stale
  comparison. Build-time check only; no runtime code, network or input.
- `src/ui/index.html` (`739721a`, `76b5187`): the runs-list column is a `<section>` labelled by a
  new `sr-only` `h2`, and the editor side column is a plain `<div>` instead of an `<aside>`
  (nested complementary landmarks). Static markup only, no id removed, no script or data;
  `src/ui/bundle.js` / `jackfield.js` rebuilt in sync (`50cb08b`). `05dc82c` is an illustration
  PNG and a `CREDITS.md` line.
- `src/engines/ollama.js` (`11db72d`): `apiBase` now also drops a trailing `/v1`,
  `/v1/chat/completions` or `/v1/models` (whole segment, case-insensitive) from the configured
  engine URL in a loop, so `http://host:11434/v1` reaches `/api/tags` and `/api/chat` instead of
  `/v1/api/tags`. The regex is end-anchored with no nested quantifiers (linear), only strips a
  suffix of the already-validated `engine.url` path and cannot change host, port or scheme; the
  `http(s)://` check runs again after stripping. Edge (not a security issue): a bare hostname
  literally named `v1` with no port (`http://v1`) collapses to `http:` and fails with the clear
  "must start with http:// or https://" error before any request is made; adding a port or path
  avoids it.
- Re-verified at `76b5187` (unchanged since the eighteenth pass unless noted): `src/server.js`
  token gate before routing (`:923-932`), `constantTimeEquals` (`:129`), HMAC-derived cookie
  (`:890`), GET/HEAD-only `?token=` with same-path `Location` (`:900`, `:933-942`), Host guard
  in token-less mode (`:878-886`, `:923-926`), artifact allow-list + `ARTIFACT_CSP` sandbox +
  `nosniff` + same-origin CORP (`:37`, `:825-842`), upload `Content-Length` pre-check and
  streaming cap (`:807-813`), SSE cap (`MAX_SSE_CLIENTS = 24`, `:19`, `:481`), `MAX_RUNS_KEPT =
  300` (`:26`, `:760-761`), `maxConnections = 256` (`:968`); `src/engines/http.js` unchanged
  since `77c4c18` (`redirect: "error"` at `:52`, 50 ms floor at `:49`, `readCapped` caps);
  discovery in `src/engines/registry.js:230-237` still probes only the fixed `127.0.0.1` list;
  `src/ui/app.js` unchanged since `6861d72`, sink scan returns zero matches; only raw `fetch(`
  outside `http.js` is the comment at `audio.js:77`; `node scripts/build.mjs --check`: OK
  (17 modules).

Addendum (same nineteenth pass, late deltas `6d1258f`, `b44988d` landed while pushing; this commit
is rebased on top): `6d1258f` tightens `src/store.js` `listRuns({ limit })` so only real numbers
and non-empty numeric strings are treated as a limit (booleans, arrays and objects that `Number()`
would coerce, e.g. `true` → 1, now fall back to 50), with tests in `b44988d`; `jackfield.js`
rebuilt. Parameterized SQL and the 1..500 clamp are unchanged; tightening only, no new exposure.

Re-checked at `d7d5d47` (twentieth pass; commits `11db72d`..`d7d5d47`): **no open finding.**
- `src/engines/ollama.js` (`d7d5d47`): `chat()` accepts an optional top-level `think` field taken
  from the call argument or `engine.config.think` (explicit argument wins; `null`/absent omits the
  field). `thinkOption` passes booleans through and accepts only `"low"`, `"medium"` or `"high"`
  (trimmed, lowercased) strings; every other type or value throws a fixed-text `Error` before any
  request is built, surfaced through `formatError` (<= 400 chars, no stack). The value is placed in
  the JSON request body only; URL, headers, redirect refusal, sizing caps and the `engine.config`
  8 KB validator are unchanged. No new input, network or output surface.
- `src/store.js` (`6d1258f`): `listRuns({ limit })` now accepts only real numbers and non-empty
  numeric strings, so booleans/arrays/objects that `Number()` coerced (`true`, `[5]`) fall back to
  50 instead of becoming a SQL `LIMIT`; the finite truncate/clamp to 1..500 and the single
  parameterized statement are unchanged. Tests in `b44988d`. Tightening only.
- `src/demo.js` (`dc24262`): reply-recipient and topic regexes are bounded or anchored
  (`REPLY_ADDRESS` lazy `{1,48}` with a fixed lookahead, `REPLY_ABOUT` `{2,70}`, `REPLY_TOPIC_STOP`
  anchored line tail, `ABBREV_END` anchored literal alternation); `splitSentences` merges pieces
  after abbreviations in one linear pass; the name is re-validated against a bounded
  capitalization pattern before it can appear as a greeting. Timed via `createDemo().chat` on
  100k-char adversarial prompts (`"Dr. "` / `"A. "` repeats): <= 175 ms. Output is still a plain
  string rendered as text by the UI; demo-only, no network/fs/token/DOM/command surface.
- `src/ui/app.js` (`e504f87`), rebuilt bundles: `seedEditorLastRun` picks the newest summary for
  the open pipeline from `state.runs` and loads the full run from `runCache` or one same-origin
  `/api/runs/` + `encodeURIComponent(id)` GET, then updates `editor.lastRun` (only if not older
  than the current run) and calls the existing `renderRunStatus()`, which builds nodes with
  `textContent`. Stale responses are dropped when the editor switched pipeline or the tracked id
  was cleared; no HTML string, attribute-from-data, token/storage or URL change.
- `src/ui/index.html` (`b28dfdf`), rebuilt bundles: static "CLI flags" table and "Specifications"
  card in the `#api-content` fallback; literal markup only, no script, no data source.
- `.github/workflows/ci.yml` (`1a099b1`): new no-token Compose first-run step runs with
  `env JACKFIELD_TOKEN=` (empty for that command only), polls `docker compose logs` for the
  one-time `/?token=` URL and the shown-once notice, checks `401` without a token, `200` with the
  logged token via a quoted `-H "X-Jackfield-Token: $onetime_token"`, and container health
  `healthy`. All variables are quoted, uses the already-present `jq`, no new triggers, secrets,
  permissions, actions or artifact uploads; the throwaway local container token appears only in
  the disposable runner's steps/logs (printed solely on failure diagnostics).
- `2c76ee9` (runner tests), `1edd935` (QA live-pass notes), `a1c3f57` (screenshots), docs/assets
  (`d03c67d`, `4b78aa6`, `7d8b7a9`, `b3e9b8e`, `dc27f0e`, `578432a`) change tests, docs and images
  only. `node scripts/build.mjs --check`: OK (17 modules); sink scan zero matches; 187/187 tests
  pass for `engines-llm`, `demo`, `store` and `qa-api`. `SR-016` stays fixed; `SR-017` remains
  informational (accepted for 0.1.x).

Addendum (late deltas landed during this pass, on top of `d7d5d47`): `496f414` makes the runs
view open the newest run by replacing the hash with `#/runs/` + `encodeURIComponent(id)` from
`state.runs[0]` (same-origin hash route only, loops back through the id-bearing route); sink scan
zero matches, build check OK (17 modules), 83/83 tests pass for `qa-api` and `runner`. `13742bf`
is docs wording only; `96137f7` / `ecfc927` add clock and camera illustration PNGs plus
`CREDITS.md` lines. No open finding.

Re-checked at `23a97e1` (twenty-first pass; commits `d7d5d47`..`23a97e1`): **no open finding.**
- `src/engines/ollama.js`, `src/engines/openai.js` (`e53a3a1`, rebuilt `jackfield.js`): `apiBase()`
  splits off `scheme://authority` and strips endpoint-looking suffixes from the path only. Ollama
  drops trailing `/api/tags`, `/api/chat`, `/v1`, `/v1/chat/completions`, `/v1/models` in a loop;
  the OpenAI-compatible adapter drops `/v1/chat/completions` or `/v1/models` only when they
  directly follow `/v1`, keeps other path prefixes (`/models`, `/llama/chat/completions`) and
  appends `/v1` when the path does not already end in it. A host literally named `v1` is no longer
  collapsed. Scheme, host and port still come verbatim from the token-holder's configured
  `engine.url`; the `^https?://` check is re-run on the result before any request, query/fragment
  stripping and embedded-credential rejection are unchanged. Both patterns are end-anchored with
  closed alternatives and no nested quantifiers, so there is no catastrophic backtracking. The
  Ollama strip loop runs once per trailing segment and each pass copies the whole path, so a
  programmatic URL far beyond the validator cap costs O(n²) copying (`SR-018`, INFO); every HTTP
  path goes through `normalizeUrl`, which caps `engine.url` at 300 characters, so at most ~37
  passes run (measured 0.04 ms at the cap). This is still "whoever holds the token chooses the
  engine URL" (see §4.7), not a new outbound target.
- `src/engines/audio.js` (`f0b698c`, rebuilt `jackfield.js`): `listModels()` now rethrows the two
  body-read failures `http.js` reports as plain `Error`s (message ending `stopped answering while
  sending its reply.` → `ETIMEOUT`, or `closed the connection before replying.` → `ECONNRESET`)
  instead of falling back to the default/configured model list, so a stalled or half-sent
  `/v1/models` reply marks the engine offline rather than online with fallback models. The test is
  an anchored linear regex over the fixed message text built in `src/engines/http.js:129-130,172-173`
  (never engine-supplied content) and only affects registry status and discovery. Note for later
  hardening: a dedicated error code set by `http.js` on body-read failures would be sturdier than
  matching the wording of the message.
- `scripts/install.sh`, `.github/workflows/ci.yml` (`7807425`): the wget fallback now passes options
  before the URL (`wget --https-only -q -O "$tmp" "$url"` / `wget -q -O "$tmp" "$url"`), so a strict
  option parser cannot read `-O "$tmp"` as extra URLs and write a download into the current
  directory under an unexpected name; the CI wget stub fails loudly on any option after the URL and
  leaves a partial file behind on a simulated failure so the installer's cleanup trap is exercised.
  The download URL is still the fixed HTTPS `raw.githubusercontent.com` address and the temp path
  comes from `mktemp`. The residual noted in `SR-009` (no checksum/signature verification, BusyBox
  wget without HTTPS-only redirects) is unchanged.
- `src/ui/app.css` (`23a97e1`), rebuilt bundles: responsive breakpoints only (720 px seam, fixed
  mobile top bar hiding `#engine-pill` and the sidebar note on narrow screens); no data-driven
  selector, no `url()`.
- `src/demo.js` (`4fbec25`), rebuilt bundle: `questionKeywords()` drops a leading generic action
  verb (fixed `Set` of literals) from advice-question keywords; `keywords()` is unchanged, output is
  still a plain string rendered as text by the UI, demo-only.
- Tests and images only: `tests/server.test.js` (`15d956d`) adds a declared oversize upload → 413
  before the body is sent and a >300 stored runs retention/prune test; `docs/screenshots/*.png`
  (`5deda4f`).
- `node scripts/build.mjs --check`: OK (17 modules); sink scan over `src/ui/app.js` zero matches;
  176/176 tests pass for `engines-llm`, `engines-audio`, `http-caps`, `artifacts-serve` and `demo`.
  `SR-016` stays fixed; `SR-017` remains informational (accepted for 0.1.x); one new informational
  item, `SR-018` (programmatic-only: an Ollama `engine.url` far beyond the 300-character validator
  cap makes the `apiBase()` suffix-strip loop quadratic in URL length; not reachable through the
  HTTP API, see the findings file).

Addendum (late deltas that landed on `origin/main` during this pass, on top of `23a97e1`):
`306bbc2` rewrites `questionShape()` in `src/demo.js` so generic action verbs only signal advice
when the question is framed around the asker (`goalVerb` + `askerFramed` literal alternations,
`plainFactual` with a fixed negative lookahead; `goalOrAdvice` built from a constant string, no
input interpolation) — linear regexes, plain-text output, demo-only. `9c8b93e` redraws the mark's
cable in `src/ui/icon.svg` (static paths only, no script, no external reference) and rebuilds the
bundles. `d30f110` adds download retries to `scripts/install.sh`: curl gains `--connect-timeout 15
--retry 3 --retry-delay 1` while keeping `--proto '=https' --proto-redir '=https' --tlsv1.2
-fsSL`; only GNU wget (detected by `--https-only` in its help output) gets `--tries=3
--timeout=30`, BusyBox wget keeps the plain quoted form; options stay before the URL, the URL is
the fixed HTTPS `raw.githubusercontent.com` address and `$tmp` comes from `mktemp`. Retries only
re-request the same HTTPS URL; the `SR-009` residual (no checksum/signature, BusyBox without
HTTPS-only redirects) is unchanged. `979c71c` (server test for `config.think` over the live stub),
`bc39b02` (runner tests for tts/stt/image artifact chaining) add tests only; `fdca6ff` is docs;
`1b49c7f` / `b282659` refresh screenshots; `33421cb` adds a toaster illustration. No open finding.
Twenty-second pass, on top of `1046a2f` (delta after `02dcb9f`): **no open finding.** `1046a2f`
adds `tabindex="-1"` to the six static view headings and `autocapitalize="off"
autocorrect="off"` to the engine settings textarea in `src/ui/index.html` (markup attributes
only, no new elements, handlers or data paths; `jackfield.js` / `src/ui/bundle.js` regenerated
and `build.mjs --check` passes, 17 modules). Re-verified against the current tree: sink scan of
`src/` (no `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`/`eval`/`new Function`;
the only `child_process` use is `cli.js:173` `spawn(cmd, args)` for `--open`, fixed command with
an argument vector and no shell), token gate (`server.js:892-942`: hashed `timingSafeEqual`,
GET/HEAD-only `?token=`, same-path 303 with `token` stripped and `HttpOnly; SameSite=Strict`
opaque cookie), Host guard before auth in token-less mode (`server.js:878-886, 923`), artifact
responses (`server.js:37, 825-842`: allowlisted mime, `ARTIFACT_CSP` with `sandbox` and
`default-src 'none'`, `nosniff`, `CORP: same-origin`, `Content-Disposition` with sanitized ASCII
filename, non-allowlisted types forced to attachment `application/octet-stream`), upload cap
checked on declared length and streamed body (`server.js:807-813`). Tests:
`node --test tests/demo.test.js tests/server.test.js tests/build.test.js` 135/135 pass. `SR-018`
stays informational; no code change requested.
Twenty-third pass, on top of `3abf574` (deltas after `1046a2f`): **no open finding.** The delta
is behavior- and hardening-focused: `45bcdf4` lets Ollama's `apiBase()` strip a bare `/api`
suffix from the URL path only (host/scheme untouched, `^https?://` re-checked; `SR-018` stays
informational); `5f7ed76` caps runner errors via `capText` without splitting a surrogate pair
and honours an empty `modelsFor()` list instead of leaking other-capability models as fallback;
`e5f06f3` and `6f4f7f6` add greeting, small-talk and manner-prompt detection in `src/demo.js`
with anchored/closed literal regexes, bounded repeats and static plain-text replies only;
`b3dedc4` hardens `scripts/install.sh` (`mktemp` beside the destination, `chmod 0755`, dash-
prefixed destinations normalised, checksum before `chmod`/`mv`, cleanup trap; `SR-009` residual
unchanged); `96b0bbf` builds runner template contexts with null-prototype maps so step/input ids
named like prototype properties stay ordinary entries (`src/template.js` already uses
own-property lookups only); `75eadf1` and `3abf574` make the OpenAI/Ollama adapters surface
refusal text and string `detail` fields through `snippet(..., 200)`, walking content parts with
an explicit stack and also accepting a lone `{type:"refusal", refusal}` part; `dfddf36` reduces
BCP-47 locale tags to the primary language subtag with anchored linear regexes before sending
`language` as a multipart field; `225ede7` tracks the editor dirty flag by comparing a normalised
JSON fingerprint of the draft (no new sink, storage or network use); and `f653c10` enforces
strict Host parsing in `src/server.js` (`hostHeaderName` 167-182, `hostAllowed` 884-895):
bracketed IPv6 must match `^\[[0-9a-f:.]+\](?::[0-9]{1,5})?$`, exactly one colon requires
`host:<digits>`, multi-colon values match the allow-list only as a whole, and `.localhost`
labels must be valid DNS labels within 253 characters. That closes the Host-guard edge cases
recorded as `todo` tests in `tests/server.test.js` (trailing junk after `[::1]`, userinfo or
non-numeric ports, empty/hyphen-only `.localhost` labels); the three tests are enabled and pass,
and §4.2 now describes the strict rules. Remaining deltas are docs, screenshots, PNG/SVG assets
(`5d6f6ae`, `c913300`, `8898a69`), CI concurrency keys (`ab02fa3`, `9a4fabd`, adding
`github.sha` to the group with no new triggers/permissions/interpolation) and tests. Re-verified
at `3abf574`: sink scan of `src/` zero matches (only `cli.js:173` `spawn` for `--open`, no
shell); token gate `server.js:901-946`; Host guard before auth in token-less mode
`server.js:932-935`; artifact allow-list/CSP/`nosniff`/`CORP: same-origin` `server.js:37, 58,
836-845`; upload cap `server.js:812-816`; `JSON_LIMIT` 512 KB (`server.js:22`);
`MAX_SSE_CLIENTS = 24`; `server.maxConnections = 256`. `node scripts/build.mjs --check` passes
(17 modules); full `node --test tests` 541 pass, 0 fail, 3 skipped (POSIX-only permission tests
on Windows), 0 todo. `docs/SECURITY.md` and root `SECURITY.md` unchanged and accurate; no code
change requested. Late deltas landed while this pass was pushing (reviewed at `359d290`):
`0f07bd1` docs/ENGINES.md, FAQ.md, USAGE.md; `346556f` `tests/qa-api.test.js` only;
`359d290` mug/rotary-phone/lantern PNG illustrations + docs/CREDITS.md — no `src/` changes, no
security impact.
Twenty-fourth pass, on top of `5bb0253` (deltas `62d2552..5bb0253`): **no open finding**, and
`SR-018` is fixed by `c7b3137`. `b041153` in `src/demo.js` strips a relative clause
(`who|that|which`) from the reply recipient with one greedy end-anchored scan on a single
address string, and adds `TRAILING_REPLY_INSTRUCTION`, an anchored regex built from the existing
`REPLY_LEAD` / `REPLY_MANNER` pieces with closed literal alternatives and bounded repeats (at
most three words before `tone|voice|style|way|manner|language`), tested on 100,000–200,000
character adversarial lines at 6–23 ms; replies remain plain text and the demo path has no
network, file or DOM surface. `bf26753` is static CSS (`min-width: 0` on grid children,
`minmax(0, 1fr)` single-column tracks). `b82d4a4` adds `-h/--help` (usage printed from a quoted
heredoc, no expansion, exits 0 before any Node check, network call or DEST write) and rejects an
unknown first argument through `fail` (fixed `%s` format); the CI stub asserts neither case
fetches or creates the destination. `b77a39e` is tests only (pipeline per-field caps and non-list
shapes, no expectation relaxed). `node scripts/build.mjs --check` passes (17 modules).
Late deltas pulled from `origin/main` in this pass (reviewed at `5bb0253`): `c7b3137` replaces
Ollama's repeated suffix-strip regex with `stripEndpointSuffix()` (`src/engines/ollama.js:35-72`):
the path is split on `/`, lowercased once, and at most six literal suffix tuples (`api`,
`api/tags`, `api/chat`, `v1`, `v1/chat/completions`, `v1/models`) are matched from the end;
the whole path can never be consumed (`suffix.length >= end` guard), trailing empty segments
are dropped, `scheme://authority` is concatenated back verbatim and `^https?://` is re-checked.
Cost is linear in path length, which closes `SR-018` (fixed, verified). `b36ba90`
(`src/engines/audio.js:208-226`, `:428-433`) makes `resolveSpeakMime()` reject a declared
allow-listed container audio type when the bytes do not sniff as that type and the body is
entirely printable text; it returns `""`, so `speak()` throws with the sanitized declared type
and a `snippet(..., 120)` preview instead of saving an error page as audio. Raw `audio/pcm` stays
trusted as declared and sniff-matching or binary bodies are handled as before. `db36c92`
(`src/store.js:209-240` and the three update functions) wraps `updateEngine`, `updatePipeline`
and `updateRun` in `writeTransaction()`: `BEGIN IMMEDIATE`, rollback on error, commit with
rollback on commit failure, joining an existing transaction when `db.isTransaction` is true;
all SQL is unchanged and parameterised. `227cbe1` (docs) and `5bb0253` (screenshots) carry no
security surface.
Three informational observations are recorded, none open or reachable within scope (each
needs the token — which is admin — or a local process in token-less mode, where the documented
trust boundary already excludes other local users): **`SR-019`**, in `src/demo.js` a prompt of
`reply` + N spaces + `to` (or `respond`/`write` + spaces + `all`/`back`) costs about 0.18 s at
12.5k characters and 0.38–0.40 s at the 20k input cap, identical before `b041153`, demo mode
only; **`SR-020`**, `writeTransaction()` relies on `db.isTransaction`, which older Node 22
releases in the declared `>=22.5` range may not expose, so only a programmatic caller that
already began a transaction through `_db` would see a SQLite error there (server, runner and
CLI never do); **`SR-021`**, template rendering is single-pass but unbounded in output: an
8,000-character template of 1,000 `{{prev}}` references against a 100,000-character previous
text renders 100,000,000 characters (`src/runner.js:929-930, 973, 1000` pass rendered LLM/TTS/
image prompts without a post-render cap; template and output steps truncate only after
rendering). Optional follow-ups for owners: collapse whitespace runs or length-gate in demo
chat; use the segment walk or a feature check for `isTransaction`; wrap rendered prompts in
`capText(render(...), MAX_TEXT)`.
Re-verified at `5bb0253` (unchanged files): sink scan of `src/` has zero matches for
`innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`/`eval(`/`new Function`/`srcdoc`/
web storage; the only `child_process` use is `src/cli.js:9, 173` (`spawn` for `--open`, no
shell); `db.exec` only runs fixed PRAGMA/schema/transaction strings. Token gate
`src/server.js:901-946` (hashed `timingSafeEqual`, GET/HEAD-only `?token=`, same-path 303
stripping `token`, opaque `HttpOnly; SameSite=Strict` cookie), Host guard and strict parser
`src/server.js:167-182, 878-895, 932-935` (token-less mode only, documented), artifact
allow-list + `ARTIFACT_CSP` (`default-src 'none'; style-src 'unsafe-inline'; sandbox`) +
`nosniff` + `Cross-Origin-Resource-Policy: same-origin` + inline only for allow-listed
image/audio types (`src/server.js:37, 58, 828-848`), upload caps on declared length and
streamed body, `JSON_LIMIT` 512 KB, `MAX_SSE_CLIENTS = 24`, `maxConnections = 256`, engine
fetches in `src/engines/http.js:52` still use `redirect: "error"` with capped reads (16 MB JSON,
64 MB buffer) and the discovery probe list remains fixed `127.0.0.1` URLs. `docs/SECURITY.md`
and root `SECURITY.md` re-read: still accurate; no change needed.
Late deltas merged while this pass was being prepared (reviewed at `6b06fdc`; this pass's docs commit
is `0a6445a`): `5a33cd0` clamps `timeoutMs` in `src/engines/http.js:43-56` to
`[50, 2147483647]` before `AbortSignal.timeout(ms)`, so oversized programmatic values can no
longer overflow the timer or throw a `RangeError`; `SR-017` is fixed. `f20f6cf` (`src/demo.js`)
adds inline action-item heading handling and a system-prompt `Reply to <Name>` rule: new regexes
are anchored with closed literal alternatives and bounded runs (`[^:\n]{0,50}`,
`[^:]{1,160}`), the numbered-run split `\s+(?=\d{1,2}[.)]\s+\S)` is a single lookahead scan;
`WANTS_REPLY_TO_NAME` is case-sensitive on a capitalised name, plain-text output only, no new
surface. `6b06fdc` only adds CI checks (image file bytes `cmp`, healthcheck probe branches with
the logged token passed via `-e` inside the job, no new triggers, permissions or untrusted
interpolation). No open finding; `SR-019`–`SR-021` remain informational and out of scope.

Re-checked at `8792677` plus late `2f89775`/`1e35be4` pulled during the pass push (thirtieth pass;
commits `5a76e29`..`1e35be4`, including the late `b368bc6`/`bc33a33`/`7af1297` from the previous
pass): **no open finding.**
- `a2d457e` `src/runner.js` (+ `jackfield.js`, `tests/runner.test.js`): rendered engine inputs are
  capped with `capText(render(...), MAX_TEXT)` before any adapter call — LLM `system` and `prompt`
  (`:934-935`), STT audio reference (`:948`), TTS text (`:978`), image prompt and negative prompt
  (`:1005-1007`) — the same 100,000-character limit already used for template/output steps.
  `capText` never splits a surrogate pair. This closes `SR-021` (the response text caps remain as
  before). The expanded string is still built transiently before truncation; only a token holder
  or local process can author such a pipeline, so no finding.
- `8792677` `src/engines/ollama.js` (+ `jackfield.js`, `tests/engines-llm.test.js`): three new
  literal suffix tuples (`v1/completions`, `v1/embeddings`, `v1/responses`) are added to the
  existing seven in the linear segment walk in `stripEndpointSuffix()` (`:39-76`). Only whole trailing path
  segments are dropped, `/v1/<endpoint>` pairs only directly after `/v1`, so lookalike prefixes
  such as `/llama/completions` stay intact; `scheme://authority` is untouched and the `^https?://`
  check plus credential rejection in `apiBase()` (`:94-121`) are unchanged. Registry URL cap
  (300 chars) still applies; no new target, header or body.
- `b368bc6` `src/engines/ollama.js` (`:126-147`), `src/engines/openai.js` (`:89-108`) and
  `80f3d3a` `src/engines/audio.js` (`:460-485`) (+ bundles, tests): `errorDetail()` also accepts
  FastAPI-style validation lists (`detail:[{msg}]`). Only string `.message`/`.msg`/`.detail`
  members are read (no coercion of arrays/objects), joined in order with `"; "`, and the loop
  returns `slice(0, 400)` as soon as the accumulator reaches 400 characters. Work is linear in
  the 16 MB-capped error body; the result goes through the existing `snippet()` (≤ 200 chars in LLM
  and transcribe errors, ≤ 120 chars in audio rejection previews) and the normal ≤ 400-character
  step-error text path, rendered as text by the UI. No new request or surface.
- `3c16e33` `src/ui/app.css` (+ bundles): static `.type-badge` shares the `.type-tag` pill rule
  with fallback colours only; no `url()`, data-driven selector or script change. `744334e`
  `.github/workflows/ci.yml`: fixed regex matches the full one-time token notice line; no new
  trigger, permission, secret or untrusted interpolation. `1db1908` tests only (`tests/server.test.js`
  pins the 15 s SSE heartbeat and stream reuse after idle); `3690546` screenshots only;
  `bc33a33`/`7af1297` documentation notes.
- Late deltas pulled during the push: `1e35be4` `src/demo.js` (+ `jackfield.js`, tests,
  `docs/DEMO.md`) replaces the three fixed fallback topic strings in `questionReply()` with a
  frozen `QUESTION_FALLBACKS` table keyed by the existing `questionShape()` result and defaulting
  to the advice entry. Output is still plain demo string text via the existing text-only renderer;
  no new regex, request, path or DOM surface. `2f89775` updates `docs/USAGE.md`, `docs/FAQ.md`
  and `docs/ENGINES.md` only (documents the 100,000-character cap on engine inputs and the joined
  validation-list errors; no command, flag, URL or security-claim change).

Re-verified unchanged on the tree: token gate `src/server.js:901-951` (hashed `timingSafeEqual`,
GET/HEAD-only `?token=`, same-path 303, `HttpOnly; SameSite=Strict` HMAC cookie), Host guard,
artifact allow-list + `ARTIFACT_CSP` (`:37`) + `nosniff` + `Cross-Origin-Resource-Policy:
same-origin`, upload cap, `JSON_LIMIT = 512 * 1024` (`:22`), `MAX_SSE_CLIENTS = 24` (`:19`),
`MAX_RUNS_KEPT = 300` (`:26`), `maxConnections = 256` (`:977`); `src/engines/http.js:58` is the
only engine `fetch(` call (`redirect: "error"`, `MAX_TIMEOUT_MS` clamp `:46, 55`, streaming
`readCapped` `:82`); discovery in `src/engines/registry.js:230-238` is still the fixed 8-entry
`127.0.0.1` list; sink scan over `src/*.js`, `src/engines/*.js`, `src/ui/app.js` returns only
`cli.js:9` (`spawn` require for `--open`, fixed argument vector, no shell), `app.js:325`
(same-origin `fetch` wrapper) and the `audio.js:77` comment. `node scripts/build.mjs --check`:
OK (17 modules, bundles in sync). Full `node --test tests`: 584 tests, 581 pass, 0 fail, 3
skipped (POSIX-only on Windows), 0 todo. `docs/SECURITY.md` and root `SECURITY.md` re-read:
unchanged and accurate. `SR-020` remains informational for 0.1.x; `SR-021` is fixed.

Re-checked at `53d9c3e` (thirty-first pass; commits `8792677`..`53d9c3e`): **no open finding.**
- `5e63ade` `src/store.js` (+ `src/server.js`, `tests/lifecycle.test.js`): the connection handle
  becomes a closure variable (`openDb()`), `reopen()` opens it again after `close()` (no-op while
  open, `false`/`true` return), `close()` is idempotent, and `_db` becomes a getter. `openDb()`
  repeats the same `0700` directory / `0600` pre-create and best-effort `chmod` on the database
  and its `-wal`/`-shm` sidecars as the initial open, plus the same PRAGMAs and schema. Every
  store method still prepares its statement per call through the closure handle (no statement is
  cached against a closed handle), SQL stays static with `?` bindings, and the `writeTransaction`
  probe is unchanged. `src/server.js:989` calls `store.reopen()` at the top of `start()` (only
  when it is a function), before any engine refresh or listen; a failed reopen throws before the
  server binds. A second `start()` without `stop()` is still rejected. For `:memory:` the reopened
  database is empty, which is inherent; file-backed data persists. Restarting the runtime is a
  local operator action; no new HTTP route, header, file path or trust boundary.
- `ee4bb3e` `src/runner.js` (+ `jackfield.js`, `tests/runner.test.js`): the TTS step's display
  text uses `capText(text, 2000, "")` instead of `text.slice(0, 2000)` so a surrogate pair is never
  split; same 2000-unit bound, plain text stored in the run record and rendered as text.
- `f22f20c` `src/engines/ollama.js`, `src/engines/openai.js` (+ `jackfield.js`, tests): `chat()`
  rejects a `system` value that is neither `undefined`, `null` nor a string with a fixed message
  before anything is sent; omitted/null/blank still means "no system message". The runner always
  passes a rendered string, so this only affects direct adapter callers; no new request or output.
- `53d9c3e` `src/engines/audio.js` (+ `jackfield.js`, tests): `apiBase()` now strips a pasted
  endpoint suffix (`/audio/transcriptions`, `/audio/speech`, `/models`) from the path portion only,
  using the same anchored two-group regex as `ollama.js`/`openai.js` (`^(https?://[^/]*)(/...)?$`,
  linear). A hostname ending in `models` is kept intact; credentials are still rejected, the
  `^https?://` check and the `/v1` join are unchanged. `apiBase` is added to the exports for the
  new test; no new target, header or body.
- `c77f4eb` tests only (`tests/server.test.js` live setup with a loopback mock engine,
  `tests/build.test.js` env-configured bundle startup). `e222bf0`/`9c0de09` documentation and
  asset only; `e8fa73f` test log note; `af90b38`/`857508c` screenshots only.

Re-verified unchanged on the tree (line numbers in `src/server.js` before `:988` are unchanged by
the two-line addition there): token gate `src/server.js:901-951`, Host guard `:932-935`/`:884`,
artifact allow-list + `ARTIFACT_CSP` (`:37`, `:841`), `JSON_LIMIT = 512 * 1024` (`:22`),
`MAX_SSE_CLIENTS = 24` (`:19`), `MAX_RUNS_KEPT = 300` (`:26`), `maxConnections = 256` (`:977`);
`src/engines/http.js:58` is the only engine `fetch(` call (`redirect: "error"`); discovery in
`src/engines/registry.js:230-238` is still the fixed 8-entry `127.0.0.1` list; sink scan over
`src/*.js`, `src/engines/*.js`, `src/ui/app.js` returns only `cli.js:9` (`spawn` require for
`--open`, fixed argument vector, no shell), `app.js:325` (same-origin `fetch` wrapper) and the
`audio.js:88` comment. `node scripts/build.mjs --check`: OK (17 modules, bundles in sync). Full
`node --test tests`: 592 tests, 589 pass, 0 fail, 3 skipped (POSIX-only on Windows), 0 todo.
`docs/SECURITY.md` and root `SECURITY.md` re-read: unchanged and accurate. `SR-020`/`SR-021`
remain informational for 0.1.x.

Re-checked at `bce0014` (thirty-second pass; commits `53d9c3e`..`bce0014`, including the late
`5e735d3`/`be0944c` from the previous pass): **no open finding.**
- `5e735d3` `src/store.js` (+ `jackfield.js`, `tests/store.test.js`): `addPipeline`, `addRun` and
  `addArtifact` now take their timestamp from one shared `nextStamp(table, column, {plausibleOnly})`
  helper, also used by `updatePipeline`. The table/column names are fixed literals at the three
  call sites (never request data); `MAX(column)` is read inside the immediate write transaction
  through `writeTransaction()`, and every insert/update stays parameterized with `?` bindings.
  Run/artifact clocks ignore stored stamps more than 24 h from now, so an odd legacy text stamp
  cannot steer later rows; a caller-supplied `createdAt` is still kept (coerced with `String(...)`).
  Ordering fix only; no new SQL surface, route, header, path or request.
- `be0944c` `src/engines/a1111.js`, `src/engines/comfyui.js` (+ `jackfield.js`,
  `tests/timeout-clamp.test.js`): `resolveTimeout()` now returns
  `Math.min(http.MAX_TIMEOUT_MS, Math.max(1, Math.floor(n)))` for finite positive values and the
  fallback otherwise, matching the shared 32-bit ceiling and floor used by `http.js`. Closes the
  `SR-017` residual for the two image adapters: a programmatic timeout can no longer overflow the
  timer or make a running engine look offline. No new target, header or body.
- `bce0014` `scripts/install.sh` (+ `.github/workflows/ci.yml`): `quote_target()` now also quotes
  next-step hint paths containing `=`, so a relative install name such as `jack=field` is printed
  as `"jack=field" --demo` and cannot be read as a shell variable assignment when copied; the
  existing `-` -> `./` prefix and double-quote escaping of `\`, `"`, `$` and backtick are unchanged,
  and quoting applies only to the printed hint. CI adds a `jack=field` fixture asserting the quoted
  hints. No runtime change.
- `cba78f3` `docs/THREAT-MODEL.md` only (thirty-first pass notes); `3a662ec`/`6d1c3dd`
  `docs/assets/illustrations/compass.png` + `kite.png` and `docs/CREDITS.md` only.

Re-verified unchanged on the tree: token gate `src/server.js:901-951` (hashed `timingSafeEqual`,
GET/HEAD-only `?token=`, same-path 303 stripping `token`, opaque HMAC cookie with `HttpOnly;
SameSite=Strict`), Host guard, artifact allow-list + `ARTIFACT_CSP` + `nosniff` +
`Cross-Origin-Resource-Policy: same-origin`, upload cap, `JSON_LIMIT = 512 * 1024` (`:22`),
`MAX_SSE_CLIENTS = 24` (`:19`), `MAX_RUNS_KEPT = 300` (`:26`), `maxConnections = 256`;
`src/engines/http.js` unchanged (`redirect: "error"`, `readCapped`), discovery in
`src/engines/registry.js:230-238` still the fixed 8-entry `127.0.0.1` list, sink scan still only
`cli.js:9` (`spawn` require for `--open`, fixed argument vector, no shell), `app.js` same-origin
`fetch` wrapper and the `audio.js` comment. `node scripts/build.mjs --check`: OK (17 modules,
bundles in sync). Full `node --test tests` at `bce0014`: 598 tests, 595 pass, 0 fail, 3 skipped
(POSIX-only on Windows), 0 todo. `docs/SECURITY.md` and root `SECURITY.md` re-read: unchanged and
accurate. `SR-020` remains the only informational item for 0.1.x; `SR-017` is closed.

Re-checked at `348e42a` (thirty-third pass; commits `bce0014`..`348e42a`): **no open finding.**
- `0f6d60c` `src/demo.js` (+ `jackfield.js`, `docs/DEMO.md`, `tests/demo.test.js`): "Should I
  learn Rust or Go?", "choose between X and Y" and "which should I pick, X or Y?" now route to
  the comparison reply. `COMPARISON_QUESTION` stays a constant-built alternation of closed
  literals (`CHOICE_VERBS`, `OPTION_OR`), with `[^?\n]*` followed only by a fixed word-boundary
  + bounded negative lookahead; the three new `comparisonSides()` patterns use the same lazy
  single-line capture, closed left alternation and end anchor as the existing ones, and both
  sides still pass the fixed character-class / 44-char / 6-word allow-list plus the new
  `NON_OPTION_LEAD` clause filter. `DECISION_VERBS`/`CHOICE_VERB_WORDS` are static `Set`s used
  for keyword skipping only. Reply text is plain text capped by the runner as before. Timed at
  100k-char adversarial prompts through `createDemo().chat()`: 1.1-21.3 ms per call (whitespace
  runs, repeated "or is"/"or are", long option lists, comma runs).
- `bf6c9b2` `scripts/build.mjs`: rejects unknown CLI arguments and `--check --emit-only` with
  exit 2 before reading or writing anything; the arguments are only compared against a fixed
  `Set` and the first unknown one is printed to stderr. Build tooling only, no server change.
- `5d77f8e` `src/ui/app.css`: one static rule inside the existing compact-rail media query
  (`flex-direction: column`, `overflow-wrap: anywhere`, `white-space: normal`); no `url()`, no
  new selector on dynamic content, `src/ui/app.js` unchanged.
- `52ded39` `tests/runner.test.js`, `348e42a` `tests/qa-api.test.js` (+ its comment block):
  tests only; the new assertions pin the exact 512 KB body boundary (524288 bytes parsed and
  rejected with 400, 524289 bytes with 413), confirming the existing `JSON_LIMIT`.
- `docs/DEMO.md` wording only.

Re-verified unchanged on the tree: token gate `src/server.js:901-951` (hashed `timingSafeEqual`,
GET/HEAD-only `?token=`, same-path 303 stripping `token`, opaque HMAC cookie with `HttpOnly;
SameSite=Strict`), Host guard, artifact allow-list + `ARTIFACT_CSP` + `nosniff` +
`Cross-Origin-Resource-Policy: same-origin`, upload cap, `JSON_LIMIT = 512 * 1024` (`:22`),
`MAX_SSE_CLIENTS = 24` (`:19`), `MAX_RUNS_KEPT = 300` (`:26`), `maxConnections = 256`;
`src/engines/http.js`, `registry.js`, all adapters, `runner.js`, `store.js`, `artifacts.js` and
`src/ui/app.js` untouched since the thirty-second pass; sink scan still only `cli.js:9` (`spawn`
require for `--open`, fixed argument vector, no shell), `app.js` same-origin `fetch` wrapper and
the `audio.js` comment. `node scripts/build.mjs --check`: OK (17 modules, bundles in sync). Full
`node --test tests` at `348e42a`: 604 tests, 601 pass, 0 fail, 3 skipped (POSIX-only on Windows),
0 todo. `docs/SECURITY.md` and root `SECURITY.md` re-read: unchanged and accurate. `SR-020`
remains the only informational item for 0.1.x.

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
- A missing or malformed `Host` is treated as foreign (`403`), never as "allowed". Since
  `f653c10` the parser is strict: a bracketed IPv6 literal must be exactly `[addr]` or
  `[addr]:port`, a single colon requires `host:<digits>` (no userinfo, no non-numeric port,
  no extra colon), and each label under `.localhost` must be a valid DNS label (no empty,
  leading/trailing-hyphen or over-long labels); unbracketed `::1` is matched as a whole.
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

*Verified at `cfb4c8f` (ninth pass; `SR-010` closed): `src/ui/app.js` landed in `dcdc392` and is
bundled into `src/ui/bundle.js` (`node scripts/build.mjs --check` passes, and the bundle and
`jackfield.js` contain no HTML-string sink). The rules below are what the shipped script does:*

- Every dynamic value — pipeline names, step titles, prompts, engine names, engine kinds, model
  names returned by engines, run outputs, error messages, artifact names, upload filenames — is
  inserted with `textContent` / `createTextNode` through a small DOM builder (`mk`, `applyOpts`).
  There is no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`,
  `new Function`, `DOMParser` or `createContextualFragment` in the source or the bundle.
  Attributes are set with `setAttribute` using static attribute names from literal call sites
  (no computed keys or spreads into attribute objects); event listeners come only from `on:`
  handlers defined in the script; `class`/`dataset` receive only stringified data. The only
  `href`/`src` values built from data are same-origin artifact URLs
  (`/api/artifacts/` + `encodeURIComponent(id)`), internal `#/...` hash routes
  (`encodeURIComponent`-ed ids) and `?download=1` links; the "Open image" link uses
  `target="_blank"` with `rel="noopener noreferrer"`. Engine URLs are shown as text, never as
  links. `confirm()` prompts and toasts receive plain strings.
- CSP on the app page: `default-src 'self'; img-src 'self' data:; media-src 'self';
  style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none';
  base-uri 'none'; form-action 'self'` (no `unsafe-eval`, no external scripts, styles, fonts or
  images, no CDN), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, no `X-Powered-By` (`src/server.js:28-35`). The script matches
  the policy: the SSE stream is same-origin `new EventSource("/api/stream")` with the cookie
  sent automatically; upload previews and run artifacts use same-origin `/api/artifacts/:id`
  URLs (no `blob:` or `data:` URLs are created); the only inline SVG is built with
  `createElementNS` from constant coordinates and palette colours; there are no inline styles.
- The token is never read, stored or echoed by the script: no `document.cookie`, no
  `localStorage`/`sessionStorage`, no token in any URL, no `postMessage`. API calls use
  `credentials: "same-origin"` with relative `/api/...` paths; a `401` shows a generic "Not
  signed in" message without echoing the response body. Reconnect backoff for the stream is
  capped at 15 s.
- Dynamic text is only fed to CSS selectors after validation (input/step keys must match
  `/^[a-z][a-z0-9_]{0,24}$/`; route ids are looked up in the in-memory state, not the DOM).
  Regular expressions in the script are simple anchored patterns or single-class global
  replacements (`/\s+/g` and similar) — no nested quantifiers, so no client-side ReDoS from a
  hostile engine's model name or text.
- `window.jackfieldUi` is a small debugging hook exposing `version`, `escapeHtml`, `escapeAttr`
  and `refresh()`; it holds no state, no token and no DOM references, so it gives a page script
  nothing it could not already do. The two escape helpers are exported for checks and are not
  used to build HTML anywhere in the page.
- The only HTML the server sends is the static app shell and static asset files from the bundle;
  `/api/*` is JSON (or audio/image bytes), errors included.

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
onto a canonical allowlist, sniffs generic replies, rejects explicit non-audio replies and rejects
printable-text 200 replies that were not sniffed as audio even when the engine omitted or
misdeclared the content type (`00c8ca8`, `fac69a7`). The runner then folds the mime an adapter returns onto the canonical sets it serves
(`mediaMime()` in `src/runner.js`, `25afea8`: audio → WAV/MPEG/OGG/WebM/FLAC/MP4/AAC/Opus/PCM,
default `audio/wav`; image → PNG/JPEG/WebP/GIF/SVG, default `image/png`), so `image/svg+xml` can
only come out of the built-in demo poster path. The demo engines emit WAV audio and SVG posters
by design; `artifacts.saveBuffer` itself still accepts any mime (defense in depth only), so the
serving layer does not trust the stored type. Serving generated bytes inline with a
script-capable or unexpected stored type on the app origin would be stored XSS if a user opens
the URL directly.

Controls (in place in `src/server.js:40-62,825-842`, `SR-003` fixed in `9f1e5bc`, verified):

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
  with credentials. `SR-002` is fixed (`77c4c18`): every body is read through `readCapped()`, which
  rejects a declared `Content-Length` over the cap before reading, counts bytes while streaming
  and cancels the response the moment the running total crosses the cap, so a hostile or broken
  engine cannot make the server hold more than the cap in memory (16 MB JSON, 64 MB binary,
  error bodies at most 64 KB).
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
- Demo-mode reply instruction checks run on a space/tab-collapsed copy of the prompt
  (`buildChatReply()` `flat()`, `b18c732`), so long runs of spaces cannot slow the regexes down:
  the `SR-019` probe (`reply` + 19,990 spaces + `to`, 20,000 characters) now takes about 24 ms
  instead of about 0.4 s (§8, twenty-seventh pass).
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
- Container logs: `docker-compose.yml` configures the `json-file` driver with `max-size: 10m` and
  `max-file: 3`, so logs from the container (startup errors, healthcheck noise) are bounded to
  about 30 MB instead of growing until the host disk fills. Native and systemd installs keep logs
  in the operator's journal, which has its own rotation.

### 4.11 Release pipeline (`.github/workflows/publish.yml`)

Releases are built only by GitHub Actions, from this repository's own code, with no npm
dependencies to pull in at build time:

- `verify` runs on every trigger, checks that a release tag matches `package.json`, runs
  `node scripts/build.mjs --check` and the test suite. A tag that does not match the checked-in
  `jackfield.js` / bundle or fails tests is never published.
- Every action is pinned to a full 40-character commit SHA (checked at `fd6e531` against the
  upstream tags `actions/checkout` v7.0.1, `actions/setup-node` v7.2.0,
  `docker/setup-qemu-action` v4.4.0, `docker/setup-buildx-action` v4.4.1, `docker/login-action`
  v4.8.0, `docker/metadata-action` v6.2.0, `docker/build-push-action` v7.4.0); a re-tagged
  upstream release cannot change what runs. `persist-credentials: false` keeps the checkout
  token out of `.git/config`.
- Workflow-level permissions are `contents: read`; only the `npm` and `container` jobs get
  `packages: write`. `GITHUB_TOKEN` is passed through `env` (never interpolated into a `run:`
  script), and neither job receives repository secrets beyond that short-lived token.
- The npm job skips a version that is already on GitHub Packages (idempotent), and images are
  pushed to `ghcr.io/k1yr5/jackfield` with `version`, `minor`, `latest` and `sha-<short>` tags.
- **Limit to know about:** `workflow_dispatch` can be started from any branch by someone with
  write access, and a manual run publishes that branch's `package.json` version and moves
  `minor`/`latest`. That is a maintainer trust decision, not an outside attack (write access is
  already equivalent to push access on `main`); the suggested tightening is a job-level
  `if: github.event_name == 'release' || github.ref == 'refs/heads/main'` on `npm` and
  `container`. See `SR-015` (informational) in the review notes.
- The published npm tarball contains only `jackfield.js`, `CHANGELOG.md`, the README/licence and
  a few documentation images (`package.json` `files`); it carries no install scripts, no
  dependencies and no data directory.
- The CI workflow (`.github/workflows/ci.yml`) can also be started by hand (`workflow_dispatch`,
  `094bb41`). It holds only `contents: read`, receives no repository secrets, pins its checkout
  and setup-node actions to full commit SHAs and runs the same build, tests, packaging assertions
  and standalone smoke check as a push; a manual run on another branch therefore grants nothing
  that pushing that branch does not already run, unlike the publish workflow above.

## 5. Threats and mitigations at a glance

| Threat | Mitigation | Status |
| --- | --- | --- |
| Malicious page posts to `127.0.0.1:4340` (CSRF) | `SameSite=Strict` cookie, no CORS, JSON content type, token for headers/Bearer, Host guard | In place (`src/server.js`) |
| DNS rebinding reaches the API | Host header guard (token-less mode); cookie is host-scoped in token mode; no CORS | In place (`src/server.js`); strict Host parser and DNS-valid `.localhost` labels since `f653c10`, see notes |
| Unauthorized API use when token set | Token checked on every route before routing; `timingSafeEqual` compare; opaque HttpOnly cookie (HMAC-derived, never the raw token); `?token=` only on GET/HEAD | In place (`src/server.js`; SR-001, SR-004 fixed in `470de3b`) |
| Token leaks via `?token=` redirect or errors | 303 to same-path URL with token stripped; no echo in errors/banner | In place (`src/server.js`, `src/cli.js`) |
| XSS via pipeline/engine/run/model text in UI | `textContent`/`createTextNode` DOM builder, no HTML-string sinks, strict CSP + `nosniff` | In place and verified (`src/ui/app.js`, reviewed in the ninth pass; SR-010 closed) |
| Stored XSS via artifact (SVG, engine-declared HTML) | Sandbox CSP + `nosniff` + `same-origin` CORP on artifact responses; allow-listed `Content-Type` on serve, inline only for image/audio, everything else octet-stream download; adapters constrain generated types; runner folds engine mimes onto the canonical sets | In place (`src/server.js:40-62,825-842`; SR-003 fixed in `9f1e5bc`; SR-013 fixed in `1e29f6d`, `00c8ca8`, `25afea8`) |
| Path traversal via artifact ids / `?name=` | Id regex, path containment check, name sanitizer, `Content-Disposition` encoding | In place (`src/artifacts.js`; `src/runner.js` resolves `stt` refs only via `artifacts.read`) |
| Malicious upload (type, size, name) | Mime allow-list, 20 MB streaming cap, empty rejection, name sanitization | In place (`src/artifacts.js`, `src/server.js`) |
| Hostile engine: huge bodies, header abuse | Timeouts, streaming response size caps (16 MB JSON, 64 MB binary, 64 KB error bodies, cancelled at the cap), capped error strings | In place (`src/engines/http.js` `readCapped`, `77c4c18`); all adapters go through `http.js` |
| Hostile engine redirects request elsewhere | `redirect: "error"` in `http.js`, used by every adapter | In place (`src/engines/http.js`; SR-011 fixed in `5e0a959`, SR-012 fixed in `51585b1`) |
| Hostile engine picks artifact mime (`text/html`, `image/svg+xml`) | Artifact CSP `sandbox` + `nosniff` + serve-side allow-list; ComfyUI sniffs raster bytes, TTS rejects non-audio types and unsniffed text replies (`fac69a7`), runner folds mimes onto canonical sets | In place (SR-003 fixed in `9f1e5bc`; SR-013 fixed in `1e29f6d`, `00c8ca8`, `25afea8`) |
| Hostile engine returns huge chat/transcript text or model names | Runner caps text output at 100,000 chars and engine-returned model names at 80 chars, clamps image numbers, before storing/broadcasting | In place (`src/runner.js`; SR-014 fixed in `0bac8b2`) |
| Hostile engine returns odd JSON shapes (nested content-part arrays) | OpenAI reply parsing tolerates nested arrays and `{ value }` text parts; `collectParts` walks them with an explicit stack, so malformed nesting ends in the normal "without text content" error | In place (`src/engines/openai.js`; `SR-016` fixed in `d3e3bcb`, verified in the fifteenth pass) |
| Operator sets a huge engine timeout (e.g. `config.timeoutMs: 1e12`) | Validator limits it to 250–600000 ms (`src/engines/registry.js:159-160`); runner passes no step timeout; `http.js` clamps every timeout to `[50, 2147483647]` before `AbortSignal.timeout` (`5a33cd0`), and ollama/openai (`3168d3e`) and audio (`b7f1afd`) clamp to the same 32-bit limit | In place (`SR-017` fixed in `5a33cd0`) |
| SSRF beyond configured engines | Discovery probes are fixed loopback ports only; engine URLs only set by token holder | In place (`src/engines/registry.js`) |
| Resource exhaustion (SSE, connections, body, history, generated artifacts) | 24 SSE clients, 256 connections, 20 s/30 s timeouts, 512 KB JSON body, 300 run history cap, 4 MB per-client SSE queue guard, 64 MB `saveBuffer` cap, 100k-char step text cap | In place (`src/server.js`, `src/artifacts.js`, `src/runner.js`, `src/engines/http.js` streaming caps `77c4c18`) |
| Brute force of token | 144-bit token, no lockout needed; local-first | By design |
| Other local users reading data | Dedicated user, `0700` data/artifact dirs, `0600` artifact files, database and WAL/SHM sidecars, `UMask=0077` in systemd unit, container non-root | In place for directories and files created by this version (SR-007 fixed in `09cd715`, verified); pre-existing directories keep their old modes until `chmod 700` (§4.10) |
| Token in process list / logs | Prefer `JACKFIELD_TOKEN` env or env file; unit file uses `EnvironmentFile`; container healthcheck reads the env var from Node (not argv); banner never echoes; installer uses HTTPS-only redirects where wget supports it | In place (`packaging/jackfield.service`, `src/cli.js`, `Dockerfile`, `scripts/install.sh`; SR-009 fixed in `904b4b3`; no checksum verification yet) |
| Prompt leakage into stored errors | Short error strings (≤ 400 chars, no stack), rendered as text | In place (`http.js` caps engine error echoes; `runner.js` `formatError` verified) |
| Release pipeline compromise / published artefact tampering | Actions pinned to full commit SHAs, minimal `permissions`, `persist-credentials: false`, tokens passed by env, tag must match `package.json`, publish only on release or manual run | In place (`.github/workflows/publish.yml`, `fd6e531`; see §4.11 — manual dispatch is not restricted to `main`) |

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
- **No artefact signing or build provenance.** Container images and the npm package are built
  by GitHub Actions (SHA-pinned actions, minimal permissions, §4.11) and pushed to GHCR /
  GitHub Packages; the registry account is the trust anchor, and reproducible rebuilds are not
  guaranteed.
- **No protection against someone with write access to the repository** publishing a manual
  workflow run from a branch other than `main` (see §4.11 and `SR-015`).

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
  mime; the runner folds `result.mime` onto the canonical audio/image sets via `mediaMime()` before
  `saveBuffer`, so SR-013 is closed; `saveBuffer` itself still accepts any mime as defense in
  depth behind the serving allow-list), model-lookup errors
  surfaced in `run.error` via `formatError` (<= 400 chars, no stack), no stack in `run.error`.
- `src/template.js`: single-pass `render`, own-property lookups only (verified); no ReDoS
  (`/\{\{([^{}]*)\}\}/g`, linear).
- `src/demo.js`: poster SVG contains only clamped numeric dimensions/seed and palette colours,
  never prompt text (verified: prompt is hashed to pick a palette scheme); transcripts and
  chat text are plain strings (rendered as text by the UI).
- `src/store.js`: parameterized SQL only, JSON serialization not interpolation, limits on list
  queries.
- `src/ui/app.js`: verified at `cfb4c8f` (SR-010 closed) — no `innerHTML` / `outerHTML` /
  `insertAdjacentHTML` / `document.write` / `eval` / `new Function` in source or bundle; all
  dynamic values go through `textContent` / `createTextNode` or a static-key `setAttribute`;
  no token in `localStorage` / `sessionStorage` / `document.cookie` / URLs; SSE is same-origin
  `EventSource("/api/stream")` and reconnect backoff is capped; no `blob:` / `data:` object URLs
  (previews use same-origin `/api/artifacts/:id`); artifact ids pass through
  `encodeURIComponent`; external links use `rel="noopener noreferrer"`; regexes are linear. Keep
  these invariants on future UI changes: no HTML-string sinks, no `on*` attribute names from
  data, no token persistence.
- Tests added for each fixed finding before it is closed.

Re-checked at `210ebea` (twenty-sixth pass; commits `3fefb39`..`210ebea`): **no open finding.**
- `src/engines/audio.js` (`80f11a0`): `speak()` now rejects a 1–3 byte all-printable body when the
  engine declared a known container audio type (`audio/wav`, `audio/mpeg`, `audio/ogg`, `audio/aac`
  and aliases): the scan moved into `isPrintableTextReply()` (≤ 512-byte linear loop, empty buffer
  is not text), `resolveSpeakMime()` still trusts declared `audio/pcm` outright and still accepts
  any body whose magic bytes sniff as the declared container first; missing/generic/unknown
  `audio/*` types keep the previous 4-byte `looksLikeTextReply()` floor and the `audio/wav`
  fallback. The rejection preview in `speak()` reuses the same bounded scan and the 120-character
  `snippet()` cap, and is stored like any other step error (≤ 400 chars, rendered as text). Only
  tightens what can become an artifact; no new input surface.
- `src/ui/index.html` (`07c348b`, `28dd1f0`), `src/ui/app.css` (`07c348b`): static markup and
  stylesheet only (wider input fields; static API reference fallback matching the live cards).
  No script or inline handler added; `src/ui/app.js` unchanged; bundles regenerated
  (`build.mjs --check` OK, 17 modules).
- `.github/workflows/ci.yml` (`e6ef5fe`): the Compose job writes the fixed throwaway CI token to
  the gitignored `.env` file in the runner workspace (removed in the `cleanup()` trap), unsets it
  from the shell, and asserts via `docker inspect` that the container received it. No new
  triggers, permissions, actions or untrusted interpolation; the value is not a real secret and
  is not echoed.
- Tests/docs/assets only: `tests/engines-audio.test.js`, `tests/engines-llm.test.js`,
  `tests/qa-api.test.js`, `docs/FAQ.md`, `docs/USAGE.md`, `docs/CREDITS.md`, screenshots and
  illustration PNGs.

Late deltas landed on `main` while this pass was being pushed (`5a36349`, `3054ed3`, `d0276cf`;
this docs commit is rebased on top), reviewed and no new issues:
- `src/engines/audio.js` (`5a36349`): `isPrintableTextReply()` now decodes the first 512 bytes
  with a fresh `TextDecoder("utf-8", { fatal: true })` (`stream: true` so a multi-byte character
  cut by the window is buffered, not an error) and rejects only C0 controls other than tab/LF/CR
  and C1 controls (`0x7f`–`0x9f`); invalid UTF-8 returns false via the local `catch`. Non-Latin
  error pages sent as audio are now rejected like ASCII ones; binary audio still fails the
  strict decode or is sniffed first, and the scan stays linear over ≤ 512 bytes with no shared
  decoder state.
- `src/runner.js` (`3054ed3`): stored run inputs are built with `Object.defineProperty` so an
  input key literally named `__proto__` stays an ordinary own data property instead of mutating
  the prototype; keys are already validated by the pipeline/run validators and the value still
  goes through `toInputString()`.
- `src/ui/app.css` + regenerated bundle (`d0276cf`): stylesheet only (flex-wrap and gap for run
  step header metadata); no script change.
- Controls unchanged and matching §4: token gate, Host guard, artifact allow-list + CSP,
  upload caps, body limits, SSE cap, `http.js` (`redirect: "error"`, streaming caps, timeout
  clamp) and the fixed 8-entry `127.0.0.1` discovery list. Sink scan zero matches; full
  `node --test tests` 559 tests, 556 pass, 0 fail, 3 skipped (POSIX-only on Windows). `SR-017`
  fixed (`5a33cd0`), `SR-018` fixed (`c7b3137`); `SR-019`–`SR-021` remain informational for
  0.1.x. Details in `research/jackfield/security-findings.md`.

Re-checked at `cc5776b` (twenty-seventh pass; commits `bc204e7`..`cc5776b`, plus late deltas noted
below): **no open finding.**
- `src/engines/audio.js` (`cc5776b`): `transcribe()` on an HTTP 200 reply without `text` now reads
  a reason string from `parsed.error` or `parsed.detail` (a plain non-empty string, or a `message`
  / `detail` string on a plain object, via the new `errorDetail()` helper; arrays and other types
  are ignored) and throws `transcribe: the engine reported an error: <snippet(reason, 199)>`
  instead of the generic "did not include text". The preview goes through the shared `snippet()`
  (<= 200 chars, ASCII-safe, ellipsis when truncated), is one line, and lands in the normal
  step-error path (runner `formatError` <= 400 chars, no stack, rendered as text). The reply body
  was already capped at 16 MB JSON by `http.js`; only the bounded prefix is ever surfaced, and no
  request target, header or body changes.
- `src/engines/ollama.js` (`e670791`): `STRIP_SUFFIXES` gains the literal tuple `["api",
  "generate"]` (plus its comment); the segment walk in `stripEndpointSuffix()` is linear and
  otherwise unchanged. Host, scheme and port still come verbatim from the validated `engine.url`;
  `^https?://` is re-checked after stripping.
- `src/engines/openai.js` (`e670791`): the `apiBase()` path-only regex becomes
  `/\/v1\/(?:chat\/completions|completions|models|embeddings|responses)$/i` — a closed alternation,
  end-anchored, with no nested quantifiers; other path prefixes are still preserved, and the
  substitution runs on the path only (after `scheme://authority` is split off).
- `src/demo.js` (`b18c732`): factual-question routing and broader reply/summary instruction
  patterns. Every new regex is built from fixed strings or closed literal alternations with
  bounded repeats (`{0,2}`..`{0,4}`, `{0,60}`), anchored or scoped to a single line (`[^.\n]`,
  `[^?\n]`); `questionShape()` builds its two regexes from constant pieces only (no input
  interpolation). `buildChatReply()` now tests the instruction regexes against a space/tab-collapsed
  copy (`flat()`, one `[^\S\r\n]+` pass per call, also applied per line inside the
  trailing-request strip) so long runs of spaces no longer degrade matching: the `SR-019` probe
  (`reply` + 19,990 spaces + `to`) dropped from ~0.4 s to ~24 ms and `respond` + spaces + `all` to
  ~1 ms. Timed at `cc5776b` on 17k–54k-character adversarial prompts (`I need a reply to `,
  `answer this email `, `turn this into a `, `email assistant `, `What are the key points of `,
  `how many a a …`, `why a a …`, `reply to to …`, `could you please … give summary`, 20k spaces,
  18k newline-separated lines): 0.5–24 ms each. Reply text remains a plain string rendered as
  text; demo-only. `SR-019` is closed for the HTTP API (20k prompt ~24 ms; an 8k system prompt
  ~26 ms).
- Packaging/CI (`e731abd`): `scripts/install.sh` now also suggests `--experimental-sqlite` for
  Node 23.0–23.3 (using the already-parsed numeric `node_major`/`node_minor`; the download,
  checksum-before-`chmod`/`mv`, quoting helper and next-steps hints are unchanged) and
  `packaging/jackfield.service` only updates its Node-version comment. `.github/workflows/ci.yml`
  adds two `need()` assertions plus stub tests for v23.3.0 (flag shown) and v23.4.0 (no flag), all
  fixed strings; no new triggers, permissions, secrets, actions or download source.
- `src/ui/app.css` (`a89b6ed`): one static rule (`.engine-form .field-grid > .field
  { grid-column: 1 / -1; }`) and a comment; no `url()`, no data-driven selector; bundles rebuilt
  in sync (`build.mjs --check` OK, 17 modules).
- Tests, docs and assets only: `tests/server.test.js` (`5835596`, prototype-named input keys and
  step ids end to end), `tests/qa-api.test.js` (`7059f37`), `tests/demo.test.js`,
  `tests/engines-audio.test.js`, `tests/engines-llm.test.js`, `docs/DEMO.md`, `docs/CREDITS.md`,
  screenshots, illustration PNGs and `bc204e7`.

Re-verified at `cc5776b` (files unchanged since `5a36349`): token gate `src/server.js:901-951`
(hashed `timingSafeEqual` `:129-134`, GET/HEAD-only `?token=` `:908-909`, same-path 303 `:942-946`
with `token` removed, `HttpOnly; SameSite=Strict` cookie with the HMAC-derived value `:899, :948`),
Host guard and strict parser `:167-182, 884-895, 932-935` (token-less mode only), artifact
allow-list + `ARTIFACT_CSP` (`default-src 'none'; style-src 'unsafe-inline'; sandbox`) + `nosniff`
+ `Cross-Origin-Resource-Policy: same-origin` `:37, 58, 835-846`, upload `Content-Length`
pre-check and streaming cap `:812-824`, `JSON_LIMIT` 512 KB `:22`, `MAX_SSE_CLIENTS = 24`
`:19, 486`, `MAX_RUNS_KEPT = 300` `:26, 765-766`, `maxConnections` `:977`; `src/engines/http.js`
`redirect: "error"` (`:58`) and streaming `readCapped` caps unchanged (the only `fetch(` call site
in `src/` is `http.js:58`; the other match is a comment in `audio.js:77`); discovery in
`src/engines/registry.js:231-238` still probes only the fixed `127.0.0.1` list; `src/ui/app.js`
and `src/ui/index.html` are unchanged since `5a36349`; the sink scan over `src/` returns only
`cli.js:9` (`spawn` require for `--open`, fixed command + argument vector, no shell).
`node scripts/build.mjs --check`: OK (17 modules). Full `node --test tests`: 570 tests, 567 pass,
0 fail, 3 skipped (POSIX-only permission tests on Windows), 0 todo. `docs/SECURITY.md` and root
`SECURITY.md` re-read: unchanged and accurate.

Late deltas landed on `origin/main` while this pass was being pushed (`4fbadc7`, `9ff7593`;
this docs commit is rebased on top), reviewed and no new issues:
- `src/demo.js` (`4fbadc7`): `extractActionItems()` skips candidate lines with fewer than two
  Unicode letters/digits (`candidate.match(/[\p{L}\p{N}]/gu)`), so marker-only lines ("- - -",
  "1. 7") are no longer listed as tasks. One linear scan per candidate line over the already
  runner-capped prompt text; demo-only, plain-string output as before.
- `src/ui/app.css` + regenerated `src/ui/bundle.js` / `jackfield.js` (`9ff7593`): static step-card
  and step-grid layout rules (flex/grid tracks, `overflow-wrap: anywhere` on step ids, a
  one-column collapse under 720 px); no `url()`, no data-driven selector, no script change.
- `978d219` (illustration PNG), `265a83b` (`tests/server.test.js`) and `3ca68cd`
  (`tests/qa-api.test.js`) carry tests, docs and images only.

Re-checked at `aff6e04` (twenty-eighth pass; commits `978d219`..`aff6e04`, on top of the
twenty-seventh pass at `797ad8a` which itself sat on `9ff7593`/`4fbadc7`): **no open finding.**
- `src/runner.js` (`be70848`, `:448-451`): the cancel-path artifact cleanup that calls an
  artifacts remover (`remove` / `removeArtifact` / `deleteArtifact` / `delete`) now captures the
  returned value and, when it is thenable, attaches `pending.then(undefined, () => {})`. A rejected
  async cleanup can no longer surface as an unhandled rejection (which Node treats as a fatal
  error on 15+); cancel still succeeds and ends `cancelled` with the step output dropped. No
  change to ids, paths, file handling or error text. One runner test added.
- Packaging/CI (`06b7f5d`): `scripts/install.sh` VERSION gate (`:111-114`) now also matches
  `*..*`, so a `..` segment anywhere in the tag/branch name is refused with the same
  `VERSION must be …` message before any download, directory creation or `chmod`. This is a
  tightening of the existing allow-list (`''`, `.`, `..`, `*..*`, `*[!A-Za-z0-9._-]*`); quoting helper,
  checksum-before-install flow and download sources are unchanged. `.github/workflows/ci.yml`
  adds five fixed bad-VERSION cases (`v1..v2`, `release..candidate`, `..`, `a/b`, `bad tag`) to
  the stub installer job — each must exit non-zero, print the message, and leave no `DEST` and no
  curl log — and passes `--pull` to `docker build` so the base image is refreshed at build time.
  No new triggers, permissions, secrets, actions or untrusted interpolation.
- `src/ui/index.html` (`aff6e04`, with `src/ui/bundle.js` and `jackfield.js` rebuilt in sync):
  `<meta name="robots" content="noindex, nofollow">` in `<head>`, two HTML comments only
  (shell id/naming contract and the `.step-palette.is-open` display rule) and one extra comment
  line for the palette. No script, no inline style, no inline handler, no `id` added, removed,
  renamed or duplicated; the CSP (`script-src 'self'` / `style-src 'self'`) and the text-only
  rendering rules in §4.4 are unchanged.
- `src/demo.js` (`4fbadc7`): `extractActionItems()` skips candidate lines with fewer than two
  Unicode letters/digits (`candidate.match(/[\p{L}\p{N}]/gu)`), so marker-only lines ("- - -",
  "1. 7") are no longer listed as tasks. One linear scan per candidate line over the already
  runner-capped prompt text; demo-only, plain-string output as before.
- `src/ui/app.css` (`9ff7593`): static step-card and step-grid layout rules (flex/grid tracks,
  `overflow-wrap: anywhere` on step ids, a one-column collapse under 720 px); no `url()`, no
  data-driven selector, no script change.
- Tests, docs and assets only: `tests/runner.test.js` (`be70848`), `tests/engines-llm.test.js`
  (`82c4585`, Ollama explicit `think: null` clearing an unusable config value), `tests/server.test.js`
  (`265a83b`), `tests/qa-api.test.js` (`3ca68cd`), `tests/demo.test.js` (`4fbadc7`),
  `docs/THREAT-MODEL.md` (`797ad8a`), `docs/CREDITS.md`, `docs/DEMO.md` and illustration PNGs
  (`978d219`, `0e4bb0b`, `39090ab`, `0252843`).

Re-verified at `aff6e04`: `src/server.js`, `src/cli.js`, `src/artifacts.js`, `src/store.js`,
`src/engines/*`, `src/template.js`, `src/starters.js`, `src/ui/app.js`, `Dockerfile`,
`docker-compose.yml` and `packaging/jackfield.service` have no changes since the twenty-seventh
pass (`git diff cc5776b..aff6e04` touches only `src/runner.js`, `src/demo.js`, `src/ui/app.css`,
`src/ui/index.html`, the two bundles, `scripts/install.sh`, `ci.yml`, tests, docs and images;
`git diff cc5776b..aff6e04 -- src/server.js src/cli.js src/artifacts.js src/store.js src/engines
src/runner.js src/template.js src/starters.js src/ui/app.js Dockerfile docker-compose.yml
packaging` shows `src/runner.js` only). The §4 controls therefore stand unchanged and were
spot-checked on the current tree: token gate `src/server.js:901-951` (hashed `timingSafeEqual`
`:129-134`, GET/HEAD-only `?token=`, same-path 303, `HttpOnly; SameSite=Strict` HMAC cookie),
Host guard in token-less mode, artifact allow-list + `ARTIFACT_CSP` (`default-src 'none';
style-src 'unsafe-inline'; sandbox`) + `nosniff` + `Cross-Origin-Resource-Policy: same-origin` +
inline only for allow-listed types (`:37, 58, 835-846`), upload streaming cap, `JSON_LIMIT`
512 KB (`:22`), `MAX_SSE_CLIENTS = 24` (`:19, 486`), `MAX_RUNS_KEPT = 300` (`:26, 765-766`),
`maxConnections` (`:977`); `src/engines/http.js:58` is still the only `fetch(` call site in
`src/` (`redirect: "error"`, timeout clamp `:46, 55`, streaming `readCapped` `:82`), and
discovery in `src/engines/registry.js:230-238` is still the fixed 8-entry `127.0.0.1` list.
Sink scan over `src/` for HTML-string sinks, eval, web storage, cookies, `window.open`,
`location.href`, child_process/execSync/spawnSync and `fetch(` returns only `cli.js:9` (`spawn`
require for `--open`, fixed command + argument vector, no shell) and the `app.js:325` wrapper
around the same-origin API `fetch`. `node scripts/build.mjs --check`: OK (17 modules). Full
`node --test tests`: 574 tests, 571 pass, 0 fail, 3 skipped (POSIX-only permission tests on
Windows), 0 todo. `docs/SECURITY.md` and root `SECURITY.md` re-read: unchanged and accurate
(GitHub Security Advisories, 72 h expectation, 0.1.x supported, scope/non-goals). `SR-020` and
`SR-021` remain informational for 0.1.x; `SR-017`, `SR-018` and `SR-019` are fixed/closed.

Late deltas landed on `origin/main` while this pass was being pushed, reviewed with no new finding:
- `85197a1` `src/engines/audio.js` (+ rebuilt `jackfield.js`, `tests/engines-audio.test.js`):
  `speak()` now also recognises legacy-encoded error pages: when the first 512 bytes are not
  strict UTF-8, `isLegacyTextBytes()` accepts ISO-8859-1/Windows-1252 bytes under a fixed
  punctuation set (0x80–0x9F printable slots plus 0xA0–0xFF; first non-whitespace byte must be
  ASCII printable; at least one ASCII printable character) and `utf16Text()` decodes BOM-prefixed
  UTF-16 (rejecting control code points and bodies with no ASCII printable character). Both are
  plain byte loops / single `TextDecoder` calls over at most 512 bytes, no regex, no interpolation.
  Declared `audio/pcm` and sniffed container magic bytes still take precedence, and the rejection
  preview is `snippet(decodePreviewText(audio.subarray(0, 2048)), 120)` — at most 2,048 bytes,
  strict UTF-8 / BOM UTF-16 / Latin-1 fallback, bounded to 120 ASCII-safe chars in the normal
  step-error path. No new request, header, path or DOM surface. Reviewed at `85197a1`.
- `8c90a4d` updates `CHANGELOG.md`, `CONTRIBUTING.md`, `README.md`, `docs/ENGINES.md`,
  `docs/FAQ.md`, `docs/USAGE.md` only (text, links and examples; no code, config or install
  command changes that alter security posture).

Re-checked at `b92d506` (twenty-ninth pass; commits `5d2032c`..`b92d506`, on top of the
twenty-eighth pass at `aff6e04`/`5d2032c`): **no open finding.** Only five commits landed, none
touching `src/server.js`, `src/cli.js`, `src/artifacts.js`, `src/store.js`, `src/runner.js`,
`src/engines/http.js`, `registry.js`, `ollama.js`, `openai.js`, `comfyui.js`, `a1111.js`,
`src/template.js`, `src/starters.js`, `Dockerfile`, `docker-compose.yml`, `packaging/` or
`scripts/install.sh` (`git diff 5d2032c..b92d506 --name-only` lists only `src/demo.js`,
`src/engines/audio.js`, `src/ui/app.js`, `src/ui/index.html`, the two bundles, tests, docs and
screenshots), so the §4 controls stand unchanged.
- `src/engines/audio.js` (`b92d506`): `resolveSpeakMime()` now splits the "unknown or missing
  type" branch. Missing/`application/octet-stream` declarations keep the 4-byte sniff floor
  (`looksLikeTextReply`), while any other unrecognised `audio/*` label is treated as a real audio
  declaration: sniffed container magic bytes still win, otherwise the 512-byte
  `isPrintableTextReply()` head check rejects every printable text reply (so `{}` or `no` sent
  with `audio/x-foo` is refused with the normal bounded preview instead of saved as `audio/wav`).
  Empty body, `audio/pcm` and canonical container types are unchanged. Still a ≤512-byte linear
  head scan with no regex or interpolation; failure is an ordinary ≤400-char step error, artifact
  serving still maps through the allow-list + `ARTIFACT_CSP`.
- `src/demo.js` (`e01aaa6`): `comparisonSides()` extracts the two comparison subjects for the
  comparison reply; the prompt-shaped regexes are closing-anchored with lazy groups and no nested
  unbounded quantifiers, run on the already-collapsed, lower-cased first question line, and the
  result is only accepted when both sides match a fixed character class and are ≤44 characters /
  ≤6 words (`cleanComparisonSide`, `COMPARISON_TAIL`); output is plain string text rendered by the
  UI as text. Timed on Node 26 at 100k–132k character crafted comparison prompts: 8–48 ms per
  call. `COMPARISON_QUESTION` adds one `[^?\n]*` alternative and the worth-pattern stays bounded.
  Demo-only, no request, path, file or DOM surface.
- `src/ui/app.js` (`5180c4f`, bundles rebuilt): the quick-run input becomes a two-row textarea
  when the hint/placeholder is 36+ characters instead of 90+; same `mk("textarea", …)` helper,
  `value`/`placeholder` set as properties, `maxlength="20000"` unchanged, no new sink.
- `src/ui/index.html` (`a0a8636`) and `docs/DEMO.md`: static API reference wording only.
- `47be0c4`: screenshots only. Tests only: `tests/demo.test.js`, `tests/engines-audio.test.js`.

Re-verified at `b92d506`: `src/server.js:901-951` token gate (hashed `timingSafeEqual`, GET/HEAD
only `?token=`, same-path 303, `HttpOnly; SameSite=Strict` HMAC cookie), Host guard, artifact
allow-list + `ARTIFACT_CSP` + `nosniff` + `Cross-Origin-Resource-Policy: same-origin`, upload cap,
`JSON_LIMIT` 512 KB, `MAX_SSE_CLIENTS = 24`, `MAX_RUNS_KEPT = 300`; `src/engines/http.js:58` is
still the only `fetch(` call site in `src/` (`redirect: "error"`), discovery is still the fixed
8-entry `127.0.0.1` list. Sink scan returns only `cli.js:9` (`spawn` require for `--open`) and
`app.js:325` (same-origin `fetch` wrapper). `node scripts/build.mjs --check`: OK (17 modules).
Full `node --test tests`: 578 tests, 575 pass, 0 fail, 3 skipped (POSIX-only on Windows), 0 todo.
`docs/SECURITY.md` and root `SECURITY.md` re-read: unchanged and accurate. `SR-020` and `SR-021`
remain informational for 0.1.x.

Late deltas pulled from `origin/main` while this pass was being pushed, reviewed with no new
finding:
- `1fc2d44` `src/store.js` (+ `tests/store.test.js`): `optTimestamp()` normalizes optional
  `startedAt`/`endedAt` to `null` (absent, `null`, empty string) or `String(value)`, and
  `saveRun`/`saveArtifact` coerce caller-supplied `createdAt` with `String(...)`, so a numeric
  value can no longer be bound into a `TEXT` timestamp column; all statements stay parameterized
  with static `PRAGMA`/`BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` strings. `writeTransaction()` keeps
  joining a caller-managed transaction via `db.isTransaction` when that getter exists; on older
  Node builds it probes with a static `BEGIN IMMEDIATE` + `ROLLBACK` pair and, only for the fixed
  "within a transaction" error text, calls `fn()` inside the caller's transaction. No request,
  path, SQL text or response shape changes; the single-statement writes remain bound.
- `32eda50` (mailbox illustration PNG), `7856646` (`docs/CREDITS.md`), `cf16e1e`
  (`docs/ENGINES.md`, `docs/FAQ.md` wording): docs and images only.
- `b368bc6` `src/engines/ollama.js` + `src/engines/openai.js` (+ rebuilt `jackfield.js`,
  `tests/engines-llm.test.js`): `errorDetail(raw)` now also accepts a list (`detail:[{msg}]`) and
  joins usable string pieces (`detailText` reads only `.message`, `.msg`, `.detail` strings, never
  coerces arrays or nested objects) in order with `"; "`, returning as soon as the accumulated
  string reaches 400 characters (`slice(0, 400)`). Each piece comes from the already 16 MB-capped
  JSON error body, is built once, and the accumulator never grows past 400 before returning; at
  most one concatenation of the first oversized piece is made, so work is linear in the reply
  length. The result is still trimmed by the existing error builder into the same engine-error
  path (stored/streamed as text, no regex, path, header or HTML use). No new request or surface.

Re-checked at `b55fb38` (thirty-sixth pass; commits `3947a64`..`b55fb38`): **no open finding.**
Deltas since the thirty-fifth pass, by sink class:
- `0c384cc` `src/store.js:351-371, 448-477, 531-558` (+ `tests/store.test.js`): `addPipeline()`,
  `addRun()` and `addArtifact()` now allocate the sequencing stamp and run the parameterized
  `INSERT` (and return `store.get*()` of the new row) inside the same `writeTransaction()` immediate
  transaction. `explicitCreatedAt` is still `String(run.createdAt)` / `String(meta.createdAt)` when
  supplied and `nextStamp()` otherwise; SQL text, bound parameters, ids and returned shapes are
  unchanged. `writeTransaction()` still joins a caller-managed transaction via `db.isTransaction`
  (probe fallback for older Node builds) and rolls back on throw. No new input path or output
  surface.
- `684872f` `src/demo.js:1002-1123` (+ rebuilt `jackfield.js`, `docs/DEMO.md`,
  `tests/demo.test.js`): plain arithmetic prompts ("what is 17 * 23", "calculate (12 + 8) / 4") are
  evaluated by a hand-written recursive-descent parser, not `eval`/`Function`. Input is
  `questionCandidate(prompt)` capped at 160 characters; `arithmeticExpression()` rewrites only a
  closed list of fixed operators/words and accepts only `first.length <= 160`, `expr.length <= 120`,
  and `/^[\d\s+\-*/().]+$/` with at least one digit and one operator. `parseArithmetic()` recurses
  only on parentheses, unary signs and primaries inside that 120-character expression (depth bounded
  by the expression length, no stack risk), throws on trailing input, division by zero and
  non-finite results, and `arithmeticReply()` refuses `|value| >= 1e15`. The `ARITH_LEAD` prefix regex
  is start-anchored with a closed alternation, fixed suffixes and no nested unbounded quantifier;
  timed at 100k-char adversarial prompts (`so and but ...`, `and ... calculate`): 0.99-1.0 ms.
  Output is a plain-text string (the normalized expression contains only digits, spaces and
  `+-*/().`), rendered as text like every other reply; no new sink.
- `b55fb38` `src/engines/audio.js:214-243, 258-259` (+ rebuilt `jackfield.js`,
  `tests/engines-audio.test.js`): `sniffAudioMime()` now calls `hasId3Header(buf)` (length >= 10,
  literal `ID3`, major version 2..4, revision not 0xFF, flag low nibble zero, four syncsafe size
  bytes) and `looksLikeMpegFrame(buf)` (length >= 4, 11-bit sync, version/layer not reserved,
  bitrate index not 1111, sample-rate index not 11) instead of looser prefix checks. Pure byte tests,
  O(1), only tighten which undeclared/generic replies are classified as `audio/mpeg`; real ID3/MPEG
  fixtures and the UTF-16 text rejection stay intact, and `resolveSpeakMime()`'s allow-list and
  text-rejection paths are untouched.
- `a47ac8e` `src/ui/app.js:3510-3544, 3603-3640` (+ rebuilt `ui/bundle.js`, `jackfield.js`):
  `apiTable()` accepts a static `{ label, caption }` options object and adds a `caption` (text via
  `mk`), `role="region"`, `aria-label` and `tabindex="0"` on the table wrapper; the curl block gets
  static `role="region"`, `aria-label`, `tabindex`. All values are fixed literals from the API page,
  inserted with the existing `mk()`/`setAttribute` helpers; no HTML-string sink and no data reaches
  these attributes.
- `feccc95` `.github/workflows/ci.yml:1064-1105`: CI adds a second container run with a
  whitespace-padded token; it requires 401 without a token, runs the image's own healthcheck probe
  (must succeed), runs it with the trimmed token (must fail) and waits for `healthy`. The padded
  value is a literal CI test credential, no new trigger, permission, secret or action; it is passed
  by `--env` as before.
- `ed3d000` docs only; `4452737` this document and the review notes; `975577b`, `b7cbd2b` tests only;
  `ed83247`, `a0c0b62` illustration PNGs and `docs/CREDITS.md`.

Re-verified in source on the tree at `b55fb38` (files unchanged since the thirty-fifth pass):
- Token gate `src/server.js:897-951`: `authenticate()` checks `X-Jackfield-Token`,
  `Authorization: Bearer`, GET/HEAD-only `?token=` and the HMAC-derived cookie through
  `constantTimeEquals()` (SHA-256 both sides then `timingSafeEqual`); a valid `?token=` 303s to the
  same pathname/query with `token` deleted, sets `HttpOnly; SameSite=Strict` and
  `Cache-Control: no-store`; failures get 401 JSON or the CSP-protected token page;
  `src/server.js:883-895, 932-935` Host guard unchanged (applies when no token is configured;
  token = admin).
- Artifact response `src/server.js:830-848`: `servedArtifactMime()` + `ARTIFACT_MIMES` allow-list
  decides `inline` vs `attachment`; every artifact response carries `ARTIFACT_CSP`
  (`default-src 'none'; style-src 'unsafe-inline'; sandbox`), `nosniff` (via `SECURITY_HEADERS`),
  `Cross-Origin-Resource-Policy: same-origin` and a sanitized ASCII `filename`; uploaded or demo
  SVG/HTML cannot run script when opened directly. Upload cap `MAX_UPLOAD_BYTES` is checked on the
  declared length and while reading (`src/server.js:812-828`); `JSON_LIMIT` 512 KB;
  `MAX_SSE_CLIENTS = 24`; `MAX_RUNS_KEPT = 300`.
- Engine I/O `src/engines/http.js:58`: the only engine `fetch(` in `src/` uses `redirect: "error"`;
  every body goes through `readCapped()` (`fetchJson` 16 MB, `fetchBuffer` 64 MB, error bodies
  <= 64 KB); discovery still probes only the fixed 8-entry `127.0.0.1` list in `registry.js`;
  `src/cli.js:173` `spawn` uses fixed argv for `--open`.
- UI sink scan: no `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` / `srcdoc` /
  `eval` / `new Function` in `src/ui/app.js`; the only `fetch(` is the same-origin wrapper at
  `src/ui/app.js:325`.
- `docs/SECURITY.md` and root `SECURITY.md` re-read: GitHub Security Advisories-only private
  reporting, 72 h acknowledgment, 0.1.x supported, only your own instance, no DoS, no public
  disclosure, token = admin. Unchanged and accurate.

Checks this pass:
- `node scripts/build.mjs --check` -> OK (17 modules; `bundle.js` + `jackfield.js` up to date).
- Full `node --test tests` at `b55fb38` -> 635 tests, 632 pass, 0 fail, 3 skipped (POSIX-only
  permission tests on Windows), 0 todo.
- `ARITH_LEAD` timing at 100k-char adversarial prompts -> 0.99-1.0 ms.

**Open items: none.** Informational for 0.1.x: `SR-020` only.
Next concrete improvement: add a `tests/demo.test.js` case pinning that markup or letters in an
arithmetic prompt ("what is <b>2</b> + 2", "what is 2 + alert(1)") do not take the arithmetic path
(no expression echo), and that deeply nested parentheses over the 120-character expression budget
fall through to the ordinary question reply without throwing.

Late deltas pulled from `origin/main` while this pass was being pushed, reviewed with no new finding:
- `90e06ed` (`README.md`, `docs/DEMO.md`, `docs/FAQ.md`, `docs/USAGE.md`, `CHANGELOG.md`): docs only.
- `362088b` (`tests/build.test.js`): tests only (source/bundle pins for the accessibility and
  stacked-runs fixes).
- `c74c0bc` `src/demo.js:1005-1016, 1556-1562` (+ rebuilt `jackfield.js`, `docs/DEMO.md`,
  `tests/demo.test.js`): `ARITH_LEAD` gains two optional deterministic prefixes (`please\s+` and
  `(?:can|could|would|will)\s+you\s+(?:please\s+)?`) before the same closed verb alternation, and the
  trailing strip becomes `/(?:\s+please)?[?.!\s]*$/i`; `buildChatReply()` tries `arithmeticReply(core)`
  for imperative arithmetic that never reached the question branch. Still bounded by
  `questionCandidate()` <= 160 characters and `expr.length <= 120` before any parsing or echo; no
  overlapping alternatives or nested unbounded quantifiers, timed at 0.006-0.43 ms on 36-166-char
  stacked-prefix prompts. Plain-text output as before, no new sink. At `c74c0bc` (with the docs
  commit on top): `build.mjs --check` OK, `node --test tests` -> 640 tests, 637 pass, 0 fail,
  3 skipped.

### Thirty-seventh review pass (2026-12-28 ~20:30Z, code at `d8439cb`)

Deltas reviewed since `c74c0bc`, no new finding:
- `d8439cb` `src/engines/ollama.js:269-280` and `src/engines/openai.js:239-251, 341-364` (+ rebuilt
  `jackfield.js`, tests): a reasoning model can spend its whole budget on the trace and answer with
  no text (`message.content` empty while `message.thinking` on Ollama or `reasoning_content` /
  `reasoning` on OpenAI-compatible servers is populated). Both `chat()` functions now throw an
  actionable fixed-text error (raise `maxTokens`, or `think: false` for Ollama) instead of
  returning an empty string or the generic missing-content error. Only the presence of a string,
  non-blank reasoning field is tested; the reasoning text itself is never echoed, stored or
  broadcast. Priority is unchanged: a real answer wins, an engine refusal and `content_filter`
  stay more specific than reasoning, and a blank or non-string reasoning value is ignored (plain
  empty replies behave as before). `finish_reason` is read only when it is a string, trimmed and
  lowercased. No new request, URL, header, regex or data path.
- `c1b222b` `scripts/install.sh:217-222`: the curl download path adds `--speed-limit 1024
  --speed-time 30` so a transfer that stalls below 1 KB/s for 30 s aborts (matching GNU wget's
  `--timeout=30`). Fixed flags on the already pinned `https` URL (`--proto '=https' --proto-redir
  '=https' --tlsv1.2 --connect-timeout 15 --retry 3`), unchanged checksum and `--version` check;
  the wget path is untouched. Fails closed on stalls, no new input path.
- `f4ab5ff` `src/ui/app.js:374-380` and `src/ui/app.css:431`: toast kind classes are now
  `is-error` / `is-ok`, matching the existing stylesheet rules, plus one static `.toast.is-ok`
  colour rule. Still `textContent` and fixed class literals only; no HTML sink, no `url()`.
- `d2762bc` (`tests/server.test.js`) and `5096777` (`tests/qa-api.test.js`): tests only.
- `0f44050` / `dec40de`: this document and the review notes only.
- `154db01`: screenshot PNGs only.

Re-verified in source on the tree at `d8439cb` (unchanged since the thirty-sixth pass):
- Token gate `src/server.js:901-951`: `authenticate()` checks `X-Jackfield-Token`,
  `Authorization: Bearer`, GET/HEAD-only `?token=` and the HMAC-derived cookie through
  `constantTimeEquals()` (`:129`; SHA-256 both sides then `timingSafeEqual`); a valid `?token=`
  303s to the same pathname/query with `token` deleted, sets `HttpOnly; SameSite=Strict` and
  `Cache-Control: no-store`; failures get 401 JSON or the CSP-protected token page. Host guard
  `src/server.js:884-896` runs when no token is configured; with a token configured the token is
  the gate (admin).
- Artifact responses `src/server.js:37-62, 830-848`: `servedArtifactMime()` + `ARTIFACT_MIMES`
  allow-list decides `inline` vs `attachment`; `ARTIFACT_CSP` (`default-src 'none'; style-src
  'unsafe-inline'; sandbox`), `nosniff` and `Cross-Origin-Resource-Policy: same-origin` on every
  artifact response. Uploaded or demo SVG/HTML cannot run script when opened directly.
- Upload cap `MAX_UPLOAD_BYTES` checked on declared length and while reading (`:814-816`);
  `JSON_LIMIT` 512 KB (`:22, 548`); `MAX_SSE_CLIENTS = 24` (`:19, 486`); `MAX_RUNS_KEPT = 300`
  (`:26, 765-766`).
- Engine I/O: the only engine `fetch(` is `src/engines/http.js:58` with `redirect: "error"`;
  every body is read through `readCapped()` (16 MB JSON / 64 MB buffer / 64 KB error bodies);
  discovery probes only the fixed localhost list in `src/engines/registry.js`.
- Sink scan: only `src/cli.js:9, 173` (`spawn` for `--open`, fixed argv, no shell); no
  `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` / `srcdoc` / `eval` /
  `new Function` in `src/ui/app.js`; the only `fetch(` in the UI is the same-origin wrapper.

Checks this pass:
- `node scripts/build.mjs --check` -> OK (17 modules, `bundle.js` + `jackfield.js` up to date).
- Full `node --test tests` at `d8439cb` -> 645 tests, 642 pass, 0 fail, 3 skipped (POSIX-only
  permission tests on Windows), 0 todo.

**Open items: none.** Informational for 0.1.x: `SR-020` only.
Next concrete improvement: add a `tests/server.test.js` case pinning that an OpenAI-compatible
engine reply with `content: ""` and only a very large `reasoning_content` string (> 1 MB) still
fails that step with the fixed reasoning-only message (no part of the trace in `run.error`, SSE
or the run JSON), and a matching case for Ollama `message.thinking`.

Late deltas pulled from `origin/main` while this pass was being pushed, reviewed with no new finding:
- `b4bd99b` (`docs/CREDITS.md`): docs only.
- `1959d7d` `src/ui/app.js:376-385, 3451` and `src/ui/app.css:432`: adds a `warn` toast kind
  (`is-warn`, fixed 6.5 s like errors) and uses it when an engine is added while it registers
  offline; the message still goes through `textContent`, the only server-derived part is
  `status.error` from the token-holder's own configured engine, and `.toast.is-warn` is a static
  colour rule with no `url()`. Rebuilt `bundle.js` / `jackfield.js`; `build.mjs --check` OK.

### Thirty-eighth review pass (2026-12-28 ~20:44Z, code at `3d8bbbd`)

Deltas reviewed since `d8439cb`, no new finding:
- `3e8bc6b` `src/demo.js:616-627, 700` (+ rebuilt `jackfield.js`, `tests/demo.test.js`, docs): when a
  reply prompt addresses a role instead of a person ("my landlord", "the team", "a client"), the
  demo draft opens `Dear <role>,` or, for group words, `Hi <role>,` instead of `To <role>,`.
  `roleGreeting()` strips one leading determiner with the anchored `REPLY_LEADING_DETERMINER`
  alternation and tests the remainder against the anchored, closed `REPLY_GROUP_ROLE` list; both
  are linear-time with no nested or overlapping unbounded quantifiers, and the captured recipient
  is already bounded (48-character capture, at most 5 words) before it reaches them. The
  greeting is plain text in the demo reply, capped like every other step output and rendered
  through `textContent` in the UI; no new URL, header, file path, HTML sink or data flow. Timed
  `createDemo().chat()` on 100,000-character prompts shaped to stress the reply-address patterns
  (repeated determiners, `a `, `A`, `Dr. `, `members `, `who is asking` / `thanking` clauses,
  `about` tails): 3.8-258 ms each (slowest `Dr. ` repetition, linear in prompt length).
- `36ca889` (`tests/server.test.js`, `tests/build.test.js`) and `3d8bbbd`
  (`tests/reasoning-trace.test.js`): tests only. `3d8bbbd` closes the previous pass's suggested
  check: an OpenAI-compatible reply with empty `content` and a multi-megabyte `reasoning_content`
  string fails that step with the fixed reasoning-only message and no fragment of the trace
  appears in the run error, the run list, `GET /api/state` or the SSE stream (with a matching
  Ollama `message.thinking` case).
- `ae98e87` (`docs/USAGE.md`, `CHANGELOG.md`): docs only. Adds the starter pipeline table, the
  `JACKFIELD_NO_OPEN` / `CI` browser rows, the `: connected to jackfield` opening comment of
  `GET /api/stream` (matches `src/server.js:497`) and the installer retry / stall-cutoff wording.
- `d3c9bd5`, `299ade5`, `3e99188`, `b4bd99b`, `154db01`: tests, this document and the review
  notes, and screenshots only.

Re-verified in source at `3d8bbbd` (files unchanged since the thirty-seventh pass):
- Token gate `src/server.js:901-951`: `authenticate()` checks `X-Jackfield-Token`,
  `Authorization: Bearer`, GET/HEAD-only `?token=` and the HMAC-derived cookie through
  `constantTimeEquals()` (`:129`; SHA-256 both sides then `timingSafeEqual`); a valid `?token=`
  303s to the same pathname/query with `token` deleted and sets `HttpOnly; SameSite=Strict;
  Cache-Control: no-store`; failures get 401 JSON or the CSP-protected token page. Host guard
  `src/server.js:884-896` runs when no token is configured; with a token configured the token is
  the gate (admin), so configuring engine URLs (and therefore the SSRF surface of §4.7) requires
  the token.
- Artifact responses `src/server.js:29-62, 842`: `servedArtifactMime()` + `ARTIFACT_MIMES`
  allow-list decides `inline` vs `attachment`; every artifact response carries `ARTIFACT_CSP`
  (`default-src 'none'; style-src 'unsafe-inline'; sandbox`), `nosniff` and
  `Cross-Origin-Resource-Policy: same-origin`, so uploaded or demo SVG/HTML cannot run script
  when opened directly. Upload cap `MAX_UPLOAD_BYTES` is checked on the declared length and while
  reading (`:814-816`); `JSON_LIMIT` 512 KB (`:22`); `MAX_SSE_CLIENTS = 24` (`:19`); run
  retention / `MAX_RUNS_KEPT = 300` (`:26`).
- Engine I/O: the only engine `fetch(` is `src/engines/http.js:58` with `redirect: "error"`; all
  bodies go through `readCapped()`; discovery probes only the fixed 8-entry `127.0.0.1` list in
  `src/engines/registry.js:230-239` (Ollama 11434, OpenAI-compatible 8080 / 1234 / 8000, STT
  8178, TTS 8880, ComfyUI 8188, A1111 7860) plus localhost defaults of the same kinds.
- Sink scan: only `src/cli.js:9, 173` (`spawn` for `--open`, fixed argv, no shell); no
  `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` / `srcdoc` / `eval` /
  `new Function` in `src/ui/app.js`; the only `fetch(` in the UI is the same-origin wrapper at
  `src/ui/app.js:325`.

Checks this pass:
- `node scripts/build.mjs --check` -> OK (17 modules, `bundle.js` + `jackfield.js` up to date).
- Full `node --test tests` at `3d8bbbd` -> 650 tests, 647 pass, 0 fail, 3 skipped (POSIX-only
  permission tests on Windows), 0 todo.
- `docs/SECURITY.md` and root `SECURITY.md` re-read: advisory-only reporting, 72-hour
  acknowledgment, 0.1.x supported, scope limited to your own instance, no DoS, token = admin.

**Open items: none.** Informational for 0.1.x: `SR-020` only.
Next concrete improvement: add a `tests/engines-registry` case (or one in `tests/server.test.js`)
that calls `discoverLocal()` with an injected `probe` and asserts it probes exactly the fixed
8-entry `127.0.0.1` candidate list (no host, port or URL taken from the caller), so a later change
cannot quietly make discovery user-directed; `POST /api/engines/discover` already ignores body
fields today and that should be pinned next to the list.

### Thirty-ninth review pass (2026-12-28 ~21:05Z, code at `2e6fd77`)

Deltas reviewed since `3d8bbbd`, no new finding:
- `538e323` `src/engines/openai.js` `reasoningFromMessage()` (+ rebuilt `jackfield.js`,
  `tests/engines-llm.test.js`): a reply with no answer text whose reasoning sits in
  `message.thinking` or in `content` parts typed `thinking`/`reasoning` (keys `thinking`, `text`,
  `reasoning`) is now reported with the same fixed reasoning-only error as `reasoning_content`.
  The part walk uses an explicit stack, so deeply nested arrays cannot overflow the call stack;
  only the presence of a non-blank string is tested, the trace is never echoed, stored, listed or
  broadcast, typed parts are still never answer text, and a real answer keeps priority.
- `d5d688b` `src/engines/audio.js` `displaySnippet()`: drops a lone high surrogate left at the
  cut boundary of `snippet()` before the ellipsis in transcribe error reasons (199 units) and
  speak text-reply previews (120 units); same budgets and same step-error cap (<= 400 chars,
  rendered as text). Cosmetic only.
- `cfe1a86` `src/demo.js`: `COMPARISON_QUESTION` and `comparisonSides()` gain a trade-off /
  pros-and-cons / advantages-and-disadvantages / benefits-and-drawbacks alternative (literal
  stems, `\s+`, `and|vs.|versus|or`, lazy `.+?` tails with an anchored `comparisonSides`). Both
  run on `collapse()`d text (single spaces, no whitespace runs), so the lazy tail scans in
  linear time; top-level `COMPARISON_QUESTION` tests `q` unanchored, `comparisonSides` is
  end-anchored. Timed `createDemo().chat()` on 60,000-120,000-character adversarial prompts
  (repeated `a `, ` and `, `or `, long `x` runs): 1-40 ms each. Plain string output rendered via
  `textContent`; new stop words only affect keyword lists.
- `5af32af` `src/ui/index.html`: `aria-label="CLI flags table"` on the static table region; no id,
  script or data change.
- `e3cad22` `.github/workflows/ci.yml`: non-main refs share one concurrency group per ref
  (`github.ref == 'refs/heads/main' && github.sha || ''`), so a new push cancels the previous
  run for that branch/PR; main stays per-commit. Only `github.*` context expressions in the
  group key; no new triggers, permissions, secrets or actions.
- `9aa3ce2` `README.md`, `d1d37ab`/`299ade5`/`3e99188` docs, `656725f`/`f04d662`/`a1663bf`/
  `810db99`/`9fd0aeb` images and screenshots, `d000671` QA notes, `2e6fd77` `tests/server.test.js`
  (cancel during an in-flight engine call; test only): no runtime change.

Re-verified in source at `2e6fd77` (files unchanged since the thirty-eighth pass: `src/server.js`,
`src/cli.js`, `src/engines/http.js`, `src/engines/registry.js`, `src/engines/ollama.js`,
`src/engines/comfyui.js`, `src/engines/a1111.js`, `src/runner.js`, `src/store.js`,
`src/artifacts.js`, `src/template.js`, `src/ui/app.js`, `src/ui/app.css`):
- Token gate `src/server.js:901-951` (`constantTimeEquals` `:129`, HMAC cookie `:899`, GET/HEAD
  only `?token=` with same-path redirect), Host guard `:884-896` in token-less mode.
- Artifact responses `src/server.js:37, 841`: `ARTIFACT_CSP` (`default-src 'none'; style-src
  'unsafe-inline'; sandbox`) on every artifact reply, plus the existing allow-list, `nosniff`
  and same-origin CORP. Limits `MAX_SSE_CLIENTS = 24` (`:19`), `JSON_LIMIT` 512 KB (`:22`),
  `MAX_RUNS_KEPT = 300` (`:26`), upload cap.
- Engine I/O: the only engine `fetch(` is `src/engines/http.js:58` with `redirect: "error"`; all
  bodies pass through `readCapped()`. Discovery in `src/engines/registry.js:230-239` still
  probes only the fixed 8-entry `127.0.0.1` list.
- Sink scan over `src/ui/app.js`: zero matches for `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `document.write`, `srcdoc`, `eval(`, `new Function`, `localStorage`,
  `sessionStorage`, `createObjectURL`, `javascript:`.

Checks this pass:
- `node scripts/build.mjs --check` -> OK (17 modules, `bundle.js` + `jackfield.js` in sync).
- `node --test tests/engines-llm.test.js tests/engines-audio.test.js tests/demo.test.js
  tests/http-caps.test.js tests/artifacts-serve.test.js tests/reasoning-trace.test.js
  tests/permissions.test.js` at `2e6fd77` -> 240 tests, 237 pass, 0 fail, 3 skipped (POSIX-only
  permission tests on Windows).
- `docs/SECURITY.md` and root `SECURITY.md` re-read: advisory-only reporting, 72-hour
  acknowledgment, 0.1.x supported, own-instance scope only, no DoS, token = admin.

**Open items: none.** Informational for 0.1.x: `SR-020` only.
Next concrete improvement: still add a `discoverLocal()` test with an injected `probe` asserting
the fixed 8-entry `127.0.0.1` candidate list (no candidate from the caller), and pin the
`cfe1a86` trade-off/pros-and-cons comparison phrases with a 100k-character timing case.

## Fortieth pass (2026-12-29, code at `96bf43b`)

**No open findings.** Deltas reviewed since the thirty-ninth pass (`2e6fd77`..`96bf43b`):

- `3cbfa28` `src/engines/ollama.js:180-192, 227, 252-255, 263` — optional structured output: a
  top-level `format` field on `/api/chat`, `"json"` (trimmed, lowercased) or a plain JSON schema
  object. An explicit `format` argument wins over `engine.config.format`, `null` clears it, and
  anything else is a fixed-text Error raised before any request. `format` is not a pipeline step
  field and `runner.js` never passes it; the stored engine config is JSON round-tripped and capped
  at 70 KB in `validateEngineInput`, so a forwarded schema is bounded, and it goes to the same
  configured engine URL as every other chat field.
- `f767b45` `src/engines/registry.js:222-227` — `refreshEngine` forwards the refresh budget as
  `{ timeoutMs: t }` to `listModels`; server callers use fixed budgets (`server.js:449`: 700 ms
  demo, 2500 ms live). Ollama/openai/audio honour the value through their clamped `timeoutFor`
  helpers (`http.js:49-54` clamps to 50..2147483647 ms); comfyui/a1111 `listModels(engine)` take no
  options argument and keep their defaults. No new URL, host or parsing path.
- `723a506` `src/store.js:408-434` — `seedIfEmpty` uses `writeTransaction()` instead of its own
  `BEGIN IMMEDIATE`/`COMMIT`, joining a caller-managed transaction so a seed commits or rolls back
  with it. Static SQL, `?` bindings, no nested BEGIN, row shape unchanged.
- `d8475f7` `src/demo.js` — scripted joke replies: `smallTalkText()` only proceeds for cleaned text
  of at most 80 characters, `SMALL_TALK_JOKE` alternatives and their `(.+)?` topic tails run on
  that bounded string, `SCRIPTED_JOKES` topic regexes are closed literal alternations with `\b`,
  and the fallback line about an unknown topic is bounded by `trimToWord(..., 48)`. Output is
  plain text shown as text. `createDemo().chat()` timed at 0.3-10 ms on joke-shaped prompts of up
  to 81 characters and 12-35 ms on 100k-140k-character prompts.
- `96bf43b` `scripts/install.sh:246-251` — the downloaded bundle's `--version` output must be
  exactly one line matching `^jackfield [0-9]+\.[0-9]+\.[0-9]+$`, checked before anything is
  written or replaced. Stricter only; checksum verification unchanged. CI adds `noisy` and
  `suffix` stub cases asserting refusal and cleanup.
- `b791a3c` `src/ui/app.js:3604` drops a duplicate static intro argument from the API card;
  `8538e54` docs, `fac6de4` screenshots, `d1aff13` asset, tests and QA notes otherwise: no runtime
  security change.

Re-verified in source at `96bf43b`:
- Token gate `src/server.js:901-951` (hashed `timingSafeEqual` `:133`, header/Bearer/cookie/
  `?token=` on GET/HEAD only, opaque cookie `HttpOnly; SameSite=Strict; Path=/` `:948`), Host
  guard `:884-896`.
- Artifact responses `src/server.js:37, 841`: `ARTIFACT_CSP` (`default-src 'none'; style-src
  'unsafe-inline'; sandbox`) on every artifact reply, plus the allow-list, `nosniff`,
  same-origin CORP and `Content-Disposition` `:846`.
- Limits `MAX_SSE_CLIENTS = 24` (`:19, 486`), `JSON_LIMIT` 512 KB (`:22, 548`), `MAX_RUNS_KEPT`
  300, upload caps.
- Engine I/O: the only engine `fetch(` is `src/engines/http.js:58` with `redirect: "error"`; all
  bodies pass through `readCapped()`; discovery in `src/engines/registry.js:234-243` still probes
  only the fixed 8-entry `127.0.0.1` list.
- Sink scan over `src/` and `src/ui/app.js`: zero matches for `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `document.write`, `eval(`, `new Function`; `child_process` only
  `src/cli.js:9` (`spawn` for `--open`, fixed argv, no shell); the only other `fetch(` is the
  same-origin wrapper `src/ui/app.js:325`.

Checks this pass:
- `node scripts/build.mjs --check` -> OK (17 modules, `bundle.js` + `jackfield.js` in sync).
- `node --test tests/registry-timeout.test.js tests/engines-llm.test.js tests/store.test.js
  tests/demo.test.js` at `96bf43b` -> 211 tests, 211 pass, 0 fail.
- `docs/SECURITY.md` and root `SECURITY.md` re-read: advisory-only reporting, 72-hour
  acknowledgment, 0.1.x supported, own-instance scope only, no DoS, token = admin. Unchanged.

**Open items: none.** Informational for 0.1.x: `SR-020` only.
Next concrete improvement: add a `discoverLocal()` test with an injected `probe` asserting the
fixed 8-entry `127.0.0.1` candidate list, and an Ollama test pinning that `engine.config.format`
that is not `"json"` or a plain object is rejected before any request.

## Forty-first pass (2026-12-29, code at `53963c8`)

**No open findings.** Deltas reviewed since the fortieth pass (`96bf43b`..`53963c8`):

- `6374172` `src/engines/openai.js:158-183, 347-382` (rebuilt `jackfield.js`) — optional structured
  output: a top-level `response_format` on `/v1/chat/completions`. `responseFormatOption()` accepts
  only `"text"`, `"json_object"` or `"json_schema"` (the `type` is trimmed and lowercased); a
  `json_schema` entry needs a non-empty string `json_schema.name` and a plain object
  `json_schema.schema`. Anything else throws a fixed-text Error before any request; the message
  names only the fixed option source (`responseFormat` or `config.responseFormat`), never the
  supplied value. An explicit argument wins over `engine.config.responseFormat` and an explicit
  `null` clears it. `src/runner.js:953-963` builds the `adapter.chat()` input from fixed fields
  only, so no pipeline step, template or run input can supply `responseFormat`; the only path is
  the stored engine config, which `validateEngineInput` JSON round-trips and caps at 70 KB
  (`registry.js:144-152`), and the token-gated `POST`/`PATCH /api/engines` (the token is admin
  by design). The returned value is `{ ...value, type }`: extra keys are passed through on
  purpose and documented, a `__proto__` key stays an own data property under object spread (no
  prototype change), and the whole field goes to the same configured engine URL as the rest of
  the chat body. Replies stay unvalidated text, capped and rendered as text like before.
- `4b8a50d` `src/runner.js:693, 747-763` — `resolveModel` passes `capability` to
  `adapter.listModels(capability)` when `demoPick` is true (`demoOn || engine.kind === "demo"`),
  instead of only when `demoOn` was true. A live demo engine registered in the store (demo mode
  off) now reaches the demo adapter's one-argument `listModels` with the capability name rather
  than the engine object, resolving `demo-text-1` / `demo-whisper-1` / `demo-speech-1` /
  `demo-canvas-1` by capability. Only the local demo adapter is affected (`demoPick` implies the
  demo adapter, which performs no network I/O); the fallback call and the fixed `DEMO_MODELS`
  table are unchanged, and `listModels` reads own properties only.
- `29bac93` docs (CHANGELOG, ENGINES, FAQ, USAGE), `3ab8e97` `tests/qa-api.test.js` note,
  `5010aa8` docs, `76b35e5`/`d47cbab` illustrations and credits, `53963c8`
  `tests/server.test.js` (two end-to-end tests: `config.responseFormat` forwarded from
  `POST /api/engines` and reaching the run output, `PATCH` switching/dropping it and an unusable
  value failing before any request): no runtime security change.

Re-verified in source at `53963c8`:
- Token gate `src/server.js:901-951` (hashed `timingSafeEqual` `:129-133`, header / Bearer /
  cookie / `?token=` on GET/HEAD only `:909`, opaque HMAC cookie `HttpOnly; SameSite=Strict;
  Path=/` `:948`, `?token=` stripped by 303 to a relative path `:942-950`), Host guard
  `:883-895, 932-935` in token-less mode.
- Artifact responses `src/server.js:37, 830-847`: `ARTIFACT_CSP` (`default-src 'none'; style-src
  'unsafe-inline'; sandbox`) on every artifact reply, `servedArtifactMime` allow-list, inline
  only for allow-listed types unless `download=1`, `nosniff`, same-origin CORP, sanitized
  `Content-Disposition`.
- Limits `MAX_SSE_CLIENTS = 24` (`:19, 486`), `JSON_LIMIT` 512 KB (`:22, 548`), `MAX_RUNS_KEPT`
  300 (`:26, 765-766`), upload caps.
- Engine I/O: the only engine `fetch(` is `src/engines/http.js:58` with `redirect: "error"`; all
  bodies pass through `readCapped()` (`:79-101`); discovery in `src/engines/registry.js:234-243`
  still probes only the fixed 8-entry `127.0.0.1` list.
- Sink scan over `src/` and `src/ui/app.js`: zero matches for `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `document.write`, `eval(`, `new Function`; `child_process` only
  `src/cli.js:9, 173` (`spawn` for `--open`, fixed command and argv, no shell); the only other
  `fetch(` is the same-origin wrapper `src/ui/app.js:325`.

Checks this pass:
- `node scripts/build.mjs --check` -> OK (17 modules, `bundle.js` + `jackfield.js` in sync).
- `node --test tests/engines-llm.test.js tests/runner.test.js tests/registry-timeout.test.js`
  at `53963c8` -> 143 tests, 143 pass, 0 fail.
- `docs/SECURITY.md` and root `SECURITY.md` re-read: advisory-only reporting, 72-hour
  acknowledgment, 0.1.x supported, own-instance scope only, no DoS, token = admin. Unchanged.

**Open items: none.** Informational for 0.1.x: `SR-020` only.
Next concrete improvement: a `tests/server.test.js` case pinning that a `config.responseFormat`
with extra pass-through keys and a bounded (<= 70 KB) schema is forwarded as-is, and that an
engine config over the 70 KB cap is refused with 400 before it is stored.

## 8. Reporting

See `docs/SECURITY.md` (pointer: `SECURITY.md` at the repository root) for how to report a
vulnerability privately and what is in scope.
