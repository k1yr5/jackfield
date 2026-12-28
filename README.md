<img src="docs/assets/hero.png" alt="A wooden workbench with chunky patch cables looping between jack sockets">

# jackfield

**Plug your local models together.**

One zero-dependency file that chains the local engines you already run — Ollama, llama.cpp,
whisper.cpp, TTS servers, ComfyUI, AUTOMATIC1111 — into pipelines with one calm page and a small
API. No Python, no CUDA, no Docker required.

[![License: MIT](https://img.shields.io/badge/license-MIT-1E7F78?style=flat-square)](LICENSE)
[![Node >= 22.5](https://img.shields.io/badge/node-%3E%3D%2022.5-1C1B18?style=flat-square)](package.json)
[![dependencies: 0](https://img.shields.io/badge/dependencies-0-E4572E?style=flat-square)](#what-it-does)
[![single file](https://img.shields.io/badge/single-file-D9A21B?style=flat-square)](#try-it-in-30-seconds)
[![local-first](https://img.shields.io/badge/local--first-4C7FB8?style=flat-square)](#security--privacy)

## Why jackfield

Every local-AI workflow starts the same way. You have a model answering questions in one terminal,
a speech-to-text server in another, maybe ComfyUI in a browser tab. The moment you want them to
work in sequence — transcribe a voice memo and summarize it, draft a reply and read it aloud,
turn a prompt into a picture — you are back in glue code: a pile of shell scripts, a Python
environment that breaks on the next upgrade, and a different way to call every engine.

jackfield is the small switchboard between those engines. It does not load weights, bundle a
runtime or replace the tools you already like. It keeps one list of where your engines live,
lets you arrange them into a pipeline, and runs the steps in order. That is the glue, made into
a product instead of a script folder.

## What it does

- **Engines and auto-discovery.** Register Ollama, an OpenAI-compatible chat server, a
  whisper-style transcription server, a text-to-speech server, ComfyUI or AUTOMATIC1111. One
  button probes the usual localhost ports and adds what answers.
- **Pipelines.** Chain up to 16 steps — `llm`, `stt`, `tts`, `image`, `template`, `output` — and
  pass values between them with `{{inputs.question}}`, `{{prev}}` or `{{steps.reply.text}}`.
- **Demo engines.** Start with `--demo` to try every view and run every starter pipeline with
  zero models installed. The text is rule-based — action items, replies, summaries, comparisons,
  scripted jokes and exact arithmetic; the audio is a real playable WAV and the picture is a real
  SVG.
- **Live run view.** Watch each step turn over as it runs, with the text it produced and any
  audio or image artifact ready to play or download.
- **Uploads for audio and image inputs.** Drop in a clip or a photo and pass it to a pipeline as
  an artifact id (the page does this for you). Audio uploads are what `stt` steps transcribe;
  image uploads are stored and passed along as artifact references. Image steps are
  prompt-to-image in v0.1, so an uploaded picture is not sent to ComfyUI or AUTOMATIC1111.
- **Runs history.** Every run is stored in SQLite — pipeline, inputs, step timings, errors and
  output — and stays there across restarts.
- **HTTP API and SSE.** Every action on the page has a small JSON endpoint behind it, and
  `GET /api/stream` pushes run changes as server-sent events.
- **Token-protected remote mode.** Localhost by default. Bind to any other address and a token is
  required; supply your own or let jackfield make one.

## Screenshots

Real captures of `node jackfield.js --demo` on a fresh data directory.

| | |
| --- | --- |
| ![Desk](docs/screenshots/desktop-desk.png) Desk | ![Pipelines](docs/screenshots/desktop-pipelines.png) Pipelines |
| ![Editor with a finished run](docs/screenshots/desktop-editor.png) Editor and run | ![Runs](docs/screenshots/desktop-runs.png) Runs |
| ![Engines](docs/screenshots/desktop-engines.png) Engines | ![API](docs/screenshots/desktop-api.png) API |

<table>
<tr>
<td width="50%"><img src="docs/screenshots/mobile-desk.png" alt="Desk on a phone"></td>
<td width="50%"><img src="docs/screenshots/mobile-editor.png" alt="Editor on a phone"></td>
</tr>
</table>

## Try it in 30 seconds

You need Node.js 22.5 or newer. Nothing to install. On Node 22.5–22.12 and 23.0–23.3,
`node:sqlite` still sits behind a flag, so start it as `node --experimental-sqlite jackfield.js`;
Node 22.13+, 23.4+ (including 24 LTS, 25 and 26) need no flag.

```bash
git clone https://github.com/k1yr5/jackfield.git
cd jackfield
node jackfield.js --demo
# open http://127.0.0.1:4340
```

Or copy the single file `jackfield.js` anywhere and run `node jackfield.js --demo` (with
`--experimental-sqlite` on Node 22.5–22.12 or 23.0–23.3).

`--demo` uses built-in simulated engines and never contacts a real one. Open **Pipelines**, pick
a starter such as *Voice memo → summary* or *Prompt → image*, and press **Run**. Data lands in
`./jackfield-data` unless you pass `--data <dir>`.

Prefer a container, a package or a service? The release workflow publishes `ghcr.io/k1yr5/jackfield` (linux/amd64 and linux/arm64) and `@k1yr5/jackfield` on GitHub Packages (npm) when a GitHub Release is published; until the first release is cut, run the single file or build the image from the checkout. `Dockerfile`, `docker-compose.yml`, `packaging/jackfield.service` and `scripts/install.sh` are in the repository and work today; [docs/USAGE.md](docs/USAGE.md#install-and-packaging) has the commands.

## Connect your real engines

Start your engine, then add it under **Engines** (or press **Discover engines**). Each kind
talks to a specific, documented HTTP surface:

| Kind | What it speaks | Endpoints jackfield calls | Usual local port |
| --- | --- | --- | --- |
| `ollama` | Ollama's own API | `GET /api/tags`, `POST /api/chat` | 11434 |
| `openai` | OpenAI-compatible chat — llama.cpp server, LM Studio, vLLM | `GET /v1/models`, `POST /v1/chat/completions` | 8080 (llama.cpp), 1234 (LM Studio), 8000 |
| `stt` | OpenAI-compatible transcription — whisper.cpp server, faster-whisper, speaches | `GET /v1/models`, `POST /v1/audio/transcriptions` | 8178 (whisper.cpp server) |
| `tts` | OpenAI-compatible speech — Kokoro, openedai-speech, Piper HTTP | `GET /v1/models`, `POST /v1/audio/speech` | 8880 |
| `comfyui` | ComfyUI's workflow API | `POST /prompt`, `GET /history/:id`, `GET /view`, `GET /object_info/CheckpointLoaderSimple` | 8188 |
| `a1111` | AUTOMATIC1111 / Forge started with `--api` | `GET /sdapi/v1/sd-models`, `POST /sdapi/v1/txt2img` | 7860 |

Each engine also takes an optional `config` object: `defaultModel` and `timeoutMs` work for
every real kind; `ollama` adds `think`, `format` and `keepAlive`, `openai` adds `responseFormat`,
and `comfyui` takes a `workflowJson` template. jackfield sends no API-key or `Authorization` header to
engines and expects a plain URL without `user:pass@`; if an engine insists on a key, put a
local reverse proxy in front of it. The exact fields are in [docs/ENGINES.md](docs/ENGINES.md)
and [docs/USAGE.md](docs/USAGE.md#connecting-engines).

**Discover engines** probes `127.0.0.1` on ports 11434 (Ollama), 8080, 1234 and 8000
(OpenAI-compatible), 8178 (speech to text), 8880 (text to speech), 8188 (ComfyUI) and 7860
(AUTOMATIC1111). Anything that answers its model list within 700 ms is offered for adding. Two
v0.1 caveats: the ComfyUI check never fails, so port 8188 can be offered even when nothing is
listening, and a speech server that answers without a usable model list is offered with a
fallback model name (see [docs/ENGINES.md](docs/ENGINES.md#discovery)). The same probe is one API
call:

```bash
curl -s -X POST http://127.0.0.1:4340/api/engines/discover \
  -H 'Content-Type: application/json' -d '{"add":true}'
```

Or register one engine directly:

```bash
curl -s -X POST http://127.0.0.1:4340/api/engines \
  -H 'Content-Type: application/json' \
  -d '{"kind":"ollama","name":"Ollama","url":"http://127.0.0.1:11434"}'
```

Exact requests, response fields and engine quirks are in [docs/ENGINES.md](docs/ENGINES.md).

## Run a pipeline from the API

A fresh data directory seeds five starter pipelines — *Ask a local model*, *Meeting notes → action
items*, *Voice memo → summary*, *Draft reply → read aloud* and *Prompt → image*. List them with
their ids, then start a run with `POST /api/runs`. Let's use *Ask a local model*, which takes one
text input, `question`:

```bash
curl -s http://127.0.0.1:4340/api/pipelines \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const p of JSON.parse(s).pipelines)console.log(p.id,p.name)})'
# pip_a1b2c3d4e5 Ask a local model
# …

curl -s -X POST http://127.0.0.1:4340/api/runs \
  -H 'Content-Type: application/json' \
  -d '{"pipelineId":"pip_a1b2c3d4e5","inputs":{"question":"Explain write-ahead logs in two sentences."}}'
# 202 {"run":{"id":"run_…","status":"queued",…}}
```

Runs execute asynchronously. Poll `GET /api/runs/run_…`, or watch every change live:

```bash
curl -N http://127.0.0.1:4340/api/stream
# event: hello  {"version":"0.1.0","mode":"demo"}
# event: run    {…full run object…}
```

Outputs that are audio or images are stored as artifacts and served from
`GET /api/artifacts/<id>`. The full endpoint list is in [docs/USAGE.md](docs/USAGE.md#http-api).

## Security & privacy

- **Localhost by default.** jackfield binds `127.0.0.1:4340`. In this mode a Host header guard
  rejects requests addressed to other names.
- **Token mode.** Binding to a non-loopback address requires a token. Pass `--token` or
  `JACKFIELD_TOKEN` (never echoed in the banner), or let jackfield make one and print it
  once. Clients send it as `X-Jackfield-Token`, `Authorization: Bearer …`, or open the page once
  with `?token=…` to get an HttpOnly `jf_token` cookie.
- **No telemetry, no accounts, no cloud.** jackfield makes HTTP requests only to the engine URLs
  you configure. It does not call home, check for updates or load anything from a CDN.
- **Plain HTTP.** The page is served over plain HTTP. For a remote machine, keep the bind on
  loopback and use an SSH tunnel, or put a TLS reverse proxy in front of it —
  `ssh -L 4340:127.0.0.1:4340 you@server`.

Details and non-goals: [docs/SECURITY.md](docs/SECURITY.md) and
[docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## What it does not do

- **No model weights, no GPU management.** jackfield does not download, load or schedule models.
  If an engine is not running, jackfield cannot use it.
- **Not a cloud proxy.** There is no hosted service and no key vault for remote providers. It
  talks to the URLs you give it; pointing one at a remote host is your call.
- **No multi-user accounts.** One shared token, one bench. Anyone who can open the page can
  configure engines and run pipelines.
- **No branching pipelines.** Steps run top to bottom, one after another. There are no
  conditions, loops or parallel branches in v0.1.
- **Demo engines are not models.** `--demo` gives rule-based text, a tone-pattern WAV and a
  procedural SVG. The text follows fixed rules — summaries, action items, draft replies, a
  weighed comparison when two named options are put against each other, and plain arithmetic
  evaluated exactly — and otherwise says plainly that it is the demo voice. Demo engines
  exercise the plumbing; connect a real model for real answers.

## Status

jackfield is at **0.1.0** (December 2026). Engines, pipelines, runs, uploads, the HTTP API and
the demo engines all work and are covered by the test suite; the release notes are in
[CHANGELOG.md](CHANGELOG.md). Treat the API and the on-disk data format as young: they may still
change before 1.0, so keep a copy of your data directory before upgrading.

## Docs

- [docs/WHY.md](docs/WHY.md) — the glue-code problem and where jackfield fits
- [docs/USAGE.md](docs/USAGE.md) — CLI flags, environment variables, data directory, pipelines, API
- [docs/ENGINES.md](docs/ENGINES.md) — the exact HTTP calls behind every engine kind
- [docs/FAQ.md](docs/FAQ.md) — honest answers to the usual questions, including troubleshooting
- [docs/DEMO.md](docs/DEMO.md) — what the simulated demo engines do under the hood
- [docs/CREDITS.md](docs/CREDITS.md) — artwork and illustration credits
- [docs/SECURITY.md](docs/SECURITY.md) · [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) — security posture
- [CONTRIBUTING.md](CONTRIBUTING.md) — how to build, test and send a change
- [CHANGELOG.md](CHANGELOG.md) — what shipped in each version

## License

MIT — see [LICENSE](LICENSE).
