# Using jackfield

This guide covers everything from the first start to the HTTP API: command-line flags and environment variables, the data directory, connecting engines, building pipelines, uploading inputs and scripting runs.

## Requirements

- Node.js 22.5 or newer. jackfield uses Node's built-in `node:sqlite`, `fetch` and `http`, so there are no npm dependencies and no database server to install.
- **One Node version detail:** `node:sqlite` was added in Node 22.5, but on Node 22.5–22.12 it only loads with the `--experimental-sqlite` flag, and the same is true on Node 23.0–23.3. On those versions run `node --experimental-sqlite jackfield.js [options]` (Node also prints an `ExperimentalWarning` for SQLite there). Node 22.13 or newer, Node 23.4 or newer, and Node 24 LTS need no flag. This applies to `npm run demo` and the packaging entries below too; the container image already bundles a newer Node.
- `jackfield.js`, the single-file build at the repository root. You can run it from a checkout or copy that one file anywhere and run it there.

In a checkout you can use `node jackfield.js [options]` or `node src/cli.js [options]`; both behave the same. `npm run start` and `npm run demo` are shortcuts for the two common invocations.

## First run

### Try the demo

```bash
node jackfield.js --demo
```

The banner prints the address, data directory and mode. Open `http://127.0.0.1:4340` (on an interactive terminal jackfield opens your browser unless you pass `--no-open`).

In demo mode:

- jackfield uses only the built-in simulated engines. It never contacts a real engine, even if you have some running.
- The first start seeds one engine, "Demo engines", with four simulated models: `demo-text-1` (text), `demo-whisper-1` (speech-to-text), `demo-speech-1` (text-to-speech) and `demo-canvas-1` (images).
- The first start also seeds five starter pipelines: "Ask a local model", "Meeting notes → action items", "Voice memo → summary", "Draft reply → read aloud" and "Prompt → image".
- Runs, artifacts and uploads go into `./jackfield-data` unless you pass `--data <dir>`.

The demo engines are rule-based, not real models. The text follows fixed rules (action items, summaries, draft replies, a weighed comparison when the question names two options and asks for one, and plain arithmetic such as "What is 17 * 23?" evaluated exactly) and otherwise says it is the demo voice. Their audio and images are real files: playable 16-bit mono WAV and valid SVG posters.

### Use real engines

```bash
node jackfield.js
```

