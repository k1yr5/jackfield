/* jackfield web UI — classic script (defer), zero dependencies, ES2019-safe syntax.
   Talks to the JSON API described in docs/SPEC.md §8 and follows the DOM contract in §9. */
(function () {
  "use strict";

  var STEP_TYPES = ["llm", "stt", "tts", "image", "template", "output"];
  var INPUT_TYPES = ["text", "audio", "image"];
  var MAX_INPUTS = 8;
  var MAX_STEPS = 16;
  var MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
  var MAX_RUNS_SHOWN = 50;
  var SVG_NS = "http://www.w3.org/2000/svg";

  var TYPE_INFO = {
    llm: { label: "LLM", full: "Language model", colour: "#E4572E", cap: "llm" },
    stt: { label: "STT", full: "Speech to text", colour: "#1E7F78", cap: "stt" },
    tts: { label: "TTS", full: "Text to speech", colour: "#D9A21B", cap: "tts" },
    image: { label: "Image", full: "Image", colour: "#4C7FB8", cap: "image" },
    template: { label: "Template", full: "Template", colour: "#8A8377", cap: null },
    output: { label: "Output", full: "Output", colour: "#1C1B18", cap: null }
  };

  var DEFAULT_STEP_TITLE = {
    llm: "Language model",
    stt: "Transcribe",
    tts: "Read aloud",
    image: "Paint the picture",
    template: "Template",
    output: "Output"
  };

  var KINDS = {
    ollama: { label: "Ollama", option: "Ollama — language model", caps: ["llm"], defaultUrl: "http://127.0.0.1:11434" },
    openai: { label: "OpenAI-compatible", option: "OpenAI-compatible — language model", caps: ["llm"], defaultUrl: "http://127.0.0.1:8080" },
    stt: { label: "Speech to text", option: "Speech to text — whisper server", caps: ["stt"], defaultUrl: "http://127.0.0.1:8178" },
    tts: { label: "Text to speech", option: "Text to speech — Kokoro / openedai-speech", caps: ["tts"], defaultUrl: "http://127.0.0.1:8880" },
    comfyui: { label: "ComfyUI", option: "ComfyUI — image", caps: ["image"], defaultUrl: "http://127.0.0.1:8188" },
    a1111: { label: "AUTOMATIC1111 / Forge", option: "AUTOMATIC1111 / Forge — image", caps: ["image"], defaultUrl: "http://127.0.0.1:7860" },
    demo: { label: "Demo", option: "Demo — simulated, no server needed", caps: ["llm", "stt", "tts", "image"], defaultUrl: "" }
  };

  var DEMO_MODEL = { llm: "demo-text-1", stt: "demo-whisper-1", tts: "demo-speech-1", image: "demo-canvas-1" };

  var RUN_STATUS = { queued: "Queued", running: "Running", succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled" };
  var STEP_STATUS = { pending: "Pending", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled", skipped: "Skipped" };
  var STEP_GLYPH = { pending: "○", running: "●", done: "✓", failed: "✕", cancelled: "–", skipped: "–" };

  var VIEW_IDS = { desk: "view-desk", pipelines: "view-pipelines", editor: "view-editor", runs: "view-runs", engines: "view-engines", api: "view-api" };

  var MIME_BY_EXT = {
    wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", oga: "audio/ogg", flac: "audio/flac", webm: "audio/webm", aac: "audio/aac",
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml"
  };
  var IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"];

  // ------------------------------------------------------------------ state

  var state = {
    meta: { name: "jackfield", version: "", mode: "live", demo: false },
    engines: [],
    pipelines: [],
    runs: [],
    loaded: false,
    loadError: null,
    streamMode: null
  };

  var currentRoute = { name: "desk" };
  var els = {};
  var stream = { es: null, connected: false, everConnected: false, retry: 0, timer: null };
  var runCache = {};
  var runCacheOrder = [];
  var detailState = { id: null, token: 0, cancelBusy: false };
  var pendingPrefill = null;
  var focusRunFor = null;
  var loadSeq = 0;
  var toastTimer = null;
  var toastCarryHash = null;

  var editor = {
    key: null,
    id: null,
    draft: false,
    pipeline: null,
    meta: { builtin: false, updatedAt: null, createdAt: null },
    dirty: false,
    savedSig: "",
    prefill: {},
    uploads: {},
    uploadBusy: {},
    tracked: {},
    lastRun: null,
    pending: {},
    loadSeq: 0
  };

  // ------------------------------------------------------------------ tiny helpers

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function str(value, fallback) {
    return value === undefined || value === null ? fallback : String(value);
  }

  function num(value, fallback) {
    if (value === undefined || value === null || value === "") return fallback;
    var n = Number(value);
    return isFinite(n) ? n : fallback;
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, "&#96;").replace(/\r/g, "&#13;").replace(/\n/g, "&#10;");
  }

  function applyOpts(node, opts) {
    Object.keys(opts).forEach(function (k) {
      var v = opts[k];
      if (v === undefined || v === null || v === false) return;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = String(v);
      else if (k === "value") node.value = v;
      else if (k === "checked") node.checked = true;
      else if (k === "disabled") node.disabled = true;
      else if (k === "selected") node.selected = true;
      else if (k === "dataset") {
        Object.keys(v).forEach(function (d) {
          if (v[d] !== undefined && v[d] !== null) node.dataset[d] = String(v[d]);
        });
      } else if (k === "on") {
        Object.keys(v).forEach(function (evName) {
          if (typeof v[evName] === "function") node.addEventListener(evName, v[evName]);
        });
      } else if (k === "attrs") {
        Object.keys(v).forEach(function (a) {
          var av = v[a];
          if (av === undefined || av === null || av === false) return;
          node.setAttribute(a, av === true ? "" : String(av));
        });
      } else {
        node.setAttribute(k, v === true ? "" : String(v));
      }
    });
  }

  function appendChildren(parent, children) {
    if (children === undefined || children === null || children === false) return parent;
    if (Array.isArray(children)) {
      for (var i = 0; i < children.length; i++) appendChildren(parent, children[i]);
      return parent;
    }
    if (children.nodeType) {
      parent.appendChild(children);
      return parent;
    }
    parent.appendChild(document.createTextNode(String(children)));
    return parent;
  }

  function mk(tag, opts, children) {
    var node = document.createElement(tag);
    if (opts) applyOpts(node, opts);
    appendChildren(node, children);
    return node;
  }

  function svgNode(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        node.setAttribute(k, String(attrs[k]));
      });
    }
    return node;
  }

  function clear(node) {
    if (node) node.replaceChildren();
  }

  function setPlaceholder(container, text) {
    if (!container) return;
    container.replaceChildren(mk("p", { class: "placeholder", text: text }));
  }

  function findPipeline(id) {
    for (var i = 0; i < state.pipelines.length; i++) {
      if (state.pipelines[i].id === id) return state.pipelines[i];
    }
    return null;
  }

  function countOnline() {
    var n = 0;
    state.engines.forEach(function (e) {
      if (e && e.status && e.status.online) n += 1;
    });
    return n;
  }

  function capsOfKind(kind) {
    var info = KINDS[kind];
    return info ? info.caps : [];
  }

  function kindLabel(kind) {
    var info = KINDS[kind];
    return info ? info.label : kind ? String(kind) : "Engine";
  }

  function isEngineObject(val) {
    return val !== null && typeof val === "object";
  }

  function engineUsedText(step) {
    var parts = [];
    if (step.engine) {
      if (isEngineObject(step.engine)) {
        var nm = step.engine.name || step.engine.kind || "";
        if (nm) parts.push(hasOwn(KINDS, nm) ? kindLabel(nm) : String(nm));
      } else {
        parts.push(hasOwn(KINDS, step.engine) ? kindLabel(step.engine) : String(step.engine));
      }
    }
    if (step.model) parts.push(String(step.model));
    return parts.length ? parts.join(" · ") : "No engine";
  }

  // ------------------------------------------------------------------ formatting

  function parseDate(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    return isNaN(d.getTime()) ? null : d;
  }

  function timeAgo(iso) {
    var d = parseDate(iso);
    if (!d) return "just now";
    var diff = Date.now() - d.getTime();
    if (diff < 0) diff = 0;
    var sec = Math.round(diff / 1000);
    if (sec < 5) return "just now";
    if (sec < 60) return sec + "s ago";
    var min = Math.floor(sec / 60);
    if (min < 60) return min + "m ago";
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + "h ago";
    var day = Math.floor(hr / 24);
    if (day < 7) return day + "d ago";
    return shortDate(d);
  }

  function shortDate(d) {
    try {
      return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    } catch (e) {
      return d.toISOString().slice(0, 10);
    }
  }

  function fmtDateTime(iso) {
    var d = parseDate(iso);
    if (!d) return "";
    try {
      return d.toLocaleString();
    } catch (e) {
      return d.toISOString();
    }
  }

  function fmtDuration(ms) {
    if (typeof ms !== "number" || !isFinite(ms) || ms < 0) return "";
    if (ms < 1000) return Math.round(ms) + " ms";
    var s = ms / 1000;
    if (s < 60) return (s < 10 ? s.toFixed(2) : s.toFixed(1)) + " s";
    var m = Math.floor(s / 60);
    var rem = Math.round(s - m * 60);
    if (rem === 60) {
      m += 1;
      rem = 0;
    }
    return m + "m " + (rem < 10 ? "0" : "") + rem + "s";
  }

  function fmtKB(bytes) {
    var n = Number(bytes);
    if (!isFinite(n) || n < 0) return "0 KB";
    var kb = n / 1024;
    if (kb < 10) return (Math.max(0.1, Math.round(kb * 10) / 10)).toFixed(1) + " KB";
    return Math.round(kb) + " KB";
  }

  function fmtClock(ms) {
    if (typeof ms !== "number" || !isFinite(ms) || ms < 0) return "";
    if (ms < 60000) return (ms / 1000).toFixed(1) + " s";
    return Math.floor(ms / 60000) + "m " + Math.round((ms % 60000) / 1000) + "s";
  }

  // ------------------------------------------------------------------ HTTP

  function request(method, path, body, opts) {
    opts = opts || {};
    var init = { method: method, headers: { Accept: "application/json" }, credentials: "same-origin", cache: "no-store" };
    if (hasOwn(opts, "rawBody")) {
      init.body = opts.rawBody;
      if (opts.contentType) init.headers["Content-Type"] = opts.contentType;
    } else if (body !== undefined && body !== null) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    return fetch(path, init).then(
      function (res) {
        var ct = res.headers.get("content-type") || "";
        var parse;
        if (ct.indexOf("application/json") >= 0) {
          parse = res.json().catch(function () {
            return null;
          });
        } else {
          parse = res.text().then(
            function (t) {
              return { error: t };
            },
            function () {
              return null;
            }
          );
        }
        return parse.then(function (data) {
          if (!res.ok) {
            var msg = data && data.error ? String(data.error) : "Request failed (HTTP " + res.status + ").";
            if (res.status === 401) msg = "Not signed in. Reload the page and enter the token again.";
            var err = new Error(msg);
            err.status = res.status;
            err.data = data;
            throw err;
          }
          return data;
        });
      },
      function () {
        var e = new Error("Could not reach jackfield. Check that the server is still running.");
        e.network = true;
        throw e;
      }
    );
  }

  function apiGet(path) {
    return request("GET", path);
  }

  function apiSend(method, path, body) {
    return request(method, path, body);
  }

  // ------------------------------------------------------------------ UI helpers

  function clearToast() {
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = null;
    if (els.toast) {
      els.toast.textContent = "";
      els.toast.className = "toast";
    }
  }

  function toast(message, kind) {
    if (!els.toast) return;
    if (toastTimer) clearTimeout(toastTimer);
    var cls = "toast";
    if (kind === "error") cls += " is-error";
    else if (kind === "ok") cls += " is-ok";
    else if (kind === "warn") cls += " is-warn";
    els.toast.className = cls + " is-visible";
    els.toast.textContent = String(message);
    toastTimer = setTimeout(function () {
      toastTimer = null;
      if (els.toast) {
        els.toast.textContent = "";
        els.toast.className = "toast";
      }
    }, kind === "error" || kind === "warn" ? 6500 : 4000);
  }

  // Confirmation toasts that accompany a route change (created, duplicated, deleted).
  function toastForRoute(hash, message, kind) {
    toastCarryHash = hash;
    toast(message, kind);
  }

  function setBtnBusy(btn, busy, busyLabel) {
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.idleLabel) btn.dataset.idleLabel = btn.textContent;
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
      if (busyLabel) btn.textContent = busyLabel;
    } else {
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
      if (btn.dataset.idleLabel) {
        btn.textContent = btn.dataset.idleLabel;
        delete btn.dataset.idleLabel;
      }
    }
  }

  function copyText(text, okMessage) {
    var value = String(text === undefined || text === null ? "" : text);
    function done() {
      toast(okMessage || "Copied to clipboard.", "ok");
    }
    function fallback() {
      var ok = false;
      var ta = document.createElement("textarea");
      ta.value = value;
      ta.setAttribute("readonly", "true");
      ta.className = "clipboard-helper";
      ta.setAttribute("aria-hidden", "true");
      ta.setAttribute("tabindex", "-1");
      document.body.appendChild(ta);
      try {
        ta.select();
        ok = document.execCommand("copy");
      } catch (e) {
        ok = false;
      }
      if (ta.parentNode) ta.parentNode.removeChild(ta);
      if (ok) done();
      else toast("Copy failed — select the text and copy it by hand.", "error");
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(value).then(done, fallback);
    } else {
      fallback();
    }
  }

  function statusBadge(status, kind) {
    var map = kind === "step" ? STEP_STATUS : RUN_STATUS;
    var s = hasOwn(map, status) ? status : kind === "step" ? "pending" : "queued";
    return mk("span", { class: "status-badge status-" + s, attrs: { "data-status": s } }, [
      mk("span", { class: "status-dot", attrs: { "aria-hidden": "true" } }),
      document.createTextNode(map[s])
    ]);
  }

  function statusText(status, kind) {
    var map = kind === "step" ? STEP_STATUS : RUN_STATUS;
    return hasOwn(map, status) ? map[status] : String(status || "");
  }

  function jackDot(type) {
    return mk("span", { class: "jack jack-" + type, attrs: { "aria-hidden": "true" } });
  }

  function typeBadge(type) {
    var info = TYPE_INFO[type] || TYPE_INFO.template;
    return mk("span", { class: "type-badge type-" + type, attrs: { title: info.full } }, [jackDot(type), document.createTextNode(info.label)]);
  }

  function stepChip(step) {
    var info = TYPE_INFO[step.type] || TYPE_INFO.template;
    return mk(
      "span",
      { class: "step-chip type-" + step.type, attrs: { title: step.title ? step.title + " (" + info.full + ")" : info.full } },
      [jackDot(step.type), document.createTextNode(info.label)]
    );
  }

  function cableEl(colour) {
    var stroke = colour || "#4C7FB8";
    var svg = svgNode("svg", { class: "cable-svg", viewBox: "0 0 200 40", width: "200", height: "40", "aria-hidden": "true", focusable: "false" });
    svg.appendChild(svgNode("path", { class: "cable-line", d: "M100 3 C 30 14, 170 26, 100 37", fill: "none", stroke: stroke, "stroke-width": "3", "stroke-linecap": "round" }));
    svg.appendChild(svgNode("circle", { class: "cable-plug", cx: "100", cy: "4", r: "4.5", fill: stroke, stroke: "#1C1B18", "stroke-width": "1.5" }));
    svg.appendChild(svgNode("circle", { class: "cable-plug", cx: "100", cy: "36", r: "4.5", fill: stroke, stroke: "#1C1B18", "stroke-width": "1.5" }));
    return mk("div", { class: "step-connector cable-connector", attrs: { "aria-hidden": "true" } }, svg);
  }

  function agoSpan(iso, prefix) {
    return mk("span", { dataset: { ago: iso || "" }, attrs: { title: fmtDateTime(iso) }, text: (prefix || "") + timeAgo(iso) });
  }

  // ------------------------------------------------------------------ SSE + state loading

  function connectStream() {
    if (stream.timer) {
      clearTimeout(stream.timer);
      stream.timer = null;
    }
    if (stream.es) {
      try {
        stream.es.close();
      } catch (e) {
        /* ignore */
      }
      stream.es = null;
    }
    if (typeof EventSource === "undefined") {
      setConnected(false);
      return;
    }
    var es;
    try {
      es = new EventSource("/api/stream");
    } catch (e) {
      setConnected(false);
      scheduleReconnect();
      return;
    }
    stream.es = es;
    es.addEventListener("hello", function (ev) {
      if (stream.es !== es) return;
      var data = null;
      try {
        data = JSON.parse(ev.data);
      } catch (e) {
        data = null;
      }
      var wasEver = stream.everConnected;
      stream.connected = true;
      stream.everConnected = true;
      stream.retry = 0;
      if (stream.timer) {
        clearTimeout(stream.timer);
        stream.timer = null;
      }
      var banner = els.connBanner;
      if (banner) banner.hidden = true;
      if (data && data.mode) {
        state.streamMode = data.mode === "demo" ? "demo" : "live";
        if (!state.loaded) {
          state.meta.mode = state.streamMode;
          state.meta.demo = state.streamMode === "demo";
        }
      }
      if (data && data.version && !state.meta.version) state.meta.version = String(data.version);
      renderChrome();
      if (wasEver || !state.loaded) loadState({ silent: true, quiet: true, reason: "stream" });
    });
    es.addEventListener("run", function (ev) {
      if (stream.es !== es) return;
      var run = null;
      try {
        run = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      if (run && run.id) onRunEvent(run);
    });
    es.onopen = function () {
      if (stream.es !== es) return;
      stream.connected = true;
      if (els.connBanner) els.connBanner.hidden = true;
    };
    es.onerror = function () {
      if (stream.es !== es) return;
      setConnected(false);
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    if (stream.timer) return;
    if (stream.es) {
      try {
        stream.es.close();
      } catch (e) {
        /* ignore */
      }
      stream.es = null;
    }
    var delay = Math.min(15000, 1000 * Math.pow(2, Math.min(stream.retry, 4)));
    stream.retry += 1;
    stream.timer = setTimeout(function () {
      stream.timer = null;
      connectStream();
    }, delay);
  }

  function setConnected(ok) {
    stream.connected = ok;
    if (els.connBanner) els.connBanner.hidden = ok ? true : false;
  }

  function applyState(data) {
    if (!data || typeof data !== "object") return;
    var meta = data.meta && typeof data.meta === "object" ? data.meta : {};
    state.meta = {
      name: str(meta.name, "jackfield"),
      version: str(meta.version, ""),
      mode: meta.mode === "demo" ? "demo" : "live",
      demo: meta.demo === true || meta.mode === "demo"
    };
    state.engines = Array.isArray(data.engines) ? data.engines : [];
    state.pipelines = Array.isArray(data.pipelines) ? data.pipelines : [];
    state.runs = Array.isArray(data.runs) ? data.runs.slice(0, MAX_RUNS_SHOWN) : [];
    state.loaded = true;
    state.loadError = null;
  }

  function loadState(opts) {
    opts = opts || {};
    var seq = ++loadSeq;
    return apiGet("/api/state").then(
      function (data) {
        if (seq !== loadSeq) return data;
        var first = !state.loaded;
        applyState(data);
        renderChrome();
        onStateLoaded(opts, first);
        return data;
      },
      function (err) {
        if (seq !== loadSeq) return null;
        state.loadError = err && err.message ? err.message : "Could not load state.";
        if (!state.loaded) {
          if (!opts.silent) setConnected(false);
          renderChrome();
        }
        if (!opts.quiet) toast(state.loadError, "error");
        return null;
      }
    );
  }

  function onStateLoaded(opts, firstLoad) {
    var route = currentRoute || { name: "desk" };
    if (route.name === "desk") renderDesk();
    else if (route.name === "pipelines") renderPipelines();
    else if (route.name === "runs") {
      if (!route.id && selectNewestRun()) return;
      renderRunsList(route.id || null);
    }
    else if (route.name === "engines") renderEngines();
    else if (route.name === "api") renderApi();
    else if (route.name === "editor") {
      var wantKey = route.id === "new" ? "__new__" : route.id;
      // An editor opened before /api/state landed rendered its step cards in live mode
      // (no engines yet), so the engine hints and selects need one refresh now that
      // mode and engine statuses are known.
      if (firstLoad && editor.pipeline && editor.key === wantKey && !editor.dirty) renderSteps();
      if (editor.pipeline && editor.key === wantKey && !editor.dirty && !editor.draft && editor.id) {
        var fresh = findPipeline(editor.id);
        if (fresh) {
          var sameBody = JSON.stringify(normalizePipeline(fresh)) === JSON.stringify(editor.pipeline);
          var sameMeta = editor.meta && editor.meta.updatedAt === (fresh.updatedAt || null) && Boolean(editor.meta.builtin) === Boolean(fresh.builtin);
          if (!sameBody || !sameMeta) {
            setEditorFromPipeline(fresh, { keepRun: true });
            pruneEditorValues();
            renderEditor();
          }
        }
      }
      if (editor.pipeline && editor.key === wantKey && editor.id) seedEditorLastRun(editor.id);
    }
  }

  // ------------------------------------------------------------------ routing + chrome

  function parseRoute() {
    var raw = String(location.hash || "");
    if (!raw || raw === "#" || raw === "#/") return { name: "desk" };
    if (raw.indexOf("#/") !== 0) return null;
    var path = raw.slice(2);
    var qi = path.indexOf("?");
    if (qi >= 0) path = path.slice(0, qi);
    var segs = path
      .split("/")
      .filter(function (s) {
        return s.length > 0;
      })
      .map(function (s) {
        try {
          return decodeURIComponent(s);
        } catch (e) {
          return s;
        }
      });
    var head = segs[0] || "desk";
    if (head === "desk") return { name: "desk" };
    if (head === "pipelines") return segs[1] ? { name: "editor", id: segs[1] } : { name: "pipelines" };
    if (head === "runs") return segs[1] ? { name: "runs", id: segs[1] } : { name: "runs" };
    if (head === "engines") return { name: "engines" };
    if (head === "api") return { name: "api" };
    return { name: "unknown" };
  }

  function renderChrome() {
    var route = currentRoute || { name: "desk" };
    var viewKey = hasOwn(VIEW_IDS, route.name) ? route.name : "desk";
    var navView = route.name === "editor" ? "pipelines" : route.name === "runs" ? "runs" : viewKey;
    Object.keys(VIEW_IDS).forEach(function (key) {
      var section = document.getElementById(VIEW_IDS[key]);
      if (section) section.hidden = key !== viewKey;
    });
    var links = document.querySelectorAll("#nav a[data-view]");
    for (var i = 0; i < links.length; i++) {
      if (links[i].getAttribute("data-view") === navView) links[i].setAttribute("aria-current", "page");
      else links[i].removeAttribute("aria-current");
    }
    var titles = { desk: "Desk", pipelines: "Pipelines", editor: "Editor", runs: route.id ? "Run" : "Runs", engines: "Engines", api: "API" };
    document.title = "jackfield · " + (titles[route.name] || "Desk");
    var mode = state.loaded ? state.meta.mode : state.streamMode || state.meta.mode || "live";
    if (els.modeChip) {
      els.modeChip.textContent = "mode: " + (mode === "demo" ? "demo" : "live");
      els.modeChip.setAttribute("data-mode", mode === "demo" ? "demo" : "live");
    }
    if (els.enginePill) els.enginePill.textContent = "engines: " + countOnline() + "/" + state.engines.length;
  }

  function handleRoute(initial) {
    var route = parseRoute();
    if (route === null) return;
    if (route.name === "unknown") {
      location.replace("#/desk");
      return;
    }
    var keepToast = !!toastTimer && toastCarryHash !== null && toastCarryHash === location.hash;
    toastCarryHash = null;
    if (toastTimer && !keepToast) clearToast();
    if (pendingPrefill && !(route.name === "editor" && route.id === pendingPrefill.pipelineId)) pendingPrefill = null;
    if (focusRunFor && !(route.name === "editor" && route.id === focusRunFor)) focusRunFor = null;
    var leavingEditor = currentRoute && currentRoute.name === "editor" && route.name !== "editor";
    currentRoute = route;
    if (leavingEditor) resetRunStatus();
    if (!initial) {
      try {
        window.scrollTo(0, 0);
      } catch (e) {
        /* ignore */
      }
    }
    renderChrome();
    if (route.name === "desk") renderDesk();
    else if (route.name === "pipelines") renderPipelines();
    else if (route.name === "editor") enterEditor(route.id);
    else if (route.name === "runs") {
      if (route.id) {
        openRun(route.id);
        renderRunsList(route.id);
        refreshRuns();
      } else if (selectNewestRun()) {
        return;
      } else {
        closeRunDetail();
        renderRunsList(null);
        refreshRuns();
      }
    } else if (route.name === "engines") renderEngines();
    else if (route.name === "api") renderApi();
  }

  // ------------------------------------------------------------------ DESK

  function updateStats() {
    if (!state.loaded) return;
    if (els.statEngines) els.statEngines.textContent = countOnline() + "/" + state.engines.length;
    if (els.statPipelines) els.statPipelines.textContent = String(state.pipelines.length);
    if (els.statRuns) els.statRuns.textContent = String(state.runs.length);
  }

  function renderDesk() {
    if (!state.loaded) return;
    var online = countOnline();
    var total = state.engines.length;
    if (els.deskSub) {
      if (state.meta.demo) {
        els.deskSub.textContent = "Simulated engines are on. Every pipeline runs without a model installed.";
      } else if (total === 0) {
        els.deskSub.textContent = "0 of 0 engines online. Register a local engine under Engines to start running pipelines, or try the workbench with simulated engines.";
      } else {
        els.deskSub.textContent = online + " of " + total + " " + (total === 1 ? "engine" : "engines") + " online. Chain language, speech and image models into short pipelines, then run them from this page or from the HTTP API.";
      }
    }
    updateStats();
    renderQuickPipelines();
    renderDeskEngines();
    renderDeskRecent();
  }

  function renderQuickPipelines() {
    if (!els.quickPipelines) return;
    var starters = state.pipelines.filter(function (p) {
      return p.builtin;
    });
    if (!starters.length) starters = state.pipelines.slice(0, 6);
    starters = starters.slice(0, 6);
    clear(els.quickPipelines);
    if (els.quickEmpty) els.quickEmpty.hidden = starters.length > 0;
    if (!starters.length) return;
    starters.forEach(function (raw) {
      var p = normalizePipeline(raw);
      var form = mk("form", { class: "quick-form", attrs: { novalidate: "novalidate", "aria-label": "Quick run for " + (p.name || "pipeline") } });
      var fields = mk("div", { class: "quick-fields" });
      if (!p.inputs.length) {
        fields.appendChild(mk("p", { class: "hint", text: "No inputs needed." }));
      }
      p.inputs.forEach(function (inp) {
        var fid = "quick-" + raw.id + "-" + inp.key;
        if (inp.type === "text") {
          var f = mk("div", { class: "ui-field" });
          var label = mk("label", { class: "field-caption", attrs: { for: fid }, text: (inp.label || inp.key) + (inp.required ? " *" : "") });
          if (!inp.required) label.appendChild(mk("span", { class: "optional", text: " optional" }));
          // A hint longer than a short field is worth wrapping: single-line inputs clip it at narrow widths,
          // so use a two-row textarea for long defaults or placeholders (36+ chars).
          var long = String(inp.default || "").length > 90 || String(inp.default || "").indexOf("\n") >= 0 || String(inp.placeholder || "").length >= 36;
          var control;
          if (long) {
            control = mk("textarea", { id: fid, class: "quick-input", rows: "2", maxlength: "20000", placeholder: inp.placeholder || "", value: inp.default || "", dataset: { quickKey: inp.key } });
          } else {
            control = mk("input", { id: fid, class: "quick-input", type: "text", maxlength: "20000", autocomplete: "off", placeholder: inp.placeholder || "", value: inp.default || "", dataset: { quickKey: inp.key } });
          }
          if (inp.required) control.setAttribute("aria-required", "true");
          f.appendChild(label);
          f.appendChild(control);
          fields.appendChild(f);
        } else {
          fields.appendChild(
            mk("div", { class: "ui-field" }, [
              mk("span", { class: "field-caption", text: (inp.label || inp.key) + (inp.required ? " *" : "") }),
              mk("span", { class: "hint quick-note", text: inp.type === "audio" ? "Audio file — upload it in the editor." : "Image file — upload it in the editor." })
            ])
          );
        }
      });
      form.appendChild(fields);
      form.appendChild(
        mk("div", { class: "quick-actions" }, [
          mk("button", { type: "submit", class: "btn btn-primary btn-small", text: "Run", attrs: { "aria-label": "Run " + p.name, title: "Opens the editor with these inputs filled in" } }),
          mk("a", { class: "btn btn-small", href: "#/pipelines/" + encodeURIComponent(raw.id), text: "Edit", attrs: { "aria-label": "Edit " + p.name } })
        ])
      );
      form.appendChild(mk("p", { class: "hint quick-hint", text: "Run opens the editor with these inputs filled in." }));
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var values = {};
        var controls = form.querySelectorAll("[data-quick-key]");
        for (var i = 0; i < controls.length; i++) values[controls[i].getAttribute("data-quick-key")] = controls[i].value;
        pendingPrefill = { pipelineId: raw.id, values: values };
        focusRunFor = raw.id;
        location.hash = "#/pipelines/" + encodeURIComponent(raw.id);
      });
      var card = mk("article", { class: "quick-card", dataset: { pipelineId: raw.id } }, [
        mk("div", { class: "quick-head" }, [
          mk("h3", { class: "quick-title", text: p.name || "Untitled pipeline" }),
          p.description ? mk("p", { class: "quick-desc", text: p.description }) : null,
          mk("div", { class: "quick-flow" }, p.steps.map(stepChip))
        ]),
        form
      ]);
      els.quickPipelines.appendChild(card);
    });
  }

  function renderDeskEngines() {
    if (!els.deskEngines) return;
    clear(els.deskEngines);
    if (!state.engines.length) {
      els.deskEngines.appendChild(mk("p", { class: "placeholder", text: "No engines registered yet. Open Engines to add one or scan this machine." }));
      return;
    }
    state.engines.forEach(function (e) {
      var st = e.status || {};
      var online = Boolean(st.online);
      var row = mk("div", { class: "desk-engine-row" });
      row.appendChild(mk("span", { class: "led " + (online ? "online" : "offline"), attrs: { role: "img", "aria-label": online ? "Online" : "Offline", title: online ? "Online" : "Offline" } }));
      row.appendChild(mk("span", { class: "engine-name", text: e.name || kindLabel(e.kind) }));
      row.appendChild(mk("span", { class: "engine-kind", text: kindLabel(e.kind) }));
      var models = mk("span", { class: "engine-models" });
      var list = modelIdsOf(st);
      if (list.length) {
        list.slice(0, 4).forEach(function (id) {
          models.appendChild(mk("span", { class: "model-chip", text: id }));
        });
        if (list.length > 4) models.appendChild(mk("span", { class: "hint", text: "+" + (list.length - 4) + " more" }));
      } else {
        models.appendChild(mk("span", { class: "hint", text: online ? "No models listed" : "No models reported" }));
      }
      row.appendChild(models);
      els.deskEngines.appendChild(row);
    });
  }

  function modelIdsOf(status) {
    var out = [];
    var models = status && Array.isArray(status.models) ? status.models : [];
    models.forEach(function (m) {
      var id = m && typeof m === "object" ? m.id || m.name : m;
      if (id !== undefined && id !== null && String(id)) out.push(String(id));
    });
    return out;
  }

  function runRow(run, isActive, extraClass) {
    var status = hasOwn(RUN_STATUS, run.status) ? run.status : "queued";
    var cls = "run-row status-" + status + (isActive ? " is-active" : "") + (extraClass ? " " + extraClass : "");
    var row = mk("a", { class: cls, href: "#/runs/" + encodeURIComponent(run.id), dataset: { runId: run.id }, attrs: { "data-status": status } });
    if (isActive) row.setAttribute("aria-current", "true");
    var top = mk("div", { class: "run-row-top" }, [statusBadge(run.status, "run"), mk("span", { class: "run-name", text: run.pipelineName || "Untitled pipeline" })]);
    var meta = mk("div", { class: "run-row-meta" }, [agoSpan(run.createdAt)]);
    if (typeof run.durationMs === "number" && isFinite(run.durationMs)) {
      meta.appendChild(mk("span", { text: " · " }));
      meta.appendChild(mk("span", { class: "run-duration", text: fmtDuration(run.durationMs) }));
    } else if (status === "running" || status === "queued") {
      meta.appendChild(mk("span", { text: " · " }));
      meta.appendChild(mk("span", { class: "run-duration", text: "in progress" }));
    }
    var preview = run.inputPreview ? String(run.inputPreview) : "No text input";
    if (run.outputPreview) preview += " → " + String(run.outputPreview);
    row.appendChild(
      mk("div", { class: "run-row-main" }, [top, mk("p", { class: "run-preview", text: preview }), meta])
    );
    return row;
  }

  function renderDeskRecent() {
    if (!els.recentRuns) return;
    var runs = state.runs.slice(0, 5);
    clear(els.recentRuns);
    if (els.recentEmpty) els.recentEmpty.hidden = runs.length > 0;
    runs.forEach(function (r) {
      els.recentRuns.appendChild(runRow(r, false, "recent-run-row"));
    });
  }

  // ------------------------------------------------------------------ normalization helpers

  function normalizeStep(raw, index) {
    var src = raw && typeof raw === "object" ? raw : {};
    var type = STEP_TYPES.indexOf(src.type) >= 0 ? src.type : "llm";
    var s = {
      id: typeof src.id === "string" && src.id ? src.id : "step" + (index + 1),
      type: type,
      title: str(src.title, ""),
      engine: str(src.engine, ""),
      model: str(src.model, "")
    };
    if (type === "llm") {
      s.system = str(src.system, "");
      s.prompt = str(src.prompt, "{{prev}}");
      s.temperature = num(src.temperature, 0.7);
      s.maxTokens = num(src.maxTokens, 1024);
    } else if (type === "stt") {
      s.audio = str(src.audio, "{{prev}}");
      s.language = str(src.language, "");
    } else if (type === "tts") {
      s.text = str(src.text, "{{prev}}");
      s.voice = str(src.voice, "");
    } else if (type === "image") {
      s.prompt = str(src.prompt, "{{prev}}");
      s.negative = str(src.negative, "");
      s.width = num(src.width, 768);
      s.height = num(src.height, 512);
      s.steps = num(src.steps, 20);
      s.seed = num(src.seed, -1);
      s.workflowJson = str(src.workflowJson, "");
    } else if (type === "template") {
      s.template = str(src.template, "");
    } else if (type === "output") {
      s.value = str(src.value, "{{prev}}");
    }
    return s;
  }

  function normalizePipeline(raw) {
    var src = raw && typeof raw === "object" ? raw : {};
    var inputs = Array.isArray(src.inputs)
      ? src.inputs.map(function (it, i) {
          var item = it && typeof it === "object" ? it : {};
          var type = INPUT_TYPES.indexOf(item.type) >= 0 ? item.type : "text";
          return {
            key: str(item.key, "input" + (i + 1)),
            label: str(item.label, ""),
            type: type,
            required: item.required === undefined ? true : Boolean(item.required),
            placeholder: str(item.placeholder, ""),
            default: type === "text" ? str(item.default, "") : ""
          };
        })
      : [];
    var steps = Array.isArray(src.steps) ? src.steps.map(normalizeStep) : [];
    return { name: str(src.name, ""), description: str(src.description, ""), inputs: inputs, steps: steps };
  }

  function newStep(type) {
    var s = { id: type, type: type, title: DEFAULT_STEP_TITLE[type] || "Step", engine: "", model: "" };
    if (type === "llm") {
      s.system = "You are a helpful, concise assistant.";
      s.prompt = "{{prev}}";
      s.temperature = 0.7;
      s.maxTokens = 1024;
    } else if (type === "stt") {
      s.audio = "{{prev}}";
      s.language = "";
    } else if (type === "tts") {
      s.text = "{{prev}}";
      s.voice = "";
    } else if (type === "image") {
      s.prompt = "{{prev}}";
      s.negative = "";
      s.width = 768;
      s.height = 512;
      s.steps = 20;
      s.seed = -1;
      s.workflowJson = "";
    } else if (type === "template") {
      s.template = "";
    } else if (type === "output") {
      s.value = "{{prev}}";
    }
    return s;
  }

  function draftPipeline() {
    var p = {
      name: "",
      description: "",
      inputs: [{ key: "topic", label: "Topic", type: "text", required: true, placeholder: "What should this pipeline work on?", default: "" }],
      steps: [newStep("llm"), newStep("output")]
    };
    return p;
  }

  // ------------------------------------------------------------------ PIPELINES list

  function lastRunFor(pipelineId) {
    for (var i = 0; i < state.runs.length; i++) {
      if (state.runs[i].pipelineId === pipelineId) return state.runs[i];
    }
    return null;
  }

  function renderPipelines() {
    if (!els.pipelineList || !state.loaded) return;
    var list = state.pipelines;
    clear(els.pipelineList);
    if (els.pipelineEmpty) els.pipelineEmpty.hidden = list.length > 0;
    list.forEach(function (raw) {
      var p = normalizePipeline(raw);
      var last = lastRunFor(raw.id);
      var lastStatus = last ? hasOwn(RUN_STATUS, last.status) ? last.status : "queued" : null;
      var metaBits = [p.steps.length + (p.steps.length === 1 ? " step" : " steps"), p.inputs.length + (p.inputs.length === 1 ? " input" : " inputs")];
      var meta = mk("div", { class: "pipeline-meta" }, [
        mk("span", { text: metaBits.join(" · ") }),
        mk("span", { text: " · " }),
        last ? mk("span", { class: "pipeline-last-run status-" + lastStatus }, [mk("span", { text: "Last run: " }), statusBadge(last.status, "run"), mk("span", { text: " " }), agoSpan(last.createdAt)]) : mk("span", { text: "Never run" })
      ]);
      var actions = mk("div", { class: "pipeline-actions" }, [
        mk("button", { type: "button", class: "btn btn-small", text: "Edit", dataset: { action: "edit", pipelineId: raw.id }, attrs: { "aria-label": "Edit " + p.name } }),
        mk("button", { type: "button", class: "btn btn-small btn-primary", text: "Run", dataset: { action: "run", pipelineId: raw.id }, attrs: { "aria-label": "Run " + p.name, title: "Open the editor at the Run panel" } }),
        mk("button", { type: "button", class: "btn btn-small", text: "Duplicate", dataset: { action: "duplicate", pipelineId: raw.id }, attrs: { "aria-label": "Duplicate " + p.name } })
      ]);
      var card = mk("article", { class: "pipeline-card" + (raw.builtin ? " is-builtin" : ""), dataset: { pipelineId: raw.id } }, [
        mk("div", { class: "pipeline-card-head" }, [
          mk("h3", { class: "pipeline-name", text: p.name || "Untitled pipeline" }),
          mk("span", { class: "pipeline-badge" + (raw.builtin ? " is-builtin" : ""), text: raw.builtin ? "Starter" : "Custom" })
        ]),
        mk("p", { class: "pipeline-desc", text: p.description || "No description yet." }),
        mk("div", { class: "pipeline-flow" }, p.steps.map(stepChip)),
        meta,
        actions
      ]);
      els.pipelineList.appendChild(card);
    });
  }

  function uniquePipelineName(base) {
    var names = {};
    state.pipelines.forEach(function (p) {
      names[p.name] = true;
    });
    if (!names[base]) return base;
    for (var n = 2; n < 200; n++) {
      var candidate = base + " " + n;
      if (!names[candidate]) return candidate;
    }
    return base + " " + Date.now();
  }

  function onPipelineListClick(ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest("button[data-action]") : null;
    if (!btn) return;
    var action = btn.getAttribute("data-action");
    var id = btn.getAttribute("data-pipeline-id");
    if (!id) return;
    if (action === "edit") {
      location.hash = "#/pipelines/" + encodeURIComponent(id);
    } else if (action === "run") {
      pendingPrefill = null;
      focusRunFor = id;
      location.hash = "#/pipelines/" + encodeURIComponent(id);
    } else if (action === "duplicate") {
      if (btn.disabled) return;
      setBtnBusy(btn, true, "Duplicating…");
      apiSend("POST", "/api/pipelines/" + encodeURIComponent(id) + "/duplicate").then(
        function (data) {
          setBtnBusy(btn, false);
          var copy = data && data.pipeline ? data.pipeline : null;
          toast(copy ? 'Duplicated as "' + copy.name + '".' : "Pipeline duplicated.", "ok");
          loadState({ silent: true, quiet: true });
        },
        function (err) {
          setBtnBusy(btn, false);
          toast(err.message, "error");
        }
      );
    }
  }

  function onNewPipelineClick() {
    var btn = els.btnNewPipeline;
    if (!btn || btn.disabled) return;
    var payload = {
      name: uniquePipelineName("New pipeline"),
      description: "",
      inputs: [{ key: "topic", label: "Topic", type: "text", required: true, placeholder: "What should this pipeline work on?", default: "" }],
      steps: [
        {
          id: "ask",
          type: "llm",
          title: "Ask the model",
          engine: "",
          model: "",
          system: "You are a helpful, concise assistant. Answer in plain language.",
          prompt: "{{inputs.topic}}",
          temperature: 0.7,
          maxTokens: 1024
        },
        { id: "out", type: "output", title: "Output", value: "{{prev}}" }
      ]
    };
    setBtnBusy(btn, true, "Creating…");
    apiSend("POST", "/api/pipelines", payload).then(
      function (data) {
        setBtnBusy(btn, false);
        var p = data && data.pipeline ? data.pipeline : null;
        if (!p) {
          toast("The server did not return the new pipeline.", "error");
          return;
        }
        toastForRoute("#/pipelines/" + encodeURIComponent(p.id), 'Created "' + p.name + '".', "ok");
        loadState({ silent: true, quiet: true });
        location.hash = "#/pipelines/" + encodeURIComponent(p.id);
      },
      function (err) {
        setBtnBusy(btn, false);
        toast(err.message, "error");
      }
    );
  }

  // ------------------------------------------------------------------ EDITOR: lifecycle

  function hidePalette() {
    if (els.stepPalette) els.stepPalette.hidden = true;
    if (els.btnAddStep) els.btnAddStep.setAttribute("aria-expanded", "false");
  }

  function togglePalette() {
    if (!els.stepPalette) return;
    var show = els.stepPalette.hidden;
    if (show && editor.pipeline && editor.pipeline.steps.length >= MAX_STEPS) {
      toast("A pipeline can have at most " + MAX_STEPS + " steps.", "error");
      return;
    }
    els.stepPalette.hidden = !show;
    if (els.btnAddStep) els.btnAddStep.setAttribute("aria-expanded", show ? "true" : "false");
    if (show) {
      var first = els.stepPalette.querySelector("button[data-step-type]:not([disabled])");
      if (first && first.focus) {
        try {
          first.focus();
        } catch (e) {
          /* ignore */
        }
      }
    }
  }

  function updateAddLimits() {
    if (!editor.pipeline) return;
    var stepsFull = editor.pipeline.steps.length >= MAX_STEPS;
    var inputsFull = editor.pipeline.inputs.length >= MAX_INPUTS;
    if (els.btnAddInput) els.btnAddInput.disabled = inputsFull;
    if (els.btnAddStep) els.btnAddStep.disabled = stepsFull;
    if (els.stepPalette) {
      var btns = els.stepPalette.querySelectorAll("button[data-step-type]");
      for (var i = 0; i < btns.length; i++) btns[i].disabled = stepsFull;
    }
  }

  function updateEditorButtons() {
    var has = Boolean(editor.pipeline);
    var pending = editor.pending || {};
    if (els.btnSavePipeline) {
      els.btnSavePipeline.disabled = !has || Boolean(pending.save);
      els.btnSavePipeline.textContent = pending.save ? "Saving…" : "Save pipeline";
      if (pending.save) els.btnSavePipeline.setAttribute("aria-busy", "true");
      else els.btnSavePipeline.removeAttribute("aria-busy");
    }
    if (els.btnDuplicatePipeline) {
      els.btnDuplicatePipeline.disabled = !has || editor.draft || !editor.id || Boolean(pending.duplicate) || Boolean(pending.save) || Boolean(pending.delete);
      els.btnDuplicatePipeline.textContent = pending.duplicate ? "Duplicating…" : "Duplicate";
    }
    if (els.btnDeletePipeline) {
      els.btnDeletePipeline.disabled = !has || editor.draft || !editor.id || Boolean(pending.delete) || Boolean(pending.duplicate);
      els.btnDeletePipeline.textContent = pending.delete ? "Deleting…" : "Delete";
    }
    if (els.btnRun) {
      els.btnRun.disabled = !has || editor.draft || !editor.id || Boolean(pending.run);
      els.btnRun.textContent = pending.run ? "Starting…" : "Run pipeline";
    }
  }

  function showEditorLoading() {
    if (els.editorTitle) els.editorTitle.textContent = "Loading pipeline…";
    if (els.editorMeta) els.editorMeta.textContent = "Pipeline editor";
    if (els.editorName) els.editorName.value = "";
    if (els.editorDesc) els.editorDesc.value = "";
    setPlaceholder(els.editorInputs, "Loading inputs…");
    setPlaceholder(els.pipelineSteps, "Loading steps…");
    setPlaceholder(els.runInputs, "Loading run panel…");
    setPlaceholder(els.runStatus, "Nothing has run from here yet.");
    if (els.btnSavePipeline) els.btnSavePipeline.disabled = true;
    if (els.btnDuplicatePipeline) els.btnDuplicatePipeline.disabled = true;
    if (els.btnDeletePipeline) els.btnDeletePipeline.disabled = true;
    if (els.btnRun) els.btnRun.disabled = true;
    if (els.btnAddInput) els.btnAddInput.disabled = true;
    if (els.btnAddStep) els.btnAddStep.disabled = true;
  }

  function setEditorFromPipeline(p, opts) {
    opts = opts || {};
    editor.id = p.id || null;
    editor.key = p.id || null;
    editor.draft = false;
    editor.pipeline = normalizePipeline(p);
    editor.meta = { builtin: Boolean(p.builtin), updatedAt: p.updatedAt || null, createdAt: p.createdAt || null };
    editor.savedSig = draftSignature();
    editor.dirty = false;
    editor.uploadBusy = {};
    if (!opts.keepRun) {
      editor.lastRun = null;
      editor.tracked = {};
    }
  }

  function enterEditor(id) {
    var isNew = id === "new";
    var wantKey = isNew ? "__new__" : id;
    var incoming = pendingPrefill && pendingPrefill.pipelineId === id ? clone(pendingPrefill.values || {}) : null;
    pendingPrefill = null;
    if (editor.key === wantKey && editor.pipeline) {
      if (editor.lastRun && editor.tracked && editor.tracked[editor.lastRun.id] && runCache[editor.lastRun.id]) editor.lastRun = runCache[editor.lastRun.id];
      if (incoming) {
        Object.keys(incoming).forEach(function (k) {
          editor.prefill[k] = incoming[k];
        });
        pruneEditorValues();
        renderRunInputs();
      }
      seedEditorLastRun(id);
      renderRunStatus();
      renderEditorHeader();
      updateEditorButtons();
      consumeFocusRun(wantKey);
      return;
    }
    var seq = ++editor.loadSeq;
    editor.key = null;
    editor.id = null;
    editor.draft = isNew;
    editor.pipeline = null;
    editor.meta = { builtin: false, updatedAt: null, createdAt: null };
    editor.dirty = false;
    editor.prefill = incoming || {};
    editor.uploads = {};
    editor.uploadBusy = {};
    editor.tracked = {};
    editor.lastRun = null;
    editor.pending = {};
    hidePalette();
    if (isNew) {
      editor.key = "__new__";
      editor.pipeline = draftPipeline();
      renderEditor();
      if (els.editorName) {
        try {
          els.editorName.focus();
        } catch (e) {
          /* ignore */
        }
      }
      return;
    }
    showEditorLoading();
    apiGet("/api/pipelines/" + encodeURIComponent(id)).then(
      function (data) {
        if (seq !== editor.loadSeq || !currentRoute || currentRoute.name !== "editor" || currentRoute.id !== id) return;
        if (!data || !data.pipeline) {
          toast("The server did not return that pipeline.", "error");
          location.replace("#/pipelines");
          return;
        }
        setEditorFromPipeline(data.pipeline, {});
        pruneEditorValues();
        renderChrome();
        renderEditor();
        seedEditorLastRun(id);
        consumeFocusRun(id);
      },
      function (err) {
        if (seq !== editor.loadSeq) return;
        toast(err.message, "error");
        if (currentRoute && currentRoute.name === "editor" && currentRoute.id === id) location.replace("#/pipelines");
      }
    );
  }

  function consumeFocusRun(key) {
    if (!focusRunFor || focusRunFor !== key) return;
    focusRunFor = null;
    var target = null;
    var controls = els.runInputs ? els.runInputs.querySelectorAll("[data-run-key],[data-upload-key]") : [];
    if (controls.length) target = controls[0];
    else target = els.btnRun;
    if (target && target.focus) {
      try {
        target.focus();
        if (target.select) target.select();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function renderEditorHeader() {
    if (!editor.pipeline) return;
    var p = editor.pipeline;
    var title = String(p.name || "").trim() || (editor.draft ? "New pipeline" : "Untitled pipeline");
    if (els.editorTitle) els.editorTitle.textContent = title;
    if (els.editorMeta) {
      var bits = [];
      if (editor.draft) {
        bits.push("Draft — not saved yet");
      } else {
        bits.push(editor.meta && editor.meta.builtin ? "Starter pipeline" : "Custom pipeline");
        bits.push(p.steps.length + (p.steps.length === 1 ? " step" : " steps"));
        bits.push(p.inputs.length + (p.inputs.length === 1 ? " input" : " inputs"));
        bits.push("saved " + timeAgo(editor.meta && editor.meta.updatedAt));
      }
      if (editor.dirty) bits.push("unsaved changes");
      els.editorMeta.textContent = bits.join(" · ");
    }
  }

  // Stable fingerprint of the editable draft, normalized the same way collectPipeline()
  // normalizes a save payload. Used so add-then-remove edits (and retyping the saved text)
  // leave the editor clean instead of blocking Run with "unsaved changes".
  function draftSignature() {
    var p = editor.pipeline;
    if (!p) return "";
    function txt(s, field, def) {
      return s[field] === undefined || s[field] === null ? def : String(s[field]);
    }
    function nm(s, field, def) {
      var raw = s[field];
      if (raw === "" || raw === undefined || raw === null) return def;
      var n = Number(raw);
      return isFinite(n) ? n : String(raw);
    }
    var inputs = (p.inputs || []).map(function (it) {
      var item = it && typeof it === "object" ? it : {};
      var type = INPUT_TYPES.indexOf(item.type) >= 0 ? item.type : "text";
      var key = String(item.key || "");
      return [key, String(item.label || "").trim() || key, type, Boolean(item.required), String(item.placeholder || ""), type === "text" ? String(item.default || "") : ""];
    });
    var steps = (p.steps || []).map(function (raw) {
      var s = raw && typeof raw === "object" ? raw : {};
      var type = STEP_TYPES.indexOf(s.type) >= 0 ? String(s.type) : "";
      var info = TYPE_INFO[type] || {};
      var out = [String(s.id || ""), type, String(s.title || "").trim(), info.cap ? String(s.engine || "") : "", info.cap ? String(s.model || "").trim() : ""];
      if (type === "llm") out.push(txt(s, "system", ""), txt(s, "prompt", "{{prev}}"), nm(s, "temperature", 0.7), nm(s, "maxTokens", 1024));
      else if (type === "stt") out.push(txt(s, "audio", "{{prev}}"), txt(s, "language", ""));
      else if (type === "tts") out.push(txt(s, "text", "{{prev}}"), txt(s, "voice", ""));
      else if (type === "image") out.push(txt(s, "prompt", "{{prev}}"), txt(s, "negative", ""), nm(s, "width", 768), nm(s, "height", 512), nm(s, "steps", 20), nm(s, "seed", -1), txt(s, "workflowJson", ""));
      else if (type === "template") out.push(txt(s, "template", ""));
      else if (type === "output") out.push(txt(s, "value", "{{prev}}"));
      return out;
    });
    return JSON.stringify([String(p.name || "").replace(/\s+/g, " ").trim(), String(p.description || "").trim(), inputs, steps]);
  }

  function markDirty() {
    if (!editor.pipeline) return;
    editor.dirty = editor.draft ? true : draftSignature() !== editor.savedSig;
    renderEditorHeader();
    updateEditorButtons();
    renderRunStatus();
  }

  function renderEditor() {
    if (!editor.pipeline) return;
    var p = editor.pipeline;
    if (els.editorName) els.editorName.value = p.name || "";
    if (els.editorDesc) els.editorDesc.value = p.description || "";
    renderEditorHeader();
    renderInputs();
    renderSteps();
    renderRunInputs();
    renderRunStatus();
    updateEditorButtons();
    updateAddLimits();
  }

  function pruneEditorValues() {
    var p = editor.pipeline;
    if (!p) return;
    var textKeys = {};
    var fileKeys = {};
    (p.inputs || []).forEach(function (inp) {
      if (inp.type === "text") textKeys[inp.key] = true;
      else fileKeys[inp.key] = true;
    });
    Object.keys(editor.prefill).forEach(function (k) {
      if (!textKeys[k]) delete editor.prefill[k];
    });
    Object.keys(editor.uploads).forEach(function (k) {
      if (!fileKeys[k]) delete editor.uploads[k];
    });
  }

  // ------------------------------------------------------------------ EDITOR: inputs list

  function uiField(caption, control, opts) {
    opts = opts || {};
    var wrap = mk("label", { class: "ui-field" + (opts.wide ? " field-wide" : "") });
    var cap = mk("span", { class: "field-caption", text: caption });
    if (opts.optional) cap.appendChild(mk("span", { class: "optional", text: " optional" }));
    wrap.appendChild(cap);
    wrap.appendChild(control);
    if (opts.hint) wrap.appendChild(mk("p", { class: "hint", text: opts.hint }));
    return wrap;
  }

  function sanitizeKey(raw) {
    var v = String(raw || "")
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "_");
    if (!v) return "";
    if (!/^[a-z]/.test(v)) {
      var stripped = v.replace(/^[^a-z]+/, "");
      v = (v.charAt(0) === "_" ? "f" : "f_") + stripped;
    }
    return v.slice(0, 25);
  }

  function uniqueInputKey() {
    var keys = {};
    (editor.pipeline.inputs || []).forEach(function (it) {
      keys[it.key] = true;
    });
    for (var n = 1; n < 1000; n++) {
      var key = "input" + n;
      if (!keys[key]) return key;
    }
    return "input" + Date.now();
  }

  function renderInputs() {
    if (!els.editorInputs || !editor.pipeline) return;
    var inputs = editor.pipeline.inputs || [];
    clear(els.editorInputs);
    if (!inputs.length) {
      els.editorInputs.appendChild(mk("p", { class: "placeholder", text: "No inputs yet. Add one for a topic, a question or a voice memo." }));
      updateAddLimits();
      return;
    }
    inputs.forEach(function (inp, i) {
      var textType = inp.type === "text";
      var row = mk("div", { class: "input-row", dataset: { inputIndex: i } });
      var head = mk("div", { class: "input-row-head" }, [
        mk("span", { class: "row-num", text: "Input " + (i + 1) }),
        mk("div", { class: "input-row-actions" }, [
          mk("button", { type: "button", class: "btn btn-small btn-remove", dataset: { action: "remove-input" }, text: "Remove", attrs: { "aria-label": "Remove input " + (i + 1) } })
        ])
      ]);
      var keyField = uiField("Key", mk("input", { type: "text", class: "field-key", value: inp.key || "", maxlength: "25", spellcheck: "false", autocomplete: "off", autocapitalize: "off", dataset: { field: "key" }, placeholder: "topic" }));
      var labelField = uiField("Label", mk("input", { type: "text", class: "field-label", value: inp.label || "", maxlength: "40", autocomplete: "off", dataset: { field: "label" }, placeholder: "Shown above the field" }));
      var typeSel = mk("select", { class: "field-type", dataset: { field: "type" } });
      INPUT_TYPES.forEach(function (t) {
        typeSel.appendChild(mk("option", { value: t, text: t === "text" ? "Text" : t === "audio" ? "Audio" : "Image" }));
      });
      typeSel.value = inp.type;
      var typeField = uiField("Type", typeSel);
      var reqField = mk("label", { class: "ui-field ui-check" }, [
        mk("input", { type: "checkbox", class: "field-required", checked: Boolean(inp.required), dataset: { field: "required" } }),
        mk("span", { class: "field-caption", text: "Required" })
      ]);
      var phField = uiField(
        "Placeholder",
        mk("input", { type: "text", class: "field-placeholder", value: inp.placeholder || "", maxlength: "120", autocomplete: "off", dataset: { field: "placeholder" }, placeholder: "Hint shown inside the field", disabled: !textType })
      );
      var defField = uiField(
        "Default value",
        mk("textarea", { class: "field-default", rows: "2", maxlength: "4000", dataset: { field: "default" }, placeholder: "Optional — filled in before the first run", value: inp.default || "", disabled: !textType }),
        { wide: true }
      );
      row.appendChild(head);
      row.appendChild(mk("div", { class: "input-row-grid" }, [keyField, labelField, typeField, reqField, phField, defField]));
      row.appendChild(mk("p", { class: "hint", text: "Read by steps as {{inputs." + (inp.key || "key") + "}} · keys use a–z, 0–9 and _ · placeholder and default apply to text inputs." }));
      els.editorInputs.appendChild(row);
    });
    updateAddLimits();
  }

  function addInputRow() {
    if (!editor.pipeline) return;
    var inputs = editor.pipeline.inputs;
    if (inputs.length >= MAX_INPUTS) {
      toast("A pipeline can have at most " + MAX_INPUTS + " inputs.", "error");
      return;
    }
    inputs.push({ key: uniqueInputKey(), label: "Input " + (inputs.length + 1), type: "text", required: true, placeholder: "", default: "" });
    markDirty();
    renderInputs();
    renderRunInputs();
    var field = els.editorInputs.querySelector('.input-row[data-input-index="' + (inputs.length - 1) + '"] .field-key');
    if (field) {
      try {
        field.focus();
        field.select();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function clearInvalid(target) {
    if (target && target.classList) {
      target.classList.remove("is-invalid");
      target.removeAttribute("aria-invalid");
    }
  }

  function onInputRowInput(ev) {
    var t = ev.target;
    if (!editor.pipeline || !t) return;
    clearInvalid(t);
    var field = t.getAttribute("data-field");
    if (!field) return;
    var row = t.closest ? t.closest(".input-row") : null;
    if (!row) return;
    var idx = Number(row.getAttribute("data-input-index"));
    var inp = editor.pipeline.inputs[idx];
    if (!inp) return;
    if (field === "key") {
      var clean = sanitizeKey(t.value);
      if (t.value !== clean) t.value = clean;
      inp.key = clean;
    } else if (field === "label") inp.label = t.value;
    else if (field === "placeholder") inp.placeholder = t.value;
    else if (field === "default") inp.default = t.value;
    markDirty();
  }

  function onInputRowChange(ev) {
    var t = ev.target;
    if (!editor.pipeline || !t) return;
    var field = t.getAttribute("data-field");
    if (!field) return;
    var row = t.closest ? t.closest(".input-row") : null;
    if (!row) return;
    var idx = Number(row.getAttribute("data-input-index"));
    var inp = editor.pipeline.inputs[idx];
    if (!inp) return;
    if (field === "type") {
      inp.type = INPUT_TYPES.indexOf(t.value) >= 0 ? t.value : "text";
      if (inp.type !== "text") inp.default = "";
      pruneEditorValues();
      markDirty();
      renderInputs();
      renderRunInputs();
      renderRunStatus();
    } else if (field === "required") {
      inp.required = Boolean(t.checked);
      markDirty();
      renderRunInputs();
    } else if (field === "key") {
      inp.key = sanitizeKey(t.value);
      t.value = inp.key;
      pruneEditorValues();
      markDirty();
      renderRunInputs();
    } else if (field === "label" || field === "placeholder" || field === "default") {
      onInputRowInput(ev);
      renderRunInputs();
    }
  }

  function onInputRowClick(ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-action="remove-input"]') : null;
    if (!btn || !editor.pipeline) return;
    var row = btn.closest(".input-row");
    if (!row) return;
    var idx = Number(row.getAttribute("data-input-index"));
    if (!isFinite(idx) || idx < 0 || idx >= editor.pipeline.inputs.length) return;
    editor.pipeline.inputs.splice(idx, 1);
    pruneEditorValues();
    markDirty();
    renderInputs();
    renderRunInputs();
    renderRunStatus();
  }

  // ------------------------------------------------------------------ EDITOR: steps

  function numInputValue(v) {
    return v === "" || v === undefined || v === null ? "" : String(v);
  }

  function engineOptionsFor(step) {
    var cap = TYPE_INFO[step.type] ? TYPE_INFO[step.type].cap : null;
    var opts = [];
    if (state.meta.demo) {
      if (step.engine && step.engine !== "demo") opts.push({ value: "", label: "Auto" });
      opts.push({ value: "demo", label: "Demo (simulated)" });
      if (step.engine && step.engine !== "demo") opts.push({ value: step.engine, label: kindLabel(step.engine) + " (" + step.engine + ")" });
      return opts;
    }
    opts.push({ value: "", label: "Auto — first enabled engine" });
    Object.keys(KINDS).forEach(function (k) {
      if (capsOfKind(k).indexOf(cap) >= 0) opts.push({ value: k, label: k === "demo" ? "Demo (simulated)" : kindLabel(k) + " (" + k + ")" });
    });
    if (step.engine && hasOwn(KINDS, step.engine) && capsOfKind(step.engine).indexOf(cap) >= 0) {
      var exists = false;
      opts.forEach(function (o) {
        if (o.value === step.engine) exists = true;
      });
      if (!exists) opts.push({ value: step.engine, label: kindLabel(step.engine) + " (" + step.engine + ")" });
    }
    return opts;
  }

  function modelSuggestionsFor(step) {
    var cap = TYPE_INFO[step.type] ? TYPE_INFO[step.type].cap : null;
    var out = [];
    if (!cap) return out;
    var seen = {};
    function add(id) {
      if (!id) return;
      var v = String(id);
      if (v && !seen[v]) {
        seen[v] = true;
        out.push(v);
      }
    }
    if (state.meta.demo) add(DEMO_MODEL[cap]);
    state.engines.forEach(function (e) {
      if (!e || e.enabled === false) return;
      var caps = capsOfKind(e.kind);
      if (step.engine) {
        if (e.kind !== step.engine) return;
      } else if (caps.indexOf(cap) < 0) return;
      if (e.kind === "demo") {
        add(DEMO_MODEL[cap]);
        return;
      }
      if (e.config && e.config.defaultModel) add(e.config.defaultModel);
      modelIdsOf(e.status).forEach(add);
    });
    return out;
  }

  function engineNoteFor(step) {
    var info = TYPE_INFO[step.type];
    if (!info || !info.cap || !state.loaded || state.meta.demo) return "";
    var cap = info.cap;
    var online = state.engines.filter(function (e) {
      return e && e.enabled !== false && e.status && e.status.online && capsOfKind(e.kind).indexOf(cap) >= 0 && (!step.engine || e.kind === step.engine);
    });
    if (online.length) return "";
    if (step.engine) return "No online " + kindLabel(step.engine) + " engine is registered — this step will fail until one is added under Engines.";
    return "No online engine can handle " + cap + " steps yet. Add one under Engines, or start jackfield with --demo.";
  }

  function buildStepFields(step, i, card) {
    var grid = mk("div", { class: "step-grid" });
    var type = step.type;
    var info = TYPE_INFO[type] || TYPE_INFO.template;

    if (info.cap) {
      var opts = engineOptionsFor(step);
      var selected = state.meta.demo ? (step.engine && step.engine !== "demo" ? step.engine : "demo") : step.engine || "";
      var sel = mk("select", { class: "field-engine", dataset: { step: i, field: "engine" } });
      opts.forEach(function (o) {
        sel.appendChild(mk("option", { value: o.value, text: o.label }));
      });
      var exists = false;
      for (var k = 0; k < sel.options.length; k++) {
        if (sel.options[k].value === selected) exists = true;
      }
      if (!exists) sel.appendChild(mk("option", { value: selected, text: selected ? kindLabel(selected) : "Auto" }));
      sel.value = selected;
      grid.appendChild(uiField("Engine", sel, { hint: state.meta.demo ? "Demo is simulated; no model is needed." : "Auto picks the first enabled engine with the right capability." }));

      var suggestions = modelSuggestionsFor(step);
      var listId = "model-list-" + i;
      var modelInput = mk("input", {
        type: "text",
        class: "field-model",
        value: step.model || "",
        maxlength: "80",
        autocomplete: "off",
        spellcheck: "false",
        placeholder: suggestions.length ? "Auto — " + suggestions[0] : "Auto — engine default",
        list: listId,
        dataset: { step: i, field: "model" }
      });
      var dl = mk("datalist", { id: listId });
      suggestions.forEach(function (m) {
        dl.appendChild(mk("option", { value: m }));
      });
      grid.appendChild(uiField("Model", modelInput, { hint: "Leave empty for the engine default, or type a model id." }));
      card.appendChild(dl);
    }

    if (type === "llm") {
      grid.appendChild(
        uiField("System prompt", mk("textarea", { class: "field-system", rows: "2", maxlength: "8000", placeholder: "Optional. Sets the tone or rules for the model.", dataset: { step: i, field: "system" }, value: step.system || "" }), { wide: true })
      );
      grid.appendChild(
        uiField("Prompt", mk("textarea", { class: "field-prompt", rows: "2", maxlength: "8000", placeholder: "{{inputs.question}} or {{prev}}", dataset: { step: i, field: "prompt" }, value: step.prompt || "" }), {
          wide: true,
          hint: "Templates: {{inputs.key}}, {{prev}}, {{steps.id}}."
        })
      );
      grid.appendChild(
        uiField("Temperature", mk("input", { type: "number", class: "field-temperature", min: "0", max: "2", step: "0.1", value: numInputValue(step.temperature), dataset: { step: i, field: "temperature", num: "float" } }))
      );
      grid.appendChild(
        uiField("Max tokens", mk("input", { type: "number", class: "field-max-tokens", min: "16", max: "32768", step: "1", value: numInputValue(step.maxTokens), dataset: { step: i, field: "maxTokens", num: "int" } }))
      );
    } else if (type === "stt") {
      grid.appendChild(
        uiField("Audio template", mk("input", { type: "text", class: "field-audio mono", value: step.audio || "", maxlength: "400", spellcheck: "false", autocomplete: "off", placeholder: "{{inputs.memo}} or {{prev}}", dataset: { step: i, field: "audio" } }), {
          hint: "An uploaded {{inputs.key}} or the previous step's artifact."
        })
      );
      grid.appendChild(
        uiField("Language", mk("input", { type: "text", class: "field-language", value: step.language || "", maxlength: "16", autocomplete: "off", placeholder: "auto", dataset: { step: i, field: "language" } }), { hint: "Optional code such as en or de." })
      );
    } else if (type === "tts") {
      grid.appendChild(
        uiField("Text template", mk("textarea", { class: "field-text", rows: "2", maxlength: "8000", placeholder: "{{prev}}", dataset: { step: i, field: "text" }, value: step.text || "" }), {
          wide: true,
          hint: "The words to read aloud: {{prev}}, {{steps.id}} or {{inputs.key}}."
        })
      );
      grid.appendChild(
        uiField("Voice", mk("input", { type: "text", class: "field-voice", value: step.voice || "", maxlength: "80", autocomplete: "off", placeholder: "Engine default (often alloy)", dataset: { step: i, field: "voice" } }))
      );
    } else if (type === "image") {
      grid.appendChild(
        uiField("Prompt", mk("textarea", { class: "field-prompt", rows: "2", maxlength: "8000", placeholder: "{{inputs.idea}} or {{prev}}", dataset: { step: i, field: "prompt" }, value: step.prompt || "" }), { wide: true })
      );
      grid.appendChild(
        uiField("Negative prompt", mk("textarea", { class: "field-negative", rows: "2", maxlength: "4000", placeholder: "What to leave out (optional)", dataset: { step: i, field: "negative" }, value: step.negative || "" }), { wide: true })
      );
      grid.appendChild(
        uiField("Width", mk("input", { type: "number", class: "field-width", min: "64", max: "4096", step: "1", value: numInputValue(step.width), dataset: { step: i, field: "width", num: "int" } }))
      );
      grid.appendChild(
        uiField("Height", mk("input", { type: "number", class: "field-height", min: "64", max: "4096", step: "1", value: numInputValue(step.height), dataset: { step: i, field: "height", num: "int" } }))
      );
      grid.appendChild(
        uiField("Steps", mk("input", { type: "number", class: "field-steps", min: "1", max: "150", step: "1", value: numInputValue(step.steps), dataset: { step: i, field: "steps", num: "int" } }))
      );
      grid.appendChild(
        uiField("Seed", mk("input", { type: "number", class: "field-seed", min: "-1", max: "2147483647", step: "1", value: numInputValue(step.seed), dataset: { step: i, field: "seed", num: "int" } }), { hint: "-1 picks a fresh seed each run." })
      );
      var showWorkflow = step.engine === "comfyui" || Boolean(step.workflowJson && String(step.workflowJson).trim());
      if (showWorkflow) {
        var details = mk("details", { class: "step-workflow field-wide" });
        if (step.workflowJson && String(step.workflowJson).trim()) details.setAttribute("open", "");
        details.appendChild(mk("summary", { text: "ComfyUI workflow JSON (optional)" }));
        details.appendChild(
          mk("textarea", {
            class: "field-workflow-json mono",
            rows: "5",
            maxlength: "60000",
            spellcheck: "false",
            autocomplete: "off",
            placeholder: "Paste an API-format ComfyUI workflow. Tokens: {{PROMPT}}, {{NEGATIVE}}, {{WIDTH}}, {{HEIGHT}}, {{SEED}}, {{STEPS}}.",
            dataset: { step: i, field: "workflowJson" },
            value: step.workflowJson || ""
          })
        );
        details.appendChild(mk("p", { class: "hint", text: "Used when this step runs on ComfyUI. Leave empty to use the workflow saved in the engine's settings." }));
        grid.appendChild(details);
      }
    } else if (type === "template") {
      grid.appendChild(
        uiField("Template", mk("textarea", { class: "field-template mono", rows: "4", maxlength: "8000", spellcheck: "false", placeholder: "Summary:\n{{prev}}", dataset: { step: i, field: "template" }, value: step.template || "" }), {
          wide: true,
          hint: "Plain text plus {{inputs.key}}, {{prev}} or {{steps.id}}. No engine is called."
        })
      );
    } else if (type === "output") {
      grid.appendChild(
        uiField("Value template", mk("textarea", { class: "field-value mono", rows: "2", maxlength: "8000", spellcheck: "false", placeholder: "{{prev}}", dataset: { step: i, field: "value" }, value: step.value || "{{prev}}" }), {
          wide: true,
          hint: "What the run returns: {{prev}}, {{inputs.key}}, {{steps.id}}, or a step's audio or image."
        })
      );
    }
    return grid;
  }

  function buildStepCard(step, i, total) {
    var info = TYPE_INFO[step.type] || TYPE_INFO.template;
    var card = mk("section", { class: "step-card type-" + step.type, dataset: { stepIndex: i, type: step.type }, attrs: { "data-type": step.type, "aria-label": "Step " + (i + 1) + ": " + (step.title || info.full) } });
    var head = mk("div", { class: "step-card-head" }, [
      mk("span", { class: "step-num", text: "Step " + (i + 1) }),
      mk("input", { type: "text", class: "step-title", value: step.title || "", maxlength: "60", autocomplete: "off", placeholder: DEFAULT_STEP_TITLE[step.type] || "Step title", dataset: { step: i, field: "title" }, attrs: { "aria-label": "Step " + (i + 1) + " title" } }),
      typeBadge(step.type),
      mk("span", { class: "step-id mono", text: step.id, attrs: { title: "Step id — reference its result as {{steps." + step.id + "}}" } }),
      mk("div", { class: "step-actions" }, [
        mk("button", { type: "button", class: "btn btn-small btn-icon step-up", text: "↑", dataset: { action: "up", step: i }, disabled: i === 0, attrs: { "aria-label": "Move step " + (i + 1) + " up", title: "Move up" } }),
        mk("button", { type: "button", class: "btn btn-small btn-icon step-down", text: "↓", dataset: { action: "down", step: i }, disabled: i === total - 1, attrs: { "aria-label": "Move step " + (i + 1) + " down", title: "Move down" } }),
        mk("button", { type: "button", class: "btn btn-small btn-icon btn-remove step-remove", text: "✕", dataset: { action: "remove", step: i }, attrs: { "aria-label": "Remove step " + (i + 1), title: "Remove step" } })
      ])
    ]);
    card.appendChild(head);
    card.appendChild(buildStepFields(step, i, card));
    var note = engineNoteFor(step);
    if (note) card.appendChild(mk("p", { class: "step-note hint", text: note }));
    return card;
  }

  function renderSteps() {
    if (!els.pipelineSteps || !editor.pipeline) return;
    var steps = editor.pipeline.steps;
    clear(els.pipelineSteps);
    if (!steps.length) {
      els.pipelineSteps.appendChild(mk("p", { class: "placeholder", text: "No steps yet. Use the palette above or press “Add step” to start the chain." }));
      updateAddLimits();
      return;
    }
    steps.forEach(function (step, i) {
      if (i > 0) {
        var prev = steps[i - 1];
        var prevInfo = TYPE_INFO[prev.type] || TYPE_INFO.template;
        els.pipelineSteps.appendChild(cableEl(prevInfo.colour));
      }
      els.pipelineSteps.appendChild(buildStepCard(step, i, steps.length));
    });
    updateAddLimits();
  }

  function focusStepControl(idx, field) {
    if (!els.pipelineSteps) return;
    var selector = '.step-card[data-step-index="' + idx + '"] ';
    selector += field === "title" || !field ? ".step-title" : '[data-field="' + field + '"]';
    var node = els.pipelineSteps.querySelector(selector);
    if (node && node.focus) {
      try {
        node.focus();
        if (node.select && field === "title") node.select();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function focusStepAction(idx, action) {
    if (!els.pipelineSteps) return;
    var card = els.pipelineSteps.querySelector('.step-card[data-step-index="' + idx + '"]');
    if (!card) return;
    var btn = card.querySelector('button[data-action="' + action + '"]');
    if (!btn || btn.disabled) btn = card.querySelector("button[data-action]:not([disabled])") || card.querySelector(".step-title");
    if (btn && btn.focus) {
      try {
        btn.focus();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function addStep(type) {
    if (!editor.pipeline) return;
    var steps = editor.pipeline.steps;
    if (STEP_TYPES.indexOf(type) < 0) return;
    if (steps.length >= MAX_STEPS) {
      toast("A pipeline can have at most " + MAX_STEPS + " steps.", "error");
      return;
    }
    var existing = {};
    steps.forEach(function (s) {
      existing[s.id] = true;
    });
    var id = type;
    var n = 2;
    while (existing[id]) {
      id = type + n;
      n += 1;
    }
    var step = newStep(type);
    step.id = id;
    steps.push(step);
    var idx = steps.length - 1;
    markDirty();
    renderSteps();
    renderRunStatus();
    focusStepControl(idx, "title");
    var card = els.pipelineSteps.querySelector('.step-card[data-step-index="' + idx + '"]');
    if (card && card.scrollIntoView) {
      try {
        card.scrollIntoView({ block: "nearest" });
      } catch (e) {
        /* ignore */
      }
    }
  }

  function onPaletteClick(ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest("button[data-step-type]") : null;
    if (!btn || btn.disabled) return;
    var type = btn.getAttribute("data-step-type");
    hidePalette();
    addStep(type);
  }

  function onStepInput(ev) {
    var t = ev.target;
    if (!editor.pipeline || !t) return;
    clearInvalid(t);
    var field = t.getAttribute("data-field");
    if (!field) return;
    var card = t.closest ? t.closest(".step-card") : null;
    if (!card) return;
    var idx = Number(card.getAttribute("data-step-index"));
    var step = editor.pipeline.steps[idx];
    if (!step) return;
    if (t.hasAttribute("data-num")) {
      var raw = String(t.value).trim();
      if (raw === "") step[field] = "";
      else {
        var n = Number(raw);
        step[field] = isFinite(n) ? n : "";
      }
    } else {
      step[field] = t.value;
    }
    markDirty();
  }

  function onStepChange(ev) {
    var t = ev.target;
    if (!editor.pipeline || !t) return;
    var field = t.getAttribute("data-field");
    if (!field) return;
    var card = t.closest ? t.closest(".step-card") : null;
    if (!card) return;
    var idx = Number(card.getAttribute("data-step-index"));
    var step = editor.pipeline.steps[idx];
    if (!step) return;
    if (field === "engine") {
      var v = t.value;
      if (state.meta.demo) step.engine = v === "demo" ? "" : v;
      else step.engine = v;
      markDirty();
      renderSteps();
      renderRunStatus();
    } else {
      onStepInput(ev);
    }
  }

  function onStepClick(ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest("button[data-action]") : null;
    if (!btn || !editor.pipeline) return;
    var card = btn.closest(".step-card");
    if (!card) return;
    var idx = Number(card.getAttribute("data-step-index"));
    var steps = editor.pipeline.steps;
    if (!isFinite(idx) || idx < 0 || idx >= steps.length) return;
    var action = btn.getAttribute("data-action");
    if (action === "up" && idx > 0) {
      var a = steps[idx - 1];
      steps[idx - 1] = steps[idx];
      steps[idx] = a;
      markDirty();
      renderSteps();
      renderRunStatus();
      focusStepAction(idx - 1, "up");
    } else if (action === "down" && idx < steps.length - 1) {
      var b = steps[idx + 1];
      steps[idx + 1] = steps[idx];
      steps[idx] = b;
      markDirty();
      renderSteps();
      renderRunStatus();
      focusStepAction(idx + 1, "down");
    } else if (action === "remove") {
      steps.splice(idx, 1);
      markDirty();
      renderSteps();
      renderRunStatus();
      var next = Math.min(idx, steps.length - 1);
      if (next >= 0) focusStepAction(next, "up");
    }
  }

  // ------------------------------------------------------------------ EDITOR: run panel

  function guessMime(name) {
    var s = String(name || "").toLowerCase();
    var dot = s.lastIndexOf(".");
    if (dot < 0) return "";
    var ext = s.slice(dot + 1);
    return hasOwn(MIME_BY_EXT, ext) ? MIME_BY_EXT[ext] : "";
  }

  function isAllowedMime(type, kind) {
    var t = String(type || "").toLowerCase().split(";")[0].trim();
    if (!t) return true;
    if (kind === "audio") return /^audio\//.test(t);
    return IMAGE_MIMES.indexOf(t) >= 0;
  }

  function findRunControl(key) {
    if (!els.runInputs) return null;
    var nodes = els.runInputs.querySelectorAll("[data-run-key],[data-upload-key]");
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute("data-run-key") === key || nodes[i].getAttribute("data-upload-key") === key) return nodes[i];
    }
    return null;
  }

  function renderRunInputs() {
    if (!els.runInputs) return;
    var p = editor.pipeline;
    if (!p) {
      setPlaceholder(els.runInputs, "Loading run panel…");
      return;
    }
    if (editor.draft || !editor.id) {
      setPlaceholder(els.runInputs, "Save the pipeline first. Its inputs appear here when it is ready to run.");
      return;
    }
    var inputs = p.inputs || [];
    clear(els.runInputs);
    if (!inputs.length) {
      els.runInputs.appendChild(mk("p", { class: "placeholder", text: "This pipeline has no inputs. Press “Run pipeline” to start it." }));
      return;
    }
    inputs.forEach(function (inp, i) {
      var fid = "run-input-" + i;
      var field = mk("div", { class: "run-field ui-field", dataset: { runField: inp.key } });
      var fileId = "run-upload-" + i;
      var label = mk("label", { class: "field-caption", attrs: { for: inp.type === "text" ? fid : fileId } });
      label.appendChild(document.createTextNode((inp.label || inp.key) + " "));
      if (inp.required) label.appendChild(mk("span", { class: "req", text: "*", attrs: { title: "Required", "aria-hidden": "true" } }));
      else label.appendChild(mk("span", { class: "optional", text: "optional" }));
      field.appendChild(label);
      if (inp.type === "text") {
        var value = hasOwn(editor.prefill, inp.key) ? editor.prefill[inp.key] : inp.default || "";
        var long =
          String(inp.default || "").indexOf("\n") >= 0 ||
          String(value).indexOf("\n") >= 0 ||
          String(inp.default || "").length > 90 ||
          String(inp.placeholder || "").length > 90;
        var control;
        if (long) {
          control = mk("textarea", { id: fid, class: "run-input", rows: "3", maxlength: "20000", placeholder: inp.placeholder || "", value: value, dataset: { runKey: inp.key } });
        } else {
          control = mk("input", { id: fid, type: "text", class: "run-input", maxlength: "20000", autocomplete: "off", placeholder: inp.placeholder || "", value: value, dataset: { runKey: inp.key } });
        }
        if (inp.required) control.setAttribute("aria-required", "true");
        field.appendChild(control);
      } else {
        var up = editor.uploads[inp.key];
        var busy = Boolean(editor.uploadBusy[inp.key]);
        var file = mk("input", {
          id: fileId,
          type: "file",
          class: "upload-input",
          accept: inp.type === "audio" ? "audio/*" : IMAGE_MIMES.join(","),
          dataset: { uploadKey: inp.key },
          disabled: busy
        });
        if (inp.required) file.setAttribute("aria-required", "true");
        var box = mk("div", { class: "upload-box" });
        box.appendChild(file);
        box.appendChild(mk("p", { class: "upload-status", text: up ? up.name + " · " + fmtKB(up.bytes) + " uploaded" : busy ? "Uploading…" : "No file yet.", dataset: { uploadStatus: inp.key } }));
        if (up) {
          var artUrl = "/api/artifacts/" + encodeURIComponent(up.id);
          if (inp.type === "audio") {
            box.appendChild(mk("audio", { class: "audio-preview", attrs: { controls: true, preload: "metadata", src: artUrl } }));
          } else {
            box.appendChild(mk("img", { class: "image-preview", attrs: { src: artUrl, alt: "Uploaded image " + up.name } }));
          }
          box.appendChild(mk("p", { class: "hint", text: "Pick another file to replace it." }));
        }
        box.appendChild(mk("p", { class: "hint", text: (inp.type === "audio" ? "Audio file" : "Image: PNG, JPEG, WebP, GIF or SVG") + " · up to 20 MB." }));
        field.appendChild(box);
      }
      els.runInputs.appendChild(field);
    });
    if (editor.dirty) els.runInputs.appendChild(mk("p", { class: "hint run-dirty-note", text: "Unsaved changes — save the pipeline before running." }));
  }

  function updateUploadStatus(key, text) {
    if (!els.runInputs) return;
    var nodes = els.runInputs.querySelectorAll("[data-upload-status]");
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute("data-upload-status") === key) nodes[i].textContent = text;
    }
  }

  function onRunInputsInput(ev) {
    var t = ev.target;
    if (!t) return;
    clearInvalid(t);
    var key = t.getAttribute("data-run-key");
    if (key === null) return;
    editor.prefill[key] = t.value;
  }

  function onRunInputsChange(ev) {
    var t = ev.target;
    if (!t || t.type !== "file" || !t.hasAttribute("data-upload-key")) return;
    handleFilePicked(t);
  }

  function handleFilePicked(input) {
    if (!editor.pipeline) return;
    var key = input.getAttribute("data-upload-key");
    var file = input.files && input.files[0];
    if (!file) return;
    if (editor.uploadBusy[key]) {
      toast("An upload is still in progress for this input.", "error");
      return;
    }
    var inp = null;
    (editor.pipeline.inputs || []).forEach(function (it) {
      if (it.key === key) inp = it;
    });
    if (!inp) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      toast("That file is larger than the 20 MB upload limit.", "error");
      input.value = "";
      return;
    }
    if (file.size === 0) {
      toast("That file is empty.", "error");
      input.value = "";
      return;
    }
    var type = String(file.type || "").toLowerCase();
    if (!type || type === "application/octet-stream") {
      var guessed = guessMime(file.name);
      if (guessed) type = guessed;
    }
    if (type && !isAllowedMime(type, inp.type)) {
      toast("Unsupported file type (" + type + "). Use " + (inp.type === "audio" ? "an audio file" : "a PNG, JPEG, WebP, GIF or SVG image") + ".", "error");
      input.value = "";
      return;
    }
    var editorKey = editor.key;
    editor.uploadBusy[key] = true;
    input.disabled = true;
    updateUploadStatus(key, "Uploading " + (file.name || "file") + "…");
    request("POST", "/api/uploads?name=" + encodeURIComponent(file.name || "upload"), undefined, { rawBody: file, contentType: type || "application/octet-stream" }).then(
      function (data) {
        editor.uploadBusy[key] = false;
        if (editor.key !== editorKey) {
          toast("Uploaded " + (file.name || "file") + ".", "ok");
          return;
        }
        var art = data && data.artifact ? data.artifact : null;
        if (!art || !art.id) {
          toast("The upload did not return an artifact.", "error");
          renderRunInputs();
          return;
        }
        editor.uploads[key] = { id: art.id, name: art.name || file.name || "upload", bytes: typeof art.bytes === "number" ? art.bytes : file.size, mime: art.mime || type };
        toast("Uploaded " + editor.uploads[key].name + ".", "ok");
        renderRunInputs();
      },
      function (err) {
        editor.uploadBusy[key] = false;
        toast(err.message, "error");
        if (editor.key === editorKey) renderRunInputs();
      }
    );
  }

  function hasBusyUpload() {
    var keys = Object.keys(editor.uploadBusy || {});
    for (var i = 0; i < keys.length; i++) if (editor.uploadBusy[keys[i]]) return true;
    return false;
  }

  // The Run panel shows the pipeline's latest run even when it was not started from this
  // editor visit (fresh page load, or a run started from the Desk / another tab). Entries in
  // state.runs are summaries without step records, so a full run is taken from runCache or
  // fetched once by id before it replaces the "Nothing has run" placeholder.
  function latestRunSummaryFor(pipelineId) {
    var best = null;
    var bestAt = -Infinity;
    for (var i = 0; i < state.runs.length; i++) {
      var r = state.runs[i];
      if (!r || !r.id || r.pipelineId !== pipelineId) continue;
      var d = parseDate(r.createdAt);
      var at = d ? d.getTime() : -Infinity;
      if (!best || at > bestAt) {
        best = r;
        bestAt = at;
      }
    }
    return best;
  }

  function seedEditorLastRun(pipelineId) {
    if (!pipelineId || editor.draft || editor.id !== pipelineId) return;
    var summary = latestRunSummaryFor(pipelineId);
    if (!summary) return;
    var known = editor.lastRun && editor.lastRun.id ? editor.lastRun : null;
    var cached = hasOwn(runCache, summary.id) && runCache[summary.id] && Array.isArray(runCache[summary.id].steps) ? runCache[summary.id] : null;
    if (known && known.id === summary.id) {
      if (cached) editor.lastRun = cached;
      return;
    }
    var summaryAt = parseDate(summary.createdAt);
    var knownAt = known ? parseDate(known.createdAt) : null;
    if (known && (!summaryAt || !knownAt || summaryAt.getTime() <= knownAt.getTime())) return;
    editor.tracked[summary.id] = true;
    if (cached) {
      editor.lastRun = cached;
      if (currentRoute && currentRoute.name === "editor" && currentRoute.id === pipelineId) renderRunStatus();
      return;
    }
    apiGet("/api/runs/" + encodeURIComponent(summary.id)).then(
      function (data) {
        var run = data && data.run ? data.run : null;
        if (!run || !run.id || editor.id !== pipelineId || !editor.tracked[summary.id]) return;
        cacheRun(run);
        upsertRunSummary(summarizeRun(run));
        var current = editor.lastRun && editor.lastRun.id ? editor.lastRun : null;
        if (current && current.id !== run.id) {
          var curAt = parseDate(current.createdAt);
          var runAt = parseDate(run.createdAt);
          if (curAt && runAt && curAt.getTime() > runAt.getTime()) return;
        }
        editor.lastRun = run;
        if (currentRoute && currentRoute.name === "editor" && currentRoute.id === pipelineId) renderRunStatus();
      },
      function () {
        /* keep the placeholder; the next state refresh tries again */
      }
    );
  }

  function resetRunStatus() {
    if (els.runStatus) clear(els.runStatus);
  }

  function renderRunStatus(errorMessage) {
    if (!els.runStatus) return;
    clear(els.runStatus);
    if (errorMessage) {
      // A fresh validation or submit error stands on its own: never sit under a previous run summary.
      els.runStatus.appendChild(mk("p", { class: "form-error", text: String(errorMessage), attrs: { role: "alert" } }));
      return;
    }
    var run = editor.lastRun;
    var hasRun = Boolean(run && run.id);
    if (hasRun) {
      var steps = Array.isArray(run.steps) ? run.steps : [];
      var finished = 0;
      steps.forEach(function (s) {
        if (s && (s.status === "done" || s.status === "failed" || s.status === "cancelled" || s.status === "skipped")) finished += 1;
      });
      var status = hasOwn(RUN_STATUS, run.status) ? run.status : "queued";
      var summary = mk("div", { class: "run-summary run-summary-compact status-" + status });
      summary.appendChild(mk("div", { class: "run-summary-head" }, [statusBadge(run.status, "run"), mk("span", { class: "run-summary-title", text: "Run " + run.id })]));
      var bits = [finished + " of " + steps.length + (steps.length === 1 ? " step" : " steps") + " finished"];
      if (typeof run.durationMs === "number" && isFinite(run.durationMs)) bits.push(fmtDuration(run.durationMs));
      summary.appendChild(mk("p", { class: "run-summary-meta hint", text: bits.join(" · ") }));
      summary.appendChild(mk("div", { class: "run-actions" }, [mk("a", { class: "btn btn-small", href: "#/runs/" + encodeURIComponent(run.id), text: "Open run" })]));
      els.runStatus.appendChild(summary);
    }
    var dirtyNote = editor.dirty && editor.pipeline && !editor.draft;
    if (!hasRun && !dirtyNote) els.runStatus.appendChild(mk("p", { class: "placeholder", text: "Nothing has run from here yet." }));
    if (dirtyNote) els.runStatus.appendChild(mk("p", { class: "hint run-dirty-note", text: "Unsaved changes — save the pipeline before running." }));
  }

  function onRunSubmit(ev) {
    ev.preventDefault();
    if (!editor.pipeline || !state.loaded) return;
    if (editor.draft || !editor.id) {
      toast("Save the pipeline first — its inputs appear here when it is ready to run.", "error");
      return;
    }
    if (editor.pending.run) return;
    if (editor.dirty) {
      var dirtyMsg = "You have unsaved changes. Save the pipeline before running.";
      toast(dirtyMsg, "error");
      renderRunStatus(dirtyMsg);
      return;
    }
    if (hasBusyUpload()) {
      toast("Wait for the upload to finish before running.", "error");
      return;
    }
    var inputs = {};
    var problem = null;
    var list = editor.pipeline.inputs || [];
    for (var i = 0; i < list.length && !problem; i++) {
      var inp = list[i];
      var label = inp.label || inp.key;
      if (inp.type === "text") {
        var node = findRunControl(inp.key);
        var value = node ? node.value : hasOwn(editor.prefill, inp.key) ? editor.prefill[inp.key] : inp.default || "";
        if (inp.required && !String(value).trim()) {
          problem = { message: '"' + label + '" is required.', node: node };
          break;
        }
        inputs[inp.key] = value;
      } else {
        var up = editor.uploads[inp.key];
        if (inp.required && !up) {
          problem = { message: '"' + label + '" is required: upload a' + (inp.type === "audio" ? "n audio file" : "n image") + " first.", node: findRunControl(inp.key) };
          break;
        }
        inputs[inp.key] = up ? up.id : "";
      }
    }
    if (problem) {
      toast(problem.message, "error");
      renderRunStatus(problem.message);
      if (problem.node && problem.node.focus) {
        try {
          problem.node.focus();
        } catch (e) {
          /* ignore */
        }
      }
      return;
    }
    editor.pending.run = true;
    updateEditorButtons();
    var key = editor.key;
    apiSend("POST", "/api/runs", { pipelineId: editor.id, inputs: inputs }).then(
      function (data) {
        editor.pending.run = false;
        if (editor.key === key) updateEditorButtons();
        var run = data && data.run ? data.run : null;
        if (run && run.id) {
          editor.tracked[run.id] = true;
          if (editor.key === key) editor.lastRun = run;
          runCache[run.id] = run;
          runCacheOrder.push(run.id);
          upsertRunSummary(summarizeRun(run));
          if (editor.key === key && currentRoute && currentRoute.name === "editor") renderRunStatus();
          // No run-start toast here: the route change to the run detail clears it in the
          // same turn, so the run page itself (QUEUED, then live step status) is the feedback.
          location.hash = "#/runs/" + encodeURIComponent(run.id);
        } else {
          toast("The server did not return a run.", "error");
        }
      },
      function (err) {
        editor.pending.run = false;
        if (editor.key === key) {
          updateEditorButtons();
          if (currentRoute && currentRoute.name === "editor") renderRunStatus(err.message);
        }
        toast(err.message, "error");
      }
    );
  }

  // ------------------------------------------------------------------ EDITOR: save, duplicate, delete

  function failProblem(message, problem) {
    return { ok: false, message: message, problem: problem || null };
  }

  function stepText(s, field, def, max, label, where, j, out) {
    var v = s[field] === undefined || s[field] === null ? def : String(s[field]);
    if (v.length > max) return failProblem(where + ": " + label + " must be at most " + max + " characters.", { kind: "step", index: j, field: field });
    out[field] = v;
    return null;
  }

  function stepNumber(s, field, def, min, max, integer, label, where, j, out) {
    var raw = s[field];
    var n = raw === "" || raw === undefined || raw === null ? def : Number(raw);
    if (!isFinite(n)) return failProblem(where + ": " + label + " must be a number.", { kind: "step", index: j, field: field });
    if (integer && !Number.isInteger(n)) return failProblem(where + ": " + label + " must be a whole number.", { kind: "step", index: j, field: field });
    if (n < min || n > max) return failProblem(where + ": " + label + " must be between " + min + " and " + max + ".", { kind: "step", index: j, field: field });
    out[field] = n;
    return null;
  }

  function collectPipeline() {
    var p = editor.pipeline;
    if (!p) return failProblem("There is no pipeline to save.", null);
    var name = String(p.name || "").replace(/\s+/g, " ").trim();
    if (!name) return failProblem("Give the pipeline a name before saving.", { kind: "name" });
    if (name.length > 80) return failProblem("The pipeline name must be at most 80 characters.", { kind: "name" });
    var description = String(p.description || "").trim();
    if (description.length > 300) return failProblem("The description must be at most 300 characters.", { kind: "desc" });

    var inputs = p.inputs || [];
    if (inputs.length > MAX_INPUTS) return failProblem("A pipeline can have at most " + MAX_INPUTS + " inputs.", { kind: "add-input" });
    var seenKeys = {};
    var outInputs = [];
    for (var i = 0; i < inputs.length; i++) {
      var it = inputs[i] || {};
      var key = String(it.key || "");
      if (!/^[a-z][a-z0-9_]{0,24}$/.test(key)) return failProblem("Input " + (i + 1) + ": key must start with a letter and use only a–z, 0–9 and _ (max 25 characters).", { kind: "input", index: i, field: "key" });
      if (seenKeys[key]) return failProblem('Input key "' + key + '" is used twice.', { kind: "input", index: i, field: "key" });
      seenKeys[key] = true;
      var type = INPUT_TYPES.indexOf(it.type) >= 0 ? it.type : "text";
      var label = String(it.label || "").trim();
      if (label.length > 40) return failProblem("Input " + (i + 1) + ": label must be at most 40 characters.", { kind: "input", index: i, field: "label" });
      if (!label) label = key;
      var placeholder = String(it.placeholder || "");
      if (placeholder.length > 120) return failProblem("Input " + (i + 1) + ": placeholder must be at most 120 characters.", { kind: "input", index: i, field: "placeholder" });
      var def = type === "text" ? String(it.default || "") : "";
      if (def.length > 4000) return failProblem('Input "' + key + '": default value must be at most 4000 characters.', { kind: "input", index: i, field: "default" });
      outInputs.push({ key: key, label: label, type: type, required: Boolean(it.required), placeholder: placeholder, default: def });
    }

    var steps = p.steps || [];
    if (steps.length < 1) return failProblem("Add at least one step before saving.", { kind: "steps" });
    if (steps.length > MAX_STEPS) return failProblem("A pipeline can have at most " + MAX_STEPS + " steps.", { kind: "steps" });
    var seenIds = {};
    var outSteps = [];
    for (var j = 0; j < steps.length; j++) {
      var s = steps[j] || {};
      var where = "Step " + (j + 1);
      var sid = String(s.id || "");
      if (!/^[a-z][a-z0-9_]{0,24}$/.test(sid)) return failProblem(where + ": id must start with a letter and use only a–z, 0–9 and _.", { kind: "step", index: j, field: "" });
      if (seenIds[sid]) return failProblem(where + ': id "' + sid + '" is used twice.', { kind: "step", index: j, field: "" });
      seenIds[sid] = true;
      if (STEP_TYPES.indexOf(s.type) < 0) return failProblem(where + ": choose a valid step type.", { kind: "step", index: j, field: "" });
      var title = String(s.title || "").trim();
      if (title.length > 60) return failProblem(where + ": title must be at most 60 characters.", { kind: "step", index: j, field: "title" });
      if (!title) title = DEFAULT_STEP_TITLE[s.type] || "Step";
      var info = TYPE_INFO[s.type];
      var engine = info.cap ? String(s.engine || "") : "";
      if (engine && !hasOwn(KINDS, engine)) engine = "";
      if (engine && engine !== "demo" && info.cap && capsOfKind(engine).indexOf(info.cap) < 0) engine = "";
      var model = info.cap ? String(s.model || "").trim() : "";
      if (model.length > 80) return failProblem(where + ": model must be at most 80 characters.", { kind: "step", index: j, field: "model" });
      var out = { id: sid, type: s.type, title: title, engine: engine, model: model };
      var problem = null;
      if (s.type === "llm") {
        problem =
          stepText(s, "system", "", 8000, "System prompt", where, j, out) ||
          stepText(s, "prompt", "{{prev}}", 8000, "Prompt", where, j, out) ||
          stepNumber(s, "temperature", 0.7, 0, 2, false, "Temperature", where, j, out) ||
          stepNumber(s, "maxTokens", 1024, 16, 32768, true, "Max tokens", where, j, out);
      } else if (s.type === "stt") {
        problem = stepText(s, "audio", "{{prev}}", 400, "Audio template", where, j, out) || stepText(s, "language", "", 16, "Language", where, j, out);
      } else if (s.type === "tts") {
        problem = stepText(s, "text", "{{prev}}", 8000, "Text template", where, j, out) || stepText(s, "voice", "", 80, "Voice", where, j, out);
      } else if (s.type === "image") {
        problem =
          stepText(s, "prompt", "{{prev}}", 8000, "Prompt", where, j, out) ||
          stepText(s, "negative", "", 4000, "Negative prompt", where, j, out) ||
          stepNumber(s, "width", 768, 64, 4096, true, "Width", where, j, out) ||
          stepNumber(s, "height", 512, 64, 4096, true, "Height", where, j, out) ||
          stepNumber(s, "steps", 20, 1, 150, true, "Steps", where, j, out) ||
          stepNumber(s, "seed", -1, -1, 2147483647, true, "Seed", where, j, out) ||
          stepText(s, "workflowJson", "", 60000, "Workflow JSON", where, j, out);
      } else if (s.type === "template") {
        problem = stepText(s, "template", "", 8000, "Template", where, j, out);
      } else if (s.type === "output") {
        problem = stepText(s, "value", "{{prev}}", 8000, "Value template", where, j, out);
      }
      if (problem) return problem;
      outSteps.push(out);
    }
    var working = false;
    for (var w = 0; w < outSteps.length; w++) if (outSteps[w].type !== "template") working = true;
    if (!working) return failProblem("A pipeline needs at least one working step (LLM, speech to text, text to speech, image or output).", { kind: "steps" });
    return { ok: true, payload: { name: name, description: description, inputs: outInputs, steps: outSteps } };
  }

  function focusProblem(problem) {
    if (!problem) return;
    var node = null;
    if (problem.kind === "name") node = els.editorName;
    else if (problem.kind === "desc") node = els.editorDesc;
    else if (problem.kind === "input") {
      var row = els.editorInputs.querySelector('.input-row[data-input-index="' + problem.index + '"]');
      node = row ? row.querySelector('[data-field="' + problem.field + '"]') : null;
    } else if (problem.kind === "step") {
      var card = els.pipelineSteps.querySelector('.step-card[data-step-index="' + problem.index + '"]');
      if (card) {
        if (problem.field) node = card.querySelector('[data-field="' + problem.field + '"]');
        if (!node) node = card.querySelector(".step-title");
      }
    } else if (problem.kind === "steps" || problem.kind === "add-input") {
      node = els.btnAddStep;
    }
    if (node && node.focus) {
      try {
        node.focus();
        if (node.select) node.select();
        node.classList.add("is-invalid");
        node.setAttribute("aria-invalid", "true");
      } catch (e) {
        /* ignore */
      }
    }
  }

  function onEditorMetaInput(ev) {
    if (!editor.pipeline) return;
    var t = ev.target;
    if (t === els.editorName) editor.pipeline.name = t.value;
    else if (t === els.editorDesc) editor.pipeline.description = t.value;
    markDirty();
  }

  function onSaveClick() {
    if (!editor.pipeline || editor.pending.save) return;
    var res = collectPipeline();
    if (!res.ok) {
      toast(res.message, "error");
      focusProblem(res.problem);
      return;
    }
    var wasNew = !editor.id || editor.draft;
    var key = editor.key;
    var id = editor.id;
    editor.pending.save = true;
    updateEditorButtons();
    var req = wasNew ? apiSend("POST", "/api/pipelines", res.payload) : apiSend("PUT", "/api/pipelines/" + encodeURIComponent(id), res.payload);
    req.then(
      function (data) {
        editor.pending.save = false;
        var saved = data && data.pipeline ? data.pipeline : null;
        if (!saved) {
          toast("The server did not return the saved pipeline.", "error");
          if (editor.key === key) updateEditorButtons();
          return;
        }
        if (editor.key === key || (wasNew && editor.key === "__new__")) {
          setEditorFromPipeline(saved, { keepRun: true });
          pruneEditorValues();
          if (wasNew) {
            try {
              history.replaceState(null, "", "#/pipelines/" + encodeURIComponent(saved.id));
            } catch (e) {
              /* ignore */
            }
            currentRoute = { name: "editor", id: saved.id };
            renderChrome();
          }
          renderEditor();
        }
        toast(wasNew ? 'Created "' + saved.name + '".' : "Pipeline saved.", "ok");
        loadState({ silent: true, quiet: true });
      },
      function (err) {
        editor.pending.save = false;
        if (editor.key === key) {
          updateEditorButtons();
          renderRunStatus(err.message);
        }
        toast(err.message, "error");
      }
    );
  }

  function onDuplicateEditorClick() {
    if (!editor.pipeline || editor.draft || !editor.id || editor.pending.duplicate) return;
    if (editor.dirty && !window.confirm("Your unsaved changes are not part of the copy. Duplicate the saved version?")) return;
    var id = editor.id;
    editor.pending.duplicate = true;
    updateEditorButtons();
    apiSend("POST", "/api/pipelines/" + encodeURIComponent(id) + "/duplicate").then(
      function (data) {
        editor.pending.duplicate = false;
        updateEditorButtons();
        var copy = data && data.pipeline ? data.pipeline : null;
        if (!copy) {
          toast("The server did not return the copy.", "error");
          return;
        }
        toastForRoute("#/pipelines/" + encodeURIComponent(copy.id), 'Duplicated as "' + copy.name + '".', "ok");
        loadState({ silent: true, quiet: true });
        location.hash = "#/pipelines/" + encodeURIComponent(copy.id);
      },
      function (err) {
        editor.pending.duplicate = false;
        updateEditorButtons();
        toast(err.message, "error");
      }
    );
  }

  function onDeleteEditorClick() {
    if (!editor.pipeline || editor.draft || !editor.id || editor.pending.delete) return;
    var id = editor.id;
    var key = editor.key;
    var name = editor.pipeline.name || "this pipeline";
    if (!window.confirm('Delete "' + name + '"? This cannot be undone.')) return;
    editor.pending.delete = true;
    updateEditorButtons();
    apiSend("DELETE", "/api/pipelines/" + encodeURIComponent(id)).then(
      function () {
        toastForRoute("#/pipelines", 'Deleted "' + name + '".', "ok");
        if (editor.key === key) {
          editor.key = null;
          editor.id = null;
          editor.pipeline = null;
          editor.draft = false;
          editor.pending = {};
        }
        loadState({ silent: true, quiet: true });
        if (currentRoute && currentRoute.name === "editor" && currentRoute.id === id) location.hash = "#/pipelines";
      },
      function (err) {
        editor.pending.delete = false;
        if (editor.key === key) updateEditorButtons();
        toast(err.message, "error");
      }
    );
  }

  // ------------------------------------------------------------------ RUNS

  function upsertRunSummary(summary) {
    if (!summary || !summary.id) return;
    var idx = -1;
    for (var i = 0; i < state.runs.length; i++) {
      if (state.runs[i].id === summary.id) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) state.runs[idx] = summary;
    else state.runs.unshift(summary);
    if (state.runs.length > MAX_RUNS_SHOWN) state.runs.length = MAX_RUNS_SHOWN;
  }

  function summarizeRun(run) {
    var inputs = run && run.inputs && typeof run.inputs === "object" ? run.inputs : {};
    var keys = Object.keys(inputs);
    var inputPreview = "";
    for (var i = 0; i < keys.length && !inputPreview; i++) {
      var v = inputs[keys[i]];
      if (typeof v === "string" && v.trim() && !/^art_[a-z0-9]+$/.test(v)) inputPreview = v.replace(/\s+/g, " ").trim().slice(0, 80);
    }
    if (!inputPreview) {
      for (var j = 0; j < keys.length && !inputPreview; j++) {
        var u = inputs[keys[j]];
        if (typeof u === "string" && /^art_[a-z0-9]+$/.test(u)) inputPreview = "uploaded file";
      }
    }
    var o = run && run.output ? run.output : null;
    var outputKind = o && o.kind ? o.kind : null;
    var outputPreview = "";
    if (o && o.kind === "text") outputPreview = String(o.text || "").replace(/\s+/g, " ").trim().slice(0, 80);
    else if (o && (o.kind === "audio" || o.kind === "image")) outputPreview = String(o.name || o.kind);
    return {
      id: run.id,
      pipelineId: run.pipelineId,
      pipelineName: run.pipelineName,
      status: run.status,
      createdAt: run.createdAt,
      startedAt: run.startedAt || null,
      endedAt: run.endedAt || null,
      durationMs: typeof run.durationMs === "number" ? run.durationMs : null,
      inputPreview: inputPreview,
      outputKind: outputKind,
      outputPreview: outputPreview
    };
  }

  function cacheRun(run) {
    if (!run || !run.id) return;
    if (!hasOwn(runCache, run.id)) runCacheOrder.push(run.id);
    runCache[run.id] = run;
    while (runCacheOrder.length > 40) {
      var evicted = false;
      for (var i = 0; i < runCacheOrder.length && !evicted; i++) {
        var id = runCacheOrder[i];
        if (id === run.id || id === detailState.id) continue;
        runCacheOrder.splice(i, 1);
        delete runCache[id];
        evicted = true;
      }
      if (!evicted) break;
    }
  }

  function onRunEvent(run) {
    cacheRun(run);
    upsertRunSummary(summarizeRun(run));
    var route = currentRoute || { name: "desk" };
    if (editor.tracked && editor.tracked[run.id]) {
      editor.lastRun = run;
      if (route.name === "editor") renderRunStatus();
    }
    if (route.name === "desk") {
      updateStats();
      renderDeskRecent();
    } else if (route.name === "runs") {
      if (!route.id) {
        // Land on the newest run instead of an empty "Nothing selected" pane.
        if (selectNewestRun()) return;
        renderRunsList(null);
      } else {
        renderRunsList(route.id);
        if (route.id === run.id) {
          detailState.id = run.id;
          if (els.runDetail) els.runDetail.hidden = false;
          if (els.runDetailEmpty) els.runDetailEmpty.hidden = true;
          renderRunDetail(run);
        }
      }
    } else if (route.name === "editor") {
      if (editor.tracked && editor.tracked[run.id]) renderRunStatus();
      if (editor.pipeline && editor.id) seedEditorLastRun(editor.id);
    } else if (route.name === "pipelines") {
      if (els.pipelineList && !els.pipelineList.querySelector('[aria-busy="true"]')) renderPipelines();
    }
  }

  function refreshRuns() {
    apiGet("/api/runs?limit=50").then(
      function (data) {
        if (!data || !Array.isArray(data.runs)) return;
        var map = {};
        data.runs.forEach(function (r) {
          if (r && r.id) map[r.id] = r;
        });
        var extras = state.runs.filter(function (r) {
          return r && r.id && !hasOwn(map, r.id);
        });
        var merged = extras.concat(data.runs);
        merged.sort(function (a, b) {
          var da = parseDate(a.createdAt);
          var db = parseDate(b.createdAt);
          var va = da ? da.getTime() : 0;
          var vb = db ? db.getTime() : 0;
          if (vb !== va) return vb - va;
          return String(b.id).localeCompare(String(a.id));
        });
        state.runs = merged.slice(0, MAX_RUNS_SHOWN);
        var route = currentRoute || { name: "desk" };
        if (route.name === "runs") {
          if (!route.id) {
            if (selectNewestRun()) return;
            renderRunsList(null);
          } else renderRunsList(route.id);
        }
        else if (route.name === "desk") {
          renderDeskRecent();
          updateStats();
        }
      },
      function () {
        /* keep what we already have */
      }
    );
  }

  // The runs list is kept newest-first, so the first entry is the newest run.
  function newestRunId() {
    var r = state.runs && state.runs[0];
    return r && r.id ? r.id : null;
  }

  function selectNewestRun() {
    var id = newestRunId();
    if (!id) return false;
    location.replace("#/runs/" + encodeURIComponent(id));
    return true;
  }

  function renderRunsList(activeId) {
    if (!els.runsList || !state.loaded) return;
    clear(els.runsList);
    var runs = state.runs;
    if (els.runsEmpty) els.runsEmpty.hidden = runs.length > 0;
    runs.forEach(function (r) {
      els.runsList.appendChild(runRow(r, activeId === r.id, null));
    });
  }

  function closeRunDetail() {
    detailState.id = null;
    detailState.token += 1;
    detailState.cancelBusy = false;
    if (els.runDetail) {
      els.runDetail.hidden = true;
      clear(els.runDetail);
    }
    if (els.runDetailEmpty) els.runDetailEmpty.hidden = false;
  }

  function showRunDetailError(title, body) {
    if (!els.runDetail) return;
    els.runDetail.hidden = false;
    if (els.runDetailEmpty) els.runDetailEmpty.hidden = true;
    els.runDetail.replaceChildren(
      mk("div", { class: "empty" }, [mk("p", { class: "empty-title", text: title }), mk("p", { class: "empty-body", text: body }), mk("a", { class: "btn btn-small", href: "#/runs", text: "Back to runs" })])
    );
  }

  function openRun(id) {
    detailState.id = id;
    detailState.token += 1;
    detailState.cancelBusy = false;
    var token = detailState.token;
    if (els.runDetail) els.runDetail.hidden = false;
    if (els.runDetailEmpty) els.runDetailEmpty.hidden = true;
    var cached = hasOwn(runCache, id) ? runCache[id] : null;
    if (cached) renderRunDetail(cached);
    else setPlaceholder(els.runDetail, "Loading run…");
    apiGet("/api/runs/" + encodeURIComponent(id)).then(
      function (data) {
        if (token !== detailState.token) return;
        var run = data && data.run ? data.run : null;
        if (!run || !run.id) {
          showRunDetailError("Could not load this run", "The server did not return the run.");
          return;
        }
        cacheRun(run);
        upsertRunSummary(summarizeRun(run));
        if (currentRoute && currentRoute.name === "runs" && currentRoute.id === id) {
          renderRunsList(id);
          if (!cached || JSON.stringify(cached) !== JSON.stringify(run)) renderRunDetail(run);
        }
      },
      function (err) {
        if (token !== detailState.token) return;
        if (!cached) showRunDetailError(err.status === 404 ? "Run not found" : "Could not load this run", err.message);
        else if (!err.network) toast(err.message, "error");
      }
    );
  }

  function artifactUrl(id) {
    return "/api/artifacts/" + encodeURIComponent(id);
  }

  function buildTextBlock(text, className) {
    var wrap = mk("div", { class: className || "timeline-output" });
    var value = String(text === undefined || text === null ? "" : text);
    wrap.appendChild(mk("pre", { class: "timeline-text", text: value || "(empty)" }));
    wrap.appendChild(
      mk("div", { class: "output-actions" }, [
        mk("button", {
          type: "button",
          class: "btn btn-small",
          text: "Copy",
          attrs: { "aria-label": "Copy this text" },
          on: {
            click: function () {
              copyText(value, "Text copied.");
            }
          }
        })
      ])
    );
    return wrap;
  }

  function buildArtifactBlock(out) {
    var kind = out && out.kind === "audio" ? "audio" : "image";
    var wrap = mk("div", { class: "timeline-output artifact-output" });
    if (!out || !out.artifactId) {
      wrap.appendChild(mk("p", { class: "hint", text: "No artifact was saved for this output." }));
      return wrap;
    }
    var url = artifactUrl(out.artifactId);
    var name = out.name || (kind === "audio" ? "audio" : "image");
    if (kind === "audio") {
      wrap.appendChild(mk("audio", { class: "output-audio audio-player", attrs: { controls: true, preload: "metadata", src: url } }));
    } else {
      wrap.appendChild(mk("img", { class: "output-image", attrs: { src: url, alt: out.name ? "Image output " + out.name : "Image output", loading: "lazy", decoding: "async" } }));
    }
    var actions = mk("div", { class: "artifact-actions" }, [
      mk("a", { class: "btn btn-small", href: url + "?download=1", text: "Download", attrs: { download: name, title: "Save " + name } })
    ]);
    if (kind === "image") actions.appendChild(mk("a", { class: "btn btn-small", href: url, text: "Open image", attrs: { target: "_blank", rel: "noopener noreferrer" } }));
    if (out.width && out.height) {
      var dims = out.width + " × " + out.height;
      if (out.seed !== undefined && out.seed !== null) dims += " · seed " + out.seed;
      actions.appendChild(mk("span", { class: "hint", text: dims }));
    }
    wrap.appendChild(actions);
    return wrap;
  }

  function buildTimelineStep(step, i) {
    var src = step && typeof step === "object" ? step : {};
    var type = STEP_TYPES.indexOf(src.type) >= 0 ? src.type : "output";
    var info = TYPE_INFO[type];
    var st = hasOwn(STEP_STATUS, src.status) ? src.status : "pending";
    var card = mk("article", {
      class: "timeline-step run-step status-" + st + " type-" + type,
      dataset: { stepId: str(src.id, ""), status: st },
      attrs: { "data-status": st, "data-type": type }
    });
    var dot = mk("span", { class: "timeline-dot", text: STEP_GLYPH[st] || "○", attrs: { "aria-hidden": "true", title: statusText(st, "step") } });
    var meta = mk("span", { class: "timeline-meta" });
    if (info.cap) meta.appendChild(mk("span", { class: "timeline-engine", text: engineUsedText(src), attrs: { title: "Engine and model used" } }));
    if (typeof src.durationMs === "number" && isFinite(src.durationMs)) meta.appendChild(mk("span", { class: "timeline-duration", text: fmtDuration(src.durationMs) }));
    meta.appendChild(statusBadge(src.status, "step"));
    var titleText = i + 1 + ". " + (src.title || info.full);
    card.appendChild(mk("div", { class: "timeline-head" }, [dot, mk("h4", { class: "timeline-title", text: titleText }), typeBadge(type), meta]));

    var body = mk("div", { class: "timeline-body" });
    if (src.error) body.appendChild(mk("p", { class: "timeline-error", text: "Error: " + src.error, attrs: { role: "alert" } }));
    var out = src.output && typeof src.output === "object" ? src.output : null;
    var shown = false;
    if (out) {
      if (out.kind === "audio" || out.kind === "image") {
        body.appendChild(buildArtifactBlock(out));
        shown = true;
        if (typeof out.text === "string" && out.text) {
          body.appendChild(mk("p", { class: "hint", text: out.kind === "audio" ? "Spoken text" : "Text" }));
          body.appendChild(buildTextBlock(out.text, "timeline-output timeline-text-block"));
        }
      } else if (typeof out.text === "string") {
        body.appendChild(buildTextBlock(out.text, "timeline-output"));
        shown = true;
      } else if (out.kind === "text") {
        body.appendChild(buildTextBlock("", "timeline-output"));
        shown = true;
      }
    }
    if (!shown) {
      var msg = "";
      if (st === "pending") msg = "Waiting to run.";
      else if (st === "running") msg = "Running…";
      else if (st === "skipped") msg = "Skipped because an earlier step did not finish.";
      else if (st === "cancelled") msg = "Cancelled.";
      else if (st === "failed") msg = "No output.";
      else if (st === "done" && !src.error) msg = "Finished without text or media output.";
      if (msg) body.appendChild(mk("p", { class: "timeline-state hint", text: msg }));
    }
    card.appendChild(body);
    return card;
  }

  function buildFinalOutput(output) {
    var out = output && typeof output === "object" ? output : null;
    var panel = mk("section", { class: "output-panel" });
    var kind = out && (out.kind === "audio" || out.kind === "image") ? out.kind : "text";
    panel.appendChild(
      mk("header", { class: "output-head" }, [mk("h4", { text: "Final output" }), mk("span", { class: "type-badge output-kind", text: kind === "audio" ? "Audio" : kind === "image" ? "Image" : "Text" })])
    );
    if (!out) {
      panel.appendChild(mk("p", { class: "hint", text: "No output." }));
      return panel;
    }
    if (out.kind === "audio" || out.kind === "image") {
      panel.appendChild(buildArtifactBlock(out));
      if (typeof out.text === "string" && out.text) panel.appendChild(buildTextBlock(out.text, "output-text-block"));
    } else {
      var text = String(out.text === undefined || out.text === null ? "" : out.text);
      panel.appendChild(mk("pre", { class: "output-text", text: text || "(empty)" }));
      panel.appendChild(
        mk("div", { class: "output-actions artifact-actions" }, [
          mk("button", {
            type: "button",
            class: "btn btn-small",
            text: "Copy text",
            on: {
              click: function () {
                copyText(text, "Output copied.");
              }
            }
          })
        ])
      );
    }
    return panel;
  }

  function renderRunDetail(run) {
    if (!els.runDetail || !run || typeof run !== "object") return;
    els.runDetail.hidden = false;
    if (els.runDetailEmpty) els.runDetailEmpty.hidden = true;
    els.runDetail.replaceChildren();
    var status = hasOwn(RUN_STATUS, run.status) ? run.status : "queued";
    var steps = Array.isArray(run.steps) ? run.steps : [];

    var summary = mk("div", { class: "run-summary status-" + status, dataset: { runId: run.id, status: status }, attrs: { "data-status": status } });
    var title = mk("h3", { class: "run-summary-title" });
    if (run.pipelineId && findPipeline(run.pipelineId)) {
      title.appendChild(mk("a", { href: "#/pipelines/" + encodeURIComponent(run.pipelineId), text: run.pipelineName || "Untitled pipeline", attrs: { title: "Open the pipeline in the editor" } }));
    } else {
      title.textContent = run.pipelineName || "Untitled pipeline";
    }
    summary.appendChild(mk("div", { class: "run-summary-head" }, [title, statusBadge(run.status, "run")]));
    var meta = mk("div", { class: "run-summary-meta" });
    meta.appendChild(mk("code", { class: "run-id", text: run.id || "" }));
    meta.appendChild(mk("span", { text: " · created " }));
    meta.appendChild(agoSpan(run.createdAt));
    if (run.startedAt) {
      meta.appendChild(mk("span", { text: " · started " }));
      meta.appendChild(agoSpan(run.startedAt));
    }
    meta.appendChild(mk("span", { text: " · " + steps.length + (steps.length === 1 ? " step" : " steps") }));
    if (typeof run.durationMs === "number" && isFinite(run.durationMs)) meta.appendChild(mk("span", { text: " · took " + fmtDuration(run.durationMs) }));
    else if (status === "running" || status === "queued") meta.appendChild(mk("span", { text: " · in progress" }));
    summary.appendChild(meta);

    var actions = mk("div", { class: "run-actions" });
    actions.appendChild(mk("button", { type: "button", class: "btn btn-small", text: "Run again", attrs: { title: "Open this pipeline in the editor" }, on: { click: function () { runAgain(run); } } }));
    actions.appendChild(
      mk("button", {
        type: "button",
        class: "btn btn-small",
        text: "Copy JSON",
        attrs: { title: "Copy the full run as JSON" },
        on: {
          click: function () {
            copyText(JSON.stringify(run, null, 2), "Run JSON copied.");
          }
        }
      })
    );
    if (status === "queued" || status === "running") {
      actions.appendChild(
        mk("button", {
          type: "button",
          class: "btn btn-small btn-danger",
          text: detailState.cancelBusy ? "Cancelling…" : "Cancel run",
          disabled: detailState.cancelBusy,
          attrs: { "aria-busy": detailState.cancelBusy ? "true" : "false", title: "Stop this run at the next step boundary" },
          on: {
            click: function () {
              cancelRun(run.id);
            }
          }
        })
      );
    }
    summary.appendChild(actions);
    els.runDetail.appendChild(summary);

    if (run.error) {
      els.runDetail.appendChild(mk("div", { class: "run-error timeline-error", attrs: { role: "alert" } }, [mk("strong", { text: "Error: " }), document.createTextNode(String(run.error))]));
    } else if (status === "cancelled") {
      els.runDetail.appendChild(mk("p", { class: "run-note hint", text: "This run was cancelled before it finished." }));
    }

    var timeline = mk("div", { class: "run-timeline" });
    if (!steps.length) {
      timeline.appendChild(mk("p", { class: "placeholder", text: status === "queued" ? "Waiting in the queue…" : "This run has no recorded steps." }));
    }
    steps.forEach(function (step, i) {
      if (i > 0) {
        var prev = steps[i - 1] || {};
        var prevInfo = TYPE_INFO[prev.type] || TYPE_INFO.template;
        timeline.appendChild(cableEl(prevInfo.colour));
      }
      timeline.appendChild(buildTimelineStep(step, i));
    });
    els.runDetail.appendChild(timeline);

    if (run.output) els.runDetail.appendChild(buildFinalOutput(run.output));
    else if (status === "succeeded") {
      els.runDetail.appendChild(
        mk("section", { class: "output-panel" }, [mk("header", { class: "output-head" }, mk("h4", { text: "Final output" })), mk("p", { class: "hint", text: "This run finished without an output." })])
      );
    }
  }

  function runAgain(run) {
    if (!run || !run.pipelineId) return;
    var p = findPipeline(run.pipelineId);
    var values = {};
    if (p && run.inputs && typeof run.inputs === "object") {
      (p.inputs || []).forEach(function (inp) {
        if (inp.type === "text" && typeof run.inputs[inp.key] === "string") values[inp.key] = run.inputs[inp.key];
      });
    }
    pendingPrefill = { pipelineId: run.pipelineId, values: values };
    focusRunFor = run.pipelineId;
    location.hash = "#/pipelines/" + encodeURIComponent(run.pipelineId);
  }

  function cancelRun(runId) {
    if (detailState.cancelBusy || !runId) return;
    detailState.cancelBusy = true;
    if (hasOwn(runCache, runId) && detailState.id === runId) renderRunDetail(runCache[runId]);
    apiSend("POST", "/api/runs/" + encodeURIComponent(runId) + "/cancel").then(
      function (data) {
        detailState.cancelBusy = false;
        var fresh = data && data.run ? data.run : null;
        if (fresh && fresh.id) {
          cacheRun(fresh);
          upsertRunSummary(summarizeRun(fresh));
        }
        var stopped = fresh && fresh.status === "cancelled";
        toast(stopped ? "Run cancelled." : "Stopping the run…", stopped ? "ok" : undefined);
        if (detailState.id === runId && fresh) renderRunDetail(fresh);
        if (currentRoute && currentRoute.name === "runs") renderRunsList(currentRoute.id || null);
      },
      function (err) {
        detailState.cancelBusy = false;
        toast(err.message, "error");
        if (detailState.id === runId && hasOwn(runCache, runId)) renderRunDetail(runCache[runId]);
        if (err.status === 409) {
          apiGet("/api/runs/" + encodeURIComponent(runId)).then(
            function (d) {
              if (d && d.run) {
                cacheRun(d.run);
                upsertRunSummary(summarizeRun(d.run));
                if (detailState.id === runId) renderRunDetail(d.run);
                if (currentRoute && currentRoute.name === "runs") renderRunsList(currentRoute.id || null);
              }
            },
            function () {
              /* ignore */
            }
          );
        }
      }
    );
  }

  // ------------------------------------------------------------------ ENGINES

  function replaceEngineLocally(id, fresh, status) {
    for (var i = 0; i < state.engines.length; i++) {
      if (state.engines[i].id === id) {
        var merged = Object.assign({}, state.engines[i], fresh || {});
        merged.id = id;
        if (status) merged.status = status;
        else if (fresh && fresh.status) merged.status = fresh.status;
        state.engines[i] = merged;
        return;
      }
    }
  }

  function updateDiscoverHint() {
    if (!els.discoverHint) return;
    if (state.loaded && state.meta.demo) {
      els.discoverHint.textContent = "Simulated mode is on, so localhost discovery is switched off. Start jackfield without --demo to scan for real engines on their usual ports.";
    }
  }

  function renderEngines() {
    if (!els.engineList || !state.loaded) return;
    clear(els.engineList);
    var list = state.engines;
    if (els.engineEmpty) els.engineEmpty.hidden = list.length > 0;
    updateDiscoverHint();
    list.forEach(function (e) {
      var st = e.status && typeof e.status === "object" ? e.status : { online: false, models: [], checkedAt: null, error: null };
      var online = Boolean(st.online);
      var enabled = e.enabled !== false;
      var name = e.name || kindLabel(e.kind);
      var card = mk("article", {
        class: "engine-card " + (online ? "is-online" : "is-offline") + (enabled ? "" : " is-disabled"),
        dataset: { engineId: e.id, kind: e.kind }
      });
      var actions = mk("div", { class: "engine-actions" }, [
        mk("button", { type: "button", class: "btn btn-small", text: "Refresh", dataset: { action: "refresh-engine" }, attrs: { "aria-label": "Refresh " + name } }),
        mk("button", { type: "button", class: "btn btn-small", text: enabled ? "Disable" : "Enable", dataset: { action: "toggle-engine" }, attrs: { "aria-label": (enabled ? "Disable " : "Enable ") + name } }),
        mk("button", { type: "button", class: "btn btn-small btn-danger", text: "Delete", dataset: { action: "delete-engine" }, attrs: { "aria-label": "Delete " + name } })
      ]);
      card.appendChild(
        mk("div", { class: "engine-card-head" }, [
          mk("span", { class: "led " + (online ? "online" : "offline"), attrs: { role: "img", "aria-label": online ? "Online" : "Offline" } }),
          mk("h3", { class: "engine-name", text: name }),
          mk("span", { class: "engine-kind", text: kindLabel(e.kind) + " · " + e.kind }),
          mk("span", { class: "status-text", text: online ? "Online" : "Offline" }),
          actions
        ])
      );
      card.appendChild(mk("p", { class: "engine-url mono", text: e.url ? e.url : "No address needed — simulated inside jackfield." }));
      var models = mk("div", { class: "engine-models" });
      var ids = modelIdsOf(st);
      if (ids.length) {
        ids.forEach(function (id) {
          models.appendChild(mk("span", { class: "model-chip", text: id }));
        });
      } else {
        models.appendChild(mk("span", { class: "hint", text: online ? "No models reported." : "No models — the engine did not answer." }));
      }
      card.appendChild(models);
      card.appendChild(mk("p", { class: "hint engine-enabled", text: enabled ? "Enabled — runs may pick this engine for " + capsOfKind(e.kind).join(", ") + " steps." : "Disabled — runs skip this engine." }));
      if (e.config && e.config.defaultModel) card.appendChild(mk("p", { class: "hint engine-default", text: "Default model: " + e.config.defaultModel }));
      if (st.checkedAt) card.appendChild(mk("p", { class: "hint engine-checked" }, [document.createTextNode("Last checked "), agoSpan(st.checkedAt)]));
      else card.appendChild(mk("p", { class: "hint engine-checked", text: "Not checked yet." }));
      if (!online && st.error) card.appendChild(mk("p", { class: "engine-error", text: "Last error: " + st.error }));
      els.engineList.appendChild(card);
    });
  }

  function onEngineListClick(ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest("button[data-action]") : null;
    if (!btn || btn.disabled) return;
    var card = btn.closest(".engine-card");
    if (!card) return;
    var id = card.getAttribute("data-engine-id");
    var engine = null;
    state.engines.forEach(function (e) {
      if (e.id === id) engine = e;
    });
    if (!engine) return;
    var action = btn.getAttribute("data-action");
    if (action === "refresh-engine") doEngineRefresh(engine, btn);
    else if (action === "toggle-engine") doEngineToggle(engine, btn);
    else if (action === "delete-engine") doEngineDelete(engine, btn);
  }

  function doEngineRefresh(engine, btn) {
    btn.disabled = true;
    btn.textContent = "Checking…";
    btn.setAttribute("aria-busy", "true");
    var name = engine.name || kindLabel(engine.kind);
    apiSend("POST", "/api/engines/" + encodeURIComponent(engine.id) + "/refresh").then(
      function (data) {
        var fresh = data && data.engine ? data.engine : null;
        var status = data && data.status ? data.status : fresh && fresh.status ? fresh.status : null;
        replaceEngineLocally(engine.id, fresh, status);
        var online = Boolean(status && status.online);
        toast(name + (online ? " is online." : " is offline" + (status && status.error ? ": " + status.error : ".")), online ? "ok" : "warn");
        renderChrome();
        if (currentRoute && currentRoute.name === "engines") renderEngines();
        else if (currentRoute && currentRoute.name === "desk") renderDesk();
      },
      function (err) {
        btn.disabled = false;
        btn.textContent = "Refresh";
        btn.removeAttribute("aria-busy");
        toast(err.message, "error");
      }
    );
  }

  function doEngineToggle(engine, btn) {
    var enable = engine.enabled === false;
    var name = engine.name || kindLabel(engine.kind);
    btn.disabled = true;
    btn.textContent = enable ? "Enabling…" : "Disabling…";
    btn.setAttribute("aria-busy", "true");
    apiSend("PATCH", "/api/engines/" + encodeURIComponent(engine.id), { enabled: enable }).then(
      function (data) {
        var fresh = data && data.engine ? data.engine : null;
        var status = data && data.status ? data.status : fresh && fresh.status ? fresh.status : null;
        replaceEngineLocally(engine.id, fresh, status);
        if (fresh && fresh.enabled !== undefined) {
          for (var i = 0; i < state.engines.length; i++) if (state.engines[i].id === engine.id) state.engines[i].enabled = Boolean(fresh.enabled);
        } else {
          for (var j = 0; j < state.engines.length; j++) if (state.engines[j].id === engine.id) state.engines[j].enabled = enable;
        }
        toast(name + (enable ? " enabled." : " disabled."), "ok");
        renderChrome();
        if (currentRoute && currentRoute.name === "engines") renderEngines();
      },
      function (err) {
        toast(err.message, "error");
        if (currentRoute && currentRoute.name === "engines") renderEngines();
      }
    );
  }

  function doEngineDelete(engine, btn) {
    var name = engine.name || kindLabel(engine.kind);
    if (!window.confirm('Remove "' + name + '"? Pipelines that rely on it will fail until another engine of that kind is added.')) return;
    btn.disabled = true;
    btn.textContent = "Removing…";
    btn.setAttribute("aria-busy", "true");
    apiSend("DELETE", "/api/engines/" + encodeURIComponent(engine.id)).then(
      function () {
        state.engines = state.engines.filter(function (e) {
          return e.id !== engine.id;
        });
        toast('Removed "' + name + '".', "ok");
        renderChrome();
        if (currentRoute && currentRoute.name === "engines") renderEngines();
        else if (currentRoute && currentRoute.name === "desk") renderDesk();
        loadState({ silent: true, quiet: true });
      },
      function (err) {
        btn.disabled = false;
        btn.textContent = "Delete";
        btn.removeAttribute("aria-busy");
        toast(err.message, "error");
      }
    );
  }

  function onDiscoverClick() {
    if (!els.btnDiscover || els.btnDiscover.disabled) return;
    setBtnBusy(els.btnDiscover, true, "Scanning…");
    apiSend("POST", "/api/engines/discover", { add: true }).then(
      function (data) {
        setBtnBusy(els.btnDiscover, false);
        renderDiscoverResult(data);
        var found = data && Array.isArray(data.found) ? data.found : [];
        if (data && data.notice) {
          toast(String(data.notice), "warn");
        } else if (!found.length) {
          toast("No local engines answered on the usual ports.", undefined);
        } else {
          var added = typeof data.added === "number" ? data.added : null;
          toast("Found " + found.length + (found.length === 1 ? " engine" : " engines") + (added !== null ? " — added " + added + " new." : "."), "ok");
        }
        loadState({ silent: true, quiet: true });
      },
      function (err) {
        setBtnBusy(els.btnDiscover, false);
        toast(err.message, "error");
      }
    );
  }

  function renderDiscoverResult(data) {
    if (!els.discoverResult) return;
    clear(els.discoverResult);
    if (!data || typeof data !== "object") {
      els.discoverResult.appendChild(mk("p", { class: "placeholder", text: "The scan did not return a result." }));
      return;
    }
    var found = Array.isArray(data.found) ? data.found : [];
    if (data.notice) els.discoverResult.appendChild(mk("p", { class: "discover-notice", text: String(data.notice) }));
    if (!found.length) {
      if (!data.notice) {
        els.discoverResult.appendChild(mk("p", { class: "placeholder", text: "No local engines answered on the usual ports. Start one (Ollama, ComfyUI, whisper.cpp, Kokoro…) or add it by address below." }));
      }
      return;
    }
    var added = typeof data.added === "number" ? data.added : null;
    var summary = "Probed " + (data.probed !== undefined ? data.probed + " addresses" : "localhost") + " — found " + found.length + (added !== null ? ", added " + added + " new." : ".");
    els.discoverResult.appendChild(mk("p", { class: "discover-summary hint", text: summary }));
    var list = mk("div", { class: "discover-list" });
    found.forEach(function (f) {
      var item = mk("div", { class: "discover-item" });
      var registered = Boolean(f.registered);
      var top = mk("div", { class: "discover-item-head" }, [
        mk("span", { class: "discover-name", text: f.name || kindLabel(f.kind) }),
        mk("span", { class: "discover-kind hint", text: kindLabel(f.kind) + " · " + f.kind }),
        mk("span", { class: "status-badge " + (registered ? "status-succeeded" : "status-queued"), text: registered ? "Registered" : "Not registered" })
      ]);
      item.appendChild(top);
      item.appendChild(mk("div", { class: "discover-url mono", text: f.url || "" }));
      var chips = mk("div", { class: "engine-models" });
      var ids = modelIdsOf({ models: f.models || [] });
      if (ids.length) {
        ids.slice(0, 8).forEach(function (id) {
          chips.appendChild(mk("span", { class: "model-chip", text: id }));
        });
        if (ids.length > 8) chips.appendChild(mk("span", { class: "hint", text: "+" + (ids.length - 8) + " more" }));
      } else {
        chips.appendChild(mk("span", { class: "hint", text: "No models listed" }));
      }
      item.appendChild(chips);
      list.appendChild(item);
    });
    els.discoverResult.appendChild(list);
  }

  function clearEngineFormErrors() {
    if (!els.formEngine) return;
    var errs = els.formEngine.querySelectorAll(".field-error");
    for (var i = 0; i < errs.length; i++) if (errs[i].parentNode) errs[i].parentNode.removeChild(errs[i]);
    var bad = els.formEngine.querySelectorAll("[aria-invalid='true']");
    for (var j = 0; j < bad.length; j++) {
      bad[j].removeAttribute("aria-invalid");
      bad[j].classList.remove("is-invalid");
    }
  }

  function showEngineFormError(control, message) {
    toast(message, "error");
    if (!control) return;
    control.setAttribute("aria-invalid", "true");
    control.classList.add("is-invalid");
    var host = control.parentNode || els.formEngine;
    var existing = host.querySelector ? host.querySelector(".field-error") : null;
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    host.appendChild(mk("p", { class: "field-error", text: message, attrs: { role: "alert" } }));
    try {
      control.focus();
    } catch (e) {
      /* ignore */
    }
  }

  function syncEngineUrlForKind(userChanged) {
    if (!els.engKind || !els.engUrl) return;
    var kind = els.engKind.value;
    var info = KINDS[kind] || KINDS.ollama;
    var current = els.engUrl.value.trim();
    var isDefault = false;
    Object.keys(KINDS).forEach(function (k) {
      if (KINDS[k].defaultUrl && KINDS[k].defaultUrl === current) isDefault = true;
    });
    if (!current || (userChanged && isDefault)) els.engUrl.value = info.defaultUrl || "";
    els.engUrl.placeholder = info.defaultUrl || "Not needed for the simulated demo engine";
  }

  function onEngineSubmit(ev) {
    ev.preventDefault();
    if (!els.formEngine || !els.engSubmit || els.engSubmit.disabled) return;
    clearEngineFormErrors();
    var kind = els.engKind ? els.engKind.value : "ollama";
    if (!hasOwn(KINDS, kind)) kind = "ollama";
    var info = KINDS[kind];
    var name = els.engName ? els.engName.value.trim() : "";
    if (name.length > 60) {
      showEngineFormError(els.engName, "Name must be at most 60 characters.");
      return;
    }
    var url = els.engUrl ? els.engUrl.value.trim() : "";
    if (kind !== "demo") {
      if (!url) {
        showEngineFormError(els.engUrl, "Address is required, for example " + (info.defaultUrl || "http://127.0.0.1:11434") + ".");
        return;
      }
      if (!/^https?:\/\//i.test(url)) {
        showEngineFormError(els.engUrl, "The address must start with http:// or https://.");
        return;
      }
    }
    var rawConfig = els.engConfig ? els.engConfig.value.trim() : "";
    var config = {};
    if (rawConfig) {
      try {
        config = JSON.parse(rawConfig);
      } catch (e) {
        showEngineFormError(els.engConfig, 'Settings must be valid JSON, for example {"defaultModel": "llama3.2"}.');
        return;
      }
      if (config === null || typeof config !== "object" || Array.isArray(config)) {
        showEngineFormError(els.engConfig, 'Settings must be a JSON object, for example {"defaultModel": "llama3.2"}.');
        return;
      }
    }
    var body = { kind: kind, name: name, url: kind === "demo" ? "" : url, config: config };
    setBtnBusy(els.engSubmit, true, "Adding…");
    apiSend("POST", "/api/engines", body).then(
      function (data) {
        setBtnBusy(els.engSubmit, false);
        var engine = data && data.engine ? data.engine : null;
        var status = data && data.status ? data.status : engine && engine.status ? engine.status : null;
        var online = Boolean(status && status.online);
        var label = engine ? engine.name : name || info.option;
        var message = 'Added "' + label + '" — ' + (online ? "online." : "offline" + (status && status.error ? ": " + status.error : "."));
        toast(message, online ? "ok" : "warn");
        els.formEngine.reset();
        if (els.engConfig) els.engConfig.value = "{}";
        syncEngineUrlForKind(false);
        clearEngineFormErrors();
        loadState({ silent: true, quiet: true });
      },
      function (err) {
        setBtnBusy(els.engSubmit, false);
        showEngineFormError(kind === "demo" ? null : els.engUrl, err.message);
      }
    );
  }

  function initEngineForm() {
    if (els.engKind) {
      els.engKind.replaceChildren();
      Object.keys(KINDS).forEach(function (k) {
        els.engKind.appendChild(mk("option", { value: k, text: KINDS[k].option }));
      });
      els.engKind.value = "ollama";
      els.engKind.addEventListener("change", function () {
        clearEngineFormErrors();
        syncEngineUrlForKind(true);
      });
    }
    if (els.engConfig) els.engConfig.value = "{}";
    syncEngineUrlForKind(false);
    if (els.formEngine) {
      els.formEngine.addEventListener("submit", onEngineSubmit);
      els.formEngine.addEventListener("input", function (ev) {
        if (ev.target && ev.target.getAttribute && ev.target.getAttribute("aria-invalid") === "true") {
          ev.target.removeAttribute("aria-invalid");
          ev.target.classList.remove("is-invalid");
        }
      });
    }
  }

  // ------------------------------------------------------------------ API reference

  function originBase() {
    try {
      if (location.origin && location.origin !== "null") return location.origin;
    } catch (e) {
      /* ignore */
    }
    return "http://127.0.0.1:4340";
  }

  function apiCard(id, title, hint, children) {
    var head = mk("header", { class: "panel-head" }, mk("div", null, [mk("h2", { id: id, text: title }), hint ? mk("p", { class: "hint", text: hint }) : null]));
    var section = mk("section", { class: "panel card", attrs: { "aria-labelledby": id } });
    section.appendChild(head);
    (children || []).forEach(function (c) {
      if (c) section.appendChild(c);
    });
    return section;
  }

  function apiTable(headers, rows, opts) {
    opts = opts || {};
    var table = mk("table", { class: "api-table" });
    if (opts.caption) table.appendChild(mk("caption", { class: "hint", text: opts.caption }));
    table.appendChild(mk("thead", null, mk("tr", null, headers.map(function (h) { return mk("th", { text: h, attrs: { scope: "col" } }); }))));
    var tbody = mk("tbody");
    rows.forEach(function (row) {
      var tr = mk("tr");
      row.forEach(function (cell) {
        if (cell && typeof cell === "object") {
          var td = mk("td");
          if (Array.isArray(cell.items)) {
            cell.items.forEach(function (it, idx) {
              if (idx > 0) td.appendChild(document.createTextNode(" "));
              td.appendChild(mk("code", { text: String(it) }));
            });
          } else {
            td.appendChild(mk("code", { text: String(cell.code === undefined ? "" : cell.code) }));
          }
          tr.appendChild(td);
        } else {
          tr.appendChild(mk("td", { text: String(cell) }));
        }
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    var wrap = mk("div", { class: "table-wrap" }, table);
    if (opts.label) {
      wrap.setAttribute("role", "region");
      wrap.setAttribute("aria-label", opts.label);
      wrap.setAttribute("tabindex", "0");
    }
    return wrap;
  }

  function exampleForPipeline() {
    var pipelines = state.pipelines || [];
    var pick = null;
    var pickInput = null;
    for (var i = 0; i < pipelines.length && !pick; i++) {
      var inputs = Array.isArray(pipelines[i].inputs) ? pipelines[i].inputs : [];
      for (var j = 0; j < inputs.length; j++) {
        if (inputs[j].type === "text" && /^[a-z][a-z0-9_]{0,24}$/.test(String(inputs[j].key || ""))) {
          pick = pipelines[i];
          pickInput = inputs[j];
          break;
        }
      }
    }
    if (!pick && pipelines.length) pick = pipelines[0];
    return { pipelineId: pick && /^[a-z0-9_]+$/i.test(String(pick.id || "")) ? pick.id : "pip_…", key: pickInput ? pickInput.key : "question" };
  }

  function renderApi() {
    if (!els.apiContent) return;
    var base = originBase();
    var ex = exampleForPipeline();
    clear(els.apiContent);

    var basics = apiCard("api-basics-heading", "Base URL", "Every route below is relative to the address this page was opened from.", [
      mk("p", null, [
        document.createTextNode("This page talks to "),
        mk("code", { class: "api-base-url", text: base }),
        document.createTextNode(". Every route below is relative to that address. Requests and replies are JSON unless noted. Errors come back as "),
        mk("code", { text: '{"error": "…"}' }),
        document.createTextNode(" with a matching status code.")
      ]),
      mk("p", {
        class: "hint",
        text: "If the server was started with a token or bound beyond localhost, send it as X-Jackfield-Token, as Authorization: Bearer <token>, or open the page once with ?token=… to receive the jf_token cookie. Uploads take a raw body with the file's own content type (20 MB at most); artifacts are served back as files."
      })
    ]);
    els.apiContent.appendChild(basics);

    var endpoints = [
      [{ items: ["GET"] }, { code: "/api/healthz" }, "Liveness check: name and version."],
      [{ items: ["GET"] }, { code: "/api/state" }, "Mode, engines with their status, pipelines and recent runs in one reply."],
      [{ items: ["GET", "POST"] }, { code: "/api/pipelines" }, "List pipelines, or create one from {name, description, inputs, steps}."],
      [{ items: ["GET", "PUT", "DELETE"] }, { code: "/api/pipelines/:id" }, "Read, replace or remove a pipeline."],
      [{ items: ["POST"] }, { code: "/api/pipelines/:id/duplicate" }, "Copy a pipeline so a starter can be changed without losing the original."],
      [{ items: ["POST"] }, { code: "/api/runs" }, "Start a run with {pipelineId, inputs}. Answers 202 with the queued run."],
      [{ items: ["GET"] }, { code: "/api/runs" }, "List recent runs, newest first. Accepts limit and pipelineId."],
      [{ items: ["GET", "DELETE"] }, { code: "/api/runs/:id" }, "Read a run with every step and output, or delete it together with its artifacts."],
      [{ items: ["POST"] }, { code: "/api/runs/:id/cancel" }, "Stop a queued or running run."],
      [{ items: ["GET"] }, { code: "/api/stream" }, "Server-sent events: hello on connect, then run whenever a run changes."],
      [{ items: ["GET", "POST"] }, { code: "/api/engines" }, "List registered engines, or register one with {kind, name, url, config}."],
      [{ items: ["GET", "PATCH", "DELETE"] }, { code: "/api/engines/:id" }, "Read an engine (checking it again), change it, or remove it."],
      [{ items: ["POST"] }, { code: "/api/engines/:id/refresh" }, "Check an engine again without changing anything."],
      [{ items: ["POST"] }, { code: "/api/engines/discover" }, "Probe this machine for engines on their usual ports. Pass {add: true} to register what it finds."],
      [{ items: ["POST"] }, { code: "/api/uploads?name=…" }, "Upload audio or an image (20 MB at most) and get an artifact id to pass as an audio or image input."],
      [{ items: ["GET"] }, { code: "/api/artifacts/:id" }, "Play or download a generated file. Add ?download=1 to save it."]
    ];
    els.apiContent.appendChild(apiCard("api-endpoints-heading", "Endpoints", null, [apiTable(["Method", "Path", "What it does"], endpoints, { label: "API endpoints", caption: "Main routes. Uploads take a raw body with the file's own content type; artifacts are served back as files." })]));

    var curl = [
      "# Start a run (202 Accepted; the reply carries the run id)",
      'curl -s -X POST "' + base + '/api/runs" \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'{"pipelineId":"' + ex.pipelineId + '","inputs":{"' + ex.key + '":"Why is the sky blue?"}}\'',
      "",
      "# Poll the run until status is succeeded, failed or cancelled",
      'curl -s "' + base + '/api/runs/run_…"',
      "",
      "# Upload a file, then pass the returned artifact id as an audio or image input",
      'curl -s -X POST "' + base + '/api/uploads?name=memo.wav" \\',
      '  -H "Content-Type: audio/wav" \\',
      "  --data-binary @memo.wav",
      "",
      "# Watch run events as they happen (server-sent events: hello, then run)",
      'curl -sN "' + base + '/api/stream"'
    ].join("\n");
    var exampleNote =
      ex.pipelineId === "pip_…"
        ? "Replace pip_… with an id from GET /api/pipelines and run_… with the id returned by POST /api/runs."
        : "The run example uses the pipeline " + ex.pipelineId + " from this instance. Replace run_… with the id returned by POST /api/runs.";
    els.apiContent.appendChild(
      apiCard("api-example-heading", "curl examples", "Written for bash or zsh. In PowerShell use curl.exe and put JSON on one line.", [
        mk("pre", { class: "code-block", attrs: { role: "region", "aria-label": "Example curl commands", tabindex: "0" } }, mk("code", { text: curl })),
        mk("p", { class: "hint", text: exampleNote })
      ])
    );

    var flags = [
      [{ code: "--demo" }, "—", "Use the simulated engines; no real engine is contacted."],
      [{ code: "--port <n>" }, { code: "JACKFIELD_PORT" }, "HTTP port (default 4340; 0 picks a free port)."],
      [{ code: "--host <addr>" }, { code: "JACKFIELD_HOST" }, "Bind address (default 127.0.0.1; a non-loopback address needs a token)."],
      [{ code: "--token <secret>" }, { code: "JACKFIELD_TOKEN" }, "Shared secret enforced on every request."],
      [{ code: "--data <dir>" }, { code: "JACKFIELD_DATA" }, "Data directory for the SQLite file and artifacts."]
    ];
    els.apiContent.appendChild(apiCard("api-cli-heading", "CLI flags", "Also available: --open, --no-open, --help and --version. Setting CI or JACKFIELD_NO_OPEN also keeps the browser from opening. A token is generated automatically when --host is not loopback.", [apiTable(["Flag", "Env", "Meaning"], flags, { label: "CLI flags table", caption: "Command-line flags and the environment variables that can stand in for them." })]));

    els.apiContent.appendChild(
      apiCard("api-spec-heading", "Specifications", null, [
        mk("p", null, [
          document.createTextNode("The full contract — data shapes, validation limits, runner behaviour, engine adapters and this API — lives in "),
          mk("code", { text: "docs/SPEC.md" }),
          document.createTextNode(" in the repository. Engine notes are in docs/ENGINES.md and the simulated engines are described in docs/DEMO.md.")
        ])
      ])
    );
  }

  // ------------------------------------------------------------------ boot

  function cacheEls() {
    var ids = {
      toast: "toast",
      connBanner: "conn-banner",
      nav: "nav",
      modeChip: "mode-chip",
      enginePill: "engine-pill",
      deskSub: "desk-sub",
      statEngines: "stat-engines",
      statPipelines: "stat-pipelines",
      statRuns: "stat-runs",
      quickPipelines: "quick-pipelines",
      quickEmpty: "quick-empty",
      deskEngines: "desk-engines",
      recentRuns: "recent-runs",
      recentEmpty: "recent-empty",
      pipelineList: "pipeline-list",
      pipelineEmpty: "pipeline-empty",
      btnNewPipeline: "btn-new-pipeline",
      editorTitle: "editor-title",
      editorMeta: "editor-meta",
      editorName: "editor-name",
      editorDesc: "editor-desc",
      editorInputs: "editor-inputs",
      btnAddInput: "btn-add-input",
      pipelineSteps: "pipeline-steps",
      stepPalette: "step-palette",
      btnAddStep: "btn-add-step",
      btnSavePipeline: "btn-save-pipeline",
      btnDuplicatePipeline: "btn-duplicate-pipeline",
      btnDeletePipeline: "btn-delete-pipeline",
      runForm: "run-form",
      runInputs: "run-inputs",
      btnRun: "btn-run",
      runStatus: "run-status",
      editorRunHint: "editor-run-hint",
      runsList: "runs-list",
      runsEmpty: "runs-empty",
      runDetail: "run-detail",
      runDetailEmpty: "run-detail-empty",
      engineList: "engine-list",
      engineEmpty: "engine-empty",
      btnDiscover: "btn-discover",
      discoverResult: "discover-result",
      discoverHint: "discover-hint",
      formEngine: "form-engine",
      engKind: "eng-kind",
      engName: "eng-name",
      engUrl: "eng-url",
      engConfig: "eng-config",
      engSubmit: "eng-submit",
      apiContent: "api-content"
    };
    Object.keys(ids).forEach(function (key) {
      els[key] = document.getElementById(ids[key]);
    });
  }

  function bindStatic() {
    if (els.btnNewPipeline) els.btnNewPipeline.addEventListener("click", onNewPipelineClick);
    if (els.pipelineList) els.pipelineList.addEventListener("click", onPipelineListClick);
    if (els.editorInputs) {
      els.editorInputs.addEventListener("input", onInputRowInput);
      els.editorInputs.addEventListener("change", onInputRowChange);
      els.editorInputs.addEventListener("click", onInputRowClick);
    }
    if (els.btnAddInput) els.btnAddInput.addEventListener("click", addInputRow);
    if (els.pipelineSteps) {
      els.pipelineSteps.addEventListener("input", onStepInput);
      els.pipelineSteps.addEventListener("change", onStepChange);
      els.pipelineSteps.addEventListener("click", onStepClick);
    }
    if (els.btnAddStep) {
      els.btnAddStep.setAttribute("aria-controls", "step-palette");
      els.btnAddStep.setAttribute("aria-expanded", "false");
      els.btnAddStep.addEventListener("click", togglePalette);
    }
    if (els.stepPalette) els.stepPalette.addEventListener("click", onPaletteClick);
    if (els.editorName) els.editorName.addEventListener("input", onEditorMetaInput);
    if (els.editorDesc) els.editorDesc.addEventListener("input", onEditorMetaInput);
    if (els.btnSavePipeline) els.btnSavePipeline.addEventListener("click", onSaveClick);
    if (els.btnDuplicatePipeline) els.btnDuplicatePipeline.addEventListener("click", onDuplicateEditorClick);
    if (els.btnDeletePipeline) els.btnDeletePipeline.addEventListener("click", onDeleteEditorClick);
    if (els.runForm) els.runForm.addEventListener("submit", onRunSubmit);
    if (els.runInputs) {
      els.runInputs.addEventListener("input", onRunInputsInput);
      els.runInputs.addEventListener("change", onRunInputsChange);
    }
    if (els.engineList) els.engineList.addEventListener("click", onEngineListClick);
    if (els.btnDiscover) els.btnDiscover.addEventListener("click", onDiscoverClick);
    // The skip link must not write "#main" into the hash: the router would ignore it now
    // and reopen Desk on the next reload. Move focus and scroll, keep the route hash.
    var skipLink = document.querySelector(".skip-link");
    if (skipLink) {
      skipLink.addEventListener("click", function (ev) {
        if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        var main = document.getElementById("main");
        if (!main) return;
        ev.preventDefault();
        try {
          main.focus({ preventScroll: true });
        } catch (e) {
          main.focus();
        }
        if (typeof main.scrollIntoView === "function") {
          try {
            main.scrollIntoView({ block: "start" });
          } catch (e) {
            /* ignore */
          }
        }
      });
    }
    // The editor's "Steps" jump link reaches the step cards below the fold without writing
    // "#editor-steps-heading" into the route hash; focus the heading and scroll to it.
    var jumpSteps = document.getElementById("link-jump-steps");
    if (jumpSteps) {
      jumpSteps.addEventListener("click", function (ev) {
        if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        var heading = document.getElementById("editor-steps-heading");
        if (!heading) return;
        ev.preventDefault();
        try {
          heading.focus({ preventScroll: true });
        } catch (e) {
          heading.focus();
        }
        if (typeof heading.scrollIntoView === "function") {
          try {
            heading.scrollIntoView({ block: "start" });
          } catch (e) {
            /* ignore */
          }
        }
      });
    }
    window.addEventListener("hashchange", function () {
      handleRoute(false);
    });
  }

  function updateAgo() {
    var nodes = document.querySelectorAll("[data-ago]");
    for (var i = 0; i < nodes.length; i++) {
      var iso = nodes[i].getAttribute("data-ago");
      if (iso) nodes[i].textContent = timeAgo(iso);
    }
  }

  function init() {
    cacheEls();
    bindStatic();
    initEngineForm();
    hidePalette();
    handleRoute(true);
    loadState({ silent: true, quiet: true });
    connectStream();
    setInterval(updateAgo, 30000);
  }

  // A small hook for debugging and checks; all UI state stays in this closure.
  window.jackfieldUi = {
    version: "0.1.0",
    escapeHtml: escapeHtml,
    escapeAttr: escapeAttr,
    refresh: function () {
      return loadState({ silent: true, quiet: true });
    }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
