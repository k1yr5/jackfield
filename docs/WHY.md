# Why jackfield

## The glue-code problem

Local AI tooling has never been better. Ollama runs a chat model with one command. whisper.cpp
turns a microphone into text. Kokoro and openedai-speech read text back. ComfyUI and
AUTOMATIC1111 make pictures. Each of them is good at its own job, and each of them is a separate
program with its own port, its own request shape and its own idea of how to return a result.

The trouble starts when you want two of them to work together.

Transcribe a voice memo and summarize it. Draft a reply and read it aloud. Turn a prompt into a
picture, then describe the picture. Nothing exotic — but the moment there is a second step, most
people end up with a folder of glue:

- a shell script that curls one engine, pipes the output through `jq` and posts it to another;
- a Python environment installed just to convert audio, call a multipart endpoint or escape a
  JSON workflow template;
- a forgotten terminal tab running `whisper-server` on a port nobody wrote down;
- a notebook that worked last month and does not now.

The scripts work until they do not. They live on one machine, in one shell history, and the next
person who wants to change a step has to read them line by line before touching anything.

## A small switchboard

jackfield takes that glue and makes it a small, legible tool.

Your engines stay exactly where they are. jackfield keeps a list of their URLs, checks which
ones are awake, and lets you describe a pipeline as a short sequence of steps: take this input,
send it to a language model, hand the answer to a speech engine, show me the result. The
description is stored as data, not as code, so it can be inspected, duplicated and edited from a
page — or posted to the API from a script.

The connection layer is one file. Copy `jackfield.js` to a laptop, a workstation or a homelab box
with Node 22.5 or newer and run it. There is no dependency tree to age out, no Python virtualenv,
no CUDA toolkit of its own and no container required. Storage is SQLite through Node's built-in
`node:sqlite`; the server is Node's own `node:http`; the engine calls are plain `fetch`.

## A pipeline, concretely

The starter *Voice memo → summary* is a fair picture of what that looks like in practice. It
has one audio input and three steps, each one small enough to read in a glance:

| Step | Type | What it does | How it gets its content |
| --- | --- | --- | --- |
| `hear` — Transcribe | `stt` | Sends the uploaded clip to your speech-to-text engine. | Reads the uploaded file through `{{inputs.memo}}`. |
| `sum` — Summarize | `llm` | Asks your chat engine for three short bullets. | Its system prompt says so, and its prompt is `{{prev}}` — the transcript from `hear`. |
| `out` — Summary | `output` | Marks the text as the run's result. | `{{prev}}`, the answer from `sum`. |

Every step can name which kind of engine it wants; when it does not, the first matching engine
you have enabled is used. Swap Ollama for llama.cpp, or whisper.cpp for another transcription
server, and the pipeline stays the same — only the engine URL changes. The same five starters
for text, meeting notes, audio and images are seeded on first run, and each one can be copied
and edited in the page.

## What jackfield deliberately is not

jackfield is not a model runner. It will not download weights, manage VRAM or pick a quant for
you — the engines you already run do that better, and they keep doing it when jackfield is not
open. It is not a cloud gateway, not a team server and not a framework for building chat apps. It does not try
to be clever about what your pipeline means.

It is the quiet thing in the middle: a patch panel between engines, with one page to see what is
connected and a small API for when you want to drive it from somewhere else. When you outgrow it,
the engines are still yours, and the pipelines you described are easy to read and easy to move.