Without `--demo` jackfield starts in live mode. On a fresh data directory the Engines page is empty until you add something. Use Discover on the Engines page (or `POST /api/engines/discover` with `{"add":true}`) to probe the usual localhost ports, or register an engine by kind and URL. See [Connecting engines](#connecting-engines) below and [ENGINES.md](ENGINES.md) for the exact calls made to each engine.

Starter pipelines are seeded when the pipelines table is empty, in live mode too.

## Command line

```
node jackfield.js [options]
```

| Flag | Environment variable | Default | Meaning |
| --- | --- | --- | --- |
| `--port <n>` | `JACKFIELD_PORT` | `4340` | HTTP port, `0` to `65535`. `0` asks the operating system for a free port and prints it in the banner. |
| `--host <addr>` | `JACKFIELD_HOST` | `127.0.0.1` | Bind address. Any non-loopback address requires a token. |
| `--token <secret>` | `JACKFIELD_TOKEN` | none | Shared secret. Enforced on every request whenever it is set, including on loopback. A token you supply is never printed in the banner. |
| `--data <dir>` | `JACKFIELD_DATA` | `./jackfield-data` | Data directory for the SQLite database and artifacts. Created if missing; resolved to an absolute path at startup. |
| `--demo` | — | off | Use the simulated demo engines only. Real engines are never contacted. |
| `--open` | — | auto | Open the browser on start. Overrides `CI` and `JACKFIELD_NO_OPEN`. |
| `--no-open` | — | auto | Never open the browser. |
| — | `JACKFIELD_NO_OPEN` | unset | Any non-empty value keeps the browser from opening on start in auto mode. |
| — | `CI` | unset | Any non-empty value keeps the browser from opening on start in auto mode. |
| `-v`, `--version` | — | — | Print the version and exit `0`. |
| `-h`, `--help` | — | — | Print the help text and exit `0`. |

Details that are easy to miss:

- **Flags override environment variables.** Environment variables are read first, then flags on the command line are applied in order. `--port 4341` and `--port=4341` are both accepted for flags that take a value.
- **No positional arguments.** Anything that is not a flag is rejected with an error and exit code `2`.
- **Boolean flags take no value.** `--demo=true` is an error; write `--demo`.
- **Auto browser opening.** In auto mode jackfield opens the browser when standard output is an interactive terminal and neither `CI` nor `JACKFIELD_NO_OPEN` is set to a non-empty value. `--open` forces it; `--no-open` disables it.
- **Loopback addresses.** `localhost`, `::1`, `::ffff:127.0.0.1` and any `127.x.x.x` address count as loopback. Everything else, including `0.0.0.0` and a LAN address, requires a token.
- **Token for remote binds.** If `--host` is not loopback and no token was supplied, jackfield makes a random token and prints the full `http://<host>:<port>/?token=...` URL once in the banner. Copy it then; it is not stored anywhere you can read it back, and it is not printed again. Restart with `--token` or `JACKFIELD_TOKEN` if you lose it.
- **Token in the banner.** A token you pass with `--token` or `JACKFIELD_TOKEN` is never echoed. The banner only adds a line saying a token is required and listing the ways to send it.
- **Exit codes.** `0` for a normal stop, `--help` or `--version`. `2` for a bad flag, missing value, bad port number or unexpected argument (a hint is printed to standard error). `1` when startup fails, for example the port is already in use, binding is not permitted or the address is not available.

Example banner:

```
jackfield 0.1.0 — plug your local models together
  local     http://127.0.0.1:4340
  bind      127.0.0.1:4340
  mode      live
  data      /home/you/jackfield/jackfield-data
  engines   registered: 2, online: 1
  security  loopback only (no token needed)
  no accounts · no telemetry · Ctrl+C to stop
```

In demo mode the `mode` line reads `demo (simulated engines — no real models are contacted)` and the `engines` line reads `demo: 4 simulated capabilities`.

### Examples

```bash
# demo on another port, no browser
node jackfield.js --demo --port 4341 --no-open

# free port chosen by the OS (read it from the banner)
node jackfield.js --demo --port 0

# keep a separate lab data directory
node jackfield.js --data ./my-lab

# environment variables
JACKFIELD_PORT=4400 JACKFIELD_DATA=./lab-data node jackfield.js --demo

# remote bind with a token you choose (the token is not echoed)
node jackfield.js --host 0.0.0.0 --token "$(openssl rand -hex 16)"

# remote bind with the token in the environment instead of argv
JACKFIELD_TOKEN="$(openssl rand -hex 16)" node jackfield.js --host 0.0.0.0

# or let jackfield make a token and print the URL once
node jackfield.js --host 0.0.0.0
```

## Data directory

Everything jackfield persists lives under the data directory (`--data`, or `./jackfield-data` by default):

| Path | Contents |
| --- | --- |
| `<dataDir>/jackfield.db` | SQLite database (via `node:sqlite`, WAL mode). Tables: `engines`, `pipelines`, `runs`, `artifacts`, `settings`. |
| `<dataDir>/artifacts/<id>.<ext>` | Artifact files: saved audio and images, plus uploaded audio and images. Metadata and SHA-256 live in the database. |

- The directory is created on first start if it does not exist.
- Deleting a run with `DELETE /api/runs/:id` also removes its artifact files and rows.
- **Backup:** stop jackfield, then copy the whole data directory. To move to another machine, copy the directory and start jackfield with `--data <copied dir>`. Copying while jackfield is running can catch the database mid-write: the `-wal` and `-shm` files next to `jackfield.db` are part of the database, so include them in the same pass and check the copy before trusting it.
- **Updating:** the data directory is independent of the program file. Replace `jackfield.js` (or pull and run `npm run build`, or pull a newer image) and start again with the same `--data`; engines, pipelines, runs and artifacts are still there. Take a backup first and read [CHANGELOG.md](../CHANGELOG.md) for anything that changed.
- Uploads are artifacts of kind `upload`; run outputs are artifacts of kind `audio` or `image` with `runId` and `stepId` set.

## Remote access and tokens

jackfield listens on `127.0.0.1` by default. If you bind to another address, or set a token in any mode, every request must carry the token.

Ways to send the token:

| Where | How |
| --- | --- |
| Browser link | Open `http://<host>:<port>/?token=<secret>` with a GET request. jackfield checks the token, sets the `jf_token` cookie and answers `303` to the same address without the token in the URL. |
| Cookie | `jf_token=<opaque session value>`. The cookie holds a session value derived from the token, not the raw secret itself, and stays valid across restarts for the same token. It is `HttpOnly`, `SameSite=Strict`, `Path=/` and lasts 30 days. |
| Header | `X-Jackfield-Token: <secret>` |
| Bearer | `Authorization: Bearer <secret>` |

The `?token=` query exchange is for browser logins on `GET` (and `HEAD`) only; it is ignored on other methods, so scripts should send the header or bearer token instead. A missing or wrong token gets `401` — JSON `{"error":"A token is required."}` for `/api/*`, and a small token page for the UI.

```bash
export JACKFIELD_TOKEN="$(openssl rand -hex 16)"
node jackfield.js --host 0.0.0.0 --token "$JACKFIELD_TOKEN"
curl -s -H "X-Jackfield-Token: $JACKFIELD_TOKEN" http://192.168.1.20:4340/api/healthz
```

In token-less loopback mode jackfield guards the Host header: requests whose Host is not localhost, `*.localhost`, `127.x.x.x`, `[::1]`, the bound host or this machine's hostname are rejected with `403`.

The page is plain HTTP. For a remote machine the safest setup is to keep the default loopback bind and forward the port over SSH:

```bash
ssh -L 4340:127.0.0.1:4340 you@server
# then open http://127.0.0.1:4340 in your local browser
```

If you must expose the port, put a TLS-terminating reverse proxy in front of jackfield and use a token. Do not expose plain HTTP directly to the internet.

## Install and packaging

Running `jackfield.js` directly is the whole install. The repository also carries packaging for machines that prefer something else; all of it runs the same single-file server.

The registry image and npm package below are produced by the release workflow (`.github/workflows/publish.yml`) when a GitHub Release is published, or when that workflow is run by hand from the Actions tab. If no release has been published yet, either run that workflow, or use the installer script, Dockerfile, Compose file or systemd unit straight from the checkout — those need nothing from a registry.

- **Installer script (`scripts/install.sh`).** Downloads `jackfield.js` for `main` (or `VERSION=<tag or branch>`; letters, digits, `.`, `_` and `-` only, with no `..`) and puts it at `/usr/local/bin/jackfield` when that directory is writable, otherwise at `./jackfield.js`. Set `DEST=<path>` to choose a destination file, or a directory ending in `/`. It needs Node.js 22.5 or newer and `curl` or `wget`, and does not run npm. Add `SHA256=<64 hex characters>` to check the download against a digest you trust before installing; a mismatch stops the install and leaves any existing file untouched (needs `sha256sum`, `shasum` or `openssl`). Run `sh scripts/install.sh --help` to print the usage, environment variables and examples; any other option is rejected before anything is downloaded. Downloads use `curl` when it is available (retrying transient failures up to three times, and aborting a transfer that drops below 1 KB/s for 30 seconds), otherwise `wget` (GNU wget retries three times with a 30-second timeout; BusyBox wget runs without those two options). The file lands in a temporary path and is checked before it replaces anything, so a failed or stalled download ends with a clear error and leaves an existing install untouched. The header of the script shows the download and verification commands if you prefer to read it before running it. Afterwards, `jackfield --demo` tries the simulated engines and `jackfield --help` lists the server options.
- **GitHub Container Registry (`ghcr.io/k1yr5/jackfield`).** Once published by the release workflow, the image is built for `linux/amd64` and `linux/arm64`, with tags `0.1.0`, `0.1`, `latest` and `sha-<short commit>`. It carries the same bundle, `/data` volume, token handling and health check as the Dockerfile above:

  ```bash
  docker run --rm -p 127.0.0.1:4340:4340 -v jackfield-data:/data \
    -e JACKFIELD_TOKEN="$(openssl rand -hex 24)" ghcr.io/k1yr5/jackfield:0.1.0
  ```

- **GitHub Packages (`@k1yr5/jackfield`).** Once published, the npm package installs the `jackfield` command from `https://npm.pkg.github.com`:

  ```bash
  npm install -g @k1yr5/jackfield --registry=https://npm.pkg.github.com
  jackfield --demo
  ```

  GitHub Packages requires an authenticated npm client even for public packages. Add a `~/.npmrc` with `@k1yr5:registry=https://npm.pkg.github.com` and `//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}` (a token with `read:packages`), then run `npm install -g @k1yr5/jackfield`. The package has no dependencies; `jackfield.js` is the same single file as the release asset.
- **Docker (`Dockerfile`).** `docker build -t jackfield .`, then:

  ```bash
  docker run --rm -p 127.0.0.1:4340:4340 -v jackfield-data:/data \
    -e JACKFIELD_TOKEN="$(openssl rand -hex 24)" jackfield
  ```

  Open `http://127.0.0.1:4340/?token=<the token>`. Inside the container jackfield listens on `0.0.0.0`, so a token is always required; if you leave `JACKFIELD_TOKEN` out, jackfield makes one and prints the login URL once in `docker logs`. The image ships the prebuilt bundle with no npm install, keeps its data in `/data`, and has a health check on `/api/healthz` that works with a token you supply and treats a `401` as up when the container made its own token.
- **Compose (`docker-compose.yml`).** Put `JACKFIELD_TOKEN=<secret>` in a `.env` file next to the Compose file (ignored by git) or export it, then run `docker compose up -d --build`. The port is published on `127.0.0.1:4340` only, and data lives in the `jackfield-data` volume. If `JACKFIELD_TOKEN` is unset or empty, the container makes a token and prints the login URL once in `docker compose logs jackfield`. The stack is locked down: the container runs as the unprivileged `node` user with a read-only root filesystem (only the data volume and a small in-memory `/tmp` are writable), all capabilities dropped, `no-new-privileges`, and container logs rotated at 3 files of 10 MB each. To reach engines running on the host, uncomment `extra_hosts` in the file and register them as `http://host.docker.internal:<port>`; those engines must listen on an address Docker can reach, not only host loopback.
- **systemd (`packaging/jackfield.service`).** A hardened unit that runs as the `jackfield` user from `/opt/jackfield`, keeps data in `/var/lib/jackfield` and reads an optional `/etc/jackfield/jackfield.env` for `JACKFIELD_TOKEN` (the same file may also set `JACKFIELD_HOST` or `JACKFIELD_PORT`). The data directory is fixed by `--data /var/lib/jackfield` on the service's command line, and because flags win over environment variables, setting `JACKFIELD_DATA` in that file has no effect — change `--data` (and `ReadWritePaths`) in the unit to move it. Its `StateDirectory` creates `/var/lib/jackfield` on first start (owned by `jackfield`, mode `0750`), and only that directory is writable. The setup commands are in the comments at the top of the unit file.

## Connecting engines

An engine is one HTTP endpoint you have already started. jackfield stores its kind, name, URL, enabled flag and a small JSON config.

| Kind | Capability | Default URL | Config notes |
| --- | --- | --- | --- |
| `ollama` | `llm` | `http://127.0.0.1:11434` | `config.defaultModel` optional; `config.think` (`true`, `false`, `"low"`, `"medium"` or `"high"`) for reasoning models; `config.format` (`"json"` or a JSON schema object) for JSON-mode or schema-shaped replies; `config.keepAlive` (seconds as a number, or a duration string such as `"10m"`) to hold the model in memory between calls. |
| `openai` | `llm` | `http://127.0.0.1:8080` | `config.defaultModel` optional; `config.responseFormat` (`{"type":"json_object"}`, `{"type":"json_schema","json_schema":{"name":"…","schema":{…}}}` or `{"type":"text"}`) for structured replies. Works with llama.cpp server, LM Studio, vLLM and other `/v1/chat/completions` servers. You can paste the URL as root, with `/v1`, or the full endpoint a server prints — see below. |
| `stt` | `stt` | `http://127.0.0.1:8178` | `config.defaultModel` optional; `config.model` pins the model shown when the server has no model list. |
| `tts` | `tts` | `http://127.0.0.1:8880` | `config.defaultModel` optional; `config.model` pins the model shown when the server has no model list. |
| `comfyui` | `image` | `http://127.0.0.1:8188` | `config.workflowJson` (API-format workflow, at most 60,000 characters) is required unless each image step brings its own `workflowJson`. |
| `a1111` | `image` | `http://127.0.0.1:7860` | Start AUTOMATIC1111 or Forge with `--api`. |
| `demo` | all four | — | Built-in simulated engine. Used in `--demo` mode; URL is empty. |

One thing that surprises people: the model-list check for `stt` and `tts` is best-effort. An unreachable address (connection refused or a timeout) is reported offline, but a server that answers HTTP without a usable `/v1/models` route — a 404, invalid JSON or an empty list — still counts as online with `config.model`, `whisper-1` or `tts-1` as a placeholder model. If a speech step fails, check the engine's URL, port and the model name in the step. [ENGINES.md](ENGINES.md) explains the exact behaviour.

### Discover what is running

Discovery probes these addresses on `127.0.0.1` in parallel, each with a 700 ms timeout, and reports the ones whose model list succeeds. Two kinds have a best-effort check: `comfyui` (`8188`) reports online even when nothing answers, with an empty model list, so that port is always offered; and `stt` (`8178`) / `tts` (`8880`) report a server that answers HTTP without a usable `/v1/models` route (a 404, invalid JSON or an empty list) with `config.model`, `whisper-1` or `tts-1` as the model name. A closed port or a timeout is not reported for any other kind.

| Kind | Ports probed |
| --- | --- |
| `ollama` | `11434` |
| `openai` | `8080`, `1234`, `8000` |
| `stt` | `8178` |
| `tts` | `8880` |
| `comfyui` | `8188` |
| `a1111` | `7860` |

```bash
# list what answered, without changing anything
curl -s -X POST http://127.0.0.1:4340/api/engines/discover \
  -H 'Content-Type: application/json' -d '{}'

# probe and register anything new
curl -s -X POST http://127.0.0.1:4340/api/engines/discover \
  -H 'Content-Type: application/json' -d '{"add":true}'
```

The reply is `{found, probed, added}` (plus `"demo": true` and a notice in demo mode, where discovery is off and `found` is empty). Each item in `found` is `{kind, url, name, models, registered}`; `probed` is 8. With `{"add":true}`, candidates that are not already registered under the same kind and URL are added. A missing `add` or `add: false` only reports. If a slow engine starts after the 700 ms probe, register it by hand.

### Add and manage engines

On the Engines page use the form, or call the API:

```bash
# Ollama
curl -s -X POST http://127.0.0.1:4340/api/engines \
  -H 'Content-Type: application/json' \
  -d '{"kind":"ollama","name":"Ollama","url":"http://127.0.0.1:11434"}'

# Ollama answering in JSON mode
curl -s -X POST http://127.0.0.1:4340/api/engines \
  -H 'Content-Type: application/json' \
  -d '{"kind":"ollama","name":"Ollama (JSON)","url":"http://127.0.0.1:11434","config":{"format":"json"}}'

# Ollama that holds a model loaded for 30 minutes between calls
curl -s -X POST http://127.0.0.1:4340/api/engines \
  -H 'Content-Type: application/json' \
  -d '{"kind":"ollama","name":"Ollama (kept warm)","url":"http://127.0.0.1:11434","config":{"keepAlive":"30m"}}'

# llama.cpp server started with --port 8080
curl -s -X POST http://127.0.0.1:4340/api/engines \
  -H 'Content-Type: application/json' \
  -d '{"kind":"openai","name":"llama.cpp","url":"http://127.0.0.1:8080","config":{"defaultModel":"<model-name>"}}'

# JSON mode from an OpenAI-compatible server (llama.cpp, LM Studio, vLLM)
curl -s -X POST http://127.0.0.1:4340/api/engines \
  -H 'Content-Type: application/json' \
  -d '{"kind":"openai","name":"llama.cpp (JSON)","url":"http://127.0.0.1:8080","config":{"responseFormat":{"type":"json_object"}}}'

# TTS server on 8880
curl -s -X POST http://127.0.0.1:4340/api/engines \
  -H 'Content-Type: application/json' \
  -d '{"kind":"tts","name":"Kokoro","url":"http://127.0.0.1:8880"}'
```

`POST /api/engines` answers `201` with `{engine, status}`. The engine object is `{id, kind, name, url, enabled, config, status}`, where `status` is `{online, models:[{id, name?}], checkedAt, error}`.

Rules for engine input:

- `kind` must be one of the kinds above. It cannot be changed later; add a new engine instead.
- `name` is 1–60 characters and defaults to the kind's label.
- `url` must start with `http://` or `https://`, at most 300 characters. Trailing slashes are stripped. For `demo` the URL is always empty. If omitted for a real kind, the kind's default URL is used. For `openai`, a pasted `/v1/chat/completions`, `/v1/completions`, `/v1/models`, `/v1/embeddings` or `/v1/responses` endpoint is reduced to its `/v1` base, a trailing `/v1` in any letter case is normalized, and any `?query` or `#fragment` is dropped before `/v1/...` is appended; path prefixes such as `http://host:8080/llama` are kept, and paths that only look like endpoints (`http://host:8080/models`, `http://host:8080/llama/chat/completions`) are kept as prefixes and get `/v1` appended. For `stt` and `tts`, a trailing `/audio/transcriptions`, `/audio/speech` or `/models` is dropped the same way before `/v1/...` is appended. A username or password in the URL (`http://user:pass@host`) is not supported: the `ollama`, `openai`, `stt` and `tts` adapters reject it up front with a clear message and make no request; `a1111` shows the engine offline as unreachable and `comfyui` shows online with an empty model list and fails the image step. Use the plain address, or a local reverse proxy if the engine needs credentials. For `ollama`, a pasted `/api/tags`, `/api/chat`, `/api/generate`, `/v1`, `/v1/chat/completions`, `/v1/completions`, `/v1/models`, `/v1/embeddings` or `/v1/responses` suffix (and any `?query` or `#fragment`) is dropped before the native `/api/...` path is added, so `http://127.0.0.1:11434/v1` works too; `comfyui` and `a1111` use the URL as-is (minus trailing slashes).
- `config` is a JSON object, at most 70 KB when serialized. Recognised keys:
  - `defaultModel` (string, at most 80 characters): used by the runner when a step's model is empty or `auto`.
  - `workflowJson` (string, at most 60,000 characters): ComfyUI workflow in API format.
  - `model` (string): for `stt` and `tts`, the model shown when the server does not return a usable `/v1/models` list.
  - `think` (for `ollama`): `true`, `false`, `"low"`, `"medium"` or `"high"`, sent as the top-level `think` field on `/api/chat` so reasoning models can skip or limit their thinking phase. Leave it unset for models that do not support it. Any other value fails the chat step with a clear message before a request is made.
  - `format` (for `ollama`): `"json"` (trimmed and lowercased) for JSON mode, or a JSON schema object for structured outputs, sent as the top-level `format` field on `/api/chat`. Leave it unset for models that do not support it. Any other value fails the chat step with a clear message before a request is made. The reply is still stored and passed on as the text of `message.content`, and jackfield does not validate it against the schema; `openai` engines ignore this key.
  - `keepAlive` (for `ollama`): how long Ollama should keep the model loaded after a chat call, sent as the top-level `keep_alive` field on `/api/chat`. Ollama's own default is 5 minutes. A number is a count of seconds (`-1` keeps the model loaded until Ollama stops, `0` unloads it right after the reply, `300` waits five minutes); a duration string such as `"10m"` or `"1h30m"` is passed through trimmed, and a whole-number string such as `"-1"`, `"0"` or `"300"` is sent as a number. Leave it unset to keep Ollama's default. Any other value fails the chat step with a clear message before a request is made; `openai` engines ignore this key.
  - `responseFormat` (for `openai`): `{"type":"json_object"}` for a JSON object reply, `{"type":"json_schema","json_schema":{"name":"…","schema":{…}}}` for a schema, or `{"type":"text"}` for plain text, sent as the top-level `response_format` field on `/v1/chat/completions`. The `type` is trimmed and lowercased; `json_schema` needs a non-empty `name` and a `schema` object, and other keys such as `strict` pass through. Leave it unset for servers or models that do not support it. Any other value fails the chat step with a clear message before a request is made. The reply is still stored and passed on as text, and jackfield does not validate it against the schema; `ollama` engines ignore this key.
  - `timeoutMs` (number, 250–600000): optional timeout override for every real engine kind. For `ollama`, `openai`, `stt` and `tts` it replaces both the 4 s model-list timeout and the 60 s generation timeout. For `comfyui` and `a1111` it replaces the 60 s generation timeout, and the ComfyUI budget is shared by queueing, polling and the image download; their model-list check keeps the fixed 4 s limit.
- `enabled` (boolean, always `true` when an engine is added; change it with `PATCH`): disabled engines stay listed but are not chosen for runs.

Send real JSON types: `name` must be a string and `enabled` must be `true` or `false`, not `"true"` or `1`. `config.timeoutMs` is checked against the 250–600000 range.

Status is refreshed on registration, on demand, and in a background sweep every 30 seconds. `POST /api/engines/:id/refresh` checks one engine right away. `DELETE /api/engines/:id` removes it.

`PATCH /api/engines/:id` updates the fields you send and leaves the rest as they are: `name`, `url`, `config` and/or `enabled`. Two details:

- A `config` you send replaces the stored config object as a whole; it is not merged key by key. Send the complete object, or omit `config` to keep the current one.
- `kind` cannot be changed. Sending the same kind is accepted; sending a different one is a `400`.

```bash
# pause an engine without deleting it
curl -s -X PATCH http://127.0.0.1:4340/api/engines/eng_xxxxxxxxxx \
  -H 'Content-Type: application/json' -d '{"enabled":false}'

# replace its config (include every key the engine should keep)
curl -s -X PATCH http://127.0.0.1:4340/api/engines/eng_xxxxxxxxxx \
  -H 'Content-Type: application/json' \
  -d '{"config":{"defaultModel":"llama3.2:3b","timeoutMs":120000}}'
```

The reply is `{engine, status}` with freshly checked status, as for `POST /api/engines`. `GET /api/engines/:id` re-checks one engine and returns `{engine}`, with the status inside `engine.status`.

## Building pipelines

A pipeline is a name, a short description, up to 8 typed inputs and 1–16 steps. Steps run in the order they are listed, one at a time.

### Starter pipelines at a glance

Every fresh data directory starts with these five pipelines. They are handy first examples and a quick way to check which capability is wired up; duplicate one to change it, or post to it as it is.

| Starter | Input key (type) | Steps in order | Run output |
| --- | --- | --- | --- |
| Ask a local model | `question` (text) | `answer` llm → `out` output | text |
| Meeting notes → action items | `notes` (text) | `extract` llm → `out` output | text |
| Voice memo → summary | `memo` (audio) | `hear` stt → `sum` llm → `out` output | text |
| Draft reply → read aloud | `message` (text) | `reply` llm → `voice` tts → `out` output | text; the spoken audio is the `voice` step's artifact |
| Prompt → image | `idea` (text) | `draw` image → `out` output | image artifact (an SVG poster in demo mode) |

All five leave `engine` and `model` empty, so each step uses the first enabled engine with the capability it needs. The text inputs are required; the audio input takes the id of an uploaded artifact (see [Uploading inputs](#uploading-inputs)). A built-in starter is seeded once and is an ordinary pipeline afterwards: it can be edited, duplicated or deleted, and it is not re-created on the next start unless the pipelines table is empty again.

### Limits and fields

| Part | Field | Rule |
| --- | --- | --- |
| Pipeline | `name` | 1–80 characters, required. |
| | `description` | At most 300 characters. |
| | `builtin` | Set by the server only; ignored in requests. Starters are built in. |
| Input | Count | 0–8. |
| | `key` | `^[a-z][a-z0-9_]{0,24}$`, unique among inputs. |
| | `label` | 1–40 characters. |
| | `type` | `text`, `audio` or `image`. |
| | `required` | Boolean. |
| | `placeholder` | At most 120 characters. |
| | `default` | At most 4000 characters. |
| Step | Count | 1–16. |
| | `id` | `^[a-z][a-z0-9_]{0,24}$`, unique among steps. |
| | `type` | `llm`, `stt`, `tts`, `image`, `template` or `output`. |
| | `title` | At most 60 characters. |
| | Text fields | `prompt`, `system`, `template`, `value`, `text`: strings, at most 8000 characters each. |
| | `temperature` | 0–2. |
| | `maxTokens` | 16–32768. |
| | `width`, `height` | 64–4096. |
| | `steps` (image) | 1–150. |
| | `seed` | -1 to 2147483647. |
| | `voice`, `language`, `model`, `engine` | At most 80 characters each. `engine` must be a known kind or `""`. |
| | `negative` | At most 4000 characters. |
| | `workflowJson` | At most 60000 characters. |

Send JSON values of the right type: text fields must be strings, numeric fields (`temperature`, `maxTokens`, `width`, `height`, `steps`, `seed`) must be JSON numbers rather than quoted strings, `required` must be `true` or `false`, and `null` is not accepted for optional fields. Unknown fields are dropped. Validation failures return `400` with a message naming the problem.

### Step types

| Type | Main fields and defaults | What happens |
| --- | --- | --- |
| `llm` | `engine`, `model`, `system`, `prompt`, `temperature` (default 0.7), `maxTokens` (default 1024) | Sends the rendered system and user prompt to a language-model engine. Output is text plus the model name used. |
| `stt` | `engine`, `model`, `audio` (template), `language` | Renders `audio` to an artifact id of an uploaded or existing audio artifact, sends it to a speech-to-text engine. Output is the transcript text. `language` is optional: `auto` is dropped, a bare code is lowercased and a locale tag such as `en-US` is reduced to its primary subtag (`en`). |
| `tts` | `engine`, `model`, `text` (default `{{prev}}`), `voice` | Renders `text`; an empty result fails with "Nothing to read aloud." Saves the returned audio as an artifact. Output kind is `audio`. |
| `image` | `engine`, `model`, `prompt` (default `{{prev}}`), `negative`, `width` (768), `height` (512), `steps` (20), `seed` (-1), `workflowJson` | Renders the prompt (empty fails) and optional negative prompt; `-1` picks a random seed from 0 to 2147483647. Saves the image as an artifact. Output kind is `image`. |
| `template` | `template` | Renders the template to text. Makes no engine call. |
| `output` | `value` (default `{{prev}}`) | Declares the run's result. A single reference to a step output that carries an artifact becomes an audio or image output; anything else becomes a text output. |

How an engine is chosen in live mode: the runner takes enabled engines with the step's capability and, when the step sets `engine`, limits the choice to that kind. The first match is used. The model is the step's `model` unless it is empty or `auto`; then the engine's `config.defaultModel`; then the first model from that engine's model list. In demo mode the built-in demo adapter handles every step.

A reasoning model that spends all its tokens on its thinking trace and returns no answer fails the `llm` step with a clear reasoning message instead of passing an empty string to the next step ("returned thinking but no answer" or "returned reasoning but no answer", or "spent its whole token budget on …" when the engine reports `length`). Raise the step's `maxTokens` so the model has room to answer; on an Ollama engine you can also set `config.think` to `false`. The exact fields and messages are in [ENGINES.md](ENGINES.md).

The run's `output` is the last `output` step's output if there is one, otherwise the last non-template step's output, otherwise `{ "kind": "text", "text": "" }`.

### Templates

Any text field that accepts a template is rendered with `{{path}}` references. Whitespace inside the braces is trimmed.

| Path | Resolves to |
| --- | --- |
| `inputs.<key>` | The run input value. For audio and image inputs this is the upload's artifact id. |
| `prev` | The output object of the step immediately before this one. |
| `prev.text` / `prev.artifact` | The previous output's text or artifact id. |
| `steps.<id>` | The output object of an earlier step with that id. |
| `steps.<id>.text` / `steps.<id>.artifact` | That step's text or artifact id. |

Rules:

- An unknown path or a value that is not a string renders as an empty string. `text` defaults to `""`.
- Rendering is single-pass: text inserted from an input or step is never scanned again for `{{...}}`.
- `{{prev}}` and `{{steps.<id>}}` are shorthand for that step's text (the same as `{{prev.text}}` and `{{steps.<id>.text}}`). After an `image` step there is no text, so a later step that needs words should read an earlier step's `.text` explicitly.
- `{{prev.artifact}}` and `{{steps.<id>.artifact}}` give the artifact id produced by a `tts` or `image` step.
- In an `output` step, a `value` that is nothing but one reference to a step with an artifact — `{{prev}}`, `{{prev.artifact}}`, `{{steps.<id>}}` or `{{steps.<id>.artifact}}` — delivers that audio or image as the run output. Any other `value`, including one with words around the reference, becomes a text output.
- `steps.<id>` only sees steps that have already completed.

Examples:

```
{{inputs.notes}}
Summarise the transcript in three short bullets:

{{steps.hear.text}}
A calm poster about: {{steps.brief.text}}
```

### Build a pipeline in the page

1. Open **Pipelines**. You will see the starter pipelines on first run. Select **New pipeline**, or open a starter and use **Duplicate** so the original stays untouched.
2. In the editor, fill in the pipeline name and description.
3. Under Inputs, add an input for each value the pipeline needs. Choose its type: `text`, `audio` or `image`, mark it required if a run cannot start without it, and optionally give a placeholder and default.
4. Under Steps, add steps from the palette (`llm`, `stt`, `tts`, `image`, `template`, `output`) and fill in their fields. Use `{{inputs.<key>}}` and `{{prev}}` to pass values along. Leave `engine` and `model` empty to use the first available engine and its default model.
5. Save the pipeline.
6. Fill in the run form at the side of the editor and press **Run**. Text inputs are plain fields; audio and image inputs take an upload. The run status updates live, and finished audio or image artifacts appear in the run view so you can play or open them.
7. Use **Runs** to review earlier runs. Every run keeps the inputs, step timings, outputs and errors it had when it ran.

### Create a pipeline with the API

Save this as `voice-poster.json`:

```json
{
  "name": "Note to poster and voice",
  "description": "Turn a short note into a poster prompt and a spoken version.",
  "inputs": [
    {
      "key": "note",
      "label": "Note",
      "type": "text",
      "required": true,
      "placeholder": "A few lines to work from",
      "default": ""
    }
  ],
  "steps": [
    {
      "id": "brief",
      "type": "llm",
      "title": "Write a brief",
      "engine": "",
      "model": "",
      "system": "You turn rough notes into one clear, concrete sentence.",
      "prompt": "{{inputs.note}}",
      "temperature": 0.4,
      "maxTokens": 400
    },
    {
      "id": "poster",
      "type": "image",
      "title": "Sketch the brief",
      "engine": "",
      "model": "",
      "prompt": "Mid-century poster about: {{steps.brief.text}}",
      "negative": "text, watermark",
      "width": 768,
      "height": 512,
      "steps": 20,
      "seed": -1
    },
    {
      "id": "voice",
      "type": "tts",
      "title": "Read the brief aloud",
      "engine": "",
      "model": "",
      "text": "{{steps.brief.text}}",
      "voice": ""
    },
    {
      "id": "done",
      "type": "output",
      "title": "Deliver audio",
      "value": "{{steps.voice}}"
    }
  ]
}
```

```bash
curl -s -X POST http://127.0.0.1:4340/api/pipelines \
  -H 'Content-Type: application/json' \
  --data-binary @voice-poster.json
```

The reply is `201` with `{pipeline}`. Inside the pipeline, the image step runs before the TTS step, so the image artifact is saved even though the final output is the audio artifact from `voice`. To get the picture instead, point the output step at `{{steps.poster}}`.

Other pipeline calls:

```bash
curl -s http://127.0.0.1:4340/api/pipelines
curl -s http://127.0.0.1:4340/api/pipelines/pip_xxxxxxxxxx
curl -s -X POST http://127.0.0.1:4340/api/pipelines/pip_xxxxxxxxxx/duplicate   # 201, copies as "<name> copy"
curl -s -X PUT http://127.0.0.1:4340/api/pipelines/pip_xxxxxxxxxx \
  -H 'Content-Type: application/json' --data-binary @pipeline.json
curl -s -X DELETE http://127.0.0.1:4340/api/pipelines/pip_xxxxxxxxxx
```

`PUT` updates the pipeline with the submitted definition; fields you leave out keep their current values. `POST .../duplicate` makes a non-builtin copy with the inputs and steps of the original. Runs already recorded keep their own copy of the pipeline name and step results, so editing or deleting a pipeline does not rewrite history.

## Uploading inputs

Audio and image inputs take the id of an uploaded artifact. Upload the raw file bytes with `POST /api/uploads?name=<filename>` and set `Content-Type` to the file's own media type.

```bash
curl -s -X POST 'http://127.0.0.1:4340/api/uploads?name=memo.wav' \
  -H 'Content-Type: audio/wav' \
  --data-binary @memo.wav
```

The reply is `201`:

```json
{
  "artifact": {
    "id": "art_xxxxxxxxxx",
    "kind": "upload",
    "mime": "audio/wav",
    "name": "memo.wav",
    "bytes": 48210,
    "sha256": "…",
    "url": "/api/artifacts/art_xxxxxxxxxx"
  }
}
```

Allowed content types:

- Audio: any concrete `audio/*` type, for example `audio/wav`, `audio/mpeg`, `audio/ogg`, `audio/webm`, `audio/flac`, `audio/mp4`, `audio/aac`, `audio/opus`.
- Images: `image/png`, `image/jpeg`, `image/webp`, `image/svg+xml`, `image/gif`.

Limits and errors:

- The file must not be empty (`400`), may be at most 20 MB (`413`), and must use an allowed content type (`415`).
- The filename comes from `?name=`, or the `X-Filename` header, and defaults to `upload`.
- Uploads live in the data directory alongside other artifacts and stay there until removed with the rest of the data directory; no run is required.

What the two upload kinds can do in v0.1: an audio upload is transcribed when an `stt` step's `audio` field resolves to its artifact id. An image upload is stored, previewed in the editor's run form and passed to later steps as its artifact id, but image steps (`comfyui`, `a1111`) are prompt-to-image only and do not receive the uploaded file. See [FAQ.md](FAQ.md#can-i-use-an-uploaded-image-as-the-starting-image-for-comfyui-or-automatic1111).

Pass the artifact id as the value of an audio or image input. The starter pipeline "Voice memo → summary" has an audio input with the key `memo` and an STT step with `"audio": "{{inputs.memo}}"`:

```bash
curl -s -X POST http://127.0.0.1:4340/api/runs \
  -H 'Content-Type: application/json' \
  -d '{"pipelineId":"pip_xxxxxxxxxx","inputs":{"memo":"art_xxxxxxxxxx"}}'
# replace pip_xxxxxxxxxx with the id of a pipeline whose audio input key is memo,
# such as the starter "Voice memo → summary"
```

Artifacts are served inline at `GET /api/artifacts/:id` with their stored content type. Add `?download=1` to get `Content-Disposition: attachment` instead.

## Running pipelines

`POST /api/runs` takes `{ "pipelineId": "...", "inputs": { ... } }` and answers `202` with the queued run.

Input rules:

- A required input that is missing or empty fails the request with `400`; the error names the input's label.
- Text values must be strings of at most 20000 characters.
- Audio and image values must be ids of existing upload artifacts of that kind, otherwise `400`.
- An unknown `pipelineId` returns `404`.

Text limits ("capped" means the value is at most that many characters: text that is too long is cut one character short of the limit on a whole-character boundary — never between the two halves of an emoji or other surrogate pair — and ends with a single `…`; no error is raised):

- Rendered text sent to an engine is capped at 100,000 characters per field, before the request is built: `system` and `prompt` of an `llm` step, `text` (sent as `input`) of a `tts` step, `prompt` and `negative` of an `image` step, and the audio reference of an `stt` step. A template that repeats a long value many times cannot grow an engine request past that size.
- Text produced by an `llm`, `stt`, `template` or `output` step is kept to at most 100,000 characters, ending in `…` when it was cut. This applies to the step's output and to the run's text output.
- TTS steps keep at most the first 2000 characters of the spoken text in the step output for display, cut silently: no ellipsis is added, and if the cut would land inside a surrogate pair the dangling half is dropped. The engine receives the same rendered text, capped at 100,000 characters as above.

Artifact size limits:

- Saved audio and image artifacts are limited to 64 MB. A larger engine reply fails the step with `Artifact is too large (max 64 MB).`
- Uploaded inputs are limited to 20 MB.

A run moves through `queued` → `running` → `succeeded`, `failed` or `cancelled`. Each step moves through `pending` → `running` → `done`, `failed`, `cancelled` or `skipped`. Steps run in order; when one fails, the step is marked `failed`, the remaining steps are `skipped`, and the run ends as `failed` with a short error message (at most 400 characters, no stack trace). Cancelling marks the remaining steps and the run `cancelled`.

In the Runs view, a finished run offers **Run again** and **Copy JSON**. **Run again** opens the
pipeline in the editor with its text inputs prefilled from that run (audio and image inputs have
to be attached again); **Copy JSON** copies the full run record. A queued or running run also has
a **Cancel run** button, and deleting a run removes its artifact files too.

A run object looks like this:

```json
{
  "id": "run_xxxxxxxxxx",
  "pipelineId": "pip_xxxxxxxxxx",
  "pipelineName": "Ask a local model",
  "status": "succeeded",
  "inputs": { "question": "What does a patch panel do?" },
  "steps": [
    {
      "id": "answer",
      "type": "llm",
      "title": "Ask the model",
      "status": "done",
      "engine": "ollama",
      "model": "…",
      "startedAt": "2026-12-28T10:00:00.000Z",
      "endedAt": "2026-12-28T10:00:01.200Z",
      "durationMs": 1200,
      "error": null,
      "output": { "kind": "text", "text": "…" }
    }
  ],
  "output": { "kind": "text", "text": "…" },
  "error": null,
  "createdAt": "2026-12-28T10:00:00.000Z",
  "startedAt": "2026-12-28T10:00:00.010Z",
  "endedAt": "2026-12-28T10:00:01.210Z",
  "durationMs": 1200
}
```

Step outputs by type:

- `template`: `{text}`. `llm` and `stt`: `{text, model}`; the model used is also stored on the step record as `step.model`.
- `tts`: `{kind: "audio", artifactId, mime, name, text}` where `text` is the spoken text, kept to at most 2000 characters for display (no ellipsis; a dangling half of a surrogate pair at the cut is dropped).
- `image`: `{kind: "image", artifactId, mime, name, width, height, seed}`.
- `output`: either text or a media reference, as described above.

The run `output` is the same shape: text, an audio/image reference, or `null` before a run produces anything.

Run operations:

```bash
# start
curl -s -X POST http://127.0.0.1:4340/api/runs \
  -H 'Content-Type: application/json' \
  -d '{"pipelineId":"pip_xxxxxxxxxx","inputs":{"question":"What does a patch panel do?"}}'

# list recent runs (newest first; limit 1..100, default 30; optional pipelineId filter)
curl -s 'http://127.0.0.1:4340/api/runs?limit=10&pipelineId=pip_xxxxxxxxxx'

# read one run
curl -s http://127.0.0.1:4340/api/runs/run_xxxxxxxxxx

# cancel a queued or running run (409 if it already finished)
curl -s -X POST http://127.0.0.1:4340/api/runs/run_xxxxxxxxxx/cancel

# delete a run and its artifact files
curl -s -X DELETE http://127.0.0.1:4340/api/runs/run_xxxxxxxxxx
```

Run list items are summaries: `{id, pipelineId, pipelineName, status, createdAt, startedAt, endedAt, durationMs, inputPreview, outputKind, outputPreview}`. `inputPreview` is the first text input or artifact name (up to 80 characters), `outputKind` is the output's kind or `null`, and `outputPreview` is up to 80 characters.

When new runs start, older finished runs beyond roughly 300 are trimmed together with their artifacts. Download any outputs you want to keep beyond that.

## HTTP API

All API responses are JSON unless noted. Routes that read a JSON body require `Content-Type: application/json` (otherwise `415`); requests that take no body, such as cancel, duplicate, refresh and delete, do not need that header. Request bodies are limited to 512 KB (`413`). Errors have the shape `{"error":"…"}` with a matching status code. Unknown `/api/*` routes return `404` JSON; a known route called with the wrong method returns `405` with an `Allow` header.

When a token is configured, send it as `X-Jackfield-Token: <secret>` or `Authorization: Bearer <secret>` on every request. Missing or wrong tokens return `401`. The browser cookie is a separate opaque session value and is set only through the `?token=` login exchange on `GET`/`HEAD`.

### Routes

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/healthz` | Liveness check: `{ok:true, name:"jackfield", version}`. |
| `GET` | `/api/state` | `{meta:{name, version, mode, demo}, engines, pipelines, runs}` where `runs` is the 20 most recent run summaries. `mode` is `demo` or `live`. |
| `GET` | `/api/engines` | `{engines}` with the current status of each engine (refreshed in the background every 30 seconds; use refresh for an immediate check). |
| `POST` | `/api/engines` | Register an engine. `201` `{engine, status}`. |
| `GET` | `/api/engines/:id` | One engine with freshly checked status. |
| `PATCH` | `/api/engines/:id` | Update name, URL, config and/or `enabled`. `200` `{engine, status}`. |
| `DELETE` | `/api/engines/:id` | Remove an engine. `200` `{ok:true}`. |
| `POST` | `/api/engines/:id/refresh` | Re-check one engine now. `200` `{engine, status}`. |
| `POST` | `/api/engines/discover` | Probe the usual localhost ports. Optional body `{add?:boolean}`. `200` `{found, probed, added}`. |
| `GET` | `/api/pipelines` | `{pipelines}`, built-ins first, then most recently updated. |
| `POST` | `/api/pipelines` | Create a pipeline. `201` `{pipeline}`. |
| `GET` | `/api/pipelines/:id` | `{pipeline}`. |
| `PUT` | `/api/pipelines/:id` | Update a pipeline; fields left out keep their current values. `200` `{pipeline}`. |
| `DELETE` | `/api/pipelines/:id` | Remove a pipeline. `200` `{ok:true}`. |
| `POST` | `/api/pipelines/:id/duplicate` | Copy a pipeline as a non-builtin with a unique name. `201` `{pipeline}`. |
| `POST` | `/api/runs` | Start a run from `{pipelineId, inputs}`. `202` `{run}`. |
| `GET` | `/api/runs` | `{runs}` summaries, newest first. Query: `limit` (default 30; numbers are clamped to 1–100, a non-numeric value is `400`), `pipelineId`. |
| `GET` | `/api/runs/:id` | `{run}` with steps and output. |
| `POST` | `/api/runs/:id/cancel` | Cancel a queued or running run. `200` `{run}`; `409` if finished. |
| `DELETE` | `/api/runs/:id` | Remove a run with its artifact files and rows. `200` `{ok:true}`. |
| `POST` | `/api/uploads?name=<filename>` | Raw file upload. `201` `{artifact}`. |
| `GET` | `/api/artifacts/:id` | File bytes, inline; `?download=1` for an attachment. |
| `GET` | `/api/stream` | Server-Sent Events (`text/event-stream`). |

### Server-Sent Events

`GET /api/stream` keeps a connection open and pushes run changes to the page and to any script that asks for it:

```
: connected to jackfield

event: hello
data: {"version":"0.1.0","mode":"demo"}

event: run
data: {"id":"run_…","status":"running", …}

: ping
```

- On connect the stream starts with a `: connected to jackfield` comment line, then `hello` with `{version, mode}`. Comment lines begin with `:` and are ignored by SSE clients.
- `run` is sent after every run state change, with the full run object as data.
- `: ping` is a comment heartbeat every 15 seconds.
- At most 24 stream clients can be connected. Beyond that the server answers `503` with `Retry-After: 5`.
- A client that falls more than 4 MB behind is skipped for that broadcast, so one stalled reader cannot hold up runs or other listeners. Reconnect and read `GET /api/runs` to catch up.

```bash
curl -N http://127.0.0.1:4340/api/stream
```

The server also allows 256 concurrent connections, with a 20-second header timeout and a 30-second request timeout.

### End-to-end curl example

```bash
BASE=http://127.0.0.1:4340
# add -H "X-Jackfield-Token: $JACKFIELD_TOKEN" to every call when a token is set

curl -s $BASE/api/healthz
curl -s $BASE/api/state

# start a starter pipeline and keep the id
RUN_ID=$(curl -s -X POST $BASE/api/runs \
  -H 'Content-Type: application/json' \
  -d '{"pipelineId":"pip_xxxxxxxxxx","inputs":{"question":"What does a patch panel do?"}}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).run.id')

# poll until it finishes
curl -s $BASE/api/runs/$RUN_ID

# if the output is a file, fetch it
curl -s -o reply.wav "$BASE/api/artifacts/${ARTIFACT_ID}?download=1"
```
