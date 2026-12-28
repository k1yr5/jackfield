# Engines

jackfield does not run models. It makes plain HTTP requests to the engines you register, reads
their replies and hands the results to the next pipeline step. This page lists exactly what it
sends to each engine kind, what it reads back, and the quirks worth knowing before you point it
at something.

All requests go through one small `fetch` layer with these shared rules:

- **Read-only towards engines.** jackfield only calls the endpoints listed below. It never asks
  an engine to load or unload a model, change settings or stop.
- **No auth headers.** In v0.1 jackfield sends no API-key or `Authorization` header to engines.
  If an engine requires one, put a small local reverse proxy in front of it and register the
  proxy's URL.
- **Plain URLs only.** Do not put a username or password in an engine URL
  (`http://user:pass@host:8080`). The `ollama`, `openai`, `stt` and `tts` adapters reject such a
  URL up front with a clear message and make no request. The `comfyui` and `a1111` adapters have no
  separate check: `a1111` shows the engine offline as unreachable, and `comfyui` shows online with
  an empty model list and fails the image step. Register the plain address.
- **No redirects.** Requests use `redirect: "error"`; a redirect response is treated as a
  failure. Register the final engine URL.
- **Base URLs.** Trailing slashes are stripped from the engine URL and the endpoint path is
  joined onto it. Query strings (`?…`) and fragments (`#…`) are dropped, and suffixes are
  stripped from the path only, never from the host name, so a host literally called `v1`
  (`http://v1:8080`) still works. Within that, each family has its own rule:
  - `openai`: a trailing `/chat/completions`, `/completions`, `/models`, `/embeddings` or
    `/responses` is dropped only when it directly follows `/v1`, so
    `http://localhost:1234/v1/chat/completions`, `…/v1/models`, `…/v1/embeddings` and `…/v1`
    all resolve to the same `/v1` base. A trailing `/v1` in any letter case is normalized to
    lowercase, and `/v1` is appended only when it is missing. Paths that merely share those
    names (`http://host:8080/models`, `http://host:8080/llama/chat/completions`) are kept as
    prefixes and get `/v1` appended, which is what reverse proxies with such paths expect.
  - `stt` and `tts`: a trailing `/audio/transcriptions`, `/audio/speech` or `/models` is
    dropped, a trailing `/v1` is normalized to lowercase, and `/v1` is appended when missing.
    So `http://127.0.0.1:8880`, `…/v1` and `…/v1/audio/speech` all reach the same speech
    endpoint, and path prefixes such as `http://host:8880/tts` are kept.
  - `ollama` is tolerant in its own way: it drops a pasted trailing whole segment `/api`,
    `/api/tags`, `/api/chat`, `/api/generate`, `/v1`, `/v1/chat/completions`, `/v1/completions`,
    `/v1/models`, `/v1/embeddings` or `/v1/responses` (repeatedly, in any letter case),
    then joins `/api/...`, keeping path prefixes such as `http://host:11434/ollama`. So an
    address copied from Ollama's docs, `http://127.0.0.1:11434/api` or `…/v1`, still reaches the
    native `/api/tags` and `/api/chat`; lookalike prefixes such as `/llama/apiary` or
    `/llama/my-api` keep their path.
  - `comfyui` and `a1111` use the URL as given (minus trailing slashes).
- **Reply size caps.** JSON replies larger than 16 MB and binary replies larger than 64 MB are
  rejected with a short error. The cap is enforced while the reply is read, not after: a declared
  `Content-Length` over the cap is refused before any of the body is read, and an undeclared or
  chunked body is cancelled as soon as the running byte count crosses the cap, so an oversized
  reply is never held in memory in full. Error replies to binary requests are read up to 64 KB
  for the message. Connect engines you trust.
- **Empty replies are errors.** For `ollama` and `openai`, an HTTP 200 with an empty body in
  answer to a model-list or chat request is never treated as a model with nothing to say. It
  fails with a message such as `Ollama at http://127.0.0.1:11434 sent an empty reply to the
  chat request (expected a JSON object).` The same goes for a JSON reply in an unexpected shape
  or one missing the text field (`message.content`, `choices[0].message.content`). An empty
  string in `message.content` from an Ollama server is still a valid, empty answer.
- **Refusals and errors inside a 200.** An `openai` reply with no text (content null, missing,
  an empty string or an empty array) that carries a refusal — `choices[0].message.refusal`, or a
  content part shaped `{ "type": "refusal", "refusal": "…" }` — fails with the engine's own
  reason: `… refused to answer: …`. A reply that does carry text is returned even when a refusal
  field is also present. When an `openai` reply has no text and `choices[0].finish_reason` is
  `content_filter` — what Azure OpenAI and some gateways send when their safety filter blocks
  the answer — the step fails with `OpenAI-compatible engine blocked the reply with its content
  filter (finish_reason "content_filter") and returned no text.` A refusal reason wins when both
  are present, and a reply that still carries text is returned as usual. A 200 payload without
  `choices` but with `error` or `detail` (a string, an object with a `msg`, `message` or
  `detail` string, or a validation list as described under *Validation lists are joined*) fails
  with `… reported an error: …`, trimmed to 200 characters.
