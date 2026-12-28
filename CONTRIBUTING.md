# Contributing to jackfield

Thanks for considering a contribution. jackfield is small on purpose, and the best changes keep
it that way: one readable file, no dependencies, fewer surprises.

## Ground rules

- **Zero npm dependencies.** Not in the runtime, not in the build, not in tests. Everything uses
  Node's standard library and `fetch`.
- **Node.js 22.5 or newer.** The code relies on `node:sqlite` and works with CommonJS in `src/`.
  On Node 22.5–22.12 and 23.0–23.3, `node:sqlite` needs `--experimental-sqlite` on the command
  line (for example `node --experimental-sqlite jackfield.js --demo` and
  `node --experimental-sqlite --test`); Node 22.13+, 23.4+ and 24 LTS need no flag. CI runs on
  Node 24.
- **No external assets.** No CDN, no third-party fonts or images in the page. The UI is served
  from the single file.
- **Never edit built files by hand.** `jackfield.js` and `src/ui/bundle.js` are produced by
  `npm run build` from `src/**`. Change the sources, then rebuild in the same commit.
- **Keep the page safe.** Dynamic text goes in with `textContent` or DOM APIs, never `innerHTML`
  with server data. No inline event handlers, no external scripts.
- **Plain language.** Issues, commits, docs and UI text should be honest and free of hype. Say
  what works, what does not, and what is not supported.

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Getting set up

You only need Node 22.5+ and git.

```bash
git clone https://github.com/k1yr5/jackfield.git
cd jackfield
npm run build        # bundles src/** into jackfield.js and src/ui/bundle.js
npm test             # node --test, no network needed
node jackfield.js --demo
```

Useful commands:

| Command | What it does |
| --- | --- |
| `npm run build` | Rebuild `src/ui/bundle.js` and `jackfield.js` from `src/**`. |
| `npm run check` (`node scripts/build.mjs --check`) | Exit 1 if the built files are out of date. CI runs this first. |
| `npm test` | Run the whole test suite with `node --test`. |
| `node --test tests/template.test.js` | Run one test file. |
| `npm run demo` | Start `node jackfield.js --demo` on `127.0.0.1:4340`. |
| `node src/cli.js --help` | Run straight from sources. |

## Where things live

```
jackfield.js            single-file bundle (built — do not edit)
src/cli.js              argument parsing, help, banner, process lifecycle
src/server.js           HTTP + SSE server, API routing, validation, auth
src/runner.js           sequential pipeline execution and cancellation
src/template.js         {{path}} interpolation (pure functions)
src/store.js            SQLite persistence via node:sqlite
src/artifacts.js        artifact and upload file storage
src/starters.js         the five seeded starter pipelines
src/engines/registry.js engine kinds, validation, status refresh, localhost discovery
src/engines/*.js        one adapter per engine kind (ollama, openai, audio, comfyui, a1111)
src/demo.js             simulated demo engines (text, WAV, SVG)
src/ui/                 index.html, app.css, app.js, icon.svg → bundled into bundle.js
scripts/build.mjs       the bundler
scripts/smoke.mjs       smoke test of the built file
docs/SPEC.md            the product and engineering contract — read it before changing behavior
docs/                   user documentation, security notes, screenshots
tests/                  node:test suites
```

`docs/SPEC.md` is the source of truth for data shapes, API routes, CLI behavior and the visual
language. If a change makes code and spec disagree, update both in the same pull request.

## Code style

- CommonJS in `src/`: `"use strict";`, `require` / `module.exports`, relative requires with an
  explicit `.js` extension (the bundler resolves them by path).
- Two-space indentation, double quotes, semicolons, trailing commas left out.
- Prefer small named functions and plain objects. No classes unless they clearly help.
- Errors that reach a user are short sentences that say what went wrong and what to try; never
  include request headers, tokens or stack traces.
- Keep timers, SSE connections and child resources cleaned up on shutdown.
- Zero dependencies means zero: if you think you need a package, open an issue first and describe
  what the standard library is missing.

## Tests

- Tests use the built-in runner: `node --test`. Put new files in `tests/` named
  `<area>.test.js`.
- **Tests must not touch the real network or the real engines.** Use in-process fake HTTP servers
  on `127.0.0.1` with port `0`, temporary data directories (`fs.mkdtempSync` in `os.tmpdir()`)
  and the `--demo` engines. Clean up servers and temp dirs in `after` / `finally`.
- Cover the failure path as well as the happy path: bad input, engine offline, timeout, missing
  artifact.
- When you change anything in `src/**`, run `npm run build` first, then `npm test` and
  `npm run check`. CI runs the same checks plus an installer exercise, a smoke run of the copied
  single file and a container build.

## Reporting bugs and asking for features

- **Bugs:** open an issue with the bug report form. Include your Node version, operating system,
  whether you ran `--demo` or live, what you expected and what happened. If a real engine was
  involved, say which one and how it was started.
- **Features:** open an issue with the feature request form. Describe the problem before the
  solution. Keep the project's scope in mind: no model weights or GPU management, no cloud
  proxy, no accounts, no branching pipelines.
- **Security problems:** do **not** open a public issue. Follow [SECURITY.md](SECURITY.md) and
  report privately through GitHub Security Advisories.

## Pull requests

1. Keep each pull request focused on one thing. Small diffs get reviewed faster.
2. Match the surrounding code and update docs when behavior, flags, API fields or limits change.
3. If you touched `src/**`, include the rebuilt files from `npm run build`.
4. Run `npm run check` and `npm test`; both must pass.
5. Rebase on the latest `main` before asking for review:
   `git pull --rebase origin main`. Never force-push shared branches.
6. Write commit messages in the imperative mood, optionally with a short scope prefix:
   `fix(server): reject uploads over 20 MB with 413`,
   `feat(engines): add a Kokoro example to the docs`.
7. In the description, say what changed, why, and how you tested it. For UI changes, add a
   screenshot if you can.

CI must be green before a pull request is merged. Maintainers may push small follow-up edits to
keep `main` green, or ask you to split a change.

## License

jackfield is MIT-licensed. By contributing you agree that your contributions are provided under
the same license. See [LICENSE](LICENSE).
