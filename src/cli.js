// jackfield CLI. See docs/SPEC.md §4.
// parseArgs(argv, env) -> config (throws UsageError, exit code 2).
// main(argv, deps) -> Promise<exit code>. Auto-runs only when executed directly.

"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { spawn } = require("node:child_process");

const VERSION = "0.1.0";
const DEFAULT_PORT = 4340;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_DATA = "./jackfield-data";

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
    this.exitCode = 2;
  }
}

const HELP = `jackfield ${VERSION} — plug your local models together.

Usage
  node jackfield.js [options]

Options
  --port <n>          HTTP port, 0 picks a free port        (default ${DEFAULT_PORT}, env JACKFIELD_PORT)
  --host <addr>       Bind address                          (default ${DEFAULT_HOST}, env JACKFIELD_HOST)
  --token <secret>    Shared secret; enforced always when set (env JACKFIELD_TOKEN)
                      Generated automatically when --host is not loopback
  --data <dir>        Data directory for the SQLite file and artifacts
                                                            (default ${DEFAULT_DATA}, env JACKFIELD_DATA)
  --demo              Use the simulated demo engines (no real engines are contacted)
  --open              Open the browser on start
  --no-open           Never open the browser
  -v, --version       Print the version and exit
  -h, --help          Show this help and exit

Examples
  node jackfield.js --demo
  node jackfield.js --data ./my-lab
  JACKFIELD_TOKEN="$(openssl rand -hex 16)" node jackfield.js --host 0.0.0.0   # env, not argv
  ssh -L ${DEFAULT_PORT}:127.0.0.1:${DEFAULT_PORT} you@server   # then open http://127.0.0.1:${DEFAULT_PORT}

How it works
  jackfield does not load models itself. It talks HTTP to the local engines you
  register (Ollama, llama.cpp server, LM Studio, whisper.cpp, a TTS server,
  ComfyUI, AUTOMATIC1111) and chains them into pipelines. With --demo it uses
  built-in simulated engines instead: rule-based text, real WAV tone audio and
  procedural SVG pictures, so every view works without a single model installed.

Security
  jackfield listens on 127.0.0.1 by default. Binding to any other address
  requires a token. The page is plain HTTP: use an SSH tunnel or a TLS reverse
  proxy on untrusted networks. Anyone who can open the page can configure
  engines and run pipelines.
`;

function isLoopbackHost(host) {
  const h = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || h === "::ffff:127.0.0.1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

function parsePort(raw, name) {
  const s = String(raw === undefined || raw === null ? "" : raw).trim();
  if (!/^\d+$/.test(s)) throw new UsageError(`${name} must be a whole number between 0 and 65535, got "${raw}".`);
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 0 || n > 65535) throw new UsageError(`${name} must be between 0 and 65535, got "${raw}".`);
  return n;
}