- **Reasoning without an answer is an error.** Reasoning models can spend the whole token
  budget on their trace and return no answer text. For `ollama`, that means `message.content`
  is `""` while `message.thinking` is a non-empty string. For `openai`, `choices[0].message.content`
  is `""`, `null`, missing or a content array with no text while the trace sits in `reasoning_content`,
  `reasoning` or `thinking` on the message, or in content parts whose `type` is `thinking` or
  `reasoning` (nested arrays included). When `finish_reason` (OpenAI) or `done_reason` (Ollama)
  is `length`, the step fails with `… spent its whole token budget on reasoning and returned no
  answer …` (`thinking` for Ollama, with `done_reason "length"`); otherwise it fails with
  `… returned reasoning but no answer. Raise maxTokens for this step.` The Ollama messages add
  `or set think: false.` A real answer always wins over a trace, refusal and content-filter
  messages take precedence when they are also present, and blank or non-string trace values do
  not count as reasoning. A plain empty string with no trace is still a valid empty answer;
  reasoning-typed content parts are never treated as answer text.
- **Timeouts.** Model-list checks time out after 4000 ms; generation calls after 60000 ms (the
  ComfyUI queue, poll and image-download calls share one budget). Setting `config.timeoutMs` on
  an engine (250 to 600000) replaces the generation timeout for every real kind: the `ollama`,
  `openai`, `stt` and `tts` adapters read it directly, and the runner passes it to `comfyui` and
  `a1111` on each image step. For `ollama`, `openai`, `stt` and `tts` it also replaces the 4 s
  model-list timeout; the `comfyui` and `a1111` model-list check in the Engines view keeps the
  fixed 4 s limit, so a slow image job gets the time you set while the status check stays quick.
- **Errors are short.** A failure becomes a sentence such as `Could not reach Ollama at
  http://127.0.0.1:11434. Is it running?`, `… did not answer within 60000 ms.`, or `HTTP 404: …`
  with a trimmed snippet of the engine's own error. URLs are shown without credentials or query
  strings, and request headers are never echoed. The detail is read from a JSON body's `error`,
  `message`, `msg`, `detail` or `error.message` field when it is a string (or a string
  `message`), and otherwise from the raw body text, cut to 160 characters.
- **Validation lists are joined.** FastAPI-style servers often answer with a list instead of one
  message, as in `{"detail":[{"loc":["body","model"],"msg":"field required","type":"missing"}]}`.
  For `ollama` and `openai`, an `error` or `detail` value that is a list is read entry by entry:
  a bare string, or an object with a string `msg`, `message` or `detail`. Usable pieces are
  joined in order with `; `, junk entries are skipped, and the joined text is bounded at 400
  characters before the 200-character message snippet. The `stt` 200-error path below joins
  object entries the same way and keeps the reason to 200 characters.
- **Rendered text is capped.** Text sent to an engine is capped at 100,000 characters, the same
  limit as text output. This applies to the rendered `system` and `prompt` of an `llm` step, the
  `input` of a `tts` step, the `prompt` and `negative_prompt` of an `image` step, and the audio
  reference of an `stt` step. The cap is applied before the request is built, is cut on a
  whole-character boundary (never inside a surrogate pair) one character short of the limit and
  ends with a single `…`, and never fails a step. A template that repeats a long value many
  times therefore cannot grow a request body past that limit. Text step outputs are capped the
  same way.
- **Model lists.** Each engine's status shows the models its model-list call returned. When a
  step leaves the model empty or on `auto`, jackfield uses the engine's `config.defaultModel`,
  otherwise the first model from that list. A step can always name a model explicitly.

---

## `ollama` — Ollama

Ollama speaks its own API, which jackfield uses directly instead of the OpenAI-compatible layer.

**Model list** — `GET <url>/api/tags`

```json
{ "models": [ { "name": "llama3.2:3b", "size": 2019393189 } ] }
```

jackfield reads `models[]` and offers each entry's name as a model id. Any HTTP error or
unreachable port marks the engine offline with the reason.

**Chat** — `POST <url>/api/chat`

```json
{
  "model": "llama3.2:3b",
  "stream": false,
  "messages": [
    { "role": "system", "content": "You are a careful, concise assistant." },
    { "role": "user", "content": "Explain write-ahead logs in two sentences." }
  ],
  "options": { "temperature": 0.7, "num_predict": 1024 }
}
```

- The system message is sent only when the step's `system` field renders to a non-empty string.
  The rendered `system` and `prompt` are each capped at 100,000 characters before sending.
- `options.temperature` comes from the step (default 0.7); `options.num_predict` comes from the
  step's `maxTokens` (default 1024).
