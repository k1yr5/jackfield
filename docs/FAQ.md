# Frequently asked questions

Short, honest answers. If something here disagrees with the code, the code and
[SPEC.md](SPEC.md) win — and an issue is welcome.

### Do I need a GPU?

No, not for jackfield. It runs on any machine with Node.js 22.5 or newer, and it only talks HTTP
to the engines you configure. A GPU helps the engines themselves (a language model, a diffusion
model), not jackfield. With `--demo` you need no models and no GPU at all.

### Which Node.js version do I need?

Node.js 22.5 or newer. One wrinkle: `node:sqlite` shipped in 22.5 behind a flag and did not
become unflagged until Node 22.13 — and on the 23.x line only in Node 23.4. On Node 22.5 through
22.12 and on Node 23.0 through 23.3, start jackfield as
`node --experimental-sqlite jackfield.js` (or set it in `NODE_OPTIONS`); otherwise Node fails
before jackfield starts with a message about `node:sqlite`. Node 22.13 or newer, Node 23.4 or
newer, and Node 24 LTS run `node jackfield.js` with no flags. Node 24 LTS is the smoothest choice.

### How do I install it on a Linux machine?

Run `sh scripts/install.sh` from a checkout, or fetch the script first
(`curl -fsSLo install.sh https://raw.githubusercontent.com/k1yr5/jackfield/main/scripts/install.sh`).
It downloads `jackfield.js` for `main` (or `VERSION=v0.1.0`; the value may contain letters,
digits, `.`, `_` and `-` only, with no `..`) from the repository, puts it at
`/usr/local/bin/jackfield` when that directory is writable and at `./jackfield.js` otherwise
(`DEST=<path>` overrides), and can check the file against `SHA256=<64 hex characters>` before
installing. `sh scripts/install.sh --help` prints everything it accepts. It needs Node.js 22.5 or
newer and `curl` or `wget`, runs no npm, and afterwards `jackfield --demo` or `jackfield --help`
works from anywhere `jackfield` is on your PATH. `docs/USAGE.md` also covers Docker, Compose and
the systemd unit.

### Does jackfield send my data anywhere?

Only to the engine URLs you add under **Engines**. It does not call home, check for updates, load
analytics or fetch anything from a CDN. The page's HTML, stylesheet, script and icon are served
from the single file itself. See [SECURITY.md](SECURITY.md) for the full picture.

### Is `--demo` real AI?

No. Demo engines are rule-based simulations built into jackfield: text comes from a fixed set of
rules over your prompt, transcription is derived from the file name and size, and the picture is
a procedural SVG poster rather than a diffusion model's output. The artifacts are real files,
though — the speech is a playable WAV and the picture is a valid SVG — so you can exercise the
whole pipeline, the run view and the API without installing a model. The text follows fixed
rules: it pulls out action items and summaries, drafts short replies, weighs two named options
when asked to compare them or list their trade-offs, tells a short scripted joke when asked for
one, and evaluates plain arithmetic questions such as "What is 17 * 23?" exactly with a small
expression parser. Anything else is answered in the demo voice, which says plainly that it is
the demo.

### Can I use it on a remote server?

Yes. Bind to a routable address with `--host` (for example `--host 0.0.0.0`) and jackfield
requires a token: pass your own with `--token` or `JACKFIELD_TOKEN`, or let jackfield make
one and print the URL once. The page is plain HTTP, so the better habit is to keep the bind on
`127.0.0.1` and reach it through an SSH tunnel (`ssh -L 4340:127.0.0.1:4340 you@server`), or put
a TLS reverse proxy in front of it. Anyone who can open the page can configure engines and run
pipelines; there are no separate accounts.

### Where is my data stored?

In one directory: `./jackfield-data` by default, or whatever you pass to `--data` /
`JACKFIELD_DATA`. It holds `jackfield.db` (SQLite, via Node's built-in `node:sqlite`: engines,
pipelines, runs, artifact records, settings) and an `artifacts/` folder with uploaded inputs and
saved audio and images. Nothing is written anywhere else.

### How do I back up or move my setup?

Copy the data directory. Stop jackfield first, then copy the whole directory. If you cannot stop
it, copy `jackfield.db`, `jackfield.db-wal`, `jackfield.db-shm` and `artifacts/` together in one
pass and check the copy before relying on it: SQLite in WAL mode keeps recent writes in the
`-wal` file, and files copied while a run is finishing can disagree with each other. Start
jackfield with `--data` pointing at the copy and everything is there: engines, pipelines, run
history and artifacts.

