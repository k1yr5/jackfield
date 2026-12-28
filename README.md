# jackfield

**Plug your local models together.** A single-file, zero-dependency workbench for the local
engines you already run — language models, speech-to-text, text-to-speech and image
generators — chained into pipelines you can run from one calm page or a small HTTP API.

No Python. No CUDA installs. No Docker required. No accounts, no cloud, no telemetry.

> v0.1.0 is being built in the open. The engineering contract lives in [`docs/SPEC.md`](docs/SPEC.md).
> Until the first release tag, expect rough edges.

## Try it

```bash
git clone https://github.com/k1yr5/jackfield.git
cd jackfield
node jackfield.js --demo
# open http://127.0.0.1:4340
```

`--demo` uses simulated engines, so every pipeline runs on any machine without a single model
installed. On a real host, drop the single file `jackfield.js` next to your engines (Ollama,
llama.cpp server, whisper.cpp, a TTS server, ComfyUI or AUTOMATIC1111) and let jackfield find
them on localhost.

Requires Node.js 22.5 or newer. Nothing to install.

## License

MIT