- jackfield reads `message.content` from the reply and stores it as the step's text.
- `think` is sent only when the engine's config sets it (`"config": {"think": false}`), so the
  body above is unchanged for every other Ollama engine. It is a top-level field on `/api/chat`
  for reasoning models that otherwise spend a long time thinking before answering:
  `true`, `false`, or one of `"low"`, `"medium"`, `"high"` (for gpt-oss). Levels are trimmed and
  lowercased when the adapter reads them. Any other value fails the step with a clear message
  before a request is made. A `null` value leaves the field out. `think` is an engine setting in
  v0.1, not a per-step field.
- `format` is sent only when the engine's config sets it (`"config": {"format": "json"}`), so the
  body above is unchanged for every other Ollama engine. It is a top-level field on `/api/chat`
  for JSON mode and structured outputs: `"json"` asks Ollama for a JSON reply (trimmed and
  lowercased when read), and a JSON schema object is passed through as given. Any other value — a
  number, boolean, array, or a string other than `"json"` — fails the step before a request is
  made with `Ollama chat option config.format must be "json" or a JSON schema object.` A `null`
  value leaves the field out. `format` is an engine setting in v0.1, not a per-step field, and
  only `ollama` reads it; an `openai` engine ignores `config.format`. The reply is still handled
  as the plain text of `message.content` — the JSON text itself when JSON mode is on — and
  jackfield does not check that it is valid JSON or matches the schema. A model can still answer
  with something else, so check or shape the text in the next step.
- `keep_alive` is sent only when the engine's config sets `keepAlive` (`"config": {"keepAlive": "10m"}`),
  so the body above is unchanged for every other Ollama engine. Ollama unloads an idle model after
  five minutes by default; this top-level field on `/api/chat` tells it how long to keep the model
  in memory between calls. A number is a count of seconds: `-1` keeps the model loaded until
  Ollama stops, `0` unloads it right after the reply, `300` holds it for five minutes. A duration
  string such as `"10m"` or `"1h30m"` is passed through trimmed; a whole-number string such as
  `"-1"`, `"0"` or `"300"` is sent as a number, because Ollama's own duration parser expects a
  unit. Any other value — a fraction without a unit, a boolean, an array, or an unknown unit —
  fails the step before a request is made with the message `Ollama chat option config.keepAlive must be a number of seconds (for example 300, -1 or 0) or a duration string such as "10m" or "1h30m".`
  A `null` value leaves the field out. `keepAlive` is an engine setting in v0.1, not a per-step
  field, and only `ollama` reads it.

  ```json
  {
    "kind": "ollama", "name": "Ollama", "url": "http://127.0.0.1:11434",
    "config": {
      "format": {
        "type": "object",
        "properties": { "title": { "type": "string" }, "summary": { "type": "string" } },
        "required": ["title", "summary"]
      }
    }
  }
  ```

**Quirks**

- Default port **11434** (`ollama serve`). Ollama accepts `127.0.0.1` and `localhost`; on some
  setups it binds IPv4 only, so prefer `http://127.0.0.1:11434`.
- Pasted addresses are fine. `http://127.0.0.1:11434/v1`, `…/v1/chat/completions`, `…/v1/completions`,
  `…/v1/models`, `…/v1/embeddings`, `…/v1/responses`, `…/api`, `…/api/tags`, `…/api/chat` and
  `…/api/generate` all resolve to the same native `/api/tags` and `/api/chat` calls (see Base
  URLs above). jackfield always uses Ollama's native API, never its `/v1` layer.
- Model names include the tag (`llama3.2:3b`, `qwen2.5:7b-instruct`). A name without a tag works
  only if that exact tag exists.
- The first request after a model has been idle includes the load time, so set a generous
  `config.timeoutMs` on the engine (for example `120000`) if your machine is slow to load weights.

---

## `openai` — OpenAI-compatible chat servers

This kind covers anything that speaks the OpenAI chat completions shape: **llama.cpp server**
(`llama-server`), **LM Studio**, **vLLM**, and similar servers started in OpenAI-compatible mode.

**Model list** — `GET <url>/v1/models`

```json
{ "object": "list", "data": [ { "id": "qwen2.5-7b-instruct" } ] }
```

jackfield reads the `id` of each entry in `data`.

**Chat** — `POST <url>/v1/chat/completions`

```json
{
  "model": "qwen2.5-7b-instruct",
  "messages": [
    { "role": "system", "content": "…" },
    { "role": "user", "content": "…" }
  ],
  "temperature": 0.7,
  "max_tokens": 1024
}
```