### How do I update jackfield to a newer version?

Replace the program, keep the data directory. The single file has no installed dependencies:

```bash
# running from a checkout
git pull && npm run build
# or replace jackfield.js with the new copy and restart
```

With Docker, rebuild or pull the newer image tag and recreate the container against the same
volume; with systemd, replace `/opt/jackfield/jackfield.js` and run `systemctl restart jackfield`.
Engines, pipelines, run history and artifacts live under `--data`, not inside the program, so
they carry over. Back up the data directory before a version jump, and read
[CHANGELOG.md](../CHANGELOG.md) first: 0.1.0 is the first release, so there is no older database
to upgrade from yet, and any future schema change will be called out there.

### Can I edit a run after it finished?

No. Runs are records of what happened: your inputs, each step's status, timing, model and
output, the final result, any error. That is what makes the history trustworthy. To get a
different result, change the pipeline or the inputs and run it again - or duplicate the pipeline
first if you want to keep the original.

The run detail view has a **Run again** button for this. It opens the pipeline in the editor and
prefills the text inputs from the old run, so you can adjust them and press **Run**; audio and
image inputs are not carried over and need to be attached again. **Copy JSON** copies the whole
run record to the clipboard.

### Why is a long answer — or prompt — cut off at 100,000 characters?

Each piece of text is capped at 100,000 characters. That covers what comes out of an `llm`,
`stt`, `template` or `output` step (the step's output and the run's text output) and what goes
into an engine: the rendered `system` and `prompt` of an `llm` step, the `text` spoken by a `tts`
step, the positive and negative prompts of an `image` step. Anything longer is cut one
character short of the limit on a whole-character boundary (never inside an emoji or other
surrogate pair), ends with a single `…`, and never fails the run. A template
that repeats a long input or step output many times cannot expand a request past that size.

If answers keep hitting the limit, set a sensible `maxTokens` on the step or ask the model for a
shorter answer. If an image or speech request is being cut, shorten the prompt or template
feeding it.

