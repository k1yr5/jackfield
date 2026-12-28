# jackfield — product & engineering contract (v0.1)

Source of truth for architecture, data shapes, API, UI ids, build and ownership while v0.1 is
built. If code and this document disagree, fix one of them in the same commit.

## 1. What jackfield is

**Plug your local models together.** A single-file, zero-dependency workbench for the local AI
engines you already run: language models (Ollama, llama.cpp server, LM Studio, vLLM…),
speech-to-text (whisper.cpp server, faster-whisper, speaches…), text-to-speech (Kokoro,
openedai-speech, Piper HTTP…) and image generators (ComfyUI, AUTOMATIC1111/Forge).

- Chain engines into **pipelines** (steps: llm, stt, tts, image, template, output) and run them
  from one calm page or a small HTTP API.
- One copyable file (`jackfield.js`), Node >= 22.5, zero npm dependencies, no Python/CUDA/Docker
  of its own. It only talks HTTP to engines on localhost (or wherever you point it).
- `--demo` uses **simulated engines** built into the file, so every pipeline runs on any machine
  without a single model installed. That is also how tests and screenshots work.
- Localhost by default; binding to a non-loopback address requires a token. Read-only towards
  your engines (jackfield never modifies them). No accounts, no cloud, no telemetry, no AI
  chat-bubble clichés; the product is software, and it says so plainly.

Not a model runner (it does not load weights), not a cloud proxy, not a multi-user service.

## 2. Code layout & ownership (v0.1)

Everything under `src/` is CommonJS (`require` / `module.exports`, relative paths with explicit
`.js`), no npm dependencies, Node >= 22.5. `scripts/build.mjs` (ESM) bundles `src/cli.js` into
the single-file artifact `jackfield.js` at the repo root.