jackfield reads `choices[0].message.content` and stores it as the step's text. The content may
be a string, an array of parts (nested arrays flatten), or a lone part object. A part is a plain
string or an object whose `type` is absent, `text` or `output_text`; its `text` may be a string or
an object carrying the string in `value` (`{ "type": "text", "text": { "value": "…" } }`), a
shape some newer servers return. Text pieces are joined in order in a single pass. Non-text parts
are skipped, including parts of type `thinking` or `reasoning`, which never become answer text;
an empty array is a valid empty answer only when the message carries no reasoning trace. A
non-empty array or object that holds no usable text at all, or a content value of any other
type, is an error rather than an empty answer. A reply with a reasoning trace and no answer
text fails with
the clear reasoning message under *Reasoning without an answer is an error* above, unless a
refusal or content filter explains it first. The `ollama` kind expects a plain string in
`message.content`.

The system message is included only when the step's `system` renders to a non-empty string.
Rendered `system` and user text are each capped at 100,000 characters before the request is
built, as described under *Rendered text is capped* above.

`response_format` is sent only when the engine's config sets `responseFormat` (for example
`"config": {"responseFormat": {"type": "json_object"}}`), so the body above is unchanged for every
other OpenAI-compatible engine. It is a top-level field on `/v1/chat/completions` for structured
outputs:

- `{ "type": "json_object" }` asks for a JSON object reply.
- `{ "type": "json_schema", "json_schema": { "name": "…", "schema": { … } } }` asks the server to
  follow a JSON schema. `name` must be a non-empty string and `schema` must be a JSON object;
  other keys such as `strict` or `description` are passed along as you wrote them.
- `{ "type": "text" }` asks for plain text.

The `type` value is trimmed and lowercased when read, and the rest of the object is copied
unchanged. Any other value — a bare string, number, boolean, array, a missing or unknown `type`,
or a `json_schema` entry without a usable `name` or `schema` object — fails the step before a
request is made with `OpenAI-compatible engine chat option config.responseFormat must be { type: "json_object" }, { type: "json_schema", json_schema: { name, schema } } or { type: "text" }.`
A `null` value leaves the field out. `responseFormat` is an engine setting in v0.1, not a
per-step field. `ollama` engines ignore it (they use `config.format` instead), and the reply is
still handled as the plain text of `choices[0].message.content` — the JSON text itself — with no
check that it is valid JSON or matches the schema. Some servers and models do not support
`response_format` at all and answer with an HTTP error or with plain text.

```json
{
  "kind": "openai", "name": "llama.cpp", "url": "http://127.0.0.1:8080",
  "config": {
    "responseFormat": {
      "type": "json_schema",
      "json_schema": {
        "name": "answer_v1",
        "strict": true,
        "schema": {
          "type": "object",
          "properties": { "answer": { "type": "string" } },
          "required": ["answer"]
        }
      }
    }
  }
}
```

**Quirks**

- **llama.cpp server:** start it with `llama-server -m model.gguf --port 8080` and register
  `http://127.0.0.1:8080`. A single-model server answers `/v1/models` with the model it was
  started with.
- **LM Studio:** start its local server (Developer tab) and register `http://127.0.0.1:1234`;
  the model ids in `/v1/models` are the ones to use in steps.
- **vLLM and others on port 8000:** register `http://127.0.0.1:8000`. A server hosted under a path
  prefix or on another host works too: a `http://host:8080/llama` URL is called as
  `http://host:8080/llama/v1/models` and `http://host:8080/llama/v1/chat/completions`.
- **Pasted endpoint URLs are fine.** Servers often print the full endpoint in their UI or logs
  (`http://localhost:1234/v1/chat/completions`). jackfield trims the URL, drops a trailing
  `/chat/completions`, `/completions`, `/models`, `/embeddings` or `/responses` when it directly
  follows `/v1`, removes trailing slashes and any `?query` or `#fragment`, normalizes a trailing
  `/v1` to lowercase and appends `/v1` only when it is missing. The same base is used for both
  the model list and chat, so root URLs, `/v1` URLs and full `/v1/...` endpoint URLs all work.
  A path that only looks like an endpoint
  (`http://host:8080/models`, `http://host:8080/llama/chat/completions`) is kept as a prefix and
  called as `…/models/v1/models` or `…/llama/chat/completions/v1/models`. Suffix handling works
  on the path only, so a host named `v1` stays intact. The `stt` and `tts` kinds have their own
  tolerance: they drop a trailing `/audio/transcriptions`, `/audio/speech` or `/models`, and
  `comfyui` and `a1111` always use the URL you gave them (minus trailing slashes). `ollama`
  strips its own endpoint suffixes; see the Ollama section.
- **Echoed names are trimmed.** Model ids read from `/v1/models` and the `model` field echoed
  back in a chat reply have surrounding whitespace removed; an empty echo falls back to the
  model name the step asked for.
- A server started with an API key requirement will reject jackfield's keyless requests; see the
  shared rules above.

---

## `stt` — speech to text

Anything that accepts OpenAI-style transcription requests: **whisper.cpp server**,
**faster-whisper-server**, **speaches**, and similar.

