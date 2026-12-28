# Changelog

All notable changes to jackfield are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.1.0] — 2026-12-28

The first release: one file that connects the local engines you already run.

### Added

- **Single-file server.** `jackfield.js` runs with Node.js 22.5 or newer and has zero npm
  dependencies. On Node 22.5–22.12 and 23.0–23.3, start it with
  `node --experimental-sqlite jackfield.js` because `node:sqlite` is behind that flag there;
  Node 22.13+, 23.4+ and everything from 24 LTS onward (25, 26) need no flag.
  It serves the page, the JSON API and the server-sent events stream from one
  process and stores everything in SQLite through Node's built-in `node:sqlite`.
- **Command line.** `--port` (default 4340, `0` picks a free port), `--host` (default
  `127.0.0.1`), `--token`, `--data` (default `./jackfield-data`), `--demo`, `--open` /
  `--no-open`, `--version` and `--help`, with `JACKFIELD_PORT`, `JACKFIELD_HOST`,
  `JACKFIELD_TOKEN`, `JACKFIELD_DATA`, `JACKFIELD_NO_OPEN` and `CI` honoured. Binding beyond
  loopback requires a token; a random one is shown once in the banner.
- **Engine kinds.** `ollama` (`/api/tags`, `/api/chat`, with an optional `config.think` switch for
  reasoning models, an optional `config.format` of `"json"` or a JSON schema object for
  JSON-mode and structured replies, and an optional `config.keepAlive` that holds a loaded model
  in memory between calls, sent as `keep_alive`), `openai` (OpenAI-compatible chat:
  `/v1/models`, `/v1/chat/completions`, with an optional `config.responseFormat` of
  `{"type":"json_object"}`, `{"type":"json_schema","json_schema":{"name","schema"}}` or
  `{"type":"text"}`), `stt` (`/v1/audio/transcriptions`, multipart assembled
  without dependencies), `tts` (`/v1/audio/speech`), `comfyui` (workflow templates with token
  substitution, `/prompt`, `/history`, `/view`) and `a1111` (`/sdapi/v1/sd-models`,
  `/sdapi/v1/txt2img`). Reasoning replies that spend the whole token budget on their trace and
  return no answer fail the step with a message saying to raise `maxTokens` (or set
  `think: false` on Ollama) instead of passing an empty string on.
- **Local discovery.** One call probes Ollama, OpenAI-compatible chat servers, speech-to-text,
  text-to-speech, ComfyUI and AUTOMATIC1111 on their usual localhost ports and can register what
  answers. Registered engines are re-checked every 30 seconds and on demand.
- **Pipelines.** Up to 8 inputs (text, audio or image) and up to 16 steps of types `llm`, `stt`,
  `tts`, `image`, `template` and `output`, with `{{inputs.key}}`, `{{prev}}`, `{{steps.id.text}}`
  and `{{steps.id.artifact}}` references rendered in a single pass. Five starter pipelines are
  seeded on first run.
- **Runner.** Sequential execution with per-step status, timing, model and error reporting,
  cancellation of queued or running runs, and artifacts saved for audio and image outputs.
- **Demo mode.** `--demo` runs every pipeline on built-in rule-based engines that never contact a
  real model and produce real playable WAV audio and real SVG images. The demo text pulls out
  action items, summarizes, drafts short replies, weighs two named options when asked for a
  comparison or their trade-offs, and evaluates plain arithmetic exactly; other questions get an
  honest demo voice.
- **Workbench page.** Desk, Pipelines, editor with a live run view, Runs, Engines and API views
  in a light bench / dark rail layout that works from phones to wide screens, with audio players,
  image previews and file uploads for audio and image inputs. No external fonts, images or CDNs;
  the page is served entirely from the bundle.
- **HTTP API and SSE.** Endpoints for state, engines, pipelines, runs, uploads and artifacts;
  `POST /api/runs` starts a run, `GET /api/stream` pushes `hello` and `run` events with 15-second
  heartbeats (up to 24 listeners), `GET /api/artifacts/:id` serves files inline or as a download.
- **Storage.** SQLite database (`engines`, `pipelines`, `runs`, `artifacts`, `settings`) plus
  `artifacts/` files under the data directory; finished runs beyond roughly 300 are pruned
  together with their artifacts when a new run starts, and deleting the data directory resets
  everything.
- **Security posture.** Loopback-only by default with a Host header guard, one shared token for
  remote binds (`X-Jackfield-Token`, `Authorization: Bearer`, or an HttpOnly `jf_token` cookie
  after the `?token=` exchange), JSON body limit of 512 KB, upload cap of 20 MB with a MIME
  allow-list, and no telemetry or outbound calls other than to the engines you register.
  Documented in `docs/SECURITY.md` and `docs/THREAT-MODEL.md`.
- **Packaging and releases.** A release workflow (`.github/workflows/publish.yml`) publishes a
  multi-arch container image to `ghcr.io/k1yr5/jackfield` (linux/amd64 and linux/arm64) and the
  `@k1yr5/jackfield` npm package to GitHub Packages whenever a GitHub Release is published, or
  when started by hand from the Actions tab. The repository also carries a Dockerfile with a health
  check that works with or without a supplied token, a Compose file, a hardened systemd unit
  that creates its data directory on first start, and an install script with optional SHA-256
  verification of the download, `--help` usage text, download retries with a stall cutoff, and
  rejection of unknown options before anything is downloaded. Installer next-step hints include
  `--experimental-sqlite` on Node
  22.5–22.12 and 23.0–23.3, and `VERSION` rejects `..` anywhere. Continuous integration covers
  the build check, the tests, the installer, a single-file smoke run and a container build.
- **Documentation.** README, `docs/WHY.md`, `docs/USAGE.md`, `docs/ENGINES.md`, `docs/FAQ.md`,
  `docs/SPEC.md`, contributing guide, code of conduct and issue forms.

### Known limitations

- Pipelines are linear: no branching, loops or parallel steps.
- One shared token, no user accounts; the page is plain HTTP and should sit behind an SSH tunnel
  or TLS reverse proxy when used remotely.
- jackfield does not manage weights or GPUs, does not upload input images to ComfyUI workflows,
  and does not send API-key headers to engines.
- The ComfyUI status check never fails, so port 8188 is always reported online and offered by
  discovery even when nothing is listening. The STT and TTS model-list check is best-effort too:
  a server that answers HTTP without a usable `/v1/models` route shows online with a fallback
  model name, while an unreachable one is reported offline.
- Engine `config.timeoutMs` replaces the 60 s generation timeout for every kind. The `ollama`,
  `openai`, `stt` and `tts` adapters read it directly (it also replaces their 4 s model-list
  timeout), and the runner passes it to `comfyui` and `a1111` on each image step. The ComfyUI
  and AUTOMATIC1111 model-list check keeps its fixed 4 s limit in 0.1.0.

[0.1.0]: https://github.com/k1yr5/jackfield/releases/tag/v0.1.0