Audio and image outputs have a separate size limit: an artifact larger than 64 MB fails its
step with `Artifact is too large (max 64 MB).` Uploaded inputs are smaller, at 20 MB. See
[USAGE.md](USAGE.md#running-pipelines) for the exact rules.

### Can pipelines branch, loop or run steps in parallel?

Not in v0.1. Steps run top to bottom, one after another, and a failing step stops the run (later
steps are marked skipped). There are no conditions, loops, fan-out or merge steps. With up to 16
steps and template references (`{{steps.id.text}}`, `{{prev}}`), linear pipelines cover a
surprisingly large share of local workflows.

### Can several people use one jackfield?

Not as separate users. There is one shared token and one bench: everyone who can open the page
has the same powers — add and remove engines, edit pipelines, start and delete runs. It is built
for a person on their own machine or a small trusted homelab, not as a multi-tenant service.

### How do I use my own ComfyUI workflow?

Export it from ComfyUI with **Save (API Format)**, put `{{PROMPT}}` (and optionally
`{{NEGATIVE}}`, `{{WIDTH}}`, `{{HEIGHT}}`, `{{SEED}}`, `{{STEPS}}`) where you want values filled
in, and paste it into the engine's `workflowJson` config or an image step's `workflowJson` field.
String tokens go inside JSON quotes; numeric tokens are written without quotes (`"seed": {{SEED}}`).
[ENGINES.md](ENGINES.md#comfyui--comfyui) has the full rules.

### Can I use an uploaded image as the starting image for ComfyUI or AUTOMATIC1111?

No, not in v0.1. Image steps are prompt-to-image: jackfield sends the rendered prompt (and
negative prompt, size, steps and seed) as text, and neither the ComfyUI nor the AUTOMATIC1111
adapter has an image-to-image or inpainting path. An image input is still stored and available to
later steps as an artifact id, but it is not sent to an image engine. See
[ENGINES.md](ENGINES.md#comfyui--comfyui).

### Does jackfield need Python, CUDA or Docker?

No. It needs Node.js 22.5 or newer and nothing else: no npm install, no Python environment, no
CUDA toolkit, no container. The individual engines you connect may need those things, but
jackfield just calls them over HTTP. (A Dockerfile and Compose file exist in the repository if
containers are how you prefer to run things.)

### Can I register more than one engine of the same kind?

Yes. Add as many as you like and give them clear names ("Ollama — fast", "Ollama — big"). A step
that leaves `engine` empty uses the first enabled engine, in registration order, with the
capability it needs; setting `engine` to a kind limits the choice to that kind, and the step's
`model` or the engine's `config.defaultModel` picks the model. To take an engine out of rotation
without deleting it, select **Disable** on the Engines page or send
`PATCH /api/engines/<id>` with `{"enabled":false}`. Discover skips any kind and URL that is
already registered.

### Which engines does it support?

Seven kinds: `ollama`, `openai` (any OpenAI-compatible chat server such as llama.cpp server,
LM Studio or vLLM), `stt` (OpenAI-compatible transcription such as whisper.cpp server), `tts`
(OpenAI-compatible speech such as Kokoro or openedai-speech), `comfyui`, `a1111`
(AUTOMATIC1111/Forge with `--api`) and `demo`. If a tool speaks one of those HTTP shapes, it
works. [ENGINES.md](ENGINES.md) lists the exact calls.

### Why can't I connect it to a cloud provider like OpenAI or Anthropic?

It is not what jackfield is for. There is no key management and no cloud-specific adapter; the
`openai` kind is there for local servers that speak the OpenAI-compatible shape. If you point an
engine URL at a remote host you control, that is your choice, but jackfield adds no encryption or
key vault of its own.

### Can I put a username or API key in an engine URL?

No. Engine URLs are plain addresses, and jackfield sends no `Authorization` or API-key header to
engines. A URL with `user:password@` is rejected before any request by the `ollama`, `openai`,
`stt` and `tts` adapters with a clear message; `a1111` shows the engine offline as unreachable,
and `comfyui` shows online with an empty model list and fails when an image step runs. If an
engine insists on a key, put a small local reverse proxy in front of it that adds the header, and
register the proxy's URL. [ENGINES.md](ENGINES.md) lists the calls each kind makes.

### How do I cancel or delete a run?

Cancel a queued or running run from its page or with `POST /api/runs/<id>/cancel`; it is marked
cancelled and stops before the next step. An engine call already in flight is not interrupted —
its result is ignored when it returns, even if it returns an error. Delete any run with
`DELETE /api/runs/<id>`; its artifact files are removed too. Roughly the newest 300 runs are
kept; older finished ones are pruned with their artifacts when a new run starts.

### What happens to my files when I upload them?

An upload becomes an artifact in your data directory (`artifacts/<id>.<ext>`) with its MIME type,
size and SHA-256 recorded. It is served back only from `/api/artifacts/<id>` on your jackfield
instance. Audio is sent to the STT engine a step names; images are kept as inputs. Nothing is
uploaded anywhere else.

### Is it ready for real work?

Version 0.1.0 is the first release. It does what this documentation describes and is tested, but
expect rough edges and treat it as a small local tool rather than hardened infrastructure. Read
[SECURITY.md](SECURITY.md) before exposing it beyond loopback.

### Node stops with an error about `node:sqlite` — what now?

You are on Node 22.5 through 22.12 or Node 23.0 through 23.3, where the module exists but is
still behind a flag. Start jackfield as `node --experimental-sqlite jackfield.js` (or set
`NODE_OPTIONS=--experimental-sqlite`), or move to Node 22.13 or newer, Node 23.4 or newer, or
Node 24 LTS, where no flag is needed.

### Port 4340 is already in use

jackfield exits with code 1 and says which address is taken. Start it on another port with
`--port 4341` (or `JACKFIELD_PORT=4341`), or `--port 0` to let the operating system pick a free
one; the banner prints the address it actually bound.

### An engine shows offline although it is running

Check three things on the **Engines** page: the URL points at the host and port the engine really
listens on, the engine is bound to an address jackfield can reach (some servers listen only on
IPv4 `127.0.0.1`, others only on `localhost`), and the URL has no `user:pass@` part. Select
**Refresh** to re-check; the step error also says whether the address was unreachable, timed out
or answered with an HTTP error. For an engine in another container or on another machine, use an
address that is reachable from jackfield's side, such as `http://host.docker.internal:11434`.

### My Ollama reasoning model pauses for a long time before answering

Models such as gpt-oss, qwen3 and deepseek-r1 can spend many seconds or minutes in a thinking
phase before they write the answer, which is rarely what a short pipeline step needs. Ollama
accepts a `think` setting for exactly this. Set it on the engine's config:

```json
{ "think": false }
```

`true` and `false` switch thinking on or off; `"low"`, `"medium"` and `"high"` set the effort
level on models that support it, such as gpt-oss. Leave the setting out for models that do not
accept it, and raise `config.timeoutMs` as well if the model still needs more than the 60-second
default. Details are in [ENGINES.md](ENGINES.md#ollama--ollama).

### An LLM step fails with "returned reasoning but no answer" or "spent its whole token budget on reasoning"

The model used its tokens for its reasoning trace and never wrote an answer, so there is nothing
for the pipeline to pass on. jackfield reports that instead of handing an empty string to the
next step. The message differs by engine kind:

- `ollama`: `Ollama returned thinking but no answer. Raise maxTokens for this step or set think: false.`
  With `done_reason "length"` it says the model `spent its whole token budget on thinking`
  instead. Raise the step's `maxTokens` so the model has room to finish, or set `"think": false`
  (or a level such as `"low"`) in the engine's config as described above.
- `openai`: `OpenAI-compatible engine returned reasoning but no answer. Raise maxTokens for this step.`
  With `finish_reason "length"` it says the model `spent its whole token budget on reasoning`
  instead. Raise the step's `maxTokens`, or turn reasoning off in the server if it has a setting
  for it.

jackfield recognises `reasoning_content`, `reasoning` and `thinking` on the message, and content
parts of type `thinking` or `reasoning`. Those traces are never returned as the answer. A reply
that carries both a trace and real text succeeds normally, and refusal or content-filter errors
are still reported first when they apply. Details are in
[ENGINES.md](ENGINES.md#openai--openai-compatible-chat-servers).

### How do I get JSON or schema-shaped output from an Ollama model?

Set `format` in the Ollama engine's config: `"json"` asks Ollama for JSON mode, and a JSON schema
object asks for structured outputs that follow that schema. Put it on a new Ollama engine (or in
a `PATCH` that resends the whole config):

```bash
curl -s -X POST http://127.0.0.1:4340/api/engines \
  -H 'Content-Type: application/json' \
  -d '{"kind":"ollama","name":"Ollama (JSON)","url":"http://127.0.0.1:11434","config":{"format":"json"}}'
```

It is sent as the top-level `format` field on `/api/chat` and only when you set it. `format` is an
engine setting in v0.1, not a per-step field, and only `ollama` engines use it (OpenAI-compatible
servers have their own `responseFormat` key — see the next question). The reply still arrives as
ordinary step text — the JSON itself — and jackfield does not check it against the schema, so a
model can still return something else; inspect or filter it in the next step. Any other value,
such as `"xml"` or a number, fails the step with a clear message before a request is made.
Details are in [ENGINES.md](ENGINES.md#ollama--ollama).

### How do I get JSON or schema-shaped output from an OpenAI-compatible server?

Set `responseFormat` in the engine's config. It is sent as the top-level `response_format` field
on `/v1/chat/completions`, and only when you set it:

```json
{ "responseFormat": { "type": "json_object" } }
{ "responseFormat": { "type": "json_schema", "json_schema": { "name": "answer_v1", "schema": { "type": "object", "properties": { "answer": { "type": "string" } }, "required": ["answer"] } } } }
{ "responseFormat": { "type": "text" } }
```

`json_object` asks for a JSON object, `json_schema` asks the model to follow a schema (`name` must
be a non-empty string, `schema` a JSON object, and keys such as `strict` pass through), and `text`
asks for plain text. Put it on a new OpenAI-compatible engine or in a `PATCH` that resends the
whole config. Like Ollama's `format`, it is an engine setting in v0.1, not a per-step field. The
reply is still ordinary step text, and jackfield does not check it against the schema. Not every
server or model supports `response_format`: some answer with an HTTP error, some ignore it and
reply in plain text. Any other value fails the step with a clear message before a request is
made. Details are in
[ENGINES.md](ENGINES.md#openai--openai-compatible-chat-servers).

### Can I use an OpenAI-compatible server behind a path prefix?

Yes. Register the prefix as the URL, for example `http://127.0.0.1:8080/llama` or
`http://host:9000/models`, and jackfield calls `…/llama/v1/chat/completions` or
`…/models/v1/chat/completions`. A URL copied from a server's UI in full `/v1/...` form — for
example `/v1/chat/completions`, `/v1/completions`, `/v1/models`, `/v1/embeddings` or
`/v1/responses` — is trimmed back to its `/v1` base, so you do not have to edit it by hand.
Only suffixes that directly follow `/v1` are treated as pasted endpoints; any other path is kept
as a prefix.

### Why is port 8188 offered by Discover when ComfyUI is not running?

The ComfyUI status check is best-effort and never marks the engine offline; it only lists
checkpoints when it can. If nothing is listening, the engine still looks online with an empty
model list, and the first image step reports the connection problem. Check that ComfyUI is
running before keeping a discovered `8188` entry.

### My ComfyUI image step fails

Nearly always it is the workflow template. Export the graph from ComfyUI with **Save (API
Format)** (the normal Save format is not accepted by `/prompt`), keep at least one `SaveImage` or
similar output node, put `{{PROMPT}}` inside JSON string quotes, and write the numeric tokens
`{{WIDTH}}`, `{{HEIGHT}}`, `{{SEED}}` and `{{STEPS}}` without quotes. A job gets 60 seconds by
default; raise `config.timeoutMs` on the ComfyUI or AUTOMATIC1111 engine (up to 600000) if your
workflow or card needs longer. For ComfyUI that one budget covers queueing, polling and the
image download. The exact token rules are in [ENGINES.md](ENGINES.md#comfyui--comfyui).

### A transcription or speech step fails even though the engine shows online

For `stt` and `tts`, an HTTP server that lacks a usable `/v1/models` route still counts as online
with a placeholder model name. If a step then fails, check that the step's model (or the engine's
`config.defaultModel`) matches what the server expects, and that the voice or language is one the
server knows. For STT, when a server answers HTTP 200 with an error object (`error` or `detail`,
including FastAPI's list of validation messages) instead of a transcript, the step reports that
reason instead of a generic missing-text error; a list is joined in order with `; `, and the
reason is kept to 200 characters.
A step `language` of `auto` is simply omitted (auto-detection), and locale tags
such as `en-US` or `zh_CN` are reduced to `en` or `zh` before sending, because faster-whisper
rejects locale tags and whisper.cpp does not recognise them. whisper.cpp always uses the model it
was started with; very old whisper.cpp builds
that only expose `/inference` are not supported. For TTS, a server that answers with an HTML,
JSON or plain-text error page instead of audio makes the step fail with the server's message.
That holds even when the server forgets to set `Content-Type` or sends `application/octet-stream`:
a 200 reply of four bytes or more that is entirely printable text and carries no audio header is
rejected, either as `replied with text instead of audio` (no type declared) or naming the declared
type. With an unrecognised `audio/*` label, even a short printable body such as `{}` or `no` is
rejected; so is a known container type such as `audio/wav` whose body is printable text rather
than audio. A one-to-three byte body with no type or a generic binary type is kept as `audio/wav`,
since it may be a tiny raw clip. A real WAV, MP3, Ogg or FLAC file is unaffected.

### The API returns 401, 415 or 413

- `401`: a token is set (or the bind address is not loopback). Send
  `X-Jackfield-Token: <secret>` or `Authorization: Bearer <secret>`; for the page, open
  `/?token=<secret>` once to get the cookie.
- `415`: a JSON route needs `Content-Type: application/json`. For `POST /api/uploads`, send the
  file's own type instead — any `audio/*`, or `image/png`, `image/jpeg`, `image/webp`,
  `image/svg+xml`, `image/gif`.
- `413`: a JSON body is over 512 KB, or an upload is over 20 MB. Both limits are fixed in v0.1.

### The live run view stopped updating

The page uses `GET /api/stream`, which allows at most 24 connected clients; a 25th gets `503` with
`Retry-After: 5`. Close extra tabs or scripts that hold a stream open. Scripts should reconnect
after a drop and read `GET /api/runs` to catch up, since events missed while disconnected are not
replayed.

### What license is jackfield under?

MIT. Use it, change it, ship it, sell what you build with it. See [LICENSE](../LICENSE).