**Model list** — `GET <url>/v1/models` (best effort)

If `/v1/models` answers with a list, those ids are offered (with `config.model` kept first when
it is set). If the route returns an HTTP error such as 404, invalid JSON or an empty list,
jackfield falls back to `config.model`, and to `whisper-1` when that is unset; a server that
answers but lacks `/v1/models` therefore still counts as online with the fallback model. A
connection failure or timeout is different: it marks the engine offline with the reason. Steps
pick the first listed model (usually your `config.model` or `whisper-1`).

**Transcribe** — `POST <url>/v1/audio/transcriptions`, `multipart/form-data`

| Part | Value |
| --- | --- |
| `file` | The audio artifact's bytes, with its filename and MIME type (for example `memo.wav`, `audio/wav`). |
| `model` | The step's model (or the resolved default described above). |
| `language` | Sent only when the step's `language` value survives normalization (see below). |

```json
{ "text": "…the recognized speech…" }
```

**Language codes are normalized.** Whisper-style servers expect a bare code such as `en`, `zh`
or `yue`, not a locale tag. Before sending, jackfield trims the step's `language`; `auto` (in any
letter case) is dropped, because auto-detection means omitting the field. A bare code of two or
three letters is lowercased (`EN` → `en`), and a locale tag is reduced to its primary subtag
(`en-US` → `en`, `zh_CN` → `zh`, `pt-BR` → `pt`, `es-419` → `es`, `yue-Hant-HK` → `yue`). Any
other value, such as `english` or `auto-detect`, is passed through trimmed and untouched.

jackfield reads the top-level `text` (a string, or a number such as `0`, converted to a
string) and stores it as the step's text. If a reply has no usable `text` but carries an error
payload in `error` or `detail` — a plain string, an object with a string `msg`, `message` or
`detail`, or a FastAPI-style validation list such as `{"detail":[{"loc":["body","file"],"msg":"field required"}]}`
— the step fails with `transcribe: the engine reported an error: …`, keeping the reason to 200
characters. A list is read entry by entry: only objects carrying a usable `msg`, `message` or
`detail` string count (bare strings, numbers and empty objects are skipped), the pieces are
joined in order with `; `, and the joined text is bounded at 400 characters before the 200-character
limit. A real transcript, including an empty string, still wins. The
multipart body is assembled by hand (one file
part, text parts for the fields, a random boundary checked against the payload so it cannot
collide with the content) so there are no dependencies. Only the file's base name is sent as
the filename, never a directory path. If the artifact has no usable MIME type, jackfield infers
the container from the filename extension (`wav`/`wave`, `mp3`/`mpga`/`mpeg`/`mpg`,
`ogg`/`oga`/`opus`, `webm`/`weba`, `flac`, `m4a`/`mp4`, `aac`, `pcm`/`l16`) and falls back to
`application/octet-stream` when the extension is unknown or missing. An explicit MIME type
always wins.

**Quirks**

- **whisper.cpp server** defaults to port **8178** (run `whisper-server -m ggml-*.bin --port 8178`
  or `whisper-server --port 8178`). Newer builds expose `/v1/audio/transcriptions`; very old
  builds with only `/inference` are not supported. whisper.cpp returns `{ "text": "…" }`.
- whisper.cpp ignores the `model` field — it always uses the model it was started with. The
  model name in a step is still required to be non-empty, so keep the default `whisper-1` or set
  `config.model` / `config.defaultModel` to match what the server expects.
- An STT step's `audio` field must resolve to the id of an existing audio artifact — an upload
  from the run form or a previous audio artifact. The rendered reference is capped at 100,000
  characters first, so a long template cannot produce an oversized id lookup. Text there is
  rejected before any request is made.

---

## `tts` — text to speech

Anything that answers OpenAI-style speech requests with audio bytes: **Kokoro**,
**openedai-speech**, **Piper HTTP** wrappers that expose the same route, and similar.

**Model list** — `GET <url>/v1/models` (best effort)

Same rules as `stt`: `/v1/models` ids are offered when the route answers with a list, with
`config.model` kept first; an HTTP error, invalid JSON or an empty list falls back to
`config.model`, then `tts-1`. A connection failure or timeout marks the engine offline with the
reason, so an address where nothing is listening no longer shows as online.

**Speak** — `POST <url>/v1/audio/speech`

```json
{ "model": "tts-1", "input": "Hello from the bench.", "voice": "alloy" }
```

- `input` is the rendered step text (steps default to `{{prev}}`; an empty result fails the step
  with "Nothing to read aloud." before any request is made). Text longer than 100,000 characters
  is cut at that limit before it is sent, as described under *Rendered text is capped* above.