function parseArgs(argv, env = process.env) {
  const args = Array.isArray(argv) ? argv : [];
  const cfg = {
    port: DEFAULT_PORT,
    host: DEFAULT_HOST,
    token: null,
    dataDir: DEFAULT_DATA,
    demo: false,
    open: null,
    help: false,
    version: false,
    tokenGenerated: false,
  };

  if (env && env.JACKFIELD_PORT !== undefined && env.JACKFIELD_PORT !== "") cfg.port = parsePort(env.JACKFIELD_PORT, "JACKFIELD_PORT");
  if (env && env.JACKFIELD_HOST && String(env.JACKFIELD_HOST).trim()) cfg.host = String(env.JACKFIELD_HOST).trim();
  if (env && env.JACKFIELD_TOKEN) cfg.token = String(env.JACKFIELD_TOKEN);
  if (env && env.JACKFIELD_DATA && String(env.JACKFIELD_DATA).trim()) cfg.dataDir = String(env.JACKFIELD_DATA).trim();

  const takeValue = (flag, i) => {
    if (i + 1 >= args.length) throw new UsageError(`${flag} needs a value.`);
    return args[i + 1];
  };

  for (let i = 0; i < args.length; i++) {
    let arg = args[i];
    let inline = null;
    if (arg.startsWith("--") && arg.includes("=")) {
      const eq = arg.indexOf("=");
      inline = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    const boolFlag = ["--demo", "--open", "--no-open", "--help", "--version", "-h", "-v", "--json"].includes(arg);
    if (inline !== null && boolFlag) throw new UsageError(`${arg} does not take a value.`);
    switch (arg) {
      case "--port":
        cfg.port = parsePort(inline !== null ? inline : takeValue(arg, i++), "--port");
        break;
      case "--host": {
        const v = String(inline !== null ? inline : takeValue(arg, i++)).trim();
        if (!v) throw new UsageError("--host needs an address.");
        cfg.host = v;
        break;
      }
      case "--token": {
        const v = inline !== null ? inline : takeValue(arg, i++);
        if (!String(v).length) throw new UsageError("--token needs a value.");
        cfg.token = String(v);
        break;
      }
      case "--data": {
        const v = String(inline !== null ? inline : takeValue(arg, i++)).trim();
        if (!v) throw new UsageError("--data needs a directory path.");
        cfg.dataDir = v;
        break;
      }
      case "--demo":
        cfg.demo = true;
        break;
      case "--open":
        cfg.open = true;
        break;
      case "--no-open":
        cfg.open = false;
        break;
      case "--version":
      case "-v":
        cfg.version = true;
        break;
      case "--help":
      case "-h":
        cfg.help = true;
        break;
      default:
        if (arg === "--json") throw new UsageError("--json is not a jackfield option. Try --help.");
        if (arg.startsWith("-")) throw new UsageError(`Unknown option: ${arg}`);
        throw new UsageError(`Unexpected argument: ${arg}`);
    }
  }

  cfg.dataDir = path.resolve(cfg.dataDir);
  if (!cfg.token && !isLoopbackHost(cfg.host)) {
    cfg.token = crypto.randomBytes(18).toString("base64url");
    cfg.tokenGenerated = true;
  }
  cfg.bindHost = cfg.host;
  return cfg;
}

function browserCommand(url, platform = process.platform) {
  if (platform === "win32") return { cmd: "cmd", args: ["/c", "start", "", url] };
  if (platform === "darwin") return { cmd: "open", args: [url] };
  return { cmd: "xdg-open", args: [url] };
}

function defaultOpenBrowser(url) {
  try {
    const { cmd, args } = browserCommand(url);
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function shouldOpenBrowser(cfg, env, stdout = process.stdout) {
  if (cfg.open === true) return true;
  if (cfg.open === false) return false;
  if (env && (env.CI || env.JACKFIELD_NO_OPEN)) return false;
  return Boolean(stdout && stdout.isTTY);
}

function publicUrl(cfg, port, withToken) {
  const shownHost = cfg.host === "0.0.0.0" || cfg.host === "::" ? "127.0.0.1" : cfg.host;
  const displayHost = shownHost.includes(":") && !shownHost.startsWith("[") ? `[${shownHost}]` : shownHost;
  const base = `http://${displayHost}:${port}`;
  const showToken = Boolean(withToken && cfg.token && cfg.tokenGenerated);
  return base + (showToken ? `/?token=${encodeURIComponent(cfg.token)}` : "");
}

function formatBanner(cfg, info) {
  // Only an auto-generated token is echoed (once, so the operator can open the page).
  // A token supplied via --token or JACKFIELD_TOKEN is never printed back.
  const showToken = Boolean(cfg.token && cfg.tokenGenerated);
  const lines = [];
  lines.push(`jackfield ${VERSION} — plug your local models together`);
  lines.push(`  local     ${publicUrl(cfg, info.port, true)}`);
  if (showToken) lines.push("            (token generated because the bind address is not loopback; it is shown here once)");
  if (cfg.token && !showToken) lines.push("            (token required: send it as ?token=..., the jf_token cookie, X-Jackfield-Token, or Authorization: Bearer)");
  lines.push(`  bind      ${cfg.host}:${info.port}`);
  lines.push(`  mode      ${cfg.demo ? "demo (simulated engines — no real models are contacted)" : "live"}`);
  lines.push(`  data      ${info.dataDir || cfg.dataDir}`);
  lines.push(`  engines   ${info.enginesSummary || (cfg.demo ? "demo: 4 simulated capabilities" : "registered: 0")}`);
  lines.push(`  security  ${cfg.token ? "token required" : "loopback only (no token needed)"}`);
  lines.push("  no accounts · no telemetry · Ctrl+C to stop");
  return lines.join("\n") + "\n";
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const env = deps.env || process.env;
  const openBrowser = deps.openBrowser || defaultOpenBrowser;

  let cfg;
  try {
    cfg = parseArgs(argv, env);
  } catch (err) {
    if (err instanceof UsageError) {
      stderr.write(`jackfield: ${err.message}\nTry "jackfield --help" for usage.\n`);
      return 2;
    }
    throw err;
  }
  if (cfg.help) {
    stdout.write(HELP);
    return 0;
  }
  if (cfg.version) {
    stdout.write(`jackfield ${VERSION}\n`);
    return 0;
  }

  let serverMod;
  try {
    serverMod = require("./server.js");
  } catch (err) {
    stderr.write(`jackfield: could not load the server module (${err && err.message ? err.message : err}).\n`);
    return 1;
  }

  const rt = serverMod.createJackfield(cfg);
  let info;
  try {
    info = await rt.start();
  } catch (err) {
    const code = err && err.code;
    if (code === "EADDRINUSE") stderr.write(`jackfield: port ${cfg.port} on ${cfg.host} is already in use. Try --port <other>.\n`);
    else if (code === "EACCES") stderr.write(`jackfield: not allowed to bind ${cfg.host}:${cfg.port} (permission denied). Try a port above 1024.\n`);
    else if (code === "EADDRNOTAVAIL") stderr.write(`jackfield: address ${cfg.host} is not available on this machine.\n`);
    else stderr.write(`jackfield: could not start: ${err && err.message ? err.message : err}\n`);
    try {
      await rt.stop();
    } catch {
      // ignore
    }
    return 1;
  }

  stdout.write(formatBanner(cfg, info));
  if (shouldOpenBrowser(cfg, env, stdout)) openBrowser(publicUrl(cfg, info.port, true));

  await new Promise((resolve) => {
    let stopping = false;
    const finish = () => {
      if (stopping) return;
      stopping = true;
      Promise.resolve()
        .then(() => rt.stop())
        .catch(() => {})
        .then(() => resolve());
    };
    if (deps.signals === false) return;
    process.once("SIGINT", finish);
    process.once("SIGTERM", finish);
    if (rt.closed && typeof rt.closed.then === "function") rt.closed.then(finish);
  });
  return 0;
}

module.exports = {
  VERSION,
  HELP,
  DEFAULT_PORT,
  DEFAULT_HOST,
  DEFAULT_DATA,
  UsageError,
  parseArgs,
  isLoopbackHost,
  shouldOpenBrowser,
  publicUrl,
  formatBanner,
  browserCommand,
  main,
};

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => {
      if (typeof code === "number" && code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`jackfield: ${err && err.stack ? err.stack : err}\n`);
      process.exitCode = 1;
    });
}