| Path | Owner | Purpose |
| --- | --- | --- |
| `package.json`, `scripts/build.mjs`, `src/cli.js`, `src/server.js`, `src/starters.js`, `src/engines/http.js`, `src/engines/registry.js`, `docs/SPEC.md` | spark | CLI, HTTP/SSE server, engine registry + discovery, starter pipelines, build |
| `src/engines/ollama.js`, `src/engines/openai.js`, `tests/engines-llm.test.js` | eng-llm | Ollama and OpenAI-compatible chat adapters |
| `src/engines/audio.js`, `tests/engines-audio.test.js` | eng-audio | STT (transcribe) and TTS (speak) adapters (multipart, no deps) |
| `src/engines/comfyui.js`, `src/engines/a1111.js`, `tests/engines-image.test.js` | eng-image | ComfyUI and AUTOMATIC1111 image adapters |
| `src/demo.js`, `tests/demo.test.js`, `docs/DEMO.md` | demo | simulated engines: demo LLM / STT / TTS / image + generated WAV and SVG artifacts |
| `src/store.js`, `tests/store.test.js` | store | SQLite persistence (node:sqlite): engines, pipelines, runs, artifacts, settings |
| `src/artifacts.js`, `tests/artifacts.test.js` | artifacts | artifact + upload file storage, safe names, mime→ext, sha256, size caps |
| `src/runner.js`, `src/template.js`, `tests/runner.test.js`, `tests/template.test.js` | runner | template interpolation + sequential pipeline execution + cancellation |
| `src/ui/index.html`, `src/ui/icon.svg` | web-shell | page structure, all view containers/ids, SVG mark |
| `src/ui/app.css` | web-css | design system "workbench / patch panel", responsive |
| `src/ui/app.js` | web-app | SPA: routing, editor, run view, SSE, engines, uploads |
| `tests/server.test.js`, `tests/integration.test.js`, `tests/build.test.js`, `tests/helpers.js` | test-writer | server, end-to-end, bundle tests |
| `tests/qa-api.test.js`, `research/jackfield/qa-api.md` | qa-api | live probes + regressions |
| `docs/screenshots/*.png`, `research/jackfield/qa-web.md` | qa-web | real screenshots + browser QA |
| `docs/assets/*.png`, `docs/assets/illustrations/*.png` | visual-director (accepts) / visual-producer (generates in inbox) | hero, social card, illustrations |
| `README.md`, `docs/WHY.md`, `docs/USAGE.md`, `docs/ENGINES.md`, `docs/FAQ.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `.github/ISSUE_TEMPLATE/*`, `.github/PULL_REQUEST_TEMPLATE.md` | docs-readme | documentation & community files |
| `docs/THREAT-MODEL.md`, `docs/SECURITY.md`, `SECURITY.md`, `research/jackfield/security-findings.md` | security-review | honest security posture |
| `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `.github/workflows/ci.yml`, `packaging/jackfield.service`, `scripts/install.sh` | packaging | container, CI, systemd unit, installer |
| `src/ui/bundle.js` (generated), `jackfield.js` (generated) | build | generated artifacts; never hand-edit |

Rules: only edit files you own (or new files inside your module's scope). `git pull --rebase
origin main` before pushing; never force-push; never delete another member's work. Keep
`npm run build` + `npm test` working. Never mention AI agents, bots or automation in commits,
code, docs or public text. Zero npm dependencies, no CDN, no external fonts/images in the UI.

## 3. Build system (`scripts/build.mjs`)

Same as mothlight's proven pattern: reads `src/ui/{index.html,app.css,app.js,icon.svg}`
(missing = empty string) → writes `src/ui/bundle.js` (`module.exports = { html, css, js, icon }`);
bundles every `.js` under `src/` (keys = posix paths relative to `src/`) into `jackfield.js`
with a small CommonJS registry; relative requires resolve via posix normalisation (explicit
`.js` extension required), Node built-ins pass through. Bundle ends with
`__require("cli.js").main(process.argv.slice(2))...`. `node scripts/build.mjs --check` exits 1
if either generated file is stale; `--emit-only` writes only `src/ui/bundle.js`.
Workflow: edit `src/**` → `npm run build` → `npm test`.

## 4. CLI contract (`src/cli.js`)

`node jackfield.js [options]`, `node src/cli.js [options]` behave the same. Exports:
`VERSION`, `HELP`, `parseArgs(argv, env)`, `main(argv, deps?)`, `UsageError`, constants.

| Flag | Env | Default | Meaning |
| --- | --- | --- | --- |
| `--port <n>` | `JACKFIELD_PORT` | `4340` | HTTP port; `0` picks a free port |
| `--host <addr>` | `JACKFIELD_HOST` | `127.0.0.1` | Bind address; non-loopback requires a token |
| `--token <secret>` | `JACKFIELD_TOKEN` | none | Shared secret (enforced whenever set; never echoed in the banner) |
| `--data <dir>` | `JACKFIELD_DATA` | `./jackfield-data` | Data directory (SQLite file + artifacts); created if missing |
| `--demo` | | off | Use simulated demo engines only; never contacts real engines |
| `--open` / `--no-open` | | auto | Open browser on start (auto: loopback + interactive TTY + not CI) |
| `--version`, `-v` / `--help`, `-h` | | | Print and exit 0 |

Unknown flag / missing value / bad number → stderr error + hint, exit 2. Remote bind without a
token: generate `crypto.randomBytes(18).toString("base64url")`, print the full URL with
`/?token=...` once (same rules as mothlight). Banner (stdout):
```
jackfield 0.1.0 — plug your local models together
  local     http://127.0.0.1:4340
  bind      127.0.0.1:4340
  mode      demo (simulated engines)   |   live
  data      <absolute data dir>
  engines   demo: 4 simulated capabilities   |   registered: N, online: M
  security  loopback only (no token needed)
  no accounts · no telemetry · Ctrl+C to stop
```

## 5. Storage (`src/store.js`) — SQLite via node:sqlite

`createStore({ dbPath })` → store object; opens DB (`mkdir -p` dirname, `PRAGMA journal_mode =
WAL`, `foreign_keys = ON`, `busy_timeout = 5000`), creates schema if missing. IDs are
`crypto.randomBytes(5).toString("hex")` with prefixes `eng_`, `pip_`, `run_`, `art_`. Timestamps
are ISO-8601 UTC strings. All JSON columns store parsed/stringified JSON. Methods (all
synchronous, throw on misuse):

- `listEngines()`, `getEngine(id)`, `addEngine({kind, name, url, config})` (enabled=1), `updateEngine(id, {name?, url?, config?, enabled?})`, `deleteEngine(id)` → rows `{id, kind, name, url, enabled:boolean, config, createdAt}`
- `listPipelines()` (builtin first then updatedAt desc), `getPipeline(id)`, `addPipeline({name, description, inputs, steps, builtin?})`, `updatePipeline(id, patch)`, `deletePipeline(id)` → `{id, name, description, builtin:boolean, inputs, steps, createdAt, updatedAt}`
- `addRun(run)`, `updateRun(id, patch)` (merge fields, JSON-serialize objects), `getRun(id)`, `listRuns({limit = 50, pipelineId} = {})`, `deleteRun(id)` → run rows exactly as §8
- `addArtifact({id?, runId, stepId, kind, mime, name, path, bytes, sha256, width?, height?, durationSec?})`, `getArtifact(id)`, `listArtifactsByRun(runId)`, `deleteArtifact(id)` → `{id, runId, stepId, kind, mime, name, path, bytes, sha256, width, height, durationSec, createdAt}`
- `getSetting(key)`, `setSetting(key, value)`, `close()`
- `seedIfEmpty(starters)` → inserts starter pipelines only when the pipelines table is empty.

Schema tables: `engines`, `pipelines`, `runs`, `artifacts`, `settings`.

## 6. Engine contract

### 6.1 Registry (`src/engines/registry.js`)

`KINDS` = `{ollama:{label, capability:"llm", defaultUrl:"http://127.0.0.1:11434"}, openai:{…"llm"…"http://127.0.0.1:8080"}, stt:{…"stt"…"http://127.0.0.1:8178"}, tts:{…"tts"…"http://127.0.0.1:8880"}, comfyui:{…"image"…"http://127.0.0.1:8188"}, a1111:{…"image"…"http://127.0.0.1:7860"}, demo:{…capability:"demo", defaultUrl:""}}`. Helpers: `capabilitiesOf(kind)` → `["llm"]` etc. (`demo` → all four), `validateEngineInput(input)` → normalized `{kind, name, url, config}` (name 1..60 default kind label; url normalized: trim, strip trailing `/`, require `http://` or `https://` for non-demo; config plain object, default `{}` — for comfyui config may hold `workflowJson` string ≤ 60000 chars), `demoModels()` = `{llm:["demo-text-1"], stt:["demo-whisper-1"], tts:["demo-speech-1"], image:["demo-canvas-1"]}`, `modelsFor(status, capability)`.

`refreshEngine(engine, {demo})` → `{online, models:[{id, name?}], error}`: demo engines always online with `[{id: model}]` for the capability (or all four when asked for the engine card: models list union of all demo models); real engines call the adapter's `listModels(engine)`. `discoverLocal({add, store, probe})` probes these candidates in parallel (700 ms timeout): ollama `127.0.0.1:11434`; openai `127.0.0.1:8080`, `127.0.0.1:1234`, `127.0.0.1:8000`; stt `127.0.0.1:8178`; tts `127.0.0.1:8880`; comfyui `127.0.0.1:8188`; a1111 `127.0.0.1:7860`, identifies each by listModels success, returns `{found:[{kind, url, name, models, registered}], probed}`.

### 6.2 Adapters (all async; use `src/engines/http.js`: `fetchJson`, `fetchBuffer`, `joinUrl`; honour `timeoutMs` default 60000 for generation, 4000 for listModels; errors are `Error` with a short human message, never leak headers/tokens)

- `ollama.js`: `listModels(engine) → {models:[{id, name?, sizeBytes?}]}` (`GET /api/tags`); `chat({engine, model, system, prompt, temperature, maxTokens, timeoutMs}) → {text, model}` (`POST /api/chat` `{model, stream:false, messages:[system?, user], options:{temperature?, num_predict?}}`, read `message.content`).
- `openai.js`: `listModels(engine) → {models:[{id}]}` (`GET /v1/models`); `chat(...) → {text, model}` (`POST /v1/chat/completions` `{model, messages, temperature?, max_tokens?}`, read `choices[0].message.content`).
- `audio.js`: `transcribe({engine, model, file:{buffer, filename, mime}, language?, timeoutMs}) → {text, model}` (`POST /v1/audio/transcriptions`, multipart/form-data with fields `file`, `model`, optional `language`; parse `text`). `speak({engine, model, text, voice?, timeoutMs}) → {audio:Buffer, mime, model}` (`POST /v1/audio/speech` `{model, input, voice: voice||"alloy"}` → binary audio; fallback mime from response content-type or `audio/wav`). `listModels(engine, capability)` → best-effort `/v1/models` (fallback `[{id:"whisper-1"}]` for stt / `[{id:"tts-1"}]` for tts). Build multipart manually with a boundary (no deps); keep helper `buildMultipart(fields, file)` exported for tests.
- `comfyui.js`: `listModels(engine) → {models}` (best-effort: checkpoint names from `GET /object_info/CheckpointLoaderSimple`, else `[]`); `generate({engine, prompt, negative, width, height, seed, steps, workflowJson, timeoutMs}) → {image:Buffer, mime:"image/png", width, height, seed}`: substitute tokens `{{PROMPT}}`, `{{NEGATIVE}}`, `{{WIDTH}}`, `{{HEIGHT}}`, `{{SEED}}`, `{{STEPS}}` in the workflow JSON text (JSON-escaped string substitution), `POST /prompt` `{prompt: <parsed graph>, client_id}`, poll `GET /history/<prompt_id>` (up to timeout, 500 ms interval) for outputs (prefer `images[0]` of type output), fetch `GET /view?filename=…&subfolder=…&type=…` → buffer; if the workflow contains no `SaveImage`-style output node or the history entry is missing → clear error.
- `a1111.js`: `listModels(engine) → {models:[{id:title||model_name}]}` (`GET /sdapi/v1/sd-models`); `generate({engine, prompt, negative, width, height, seed, steps, timeoutMs}) → {image:Buffer, mime:"image/png", …}` (`POST /sdapi/v1/txt2img` `{prompt, negative_prompt, width, height, steps, seed}`; decode `images[0]` base64; keep `info` out of responses).
- `src/demo.js`: `createDemo()` → `{ listModels(capability) → [{id, name}], chat({capability?, model, system, prompt, temperature, maxTokens}) → {text, model}, transcribe({model, file, language}) → {text, model, durationSec}, speak({model, text, voice}) → {audio:Buffer (a real playable WAV, 16-bit mono 16 kHz, 2–6 s, tone pattern derived from the text), mime:"audio/wav", durationSec, model}, generate({model, prompt, negative, width, height, seed}) → {image:Buffer (SVG utf-8, width×height viewBox, deterministic generative poster from the prompt: layered shapes/gradients-free flat palette #1C1B18 #EFEAE1 #E4572E #1E7F78 #D9A21B #4C7FB8, title strips that are abstract bars — no real text), mime:"image/svg+xml", width, height, seed} }`.
  Demo chat must feel thoughtful and deterministic: it inspects the system prompt + prompt: for action-item/notes requests → extracts lines starting with `-`/`*`/`TODO`/numbers or sentences containing "will/need to/should/action" into a titled list, else a short summary of the first 1–3 sentences; for "reply to" requests → composes a calm short reply quoting the gist; for questions → a 2–4 sentence answer framed as demo output that restates the question's keywords and clearly notes it is the built-in demo voice ("This is the demo engine answering from a fixed set of rules — connect a real model in Engines to get a real answer."), plus one context-derived paragraph. Include the token `[demo]` nowhere unless natural; keep the honest note once. Transcribe: derive a plausible transcript from filename (spaces/underscores → words) and byte length (e.g. "Voice memo … 12 seconds") with a short scripted paragraph about the memo. Never throws for empty prompt. Must be pure/deterministic (same inputs → same output).

## 7. Templates & runner

### 7.1 Templates (`src/template.js`, pure)

`render(template, ctx)` → string. `ctx = {inputs:{key:value}, steps:{id:{text?, artifact?}}, prev:{text?, artifact?}}`. Syntax `{{path}}` where path is `inputs.<key>`, `prev`, `prev.text`, `prev.artifact`, `steps.<id>`, `steps.<id>.text`, `steps.<id>.artifact`. Whitespace around the path is trimmed. Unknown path / non-string value → `""`. Single pass: inserted values are never re-scanned. `text` defaults to `""`; `prev` refers to the step immediately before the current one. Also export `references(template)` → list of paths (used by validators/UI hints) and `isSingleRef(template)` → path string or null (exactly one `{{...}}` and nothing else around it, trimmed).

### 7.2 Runner (`src/runner.js`)

`createRunner({ store, artifacts, registry, demo, emit, now? })` → `{ startRun({pipelineId, inputs}) → run (queued), cancel(runId) → boolean }`. `emit(run)` is called after every state change (queued, running, after each step, final). Runs execute asynchronously (setImmediate / microtask chain) one at a time per run; two runs may overlap. Run statuses: `queued` → `running` → `succeeded` | `failed` | `cancelled`. Step statuses: `pending` → `running` → `done` | `failed` | `cancelled` | `skipped`.

Execution of a step `s` (previous step result `prev`):
1. Check cancel flag → mark step + remaining steps `cancelled`, run status `cancelled`.
2. Build template ctx: `inputs` from run inputs, `steps` from completed step outputs (`{text?, artifact?}`), `prev`.
3. By type:
   - `template`: `{text: render(s.template, ctx)}`.
   - `llm`: choose engine for capability `llm`: demo mode → demo adapter; live → enabled engines with capability `llm`, filtered by `s.engine` when set (kind), first match. Model = `s.model` (if non-empty and !== "auto") else engine.config.defaultModel else first model from registry models cache/listModels. Call adapter `chat({engine, model, system: render(s.system||"", ctx), prompt: render(s.prompt, ctx), temperature: s.temperature ?? 0.7, maxTokens: s.maxTokens ?? 1024})` → `{text, model}`.
   - `stt`: capability `stt`; audio ref = `render(s.audio, ctx)` must be an artifact id of an upload/existing artifact with audio-ish mime (resolve via `artifacts.read(ref)` → `{buffer, mime, name}`); call `transcribe({engine, model, file:{buffer, filename:name, mime}, language: s.language})` → `{text, model}`.
   - `tts`: capability `tts`; text = `render(s.text || "{{prev}}", ctx)` (non-empty else step fails "Nothing to read aloud."); call `speak({engine, model, text, voice: s.voice})` → `{audio, mime, model}` then `artifacts.saveBuffer({buffer: audio, mime, kind:"audio", name: <stepId> + ext, runId, stepId})` → artifact; step output `{kind:"audio", artifactId, mime, name, text: text.slice(0,2000)}` (keep the spoken text for display).
   - `image`: capability `image`; prompt = `render(s.prompt || "{{prev}}", ctx)` non-empty else fail; call `generate({engine, model, prompt, negative: render(s.negative||"", ctx), width: s.width ?? 768, height: s.height ?? 512, steps: s.steps ?? 20, seed: (s.seed ?? -1) === -1 ? Math.floor(Math.random()*2^31) : s.seed, workflowJson: s.workflowJson || engine.config.workflowJson})` → `{image, mime, width, height, seed}` → `artifacts.saveBuffer({buffer: image, mime, kind:"image", name: <stepId> + ext, runId, stepId, width, height})`; step output `{kind:"image", artifactId, mime, name, width, height, seed}`.
   - `output`: value = `render(s.value || "{{prev}}", ctx)`; if `isSingleRef(s.value)` resolves to a step output that has an `artifactId` → output `{kind:<audio|image>, artifactId, mime, name}` else `{kind:"text", text: value}`. Run `output` = last output step's output, else the last non-template step's output, else `{kind:"text", text:""}`.
4. Step record: `{id, type, title, status, engine, model, startedAt, endedAt, durationMs, error, output}`. On error: step `failed`, run `failed`, `error` = step error message (≤ 400 chars, no stack), remaining steps `skipped`.
5. Persist run via `store.updateRun` after each transition and `emit(freshRun)`.

Run object shape (stored as JSON + columns: id, pipelineId, pipelineName, status, inputs, steps, output, error, createdAt, startedAt, endedAt, durationMs):
`{id:"run_…", pipelineId, pipelineName, status, inputs:{…}, steps:[StepRecord…], output: {kind:"text",text} | {kind:"audio"|"image", artifactId, mime, name} | null, error: string|null, createdAt, startedAt: string|null, endedAt: string|null, durationMs: number|null}`.

## 8. HTTP API (`src/server.js`)

All JSON unless noted. Auth/security identical in spirit to mothlight: `jf_token` cookie (HttpOnly,
SameSite=Strict, Path=/, 30 days) set after a valid `?token=` exchange → 303 to the same URL
without the token; also `X-Jackfield-Token` header, `Authorization: Bearer`, cookie. Token-less
loopback mode: Host header guard (only localhost, `*.localhost`, `127.x.x.x`, `[::1]`, bound host
or this machine's hostname → else 403). Max 24 SSE clients (503 + `Retry-After: 5` beyond),
`server.maxConnections = 256`, `headersTimeout = 20 s`, `requestTimeout = 30 s`. Same security
headers + CSP as mothlight. JSON body limit 512 KB (413). Errors `{error}` with proper status.

- `GET /` → `text/html` from `ui.bundle.html`; `GET /assets/app.css`, `/assets/app.js`, `/assets/icon.svg` → bundle assets, `Cache-Control: no-cache`; `/favicon.ico` → 204.
- `GET /api/healthz` → `{ok:true, name:"jackfield", version}`.
- `GET /api/state` → `{meta:{name, version, mode:"demo"|"live", demo:boolean, dataDir? no}, engines:[EngineWithStatus], pipelines:[Pipeline], runs:[RunSummary]}`.
- `GET /api/engines` → `{engines}`; `POST /api/engines` `{kind, name?, url?, config?}` → 201 `{engine, status}`; `PATCH /api/engines/:id` → 200 `{engine, status}`; `DELETE /api/engines/:id` → 200 `{ok:true}`; `POST /api/engines/:id/refresh` → 200 `{engine, status}`; `POST /api/engines/discover` `{add?:boolean}` → 200 `{found, probed}`.
  EngineWithStatus = `{id, kind, name, url, enabled, config, status:{online, models:[{id, name?}], checkedAt, error}}`. Demo mode seeds one engine `{kind:"demo", name:"Demo engines", url:"", config:{defaultModel:""}}` at first start if none; its status is always online with all demo models. Server refreshes real engine statuses every 30 s in background and on register/refresh/discover(add).
- `GET /api/pipelines` → `{pipelines}`; `POST /api/pipelines` → 201 `{pipeline}`; `GET /api/pipelines/:id` → `{pipeline}`; `PUT /api/pipelines/:id` → 200 `{pipeline}`; `DELETE /api/pipelines/:id` → 200 `{ok:true}`; `POST /api/pipelines/:id/duplicate` → 201 `{pipeline}`.
  Validation: name 1..80, description ≤ 300, inputs 0..8 (`key` `/^[a-z][a-z0-9_]{0,24}$/` unique, `label` 1..40, `type` text|audio|image, `required` boolean, `placeholder` ≤ 120, `default` ≤ 4000), steps 1..16 (`id` `/^[a-z][a-z0-9_]{0,24}$/` unique, `type` llm|stt|tts|image|template|output, `title` ≤ 60; per-type fields per §7: prompt/system/template/value/text strings ≤ 8000, temperature 0..2, maxTokens 16..32768, width/height 64..4096, steps 1..150, seed -1..2147483647, voice/language/model/engine ≤ 80, negative ≤ 4000, workflowJson ≤ 60000). `engine` when set must be a known kind or "". Unknown fields dropped. `builtin` is server-controlled (ignored from clients).
- `POST /api/runs` `{pipelineId, inputs?}` → 202 `{run}`; 404 unknown pipeline; 400 when a required input is missing/empty (message names the input label); text input values: strings ≤ 20000; audio/image input values must be ids of existing upload artifacts of that kind (else 400). Starts execution asynchronously.
- `GET /api/runs?limit=&pipelineId=` → `{runs:[RunSummary]}` newest first (limit default 30, max 100). RunSummary = `{id, pipelineId, pipelineName, status, createdAt, startedAt, endedAt, durationMs, inputPreview, outputKind, outputPreview}` (inputPreview = first text input or artifact name, ≤ 80 chars; outputKind = output?.kind ?? null; outputPreview ≤ 80 chars).
- `GET /api/runs/:id` → `{run}`; `POST /api/runs/:id/cancel` → 200 `{run}` (409 if not running/queued); `DELETE /api/runs/:id` → 200 `{ok:true}` (also removes the run's artifact files + rows).
- `POST /api/uploads?name=<filename>` raw body (Content-Type = file mime; allowed: `audio/*`, `image/png`, `image/jpeg`, `image/webp`, `image/svg+xml`, `image/gif`; max 20 MB → 413/415) → 201 `{artifact:{id, kind:"upload", mime, name, bytes, sha256, url}}`.
- `GET /api/artifacts/:id` → file bytes (`Content-Type`, `Content-Length`, `Cache-Control: private, max-age=3600`, `Content-Disposition: inline; filename="…"`; `?download=1` → attachment). 404 unknown.
- `GET /api/stream` → SSE: on connect `event: hello` data `{version, mode}`; every run change `event: run` data = full run object; heartbeat `: ping` every 15 s.
- Unknown `/api/*` → 404 JSON; unknown other → 404 text/plain; non-GET on known routes → 405 JSON + `Allow`.

## 9. Visual language — "workbench / patch panel" (web-shell, web-css, web-app, visual roles)

- Light studio bench, not a dark dashboard: background putty `#EFEAE1`, surface `#FBFAF6`,
  raised white `#FFFFFF`, ink `#1C1B18`, muted `#6E6A60`, faint `#9A9488`, hairline `#DDD6C8`,
  hard border `#1C1B18` at 14% or 1.5px solid for modules; dark walnut sidebar `#1E1F22` with
  text `#EFEAE1` / muted `#9C9A94`.
- Signal colours (used for step types, cables, engine capabilities, never as large washes):
  llm = signal orange `#E4572E`, stt = teal `#1E7F78`, tts = mustard `#D9A21B`, image = blue
  `#4C7FB8`, template = warm grey `#8A8377`, output = ink `#1C1B18`; ok `#2F7D4F`, error `#C23B2A`.
- Type: headings/body `ui-sans-serif, system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial,
  sans-serif` with tight tracking on headings (700–800 weight); labels/ids/mono `ui-monospace,
  "Cascadia Mono", Consolas, "SF Mono", monospace`; small-caps uppercase micro-labels.
- Feel: chunky hardware modules — white cards with 1px hairline border, radius 10px, a subtle
  3px offset hard shadow (`box-shadow: 0 3px 0 rgba(28,27,24,0.10)`), coloured jack dots and
  cables (SVG curves with 3px stroke and small circular plugs at both ends) connecting step
  cards in the editor and run timeline, LED status dots (online green pulsing softly, offline
  grey), tactile buttons (2px ink border, 3px hard shadow, pressed state translates down).
  No purple, no gradients-as-decoration, no glassmorphism, no emoji, no sparkle icons.
- Layout: desktop ≥ 1024 px dark sidebar rail (224 px) + light main (max-width 1200 px); 720–1023
  compact rail (icon + tooltip/title, labels hidden); < 720 px top bar with brand + mode chip and
  bottom tab bar (Desk, Pipelines, Runs, Engines, API). Works at 360 px.
- Accessibility: landmarks, `aria-current="page"` on active nav, amber focus rings, contrast
  ≥ 4.5:1, `aria-live="polite"` for run status + toast, real `<button>`s with labels, reduced
  motion respected, colour never the only signal (type labels carry text).
- Required DOM ids (web-shell provides; web-app may rely on these + document any additions in
  `research/jackfield/questions.md`): `#app`, `#sidebar`, `#brand-mark`, `#nav` (links
  `a[data-view="desk|pipelines|runs|engines|api"]`), `#mode-chip`, `#engine-pill`, `#toast`
  (`aria-live`), `#conn-banner`, `#main`; views: `#view-desk`, `#view-pipelines`, `#view-editor`,
  `#view-runs`, `#view-engines`, `#view-api` (each `.view`, `hidden` when inactive).
  Desk: `#desk-headline`, `#desk-sub`, `#stat-engines`, `#stat-pipelines`, `#stat-runs`,
  `#quick-pipelines`, `#quick-empty`, `#desk-engines`, `#recent-runs`, `#recent-empty`.
  Pipelines list: `#pipeline-list`, `#pipeline-empty`, `#btn-new-pipeline`.
  Editor: `#editor-title` (h2), `#editor-meta`, `#editor-name`, `#editor-desc`,
  `#editor-inputs`, `#btn-add-input`, `#pipeline-steps`, `#step-palette`, `#btn-add-step`,
  `#btn-save-pipeline`, `#btn-duplicate-pipeline`, `#btn-delete-pipeline`, `#run-form`,
  `#run-inputs`, `#btn-run`, `#run-status`, `#editor-run-hint`.
  Runs: `#runs-list`, `#runs-empty`, `#run-detail`, `#run-detail-empty`.
  Engines: `#engine-list`, `#engine-empty`, `#btn-discover`, `#discover-result`, `#discover-hint`,
  `#form-engine` (`#eng-kind`, `#eng-name`, `#eng-url`, `#eng-config`, `#eng-submit`).
  API: `#api-content`.
- All dynamic text inserted with `textContent` / DOM APIs (never `innerHTML` with server data).

## 10. Demo & screenshots

Demo mode (`--demo`): one seeded engine "Demo engines" (kind `demo`) online with models
`demo-text-1`, `demo-whisper-1`, `demo-speech-1`, `demo-canvas-1`; the runner uses the built-in
demo adapters for every step. Demo data dir default `./jackfield-data` (screenshots use a temp
dir). Screenshots in `docs/screenshots/` are real captures of `node jackfield.js --demo --no-open
--port 4340 --data <temp dir>` at 1440×900 (desktop-<view>.png) and 390×844 (mobile-<view>.png)
covering: desk, pipelines, editor with a finished run (showing steps + audio/image artifacts),
runs, engines, api. Generated art lives in `docs/assets/` and is never used as a screenshot.