- `voice` defaults to `alloy` when the step's `voice` field is empty.
- The reply body is the audio file itself (WAV, MP3, Opus, FLAC, Ogg, WebM, MP4/M4A, AAC, PCM).
  The MIME type is chosen by jackfield rather than copied blindly from the reply:
  - A known audio `Content-Type` is folded onto its canonical type (`audio/x-wav` and
    `audio/wave` become `audio/wav`, `audio/mp3` becomes `audio/mpeg`, `application/ogg` becomes
    `audio/ogg`, `audio/x-flac` becomes `audio/flac`, `audio/m4a`/`audio/x-m4a` become
    `audio/mp4`, `audio/l16` becomes `audio/pcm`).
  - A missing type, `application/octet-stream` (or `binary/octet-stream`), or an unrecognised
    `audio/*` subtype is sniffed from the first bytes (WAV, Ogg, FLAC, WebM, MP4, MP3/ID3).
    What happens when nothing in the bytes looks like an audio container depends on the
    declaration:
    - With no type or a generic binary type, the body is rejected as text when it is at least
      four bytes of plain printable text; a one-to-three byte body is treated as a tiny raw
      clip, recorded as `audio/wav` and not checked for text.
    - With an unrecognised `audio/*` label, every printable body counts as text, however short:
      `{}`, `no` or `ok` sent as `audio/x-custom` is rejected, never saved.
  - A reply whose declared type is a known audio container (such as `audio/wav` or `audio/mpeg`)
    is kept when the bytes carry any audio header, even a different container's; if they carry
    no audio header and are entirely printable text, the reply is rejected as text. `audio/pcm`
    is always trusted as declared because raw PCM can legitimately look like printable bytes.
  - A reply that explicitly declares something else, such as `text/html`, `application/json` or
    `image/*`, is rejected as an error even when the status code is 200. So is any reply rejected
    by the text check above (a JSON error, an HTML/XML error page, a legacy-encoded page or a
    line of prose from the server). The step then fails with
    `speak: the engine replied with text/html instead of audio: …` (the declared type appears
    there; when the reply had no `Content-Type` at all it says `with text instead of audio`,
    and `application/octet-stream` is named as such). A short text preview is included and
    nothing is saved. Real containers start with non-printable header bytes and pass this check.
  The bytes are saved unchanged as `artifacts/<id>.<ext>` and shown as an audio player in the run
  view.

**Quirks**

- **Kokoro-FastAPI / openedai-speech** commonly run on port **8880**; register
  `http://127.0.0.1:8880`. Voice names differ per server (`af_heart`, `af_bella`, `alloy`,
  `nova`…). Any voice name the server does not know will come back as an HTTP error from that
  server, shown on the step.
- The model name matters to some servers (Kokoro expects a model id it recognizes, commonly
  `kokoro` or `tts-1` depending on the build). If a step fails with a model error from the
  server, set the step's model or `config.defaultModel` to one the server lists.
- Piper needs an HTTP wrapper that implements `/v1/audio/speech`; the bare `piper` command-line
  tool is not reachable over HTTP.

---

## `comfyui` — ComfyUI

ComfyUI has no single image endpoint. You submit a workflow graph and collect the image it
saves, so the ComfyUI kind takes a **workflow template** and fills in your prompt and settings.

**Model list** — `GET <url>/object_info/CheckpointLoaderSimple` (best effort)

jackfield reads the checkpoint names from `CheckpointLoaderSimple.input.required.ckpt_name[0]`
and offers them as models. If the request fails or the node is absent, the list is simply empty
and the engine still shows online — this status check never fails. A ComfyUI server that is not
running is therefore shown as online with an empty model list, and the connection problem
surfaces when an image step runs.

**Image request**

1. **Build the graph.** The workflow JSON comes from the image step's `workflowJson` or, when the
   step leaves it empty, from the engine's `config.workflowJson`. Tokens are substituted in one
   pass over the JSON text:

   | Token | Replaced with | Where it must sit in the JSON |
   | --- | --- | --- |
   | `{{PROMPT}}` | The rendered positive prompt, JSON-escaped (quotes, backslashes, newlines, Unicode survive) | Inside a JSON string: `"text": "{{PROMPT}}"` |
   | `{{NEGATIVE}}` | The rendered negative prompt, JSON-escaped the same way | Inside a JSON string: `"text": "{{NEGATIVE}}"` |
   | `{{WIDTH}}` | A plain integer (step `width`, default 768) | **Unquoted**: `"width": {{WIDTH}}` |
   | `{{HEIGHT}}` | A plain integer (step `height`, default 512) | **Unquoted**: `"height": {{HEIGHT}}` |
   | `{{SEED}}` | A plain integer (the step's seed, or the random seed chosen for this run) | **Unquoted**: `"seed": {{SEED}}` |
   | `{{STEPS}}` | A plain integer (step `steps`, default 20) | **Unquoted**: `"steps": {{STEPS}}` |

   Rules that follow from that table:
   - Do not put quotes around the numeric tokens. `"seed": "{{SEED}}"` would become a JSON
     string and ComfyUI's numeric inputs reject it.
   - Token-like words inside your prompt are not substituted again: the replacement is a single
     pass, so a prompt containing `{{SEED}}` stays literal text.
   - The result must parse as a JSON object; otherwise the step fails with
     `workflowJson is not valid after substitution`.
   - Tokens are optional. A workflow with no tokens is sent as written (fixed prompt, size and
     seed from the graph). Put `{{PROMPT}}` and friends only where they belong in your graph.
   - Before anything is queued, the parsed graph must contain a `SaveImage`-style output node:
     a node whose `class_type` contains `save`, `preview`, `output` or `combine` (for example
     `SaveImage`, `PreviewImage`, `Image Save`). Otherwise the step fails at once with
     `ComfyUI workflow has no SaveImage-style output node (add a SaveImage node to the template)`.

2. **Queue it.** `POST <url>/prompt`

   ```json
   { "prompt": { "3": { "class_type": "KSampler", "inputs": { "…": "…" } }, "…": {} }, "client_id": "jackfield-3f9c2a1b4d5e6f70" }
   ```

   The reply must contain a `prompt_id`. If ComfyUI rejects the graph, jackfield reports the
   first node error it sent back (for example an unknown checkpoint name or class type).

3. **Poll history.** `GET <url>/history/<prompt_id>` every 450 ms until the call's timeout
   (60 s by default, or the engine's `config.timeoutMs`). jackfield looks for the entry for the
   prompt id and checks its status. A history status of `error` fails the
   step with `ComfyUI workflow failed: …`, quoting the first message ComfyUI reported.

4. **Fetch the image.** jackfield takes the first output image of type `output`, or the first
   image of any type when there is none, and calls
   `GET <url>/view?filename=<file>&subfolder=<subfolder>&type=<type>` to read the bytes. The
   image is saved as an artifact with the width, height and seed used. Its MIME type is never
   copied blindly from the server: jackfield sniffs the downloaded bytes for PNG, JPEG, GIF or
   WebP first; failing that it keeps a declared type only when it is one of those four; otherwise
   it records `image/png`. A reply declaring SVG, HTML or another non-raster type is not trusted
   as an image type.

**Quirks**

- Export the workflow with ComfyUI's **Save (API Format)** option. The editor's normal "Save"
  produces a UI-format file that `/prompt` cannot run.
- The workflow must end in a `SaveImage`-style node. A graph without one is rejected before it
  is queued (`ComfyUI workflow has no SaveImage-style output node …`); a graph that has one but
  finishes without any output image fails with `ComfyUI workflow finished without producing an
  image (add a SaveImage node to the workflow)`.
- The reply to `POST /prompt` must contain a `prompt_id`; when ComfyUI rejects the graph
  (`node_errors`) jackfield reports the first node error as `ComfyUI rejected the workflow: …`.
- The checkpoint name lives in your workflow JSON (the `CheckpointLoaderSimple` node). The
  engine's model list shows the checkpoints ComfyUI has installed, but the model picked on a step
  is not injected into the graph — edit the widget value in the workflow template instead.
- Custom nodes work as long as they are installed in ComfyUI; jackfield only substitutes the six
  tokens and submits the graph.
- jackfield does not upload input images to ComfyUI's `/upload/image`; image steps are
  prompt-to-image in v0.1.
- One timeout budget (60 s by default, or the engine's `config.timeoutMs`) covers queueing,
  history polling and the image download. Raise it for large workflows or a slow card; the
  status check still uses its fixed 4 s limit.
- **Port 8188** by default (`python main.py` or the desktop app's server).

---

## `a1111` — AUTOMATIC1111 / Forge

AUTOMATIC1111 and its forks (Forge, reForge) expose a simple REST API once started with
`--api`.

**Model list** — `GET <url>/sdapi/v1/sd-models`

Each entry's `title` (or `model_name` when `title` is absent) becomes a model id; the list is
sorted. If `/sdapi/v1/sd-models` fails, the engine shows offline with the HTTP error — which is
usually the sign that the server was started without `--api`.

**Image request** — `POST <url>/sdapi/v1/txt2img`

```json
{
  "prompt": "A quiet lighthouse on a cliff at dawn",
  "negative_prompt": "blurry, text",
  "width": 768,
  "height": 512,
  "steps": 20,
  "seed": 123456789
}
```

- `prompt` and `negative_prompt` are the rendered step fields (empty string when unset), each
  capped at 100,000 characters before the request is built.
- `width` and `height` default to 768 and 512, `steps` to 20, `seed` to -1 (a random seed picked
  once per run and recorded on the step).
- jackfield reads `images[0]`, decodes the base64 payload and stores the bytes as a PNG artifact
  (`image/png`) together with the width, height and seed. The large `info` string in the reply is
  ignored.
- The model field on a step is not sent as a checkpoint override; the checkpoint and everything
  else (sampler, CFG, LoRA…) come from your AUTOMATIC1111/Forge defaults or its own UI settings.
  The model list is still shown so you can see which checkpoints the server reports.
- The request uses the same 60 s default timeout as other engines. Set `config.timeoutMs` on
  the engine for slow cards or high step counts; the model-list check keeps its fixed 4 s limit.

**Quirks**

- Start with `--api` (for example `./webui.sh --api` or `webui-user.bat` with `--api` added to
  `COMMANDLINE_ARGS`). Without it every `/sdapi` route answers 404.
- **Port 7860** by default. Forge uses the same routes and port.
- `seed: -1` is sent as a concrete random seed, not as -1, so every run's picture is reproducible
  from the seed shown on its step.
- Non-square sizes are passed through unchanged; SDXL versus SD 1.5 resolution limits are the
  engine's business.

---

## `demo` — simulated engines

Built into `jackfield.js`; no URL, no network. One demo engine exposes all four capabilities:

| Capability | Model id | What you get |
| --- | --- | --- |
| `llm` | `demo-text-1` | Rule-based text: extracts action items from notes, drafts a short reply when asked to, writes a short summary, weighs two named options when asked to compare or list trade-offs, evaluates plain arithmetic exactly, and otherwise answers with a short note saying it is the built-in demo voice plus a paragraph built from your prompt's words. |
| `stt` | `demo-whisper-1` | A plausible transcript derived from the audio file's name and size. |
| `tts` | `demo-speech-1` | A real, playable 16-bit mono 16 kHz WAV (2–6 s) whose tone pattern follows the text. |
| `image` | `demo-canvas-1` | A real SVG poster with layered flat-colour shapes derived from the prompt and seed. |

Demo output is deterministic: the same inputs give the same output. Nothing in `--demo` contacts
a real engine, and the demo engine is always online. See [DEMO.md](DEMO.md) for the details of
what each simulated capability does.

---

## Discovery

**Find local engines** (Engines view) and `POST /api/engines/discover` probe these candidates in
parallel, each with a 700 ms timeout, and report a candidate as found when its model-list call
succeeds:

| Candidate | Kind | Model-list call that must succeed |
| --- | --- | --- |
| `http://127.0.0.1:11434` | `ollama` | `GET /api/tags` |
| `http://127.0.0.1:8080` | `openai` | `GET /v1/models` |
| `http://127.0.0.1:1234` | `openai` | `GET /v1/models` |
| `http://127.0.0.1:8000` | `openai` | `GET /v1/models` |
| `http://127.0.0.1:8178` | `stt` | `GET /v1/models`; an HTTP answer without a usable list falls back to `config.model` / `whisper-1` |
| `http://127.0.0.1:8880` | `tts` | `GET /v1/models`; an HTTP answer without a usable list falls back to `config.model` / `tts-1` |
| `http://127.0.0.1:8188` | `comfyui` | `GET /object_info/CheckpointLoaderSimple` (never fails, so `8188` is always reported) |
| `http://127.0.0.1:7860` | `a1111` | `GET /sdapi/v1/sd-models` |

The reply reports how many candidates were probed and which answered, including the models each
one listed and whether that URL is already registered. With `{"add": true}` jackfield registers
every found candidate that is not already registered under the same kind and URL.

Things to know in v0.1: `comfyui` (`8188`) uses a status check that never fails — if nothing
answers, or the node is absent, the model list is simply empty — so that port is always reported
as found. For `stt` (`8178`) and `tts` (`8880`), a closed port or timeout fails the check like
any other engine, but any server that answers HTTP without a usable `/v1/models` route (a 404,
invalid JSON, an empty list) still counts as found with the fallback model name `config.model`,
`whisper-1` or `tts-1`. And discovery only looks at `127.0.0.1`: engines on other hosts, other
ports or behind a path prefix are added by hand.

## Common quirks at a glance

| Engine | Port | Start it with | Watch out for |
| --- | --- | --- | --- |
| Ollama | 11434 | `ollama serve` | Model names need their tag; first call may wait for the model to load. |
| llama.cpp server | 8080 | `llama-server -m model.gguf --port 8080` | The served model is whatever you loaded. |
| LM Studio | 1234 | Local server in the Developer tab | Use the model ids from `/v1/models`. |
| vLLM (OpenAI mode) | 8000 | `vllm serve …` | Serves more than one model: set `config.defaultModel` or name the model on the step. |
| whisper.cpp server | 8178 | `whisper-server -m ggml-*.bin --port 8178` | Ignores the `model` field; very old builds lack `/v1/audio/transcriptions`. |
| Kokoro / openedai-speech | 8880 | its usual Docker or Python entry point | Voice names and model ids differ per server. |
| ComfyUI | 8188 | `python main.py` | API-format workflow JSON, unquoted numeric tokens, a SaveImage node. |
| AUTOMATIC1111 / Forge | 7860 | `./webui.sh --api` | No `--api`, no `/sdapi`. |
