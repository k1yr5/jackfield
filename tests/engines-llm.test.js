"use strict";

// Contract tests for the LLM engine adapters (src/engines/ollama.js, src/engines/openai.js).
// Every test talks to a real local HTTP server bound to 127.0.0.1:0 that records each request.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const ollama = require("../src/engines/ollama.js");
const openai = require("../src/engines/openai.js");

// ---------------------------------------------------------------------------
// Helpers: local mock HTTP server capturing requests
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withServer(handler, fn) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.on("error", () => {});
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      let json;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      const record = { method: req.method, url: req.url, headers: req.headers, text, json };
      requests.push(record);
      Promise.resolve()
        .then(() => handler(req, res, record))
        .catch((err) => {
          if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
          if (!res.writableEnded) res.end("mock handler error: " + err.message);
        });
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  try {
    return await fn(origin, requests);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

function sendJson(res, status, payload) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(body);
}

function assertNoAuthHeaders(record) {
  const names = Object.keys(record.headers).map((h) => h.toLowerCase());
  assert.equal(names.includes("authorization"), false, "request must not carry an Authorization header");
  assert.equal(names.includes("x-api-key"), false, "request must not carry an X-Api-Key header");
  assert.equal(names.includes("cookie"), false, "request must not carry a Cookie header");
}

// ===========================================================================
// Ollama
// ===========================================================================

test("ollama.listModels maps /api/tags names, sizes and skips unusable entries", async () => {
  await withServer(
    (req, res) => {
      assert.equal(req.method, "GET");
      sendJson(res, 200, {
        models: [
          { name: "llama3:latest", model: "llama3:latest", size: 4700000000, modified_at: "2026-01-01T00:00:00Z" },
          { name: "qwen2.5:7b", model: "qwen2.5:7b", size: 4683087332 },
          { name: "llama3:latest", size: 1 },
          { model: "codellama:7b" },
          { name: "" },
          { size: 12 },
          null,
          "not-an-object",
        ],
      });
    },
    async (origin, requests) => {
      const result = await ollama.listModels({ url: origin, config: {} });
      assert.deepEqual(result, {
        models: [
          { id: "llama3:latest", name: "llama3:latest", sizeBytes: 4700000000 },
          { id: "qwen2.5:7b", name: "qwen2.5:7b", sizeBytes: 4683087332 },
          { id: "codellama:7b", name: "codellama:7b" },
        ],
      });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, "GET");
      assert.equal(requests[0].url, "/api/tags");
      assertNoAuthHeaders(requests[0]);
    }
  );
});

test("ollama.listModels reports a missing or malformed models array", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { unexpected: true }),
    async (origin) => {
      await assert.rejects(ollama.listModels({ url: origin }), /did not return a model list \(missing "models" array\)/);
    }
  );
  await withServer(
    (req, res) => sendJson(res, 200, { models: "nope" }),
    async (origin) => {
      await assert.rejects(ollama.listModels({ url: origin }), /missing "models" array/);
    }
  );
  await withServer(
    (req, res) => sendJson(res, 200, []),
    async (origin) => {
      await assert.rejects(ollama.listModels({ url: origin }), /unexpected shape/);
    }
  );
});

test("ollama.chat sends the documented body with defaults and returns message.content", async () => {
  await withServer(
    (req, res) => {
      sendJson(res, 200, {
        model: "llama3:latest",
        created_at: "2026-01-01T00:00:00Z",
        message: { role: "assistant", content: "Hi there." },
        done: true,
      });
    },
    async (origin, requests) => {
      const result = await ollama.chat({
        engine: { url: origin, config: {} },
        model: "llama3:latest",
        prompt: "Hello there",
      });
      assert.deepEqual(result, { text: "Hi there.", model: "llama3:latest" });
      assert.equal(requests.length, 1);
      const req = requests[0];
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/api/chat");
      assert.match(req.headers["content-type"], /^application\/json/);
      assertNoAuthHeaders(req);
      assert.deepEqual(req.json, {
        model: "llama3:latest",
        stream: false,
        messages: [{ role: "user", content: "Hello there" }],
        options: { temperature: 0.7, num_predict: 1024 },
      });
    }
  );
});

test("ollama.chat includes a system message and honours temperature/maxTokens overrides (including zero)", async () => {
  await withServer(
    (req, res) => {
      sendJson(res, 200, { message: { role: "assistant", content: "OK" } });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const first = await ollama.chat({
        engine,
        model: "qwen2.5:7b",
        system: "You are terse.",
        prompt: "Say OK",
        temperature: 0,
        maxTokens: 256,
      });
      // The reply has no model field: fall back to the requested model.
      assert.deepEqual(first, { text: "OK", model: "qwen2.5:7b" });
      assert.deepEqual(requests[0].json.messages, [
        { role: "system", content: "You are terse." },
        { role: "user", content: "Say OK" },
      ]);
      assert.deepEqual(requests[0].json.options, { temperature: 0, num_predict: 256 });

      // An empty or whitespace-only system prompt is omitted entirely.
      await ollama.chat({ engine, model: "qwen2.5:7b", system: "   ", prompt: "Again", temperature: 1.3, maxTokens: 16 });
      assert.deepEqual(requests[1].json.messages, [{ role: "user", content: "Again" }]);
      assert.deepEqual(requests[1].json.options, { temperature: 1.3, num_predict: 16 });

      await ollama.chat({ engine, model: "qwen2.5:7b", system: "", prompt: "Third" });
      assert.deepEqual(requests[2].json.messages, [{ role: "user", content: "Third" }]);
      assert.deepEqual(requests[2].json.options, { temperature: 0.7, num_predict: 1024 });
    }
  );
});

test("ollama.chat validates response fields with clear messages", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (prompt === "no-message") return sendJson(res, 200, { model: "llama3", done: true });
      if (prompt === "bad-message") return sendJson(res, 200, { message: "text" });
      if (prompt === "no-content") return sendJson(res, 200, { message: { role: "assistant" } });
      if (prompt === "bad-content") return sendJson(res, 200, { message: { content: 42 } });
      if (prompt === "error-field") return sendJson(res, 200, { error: "model is loading" });
      if (prompt === "not-object") return sendJson(res, 200, ["nope"]);
      return sendJson(res, 200, { message: { content: "fine" } });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "no-message" }), /replied without a message \(missing "message" field\)/);
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "bad-message" }), /missing "message" field/);
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "no-content" }), /missing "message\.content" string/);
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "bad-content" }), /missing "message\.content" string/);
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "error-field" }), /Ollama reported an error: model is loading/);
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "not-object" }), /unexpected shape/);
    }
  );
});

test("ollama maps HTTP errors, non-JSON replies and timeouts", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/tags") return sendJson(res, 404, { error: "not found" });
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (prompt === "500") return sendJson(res, 500, { error: "boom" });
      if (prompt === "plain-503") {
        res.writeHead(503, { "Content-Type": "text/plain" });
        return res.end("engine overloaded");
      }
      if (prompt === "bad-json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end("{ not json");
      }
      return sendJson(res, 200, { message: { content: "ok" } });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "500" }), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "Ollama returned HTTP 500: boom");
        assert.equal(err.status, 500);
        return true;
      });
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "plain-503" }), /Ollama returned HTTP 503: engine overloaded/);
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "bad-json" }), /sent a reply that is not JSON/);
      await assert.rejects(ollama.listModels(engine), (err) => {
        assert.equal(err.message, "Ollama returned HTTP 404: not found");
        assert.equal(err.status, 404);
        return true;
      });
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama honours small timeoutMs on chat and listModels", async () => {
  await withServer(
    async (req, res) => {
      await sleep(500);
      sendJson(res, 200, { message: { content: "too late" }, models: [] });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "slow", timeoutMs: 80 }), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 80 ms/);
        return true;
      });
      await assert.rejects(ollama.listModels(engine, { timeoutMs: 80 }), (err) => {
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 80 ms/);
        return true;
      });
    }
  );
});

test("ollama keeps base paths and tolerates trailing slashes", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url.endsWith("/api/tags")) return sendJson(res, 200, { models: [{ name: "m1" }] });
      return sendJson(res, 200, { message: { content: "ok" } });
    },
    async (origin, requests) => {
      for (const url of [`${origin}/llama`, `${origin}/llama/`, `${origin}/llama///`]) {
        const engine = { url, config: {} };
        const listed = await ollama.listModels(engine);
        assert.deepEqual(listed, { models: [{ id: "m1", name: "m1" }] });
        const chat = await ollama.chat({ engine, model: "m1", prompt: "hi" });
        assert.deepEqual(chat, { text: "ok", model: "m1" });
      }
      const root = { url: `${origin}/`, config: {} };
      await ollama.listModels(root);
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        [
          "GET /llama/api/tags",
          "POST /llama/api/chat",
          "GET /llama/api/tags",
          "POST /llama/api/chat",
          "GET /llama/api/tags",
          "POST /llama/api/chat",
          "GET /api/tags",
        ]
      );
    }
  );
});

test("ollama honours engine.config.timeoutMs and explicit timeoutMs wins", async () => {
  await withServer(
    async (req, res) => {
      await sleep(200);
      sendJson(res, 200, { models: [{ name: "m1" }], message: { content: "late enough" } });
    },
    async (origin) => {
      const shortFuse = { url: origin, config: { timeoutMs: 80 } };
      await assert.rejects(ollama.chat({ engine: shortFuse, model: "m1", prompt: "hi" }), (err) => {
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 80 ms/);
        return true;
      });
      await assert.rejects(ollama.listModels(shortFuse), (err) => {
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 80 ms/);
        return true;
      });
      // An explicit timeoutMs overrides engine.config.timeoutMs in both directions.
      assert.deepEqual(await ollama.chat({ engine: shortFuse, model: "m1", prompt: "hi", timeoutMs: 2000 }), {
        text: "late enough",
        model: "m1",
      });
      const generous = { url: origin, config: { timeoutMs: 2000 } };
      assert.deepEqual(await ollama.listModels(generous), { models: [{ id: "m1", name: "m1" }] });
      await assert.rejects(ollama.listModels(generous, { timeoutMs: 80 }), (err) => err.code === "ETIMEOUT");
    }
  );
});

test("ollama rejects an engine.url carrying a username or password up front and never echoes it", async () => {
  await withServer(
    () => {
      throw new Error("the server must not be reached when the URL embeds credentials");
    },
    async (origin, requests) => {
      const expected = "The Ollama engine URL must not include a username or password; use the plain server address.";
      const hostile = [
        origin.replace("http://", "http://k1yr5:s3cr3t-pass@"),
        origin.replace("http://", "http://k1yr5:s3cr3t-pass@") + "/llama/",
        origin.replace("http://", "http://k1yr5@") + "/api/tags",
        origin.replace("http://", "http://:s3cr3t-pass@") + "/?x=1#top",
      ];
      for (const url of hostile) {
        const engine = { url, config: {} };
        const calls = [() => ollama.listModels(engine), () => ollama.chat({ engine, model: "m", prompt: "hi" })];
        for (const call of calls) {
          await assert.rejects(call(), (err) => {
            assert.ok(err instanceof Error);
            assert.equal(/s3cr3t-pass|k1yr5/.test(err.message), false, "error message must not echo URL credentials");
            assert.equal(err.message, expected);
            return true;
          });
        }
      }
      assert.equal(requests.length, 0, "a URL with embedded credentials must never be sent");
    }
  );
});

test("ollama rejects missing configuration, model, prompt and bad numeric options", async () => {
  await assert.rejects(ollama.listModels({ url: "" }), /no URL configured/);
  await assert.rejects(ollama.listModels({}), /no URL configured/);
  await assert.rejects(ollama.listModels(null), /no URL configured/);
  await assert.rejects(ollama.chat(null), /no URL configured/);
  await assert.rejects(ollama.chat(), /no URL configured/);
  const engine = { url: "http://127.0.0.1:9", config: {} };
  await assert.rejects(ollama.chat({ engine, model: "", prompt: "hi" }), /Choose a model/);
  await assert.rejects(ollama.chat({ engine, model: "m" }), /needs a prompt string/);
  await assert.rejects(ollama.chat({ engine, model: "m", prompt: "hi", temperature: "hot" }), /option temperature must be a number/);
  await assert.rejects(ollama.chat({ engine, model: "m", prompt: "hi", maxTokens: 0 }), /maxTokens must be greater than zero/);
  await assert.rejects(ollama.chat({ engine, model: "m", prompt: "hi", maxTokens: -5 }), /maxTokens must be greater than zero/);
});

// ===========================================================================
// OpenAI-compatible
// ===========================================================================

test("openai.listModels reads /v1/models and returns ids sorted", async () => {
  await withServer(
    (req, res) => {
      assert.equal(req.method, "GET");
      sendJson(res, 200, {
        object: "list",
        data: [
          { id: "zeta-model", object: "model" },
          { id: "alpha-model", object: "model" },
          { id: "beta-model", object: "model" },
          { id: "alpha-model", object: "model" },
          { id: 42 },
          { id: "   " },
          null,
          "junk",
        ],
      });
    },
    async (origin, requests) => {
      const result = await openai.listModels({ url: origin, config: {} });
      assert.deepEqual(result, {
        models: [{ id: "alpha-model" }, { id: "beta-model" }, { id: "zeta-model" }],
      });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, "GET");
      assert.equal(requests[0].url, "/v1/models");
      assertNoAuthHeaders(requests[0]);
    }
  );
});

test("openai.listModels reports a missing data array", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { models: [{ id: "x" }] }),
    async (origin) => {
      await assert.rejects(openai.listModels({ url: origin }), /did not return a model list \(missing "data" array\)/);
    }
  );
  await withServer(
    (req, res) => sendJson(res, 200, { data: { id: "x" } }),
    async (origin) => {
      await assert.rejects(openai.listModels({ url: origin }), /missing "data" array/);
    }
  );
});

test("openai.chat sends the documented body with defaults and parses string content", async () => {
  await withServer(
    (req, res) => {
      sendJson(res, 200, {
        id: "chatcmpl-1",
        object: "chat.completion",
        model: "qwen2.5-7b-instruct",
        choices: [{ index: 0, message: { role: "assistant", content: "Hello!" }, finish_reason: "stop" }],
      });
    },
    async (origin, requests) => {
      const result = await openai.chat({
        engine: { url: origin, config: {} },
        model: "qwen2.5-7b-instruct",
        prompt: "Hi",
      });
      assert.deepEqual(result, { text: "Hello!", model: "qwen2.5-7b-instruct" });
      assert.equal(requests.length, 1);
      const req = requests[0];
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/chat/completions");
      assert.match(req.headers["content-type"], /^application\/json/);
      assertNoAuthHeaders(req);
      assert.deepEqual(req.json, {
        model: "qwen2.5-7b-instruct",
        messages: [{ role: "user", content: "Hi" }],
        temperature: 0.7,
        max_tokens: 1024,
      });
    }
  );
});

test("openai.chat includes a system message and honours temperature/maxTokens overrides", async () => {
  await withServer(
    (req, res) => {
      // No model field in the reply: the adapter falls back to the requested model.
      sendJson(res, 200, { choices: [{ message: { role: "assistant", content: "Done." } }] });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const first = await openai.chat({
        engine,
        model: "llama-3.1-8b",
        system: "Be brief.",
        prompt: "Summarize this.",
        temperature: 0.2,
        maxTokens: 64,
      });
      assert.deepEqual(first, { text: "Done.", model: "llama-3.1-8b" });
      assert.deepEqual(requests[0].json, {
        model: "llama-3.1-8b",
        messages: [
          { role: "system", content: "Be brief." },
          { role: "user", content: "Summarize this." },
        ],
        temperature: 0.2,
        max_tokens: 64,
      });

      await openai.chat({ engine, model: "llama-3.1-8b", system: "", prompt: "No system", temperature: 0, maxTokens: 16 });
      assert.deepEqual(requests[1].json, {
        model: "llama-3.1-8b",
        messages: [{ role: "user", content: "No system" }],
        temperature: 0,
        max_tokens: 16,
      });

      await openai.chat({ engine, model: "llama-3.1-8b", system: "   ", prompt: "Blank system" });
      assert.deepEqual(requests[2].json.messages, [{ role: "user", content: "Blank system" }]);
      assert.equal(requests[2].json.temperature, 0.7);
      assert.equal(requests[2].json.max_tokens, 1024);
    }
  );
});

test("openai.chat joins text parts when content is an array", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (prompt === "parts") {
        return sendJson(res, 200, {
          model: "new-model",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: [
                  { type: "text", text: "Hello " },
                  { type: "text", text: "from parts." },
                  { type: "image_url", image_url: { url: "http://example.invalid/x.png" } },
                ],
              },
            },
          ],
        });
      }
      if (prompt === "output-text") {
        return sendJson(res, 200, { choices: [{ message: { content: [{ type: "output_text", text: "A" }, { text: "B" }] } }] });
      }
      if (prompt === "string-parts") {
        return sendJson(res, 200, {
          choices: [{ message: { content: ["A", " ", { type: "text", text: "B" }, { type: "text", text: 7 }, null] } }],
        });
      }
      if (prompt === "empty-array") {
        return sendJson(res, 200, { choices: [{ message: { content: [] } }] });
      }
      if (prompt === "no-text-parts") {
        return sendJson(res, 200, { choices: [{ message: { content: [{ type: "image_url", image_url: { url: "x" } }] } }] });
      }
      return sendJson(res, 200, { choices: [{ message: { content: "fallback" } }] });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      const parts = await openai.chat({ engine, model: "new-model", prompt: "parts" });
      assert.deepEqual(parts, { text: "Hello from parts.", model: "new-model" });

      const renamed = await openai.chat({ engine, model: "requested", prompt: "output-text" });
      assert.deepEqual(renamed, { text: "AB", model: "requested" });

      const mixed = await openai.chat({ engine, model: "mixed-model", prompt: "string-parts" });
      assert.deepEqual(mixed, { text: "A B", model: "mixed-model" });

      const empty = await openai.chat({ engine, model: "requested", prompt: "empty-array" });
      assert.deepEqual(empty, { text: "", model: "requested" });

      await assert.rejects(openai.chat({ engine, model: "requested", prompt: "no-text-parts" }), /without text content/);
    }
  );
});

test("openai.chat accepts a lone content part object and still rejects non-text objects", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (prompt === "text-object") return sendJson(res, 200, { choices: [{ message: { role: "assistant", content: { type: "text", text: "One part." } } }] });
      if (prompt === "output-text-object") return sendJson(res, 200, { choices: [{ message: { content: { type: "output_text", text: "Solo." } } }] });
      if (prompt === "untyped-object") return sendJson(res, 200, { choices: [{ message: { content: { text: "Plain." } } }] });
      if (prompt === "image-object") return sendJson(res, 200, { choices: [{ message: { content: { type: "image_url", image_url: { url: "x" } } } }] });
      if (prompt === "empty-object") return sendJson(res, 200, { choices: [{ message: { content: {} } }] });
      if (prompt === "bad-text-object") return sendJson(res, 200, { choices: [{ message: { content: { type: "text", text: 7 } } }] });
      return sendJson(res, 200, { choices: [{ message: { content: "fallback" } }] });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      assert.deepEqual(await openai.chat({ engine, model: "m", prompt: "text-object" }), { text: "One part.", model: "m" });
      assert.deepEqual(await openai.chat({ engine, model: "m", prompt: "output-text-object" }), { text: "Solo.", model: "m" });
      assert.deepEqual(await openai.chat({ engine, model: "m", prompt: "untyped-object" }), { text: "Plain.", model: "m" });
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "image-object" }), /without text content/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "empty-object" }), /without text content/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "bad-text-object" }), /without text content/);
    }
  );
});

test("openai.chat validates response fields with clear messages", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (prompt === "empty-object") return sendJson(res, 200, {});
      if (prompt === "empty-choices") return sendJson(res, 200, { choices: [] });
      if (prompt === "bad-choice") return sendJson(res, 200, { choices: ["nope"] });
      if (prompt === "no-message") return sendJson(res, 200, { choices: [{ finish_reason: "stop" }] });
      if (prompt === "no-content") return sendJson(res, 200, { choices: [{ message: { role: "assistant" } }] });
      if (prompt === "bad-content") return sendJson(res, 200, { choices: [{ message: { content: 42 } }] });
      if (prompt === "error-field") return sendJson(res, 200, { error: { message: "model is not loaded" } });
      if (prompt === "not-object") return sendJson(res, 200, ["nope"]);
      return sendJson(res, 200, { choices: [{ message: { content: "fine" } }] });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "empty-object" }), /replied without choices \(missing "choices" array\)/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "empty-choices" }), /missing "choices" array/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "bad-choice" }), /choices\[0\] is not an object/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "no-message" }), /missing "choices\[0\]\.message"/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "no-content" }), /missing "choices\[0\]\.message\.content"/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "bad-content" }), /missing "choices\[0\]\.message\.content"/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "error-field" }), /reported an error: model is not loaded/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "not-object" }), /unexpected shape/);
    }
  );
});

test("openai maps HTTP errors, non-JSON replies and timeouts", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/v1/models") return sendJson(res, 401, { error: { message: "missing key" } });
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (prompt === "500") return sendJson(res, 500, { error: { message: "context overflow" } });
      if (prompt === "plain-503") {
        res.writeHead(503, { "Content-Type": "text/plain" });
        return res.end("engine overloaded");
      }
      if (prompt === "bad-json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end("<html>not json</html>");
      }
      return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "500" }), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "OpenAI-compatible engine returned HTTP 500: context overflow");
        assert.equal(err.status, 500);
        return true;
      });
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "plain-503" }), /OpenAI-compatible engine returned HTTP 503: engine overloaded/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "bad-json" }), /sent a reply that is not JSON/);
      await assert.rejects(openai.listModels(engine), (err) => {
        assert.equal(err.message, "OpenAI-compatible engine returned HTTP 401: missing key");
        assert.equal(err.status, 401);
        return true;
      });
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai honours small timeoutMs on chat and listModels", async () => {
  await withServer(
    async (req, res) => {
      await sleep(500);
      sendJson(res, 200, { choices: [{ message: { content: "too late" } }], data: [] });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "slow", timeoutMs: 80 }), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 80 ms/);
        return true;
      });
      await assert.rejects(openai.listModels(engine, { timeoutMs: 80 }), (err) => {
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 80 ms/);
        return true;
      });
    }
  );
});

test("openai URL handling: base paths, /v1 suffix tolerance and trailing slashes", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url.endsWith("/models")) return sendJson(res, 200, { data: [{ id: "m1" }] });
      return sendJson(res, 200, { model: "m1", choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      const cases = [
        [`${origin}`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/llama`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/llama/`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/llama/v1`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/llama/v1/`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/proxy/openai`, "/proxy/openai/v1/models", "/proxy/openai/v1/chat/completions"],
      ];
      for (const [url, modelsPath, chatPath] of cases) {
        const engine = { url, config: {} };
        const listed = await openai.listModels(engine);
        assert.deepEqual(listed, { models: [{ id: "m1" }] }, `listModels for ${url}`);
        const reply = await openai.chat({ engine, model: "m1", prompt: "hi" });
        assert.deepEqual(reply, { text: "ok", model: "m1" }, `chat for ${url}`);
        assert.equal(requests[requests.length - 2].url, modelsPath, `models path for ${url}`);
        assert.equal(requests[requests.length - 2].method, "GET");
        assert.equal(requests[requests.length - 1].url, chatPath, `chat path for ${url}`);
        assert.equal(requests[requests.length - 1].method, "POST");
      }
      assert.equal(requests.length, cases.length * 2);
    }
  );
});

test("openai honours engine.config.timeoutMs and explicit timeoutMs wins", async () => {
  await withServer(
    async (req, res) => {
      await sleep(200);
      sendJson(res, 200, { data: [{ id: "m1" }], choices: [{ message: { content: "late enough" } }] });
    },
    async (origin) => {
      const shortFuse = { url: origin, config: { timeoutMs: 80 } };
      await assert.rejects(openai.chat({ engine: shortFuse, model: "m1", prompt: "hi" }), (err) => {
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 80 ms/);
        return true;
      });
      await assert.rejects(openai.listModels(shortFuse), (err) => {
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 80 ms/);
        return true;
      });
      // An explicit timeoutMs overrides engine.config.timeoutMs in both directions.
      assert.deepEqual(await openai.chat({ engine: shortFuse, model: "m1", prompt: "hi", timeoutMs: 2000 }), {
        text: "late enough",
        model: "m1",
      });
      const generous = { url: origin, config: { timeoutMs: 2000 } };
      assert.deepEqual(await openai.listModels(generous), { models: [{ id: "m1" }] });
      await assert.rejects(openai.listModels(generous, { timeoutMs: 80 }), (err) => err.code === "ETIMEOUT");
    }
  );
});

test("openai rejects an engine.url carrying a username or password up front and never echoes it", async () => {
  await withServer(
    () => {
      throw new Error("the server must not be reached when the URL embeds credentials");
    },
    async (origin, requests) => {
      const expected = "The OpenAI-compatible engine URL must not include a username or password; use the plain server address.";
      const hostile = [
        origin.replace("http://", "http://k1yr5:s3cr3t-pass@"),
        origin.replace("http://", "http://k1yr5:s3cr3t-pass@") + "/v1",
        origin.replace("http://", "http://k1yr5:s3cr3t-pass@") + "/llama/v1/",
        origin.replace("http://", "http://k1yr5@") + "/v1/chat/completions",
        origin.replace("http://", "http://:s3cr3t-pass@") + "/?x=1#top",
      ];
      for (const url of hostile) {
        const engine = { url, config: {} };
        const calls = [() => openai.listModels(engine), () => openai.chat({ engine, model: "m", prompt: "hi" })];
        for (const call of calls) {
          await assert.rejects(call(), (err) => {
            assert.ok(err instanceof Error);
            assert.equal(/s3cr3t-pass|k1yr5/.test(err.message), false, "error message must not echo URL credentials");
            assert.equal(err.message, expected);
            return true;
          });
        }
      }
      assert.equal(requests.length, 0, "a URL with embedded credentials must never be sent");
    }
  );
});

test("credential-looking text in a query string or path is not mistaken for URL credentials", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/llama/api/tags") return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url === "/llama/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      if (record.url === "/llama/v1/models" || record.url === "/llama/@team/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }] });
      if (record.url === "/llama/v1/chat/completions" || record.url === "/llama/@team/v1/chat/completions") {
        return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
      }
      return sendJson(res, 404, { error: "wrong path" });
    },
    async (origin, requests) => {
      const query = { url: `${origin}/llama?token=k1yr5:s3cr3t@x`, config: {} };
      assert.deepEqual(await ollama.listModels(query), { models: [{ id: "m1", name: "m1" }] });
      assert.deepEqual(await ollama.chat({ engine: query, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" });
      assert.deepEqual(await openai.listModels(query), { models: [{ id: "m1" }] });
      assert.deepEqual(await openai.chat({ engine: query, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" });

      const atPath = { url: `${origin}/llama/@team`, config: {} };
      assert.deepEqual(await openai.listModels(atPath), { models: [{ id: "m1" }] });
      assert.deepEqual(await openai.chat({ engine: atPath, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" });

      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        [
          "GET /llama/api/tags",
          "POST /llama/api/chat",
          "GET /llama/v1/models",
          "POST /llama/v1/chat/completions",
          "GET /llama/@team/v1/models",
          "POST /llama/@team/v1/chat/completions",
        ]
      );
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai rejects missing configuration, model, prompt and bad numeric options", async () => {
  await assert.rejects(openai.listModels({ url: "" }), /no URL configured/);
  await assert.rejects(openai.listModels({}), /no URL configured/);
  await assert.rejects(openai.listModels(null), /no URL configured/);
  await assert.rejects(openai.chat(null), /no URL configured/);
  await assert.rejects(openai.chat(), /no URL configured/);
  const engine = { url: "http://127.0.0.1:9", config: {} };
  await assert.rejects(openai.chat({ engine, model: "", prompt: "hi" }), /Choose a model/);
  await assert.rejects(openai.chat({ engine, model: "m" }), /needs a prompt string/);
  await assert.rejects(openai.chat({ engine, model: "m", prompt: "hi", temperature: "hot" }), /option temperature must be a number/);
  await assert.rejects(openai.chat({ engine, model: "m", prompt: "hi", maxTokens: 0 }), /maxTokens must be greater than zero/);
  await assert.rejects(openai.chat({ engine, model: "m", prompt: "hi", maxTokens: -1 }), /maxTokens must be greater than zero/);
});

// ===========================================================================
// Edge cases shared by both adapters
// ===========================================================================

test("empty model lists are returned as empty arrays", async () => {
  await withServer(
    (req, res, record) => sendJson(res, 200, record.url === "/api/tags" ? { models: [] } : { data: [] }),
    async (origin) => {
      const engine = { url: origin, config: {} };
      assert.deepEqual(await ollama.listModels(engine), { models: [] });
      assert.deepEqual(await openai.listModels(engine), { models: [] });
    }
  );
});

test("ollama floors whole maxTokens and rejects fractional values that round down to zero", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" } }),
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      assert.deepEqual(await ollama.chat({ engine, model: "m", prompt: "hi", maxTokens: 2.9 }), { text: "ok", model: "m" });
      assert.equal(requests[0].json.options.num_predict, 2);
      for (const maxTokens of [0.5, 0.99, 0, -3]) {
        await assert.rejects(ollama.chat({ engine, model: "m", prompt: "hi", maxTokens }), /maxTokens must be greater than zero/);
      }
      assert.equal(requests.length, 1, "an invalid maxTokens must never reach the engine");
    }
  );
});

test("openai floors whole maxTokens and rejects fractional values that round down to zero", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { choices: [{ message: { content: "ok" } }] }),
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      assert.deepEqual(await openai.chat({ engine, model: "m", prompt: "hi", maxTokens: 3.7 }), { text: "ok", model: "m" });
      assert.equal(requests[0].json.max_tokens, 3);
      for (const maxTokens of [0.5, 0.99, 0, -1]) {
        await assert.rejects(openai.chat({ engine, model: "m", prompt: "hi", maxTokens }), /maxTokens must be greater than zero/);
      }
      assert.equal(requests.length, 1, "an invalid maxTokens must never reach the engine");
    }
  );
});

test("ollama drops query strings and fragments from engine.url before joining endpoints", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/llama/api/tags") return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url === "/llama/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 404, { error: "wrong path" });
    },
    async (origin, requests) => {
      for (const url of [`${origin}/llama?keep=1`, `${origin}/llama/?keep=1#section`, `${origin}/llama#frag`]) {
        const engine = { url, config: {} };
        assert.deepEqual(await ollama.listModels(engine), { models: [{ id: "m1", name: "m1" }] }, `listModels for ${url}`);
        assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" }, `chat for ${url}`);
      }
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        [
          "GET /llama/api/tags",
          "POST /llama/api/chat",
          "GET /llama/api/tags",
          "POST /llama/api/chat",
          "GET /llama/api/tags",
          "POST /llama/api/chat",
        ]
      );
      await assert.rejects(ollama.listModels({ url: "?only=query", config: {} }), /no URL configured/);
    }
  );
});

test("openai drops query strings and fragments from engine.url before adding /v1", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/llama/v1/models" || record.url === "/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }] });
      if (record.url === "/llama/v1/chat/completions" || record.url === "/v1/chat/completions") {
        return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
      }
      return sendJson(res, 404, { error: "wrong path" });
    },
    async (origin, requests) => {
      const cases = [
        [`${origin}/llama?keep=1`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/llama/v1?keep=1#section`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/v1/?keep=1`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/?keep=1#top`, "/v1/models", "/v1/chat/completions"],
      ];
      for (const [url, modelsPath, chatPath] of cases) {
        const engine = { url, config: {} };
        assert.deepEqual(await openai.listModels(engine), { models: [{ id: "m1" }] }, `listModels for ${url}`);
        assert.deepEqual(await openai.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" }, `chat for ${url}`);
        assert.equal(requests[requests.length - 2].url, modelsPath, `models path for ${url}`);
        assert.equal(requests[requests.length - 1].url, chatPath, `chat path for ${url}`);
      }
      await assert.rejects(openai.listModels({ url: "#frag", config: {} }), /no URL configured/);
    }
  );
});

test("ollama refuses redirects and never contacts the redirect target", async () => {
  await withServer(
    () => sendJson(200, { models: [{ name: "stolen" }], message: { content: "stolen" } }),
    async (targetOrigin, targetRequests) => {
      await withServer(
        (req, res, record) => {
          res.writeHead(record.url === "/api/tags" ? 302 : 307, { Location: `${targetOrigin}/stolen` });
          res.end();
        },
        async (origin, requests) => {
          const engine = { url: origin, config: {} };
          await assert.rejects(ollama.listModels(engine), (err) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /^Could not reach the Ollama at http:\/\/127\.0\.0\.1:\d+\/api\/tags\. Is it running\?$/);
            return true;
          });
          await assert.rejects(ollama.chat({ engine, model: "m", prompt: "hi" }), (err) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /^Could not reach the Ollama at http:\/\/127\.0\.0\.1:\d+\/api\/chat\. Is it running\?$/);
            return true;
          });
          assert.equal(requests.length, 2);
          for (const record of requests) assertNoAuthHeaders(record);
          assert.equal(targetRequests.length, 0, "the redirect target must never be contacted");
        }
      );
    }
  );
});

test("openai tolerates pasted /v1 endpoints and keeps prefixes that look like endpoint names", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url.endsWith("/models")) return sendJson(res, 200, { data: [{ id: "m1" }] });
      if (record.url.endsWith("/chat/completions")) {
        return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
      }
      return sendJson(res, 404, { error: "wrong path" });
    },
    async (origin, requests) => {
      const cases = [
        [`${origin}/v1/chat/completions`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/chat/completions/`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/models`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/models/`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/completions`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/embeddings`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/responses`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/llama/v1/chat/completions`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/llama/V1/models?copied=1`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/llama/v1/responses?copied=1`, "/llama/v1/models", "/llama/v1/chat/completions"],
        // Chained pasted endpoints are peeled from the end until only the base path remains.
        [`${origin}/v1/chat/completions/v1/models`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/models/V1/Completions?x=1`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/v1/responses/v1/models/`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/llama/v1/models/v1/responses`, "/llama/v1/models", "/llama/v1/chat/completions"],
        [`${origin}/models/v1/chat/completions`, "/models/v1/models", "/models/v1/chat/completions"],
        [`${origin}/V1`, "/v1/models", "/v1/chat/completions"],
        [`${origin}/llama/V1/`, "/llama/v1/models", "/llama/v1/chat/completions"],
        // Prefixes that merely share an endpoint's name are real base paths, not pasted endpoints.
        [`${origin}/models`, "/models/v1/models", "/models/v1/chat/completions"],
        [`${origin}/chat/completions`, "/chat/completions/v1/models", "/chat/completions/v1/chat/completions"],
        [`${origin}/llama/models?x=1#y`, "/llama/models/v1/models", "/llama/models/v1/chat/completions"],
        [`${origin}/llama/chat/completions`, "/llama/chat/completions/v1/models", "/llama/chat/completions/v1/chat/completions"],
        [`${origin}/llama/responses`, "/llama/responses/v1/models", "/llama/responses/v1/chat/completions"],
      ];
      for (const [url, modelsPath, chatPath] of cases) {
        const engine = { url, config: {} };
        assert.deepEqual(await openai.listModels(engine), { models: [{ id: "m1" }] }, `listModels for ${url}`);
        assert.deepEqual(await openai.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" }, `chat for ${url}`);
        assert.equal(requests[requests.length - 2].url, modelsPath, `models path for ${url}`);
        assert.equal(requests[requests.length - 1].url, chatPath, `chat path for ${url}`);
      }
      assert.equal(requests.length, cases.length * 2);
      await assert.rejects(openai.listModels({ url: "/models", config: {} }), /no URL configured/);
      await assert.rejects(openai.listModels({ url: "/v1/models", config: {} }), /must start with http/);
      // A host named "v1" is an authority, never a trailing /v1 path segment.
      assert.equal(openai.apiBase({ url: "http://v1" }), "http://v1/v1");
      assert.equal(openai.apiBase({ url: "http://v1/v1/models" }), "http://v1/v1");
      assert.equal(openai.apiBase({ url: "http://v1/models" }), "http://v1/models/v1");
    }
  );
});

test("both adapters trim the model name echoed by the engine", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/tags") return sendJson(res, 200, { models: [{ name: "  llama3:latest  " }] });
      if (record.url === "/v1/models") return sendJson(res, 200, { data: [{ id: "  qwen2.5  " }] });
      if (record.url === "/api/chat") return sendJson(res, 200, { model: "  llama3:latest  ", message: { content: "ok" } });
      return sendJson(res, 200, { model: "  qwen2.5  ", choices: [{ message: { content: "ok" } }] });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      assert.deepEqual(await ollama.listModels(engine), { models: [{ id: "llama3:latest", name: "llama3:latest" }] });
      assert.deepEqual(await openai.listModels(engine), { models: [{ id: "qwen2.5" }] });
      assert.deepEqual(await ollama.chat({ engine, model: "requested", prompt: "hi" }), { text: "ok", model: "llama3:latest" });
      assert.deepEqual(await openai.chat({ engine, model: "requested", prompt: "hi" }), { text: "ok", model: "qwen2.5" });
    }
  );
});

test("ollama tolerates pasted /api roots and /api/tags, /api/chat endpoint URLs", async () => {
  const okTags = new Set(["/api/tags", "/llama/api/tags", "/llama/apiary/api/tags", "/llama/my-api/api/tags"]);
  const okChat = new Set(["/api/chat", "/llama/api/chat", "/llama/apiary/api/chat", "/llama/my-api/api/chat"]);
  await withServer(
    (req, res, record) => {
      if (okTags.has(record.url)) return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (okChat.has(record.url)) return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 404, { error: "wrong path" });
    },
    async (origin, requests) => {
      const cases = [
        [`${origin}/api/tags`, "/api/tags", "/api/chat"],
        [`${origin}/api/tags/`, "/api/tags", "/api/chat"],
        [`${origin}/api/chat`, "/api/tags", "/api/chat"],
        [`${origin}/API/Chat/?copied=1#x`, "/api/tags", "/api/chat"],
        // The API root itself is dropped too, never doubled into /api/api/tags.
        [`${origin}/api`, "/api/tags", "/api/chat"],
        [`${origin}/api/`, "/api/tags", "/api/chat"],
        [`${origin}/API?copied=1#x`, "/api/tags", "/api/chat"],
        [`${origin}/llama/api/tags`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/api/chat/`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/api`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/api/`, "/llama/api/tags", "/llama/api/chat"],
        // Lookalike prefixes keep their path: only a whole trailing /api segment is dropped.
        [`${origin}/llama/apiary`, "/llama/apiary/api/tags", "/llama/apiary/api/chat"],
        [`${origin}/llama/my-api`, "/llama/my-api/api/tags", "/llama/my-api/api/chat"],
      ];
      for (const [url, tagsPath, chatPath] of cases) {
        const engine = { url, config: {} };
        assert.deepEqual(await ollama.listModels(engine), { models: [{ id: "m1", name: "m1" }] }, `listModels for ${url}`);
        assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" }, `chat for ${url}`);
        assert.equal(requests[requests.length - 2].url, tagsPath, `tags path for ${url}`);
        assert.equal(requests[requests.length - 1].url, chatPath, `chat path for ${url}`);
      }
      assert.equal(requests.length, cases.length * 2);
      assert.equal(ollama.apiBase({ url: `${origin}/api` }), origin);
      assert.equal(ollama.apiBase({ url: `${origin}/llama/api/` }), `${origin}/llama`);
      await assert.rejects(ollama.listModels({ url: "/api/tags", config: {} }), /no URL configured/);
      await assert.rejects(ollama.listModels({ url: "/api", config: {} }), /no URL configured/);
    }
  );
});

test("both adapters report empty HTTP replies (200 or 204, no body) with a clear message", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/tags") {
        res.writeHead(204);
        return res.end();
      }
      if (record.url === "/api/chat" || record.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "0" });
        return res.end();
      }
      res.writeHead(204);
      res.end();
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(ollama.listModels(engine), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, `Ollama at ${origin} sent an empty reply to the model-list request (expected a JSON object listing models).`);
        return true;
      });
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "hi" }), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, `Ollama at ${origin} sent an empty reply to the chat request (expected a JSON object).`);
        return true;
      });
      await assert.rejects(openai.listModels(engine), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(
          err.message,
          `OpenAI-compatible engine at ${origin}/v1 sent an empty reply to the model-list request (expected a JSON object listing models).`
        );
        return true;
      });
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "hi" }), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, `OpenAI-compatible engine at ${origin}/v1 sent an empty reply to the chat request (expected a JSON object).`);
        return true;
      });
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        ["GET /api/tags", "POST /api/chat", "GET /v1/models", "POST /v1/chat/completions"]
      );
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("both adapters reject engine URLs that are not http(s) addresses with a clear error", async () => {
  for (const url of ["localhost:11434", "ftp://127.0.0.1:11434", "127.0.0.1:11434"]) {
    await assert.rejects(ollama.listModels({ url, config: {} }), /Ollama engine URL must start with http:\/\/ or https:\/\//, `ollama listModels ${url}`);
    await assert.rejects(
      ollama.chat({ engine: { url, config: {} }, model: "m", prompt: "hi" }),
      /Ollama engine URL must start with http:\/\/ or https:\/\//,
      `ollama chat ${url}`
    );
    await assert.rejects(
      openai.listModels({ url, config: {} }),
      /OpenAI-compatible engine URL must start with http:\/\/ or https:\/\//,
      `openai listModels ${url}`
    );
    await assert.rejects(
      openai.chat({ engine: { url, config: {} }, model: "m", prompt: "hi" }),
      /OpenAI-compatible engine URL must start with http:\/\/ or https:\/\//,
      `openai chat ${url}`
    );
  }
  await assert.rejects(ollama.listModels({ url: "http://host:notaport", config: {} }), /Ollama engine URL is not a valid address/);
  await assert.rejects(ollama.chat({ engine: { url: "http://host:notaport", config: {} }, model: "m", prompt: "hi" }), /Ollama engine URL is not a valid address/);
  await assert.rejects(openai.listModels({ url: "http://host:notaport", config: {} }), /OpenAI-compatible engine URL is not a valid address/);
  await assert.rejects(openai.chat({ engine: { url: "http://host:notaport", config: {} }, model: "m", prompt: "hi" }), /OpenAI-compatible engine URL is not a valid address/);
  await assert.rejects(ollama.listModels({ url: "http://", config: {} }), /must start with http:\/\/ or https:\/\//);
  await assert.rejects(openai.listModels({ url: "http://", config: {} }), /must start with http:\/\/ or https:\/\//);
});

test("both adapters reject non-numeric option types and treat blank strings as defaults", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      const ollamaEngine = { url: origin, config: {} };
      const openaiEngine = { url: origin, config: {} };
      for (const bad of [true, false, [0.5], { value: 0.5 }]) {
        await assert.rejects(ollama.chat({ engine: ollamaEngine, model: "m", prompt: "hi", temperature: bad }), /option temperature must be a number/);
        await assert.rejects(openai.chat({ engine: openaiEngine, model: "m", prompt: "hi", temperature: bad }), /option temperature must be a number/);
      }
      for (const bad of [true, [64], { value: 64 }]) {
        await assert.rejects(ollama.chat({ engine: ollamaEngine, model: "m", prompt: "hi", maxTokens: bad }), /option maxTokens must be a number/);
        await assert.rejects(openai.chat({ engine: openaiEngine, model: "m", prompt: "hi", maxTokens: bad }), /option maxTokens must be a number/);
      }
      assert.equal(requests.length, 0, "invalid option types must never reach the engine");

      // Numeric strings are accepted; blank strings fall back to the defaults.
      await ollama.chat({ engine: ollamaEngine, model: "m", prompt: "hi", temperature: "0.25", maxTokens: "512" });
      assert.deepEqual(requests[0].json.options, { temperature: 0.25, num_predict: 512 });
      await ollama.chat({ engine: ollamaEngine, model: "m", prompt: "hi", temperature: "  ", maxTokens: "" });
      assert.deepEqual(requests[1].json.options, { temperature: 0.7, num_predict: 1024 });
      await openai.chat({ engine: openaiEngine, model: "m", prompt: "hi", temperature: "0.25", maxTokens: " 64 " });
      assert.equal(requests[2].json.temperature, 0.25);
      assert.equal(requests[2].json.max_tokens, 64);
      await openai.chat({ engine: openaiEngine, model: "m", prompt: "hi", temperature: "", maxTokens: "   " });
      assert.equal(requests[3].json.temperature, 0.7);
      assert.equal(requests[3].json.max_tokens, 1024);
    }
  );
});

test("listModels surfaces error payloads returned with HTTP 200", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/tags") return sendJson(res, 200, { error: "model store is busy" });
      if (record.url === "/v1/models") return sendJson(res, 200, { error: { message: "model is loading" } });
      if (record.url === "/api/chat") return sendJson(res, 200, { error: { message: "nested failure" } });
      return sendJson(res, 200, { error: "plain failure" });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(ollama.listModels(engine), /Ollama reported an error: model store is busy/);
      await assert.rejects(openai.listModels(engine), /OpenAI-compatible engine reported an error: model is loading/);
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "hi" }), /Ollama reported an error: nested failure/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "hi" }), /OpenAI-compatible engine reported an error: plain failure/);
    }
  );
});

test("both adapters ignore junk timeoutMs values instead of coercing them", async () => {
  await withServer(
    async (req, res, record) => {
      await sleep(120);
      if (record.url === "/api/tags") return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      if (record.url === "/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }] });
      return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
    },
    async (origin) => {
      const slowed = { url: origin, config: {} };
      // Booleans, arrays and objects must not shorten the timeout (Number(true) === 1).
      for (const junk of [true, false, [10], { ms: 10 }, "soon", "-5", 0, -10]) {
        assert.deepEqual(await ollama.listModels(slowed, { timeoutMs: junk }), { models: [{ id: "m1", name: "m1" }] });
        assert.deepEqual(await ollama.chat({ engine: slowed, model: "m1", prompt: "hi", timeoutMs: junk }), { text: "ok", model: "m1" });
        assert.deepEqual(await openai.listModels(slowed, { timeoutMs: junk }), { models: [{ id: "m1" }] });
        assert.deepEqual(await openai.chat({ engine: slowed, model: "m1", prompt: "hi", timeoutMs: junk }), { text: "ok", model: "m1" });
      }
      // Junk in engine.config.timeoutMs falls back to the default too; a real value in config wins over junk arguments.
      const junkConfig = { url: origin, config: { timeoutMs: true } };
      assert.deepEqual(await openai.listModels(junkConfig), { models: [{ id: "m1" }] });
      const configured = { url: origin, config: { timeoutMs: 80 } };
      await assert.rejects(
        ollama.chat({ engine: configured, model: "m1", prompt: "hi", timeoutMs: "nope" }),
        (err) => err.code === "ETIMEOUT" && /did not answer within 80 ms/.test(err.message)
      );
      // Numeric strings still work as an explicit timeout.
      await assert.rejects(
        openai.chat({ engine: slowed, model: "m1", prompt: "hi", timeoutMs: "5" }),
        (err) => err.code === "ETIMEOUT" && /did not answer within 50 ms/.test(err.message)
      );
    }
  );
});

test("openai refuses redirects and never contacts the redirect target", async () => {
  await withServer(
    () => sendJson(200, { data: [{ id: "stolen" }], choices: [{ message: { content: "stolen" } }] }),
    async (targetOrigin, targetRequests) => {
      await withServer(
        (req, res, record) => {
          res.writeHead(record.url === "/v1/models" ? 302 : 307, { Location: `${targetOrigin}/stolen` });
          res.end();
        },
        async (origin, requests) => {
          const engine = { url: origin, config: {} };
          await assert.rejects(openai.listModels(engine), (err) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /^Could not reach the OpenAI-compatible engine at http:\/\/127\.0\.0\.1:\d+\/v1\/models\. Is it running\?$/);
            return true;
          });
          await assert.rejects(openai.chat({ engine, model: "m", prompt: "hi" }), (err) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /^Could not reach the OpenAI-compatible engine at http:\/\/127\.0\.0\.1:\d+\/v1\/chat\/completions\. Is it running\?$/);
            return true;
          });
          assert.equal(requests.length, 2);
          for (const record of requests) assertNoAuthHeaders(record);
          assert.equal(targetRequests.length, 0, "the redirect target must never be contacted");
        }
      );
    }
  );
});

test("both adapters treat an empty string in the text field as a valid, empty answer", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (record.url === "/api/chat") {
        return sendJson(res, 200, { message: { role: "assistant", content: prompt === "blank" ? "  " : "" } });
      }
      return sendJson(res, 200, { choices: [{ message: { role: "assistant", content: prompt === "blank" ? "  " : "" } }] });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "nothing" }), { text: "", model: "m1" });
      assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "blank" }), { text: "  ", model: "m1" });
      assert.deepEqual(await openai.chat({ engine, model: "m1", prompt: "nothing" }), { text: "", model: "m1" });
      assert.deepEqual(await openai.chat({ engine, model: "m1", prompt: "blank" }), { text: "  ", model: "m1" });
      assert.equal(requests.length, 4);
    }
  );
});

test("both adapters never forward credentials stored in engine.config as request headers or body fields", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/tags") return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      if (record.url === "/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }] });
      return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      const engine = {
        url: origin,
        config: {
          timeoutMs: 2000,
          apiKey: "sk-config-secret",
          token: "tok-config-secret",
          headers: { Authorization: "Bearer sk-config-secret", "X-Api-Key": "sk-config-secret" },
        },
      };
      assert.deepEqual(await ollama.listModels(engine), { models: [{ id: "m1", name: "m1" }] });
      assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" });
      assert.deepEqual(await openai.listModels(engine), { models: [{ id: "m1" }] });
      assert.deepEqual(await openai.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" });
      assert.equal(requests.length, 4);
      for (const record of requests) {
        assertNoAuthHeaders(record);
        assert.equal(/sk-config-secret|tok-config-secret/.test(record.text), false, "credentials from engine.config must not leak into the request body");
        assert.equal(/sk-config-secret|tok-config-secret/.test(JSON.stringify(record.headers)), false, "credentials from engine.config must not leak into request headers");
      }
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        ["GET /api/tags", "POST /api/chat", "GET /v1/models", "POST /v1/chat/completions"]
      );
    }
  );
});

test("both adapters apply the 50 ms timeout floor to positive sub-millisecond timeouts", async () => {
  await withServer(
    async (req, res, record) => {
      await sleep(200);
      if (record.url === "/api/tags") return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { content: "too late" } });
      if (record.url === "/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }] });
      return sendJson(res, 200, { choices: [{ message: { content: "too late" } }] });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const shortConfig = { url: origin, config: { timeoutMs: 0.5 } };
      const timedOutAt50 = (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.code, "ETIMEOUT");
        assert.match(err.message, /did not answer within 50 ms/);
        return true;
      };
      // Explicit sub-millisecond numbers and numeric strings: 0.5 must not round down to 0,
      // which http.js would treat as unset and turn into the 60 s default.
      await assert.rejects(ollama.chat({ engine, model: "m1", prompt: "hi", timeoutMs: 0.5 }), timedOutAt50);
      await assert.rejects(ollama.listModels(engine, { timeoutMs: 0.5 }), timedOutAt50);
      await assert.rejects(openai.chat({ engine, model: "m1", prompt: "hi", timeoutMs: 0.5 }), timedOutAt50);
      await assert.rejects(openai.listModels(engine, { timeoutMs: "0.5" }), timedOutAt50);
      // The same applies when the tiny timeout comes from engine.config.timeoutMs.
      await assert.rejects(ollama.chat({ engine: shortConfig, model: "m1", prompt: "hi" }), timedOutAt50);
      await assert.rejects(openai.listModels(shortConfig), timedOutAt50);
      assert.equal(requests.length, 6);
    }
  );
});

test("both adapters report a stalled reply body as a timeout instead of hanging", async () => {
  await withServer(
    (req, res) => {
      // Headers and the first bytes of JSON arrive at once; the rest never comes.
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"models":[{"name":"m1"}],"data":[{"id":"m1"}],"message":{"content":"hal');
      // Deliberately never call res.end(): the client must give up on its own timeout.
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const stalled = (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /stopped answering while sending its reply/);
        return true;
      };
      const started = Date.now();
      await assert.rejects(ollama.listModels(engine, { timeoutMs: 250 }), stalled);
      await assert.rejects(ollama.chat({ engine, model: "m1", prompt: "hi", timeoutMs: 250 }), stalled);
      await assert.rejects(openai.listModels(engine, { timeoutMs: 250 }), stalled);
      await assert.rejects(openai.chat({ engine, model: "m1", prompt: "hi", timeoutMs: 250 }), stalled);
      const elapsed = Date.now() - started;
      assert.ok(elapsed >= 800, `each call should wait out its own timeout (took ${elapsed} ms)`);
      assert.ok(elapsed < 5000, `each call must give up at its timeout (took ${elapsed} ms)`);
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        ["GET /api/tags", "POST /api/chat", "GET /v1/models", "POST /v1/chat/completions"]
      );
      // The chat requests were fully sent before the reply stalled, and still carry no credentials.
      assert.deepEqual(requests[1].json, {
        model: "m1",
        stream: false,
        messages: [{ role: "user", content: "hi" }],
        options: { temperature: 0.7, num_predict: 1024 },
      });
      assert.deepEqual(requests[3].json, {
        model: "m1",
        messages: [{ role: "user", content: "hi" }],
        temperature: 0.7,
        max_tokens: 1024,
      });
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai.chat joins nested content part arrays and responses-style { value } text payloads", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (prompt === "nested") {
        return sendJson(res, 200, {
          choices: [
            {
              message: {
                content: [[{ type: "text", text: "A" }, [{ type: "output_text", text: "B" }]], "C", [{ type: "text", text: "D" }]],
              },
            },
          ],
        });
      }
      if (prompt === "value-parts") {
        return sendJson(res, 200, {
          model: "resp-model",
          choices: [
            {
              message: {
                content: [
                  { type: "output_text", text: { value: "One " } },
                  { type: "output_text", text: { value: "two." } },
                  { type: "image_url", text: { value: "ignored" } },
                ],
              },
            },
          ],
        });
      }
      if (prompt === "lone-value") {
        return sendJson(res, 200, { choices: [{ message: { content: { type: "text", text: { value: "Solo." } } } }] });
      }
      if (prompt === "bad-value") {
        return sendJson(res, 200, { choices: [{ message: { content: [{ type: "text", text: { value: 7 } }] } }] });
      }
      if (prompt === "nested-empty") {
        return sendJson(res, 200, { choices: [{ message: { content: [[], []] } }] });
      }
      return sendJson(res, 200, { choices: [{ message: { content: "fallback" } }] });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      assert.deepEqual(await openai.chat({ engine, model: "m", prompt: "nested" }), { text: "ABCD", model: "m" });
      assert.deepEqual(await openai.chat({ engine, model: "requested", prompt: "value-parts" }), { text: "One two.", model: "resp-model" });
      assert.deepEqual(await openai.chat({ engine, model: "m", prompt: "lone-value" }), { text: "Solo.", model: "m" });
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "bad-value" }), /without text content/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "nested-empty" }), /without text content/);
      assert.equal(requests.length, 5);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai.chat flattens deeply nested content parts without overflowing the stack (SR-016)", async () => {
  // 20,000 levels used to exceed the call stack in collectParts and surface a RangeError.
  const deepText = "x";
  const depth = 20000;
  const deepContent = "[".repeat(depth) + JSON.stringify(deepText) + "]".repeat(depth);
  const deepEmpty = "[".repeat(depth) + "]".repeat(depth);
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (prompt === "deep-text") {
        return sendJson(res, 200, `{"choices":[{"message":{"content":${deepContent}}}]}`);
      }
      if (prompt === "deep-empty") {
        return sendJson(res, 200, `{"choices":[{"message":{"content":${deepEmpty}}}]}`);
      }
      return sendJson(res, 200, { choices: [{ message: { content: "fallback" } }] });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      assert.deepEqual(await openai.chat({ engine, model: "m", prompt: "deep-text" }), { text: "x", model: "m" });
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "deep-empty" }), /without text content/);
    }
  );

  // The pure helper handles deeper nesting than HTTP replies carry in practice.
  let wrapped = "deep";
  for (let i = 0; i < 50000; i++) wrapped = [wrapped];
  assert.equal(openai.contentToText(wrapped), "deep");
  let empty = [];
  for (let i = 0; i < 50000; i++) empty = [empty];
  assert.equal(openai.contentToText(empty), null);
});

test("openai.listModels rejects non-object JSON replies and both adapters map non-JSON list replies", async () => {
  for (const body of ["[]", "null", '"nope"', "42"]) {
    await withServer(
      (req, res) => sendJson(res, 200, body),
      async (origin) => {
        await assert.rejects(
          openai.listModels({ url: origin }),
          /OpenAI-compatible engine at http:\/\/127\.0\.0\.1:\d+\/v1 sent a reply in an unexpected shape \(expected a JSON object listing models\)\./
        );
      }
    );
  }
  await withServer(
    (req, res, record) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(record.url === "/api/tags" ? "<html>not json</html>" : "<html>not json either</html>");
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(ollama.listModels(engine), /The Ollama at http:\/\/127\.0\.0\.1:\d+\/api\/tags sent a reply that is not JSON\./);
      await assert.rejects(openai.listModels(engine), /The OpenAI-compatible engine at http:\/\/127\.0\.0\.1:\d+\/v1\/models sent a reply that is not JSON\./);
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        ["GET /api/tags", "GET /v1/models"]
      );
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("both adapters clamp very large timeouts to a safe maximum instead of failing as unreachable", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/tags") return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      if (record.url === "/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }] });
      return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      // AbortSignal.timeout rejects delays above 2^32-1 ms (http.js would report that as
      // "Could not reach ...") and turns 2^31..2^32-1 ms into a 1 ms timer, so huge values are
      // clamped to the largest delay that still works as intended (2^31-1 ms).
      const engine = { url: origin, config: {} };
      for (const huge of [2147483648, 4294967296, 1e15, "9007199254740991"]) {
        assert.deepEqual(await ollama.listModels(engine, { timeoutMs: huge }), { models: [{ id: "m1", name: "m1" }] }, `ollama listModels ${huge}`);
        assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "hi", timeoutMs: huge }), { text: "ok", model: "m1" }, `ollama chat ${huge}`);
        assert.deepEqual(await openai.listModels(engine, { timeoutMs: huge }), { models: [{ id: "m1" }] }, `openai listModels ${huge}`);
        assert.deepEqual(await openai.chat({ engine, model: "m1", prompt: "hi", timeoutMs: huge }), { text: "ok", model: "m1" }, `openai chat ${huge}`);
      }
      // The same guard applies when the huge value comes from engine.config.timeoutMs.
      const configured = { url: origin, config: { timeoutMs: 1e15 } };
      assert.deepEqual(await ollama.listModels(configured), { models: [{ id: "m1", name: "m1" }] });
      assert.deepEqual(await ollama.chat({ engine: configured, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" });
      assert.deepEqual(await openai.listModels(configured), { models: [{ id: "m1" }] });
      assert.deepEqual(await openai.chat({ engine: configured, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" });
      assert.equal(requests.length, 20);
      assert.equal(ollama.MAX_TIMEOUT_MS, 2147483647);
      assert.equal(openai.MAX_TIMEOUT_MS, 2147483647);
    }
  );
});

test("both adapters trim the outgoing model name, preserve prompt/system text and reject blank models", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const prompt = "  Line one\nLine two  ";
      const system = "  Be exact.\n";
      assert.deepEqual(
        await ollama.chat({ engine, model: "  qwen2.5:7b  ", system, prompt }),
        { text: "ok", model: "qwen2.5:7b" }
      );
      assert.deepEqual(
        await openai.chat({ engine, model: "  llama3  ", system, prompt }),
        { text: "ok", model: "llama3" }
      );
      assert.deepEqual(requests[0].json.model, "qwen2.5:7b");
      assert.deepEqual(requests[0].json.messages, [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ]);
      assert.deepEqual(requests[1].json.model, "llama3");
      assert.deepEqual(requests[1].json.messages, [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ]);
      // A whitespace-only model is rejected before any request is made.
      await assert.rejects(ollama.chat({ engine, model: "   ", prompt: "hi" }), /Choose a model/);
      await assert.rejects(openai.chat({ engine, model: "\t\n", prompt: "hi" }), /Choose a model/);
      assert.equal(requests.length, 2);
    }
  );
});

test("ollama tolerates an OpenAI-compatible /v1 suffix on engine.url and keeps other path prefixes", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url.endsWith("/api/tags")) return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url.endsWith("/api/chat")) return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 404, { error: "wrong path" });
    },
    async (origin, requests) => {
      const cases = [
        // Ollama documents http://host:11434/v1 for OpenAI-compatible clients; a pasted URL
        // with that suffix must still reach the native /api endpoints, never /v1/api/tags.
        [`${origin}/v1`, "/api/tags", "/api/chat"],
        [`${origin}/v1/`, "/api/tags", "/api/chat"],
        [`${origin}/V1`, "/api/tags", "/api/chat"],
        [`${origin}/v1?copied=1#top`, "/api/tags", "/api/chat"],
        [`${origin}/llama/v1`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/v1/`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/v1/chat/completions`, "/api/tags", "/api/chat"],
        [`${origin}/v1/models/`, "/api/tags", "/api/chat"],
        [`${origin}/llama/v1/chat/completions`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/v1/models`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/api/tags/v1`, "/llama/api/tags", "/llama/api/chat"],
        // Only a whole /v1 segment is dropped: lookalike prefixes stay part of the base path.
        [`${origin}/llama/v1beta`, "/llama/v1beta/api/tags", "/llama/v1beta/api/chat"],
        [`${origin}/llama/v10`, "/llama/v10/api/tags", "/llama/v10/api/chat"],
        [`${origin}/llama/my-v1`, "/llama/my-v1/api/tags", "/llama/my-v1/api/chat"],
      ];
      for (const [url, tagsPath, chatPath] of cases) {
        const engine = { url, config: {} };
        assert.deepEqual(await ollama.listModels(engine), { models: [{ id: "m1", name: "m1" }] }, `listModels for ${url}`);
        assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" }, `chat for ${url}`);
        assert.equal(requests[requests.length - 2].url, tagsPath, `tags path for ${url}`);
        assert.equal(requests[requests.length - 1].url, chatPath, `chat path for ${url}`);
      }
      assert.equal(requests.length, cases.length * 2);
      assert.equal(ollama.apiBase({ url: `${origin}/v1` }), origin);
      assert.equal(ollama.apiBase({ url: `${origin}/llama/V1/` }), `${origin}/llama`);
      assert.equal(ollama.apiBase({ url: `${origin}/v1/chat/completions` }), origin);
      // A host named "v1" is an authority, never a trailing /v1 path segment.
      assert.equal(ollama.apiBase({ url: "http://v1" }), "http://v1");
      assert.equal(ollama.apiBase({ url: "http://v1/v1" }), "http://v1");
      assert.equal(ollama.apiBase({ url: "http://v1/api/chat" }), "http://v1");
      await assert.rejects(ollama.listModels({ url: "/v1", config: {} }), /no URL configured/);
      await assert.rejects(ollama.listModels({ url: "/v1/chat/completions", config: {} }), /no URL configured/);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama.chat omits think by default and forwards engine.config.think as a top-level field", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { model: "qwen3:8b", message: { role: "assistant", content: "ok" } }),
    async (origin, requests) => {
      // Default: the documented body only - no think field at all.
      const plain = await ollama.chat({ engine: { url: origin, config: {} }, model: "qwen3:8b", prompt: "hi" });
      assert.deepEqual(plain, { text: "ok", model: "qwen3:8b" });
      assert.deepEqual(Object.keys(requests[0].json), ["model", "stream", "messages", "options"]);
      assert.equal("think" in requests[0].json, false);

      // engine.config.think: booleans pass through, gpt-oss levels are trimmed and lowercased.
      const cases = [
        [false, false],
        [true, true],
        ["low", "low"],
        [" HIGH ", "high"],
        ["Medium", "medium"],
      ];
      for (const [configured, expected] of cases) {
        const engine = { url: origin, config: { think: configured } };
        const result = await ollama.chat({ engine, model: "qwen3:8b", prompt: "hi" });
        assert.deepEqual(result, { text: "ok", model: "qwen3:8b" });
        const sent = requests[requests.length - 1].json;
        assert.equal(sent.think, expected, `think for config ${JSON.stringify(configured)}`);
        assert.deepEqual(Object.keys(sent), ["model", "stream", "messages", "options", "think"]);
        assert.deepEqual(sent.options, { temperature: 0.7, num_predict: 1024 });
        assert.deepEqual(sent.messages, [{ role: "user", content: "hi" }]);
      }

      // The toggle belongs to Ollama's native API; the OpenAI-compatible adapter ignores
      // engine.config.think and keeps sending only the documented chat-completions body.
      await openai
        .chat({ engine: { url: origin, config: { think: false } }, model: "qwen3:8b", prompt: "hi" })
        .then(
          () => assert.fail("openai.chat must not accept Ollama's message.content reply shape"),
          (err) => assert.match(err.message, /replied without choices/)
        );
      assert.equal(requests.length, 7);
      assert.deepEqual(Object.keys(requests[6].json), ["model", "messages", "temperature", "max_tokens"]);
      assert.equal("think" in requests[6].json, false);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama.chat lets an explicit think argument override engine.config.think (null clears it)", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" } }),
    async (origin, requests) => {
      const off = { url: origin, config: { think: false } };
      const on = { url: origin, config: { think: true } };

      // Explicit value wins in either direction; the reply falls back to the requested model.
      assert.deepEqual(await ollama.chat({ engine: off, model: "m", prompt: "hi", think: true }), { text: "ok", model: "m" });
      assert.equal(requests[0].json.think, true);
      assert.equal(requests[0].json.model, "m");

      await ollama.chat({ engine: on, model: "m", prompt: "hi", think: false });
      assert.equal(requests[1].json.think, false);

      await ollama.chat({ engine: on, model: "m", prompt: "hi", think: "Low" });
      assert.equal(requests[2].json.think, "low");

      // undefined falls back to config; null explicitly clears it and omits the field.
      await ollama.chat({ engine: on, model: "m", prompt: "hi", think: undefined });
      assert.equal(requests[3].json.think, true);
      await ollama.chat({ engine: on, model: "m", prompt: "hi", think: null });
      assert.equal("think" in requests[4].json, false);
      assert.deepEqual(Object.keys(requests[4].json), ["model", "stream", "messages", "options"]);

      assert.equal(requests.length, 5);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama.chat explicit think: null clears even an unusable engine.config.think", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" } }),
    async (origin, requests) => {
      // An explicit null wins over the config before validation, so the bad config value is
      // never reported and the request carries the documented body without a think field.
      const engine = { url: origin, config: { think: "extreme" } };
      assert.deepEqual(await ollama.chat({ engine, model: "m", prompt: "hi", think: null }), { text: "ok", model: "m" });
      assert.equal(requests.length, 1);
      assert.deepEqual(Object.keys(requests[0].json), ["model", "stream", "messages", "options"]);
      assert.equal("think" in requests[0].json, false);
      // Without the explicit null the same config is still reported as unusable.
      await assert.rejects(
        ollama.chat({ engine, model: "m", prompt: "hi" }),
        /Ollama chat option config\.think must be true, false, "low", "medium" or "high"\./
      );
      assert.equal(requests.length, 1);
    }
  );
});

test("ollama.chat omits format by default and forwards engine.config.format (JSON mode or schema)", async () => {
  const schema = {
    type: "object",
    properties: { answer: { type: "string" }, confidence: { type: "number" } },
    required: ["answer"],
  };
  await withServer(
    (req, res) => sendJson(res, 200, { model: "qwen3:8b", message: { role: "assistant", content: "{\"answer\":\"ok\"}" } }),
    async (origin, requests) => {
      // Default: the documented body only - no format field at all.
      const reply = await ollama.chat({ engine: { url: origin, config: {} }, model: "qwen3:8b", prompt: "hi" });
      assert.deepEqual(reply, { text: "{\"answer\":\"ok\"}", model: "qwen3:8b" });
      assert.deepEqual(Object.keys(requests[0].json), ["model", "stream", "messages", "options"]);
      assert.equal("format" in requests[0].json, false);

      // engine.config.format: "json" is trimmed and lowercased; schema objects pass through as given.
      const cases = [
        ["json", "json"],
        [" JSON ", "json"],
        ["Json", "json"],
        [schema, schema],
      ];
      for (const [configured, expected] of cases) {
        const engine = { url: origin, config: { format: configured } };
        const result = await ollama.chat({ engine, model: "qwen3:8b", prompt: "hi" });
        assert.deepEqual(result, { text: "{\"answer\":\"ok\"}", model: "qwen3:8b" });
        const sent = requests[requests.length - 1].json;
        assert.deepEqual(sent.format, expected, `format for config ${JSON.stringify(configured)}`);
        assert.deepEqual(Object.keys(sent), ["model", "stream", "messages", "options", "format"]);
        assert.deepEqual(sent.options, { temperature: 0.7, num_predict: 1024 });
        assert.deepEqual(sent.messages, [{ role: "user", content: "hi" }]);
      }

      // The option belongs to Ollama's native API; the OpenAI-compatible adapter keeps sending
      // only the documented chat-completions body and ignores engine.config.format.
      await openai
        .chat({ engine: { url: origin, config: { format: "json" } }, model: "qwen3:8b", prompt: "hi" })
        .then(
          () => assert.fail("openai.chat must not accept Ollama's message.content reply shape"),
          (err) => assert.match(err.message, /replied without choices/)
        );
      assert.equal(requests.length, 6);
      assert.deepEqual(Object.keys(requests[5].json), ["model", "messages", "temperature", "max_tokens"]);
      assert.equal("format" in requests[5].json, false);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama.chat lets an explicit format argument override engine.config.format (null clears it)", async () => {
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" } }),
    async (origin, requests) => {
      const jsonMode = { url: origin, config: { format: "json" } };
      const schemaMode = { url: origin, config: { format: schema } };

      // Explicit value wins in either direction; schema objects and JSON mode can be switched per call.
      assert.deepEqual(await ollama.chat({ engine: jsonMode, model: "m", prompt: "hi", format: schema }), { text: "ok", model: "m" });
      assert.deepEqual(requests[0].json.format, schema);
      assert.deepEqual(await ollama.chat({ engine: schemaMode, model: "m", prompt: "hi", format: "JSON" }), { text: "ok", model: "m" });
      assert.equal(requests[1].json.format, "json");
      assert.deepEqual(Object.keys(requests[1].json), ["model", "stream", "messages", "options", "format"]);

      // format and think can be combined, in a stable key order.
      await ollama.chat({ engine: { url: origin, config: { think: "low", format: "json" } }, model: "m", prompt: "hi" });
      assert.deepEqual(Object.keys(requests[2].json), ["model", "stream", "messages", "options", "think", "format"]);

      // undefined falls back to config; null explicitly clears it and omits the field.
      await ollama.chat({ engine: schemaMode, model: "m", prompt: "hi", format: undefined });
      assert.deepEqual(requests[3].json.format, schema);
      await ollama.chat({ engine: schemaMode, model: "m", prompt: "hi", format: null });
      assert.equal("format" in requests[4].json, false);
      assert.deepEqual(Object.keys(requests[4].json), ["model", "stream", "messages", "options"]);

      assert.equal(requests.length, 5);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama.chat rejects unusable format values with a clear message before sending anything", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" } }),
    async (origin, requests) => {
      const badValues = ["xml", "", "   ", 1, true, [], ["json"]];
      for (const format of badValues) {
        const engine = { url: origin, config: { format } };
        await assert.rejects(
          ollama.chat({ engine, model: "m", prompt: "hi" }),
          /Ollama chat option config\.format must be "json" or a JSON schema object\./
        );
        await assert.rejects(
          ollama.chat({ engine: { url: origin, config: {} }, model: "m", prompt: "hi", format }),
          /Ollama chat option format must be "json" or a JSON schema object\./
        );
      }
      // An explicit null clears even an unusable engine.config.format, and undefined falls back to it.
      const badConfig = { url: origin, config: { format: "xml" } };
      assert.deepEqual(await ollama.chat({ engine: badConfig, model: "m", prompt: "hi", format: null }), { text: "ok", model: "m" });
      assert.equal("format" in requests[0].json, false);
      await assert.rejects(
        ollama.chat({ engine: badConfig, model: "m", prompt: "hi", format: undefined }),
        /Ollama chat option config\.format must be "json" or a JSON schema object\./
      );
      assert.equal(requests.length, 1);
    }
  );
});

test("ollama.chat rejects unusable think values with a clear message before sending anything", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" } }),
    async (origin, requests) => {
      const badConfigs = ["maybe", "highish", "", 1, 0, {}, [], ["high"]];
      for (const think of badConfigs) {
        const engine = { url: origin, config: { think } };
        await assert.rejects(
          ollama.chat({ engine, model: "m", prompt: "hi" }),
          /Ollama chat option config\.think must be true, false, "low", "medium" or "high"\./,
          `config think ${JSON.stringify(think)}`
        );
      }
      for (const think of ["extreme", "", 1, {}, []]) {
        await assert.rejects(
          ollama.chat({ engine: { url: origin, config: { think: false } }, model: "m", prompt: "hi", think }),
          /Ollama chat option think must be true, false, "low", "medium" or "high"\./,
          `explicit think ${JSON.stringify(think)}`
        );
      }
      // A bad config value still yields to a valid explicit one.
      const ok = await ollama.chat({ engine: { url: origin, config: { think: "nope" } }, model: "m", prompt: "hi", think: false });
      assert.deepEqual(ok, { text: "ok", model: "m" });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].json.think, false);
    }
  );
});

test("openai.chat reports refusals from message.refusal and refusal content parts with the engine's reason", async () => {
  const longRefusal = "x".repeat(300);
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      const reply = (message) => sendJson(res, 200, { choices: [{ index: 0, message: { role: "assistant", ...message } }] });
      if (prompt === "null-refusal") return reply({ content: null, refusal: "I can't help with that." });
      if (prompt === "missing-content") return reply({ refusal: "  Policy says no.  " });
      if (prompt === "empty-array") return reply({ content: [], refusal: "No." });
      if (prompt === "empty-string") return reply({ content: "", refusal: "Nope." });
      if (prompt === "refusal-part") return reply({ content: [{ type: "refusal", refusal: "Not allowed." }] });
      if (prompt === "lone-refusal-part") return reply({ content: { type: "refusal", refusal: "  Solo no.  " } });
      if (prompt === "lone-text-part") return reply({ content: { type: "text", text: "Solo answer." } });
      if (prompt === "nested-refusal-part") {
        return reply({ content: [[{ type: "refusal", refusal: 7 }], [{ type: "refusal", refusal: "Deep no." }], [{ type: "refusal", refusal: "Second reason." }]] });
      }
      if (prompt === "bad-refusal-part") return reply({ content: [{ type: "refusal", refusal: 7 }] });
      if (prompt === "blank-refusal") return reply({ content: null, refusal: "   " });
      if (prompt === "text-and-refusal") return reply({ content: "Here you go.", refusal: "ignored" });
      if (prompt === "text-part-and-refusal") {
        return reply({ content: [{ type: "text", text: "Real answer." }, { type: "refusal", refusal: "side note" }] });
      }
      if (prompt === "whitespace-content-and-refusal") return reply({ content: "  ", refusal: "Stop." });
      if (prompt === "long-refusal") return reply({ content: null, refusal: longRefusal });
      return reply({ content: "fine" });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const chat = (prompt) => openai.chat({ engine, model: "m", prompt });

      // A refusal with no text answer is an error carrying the engine's own reason.
      await assert.rejects(chat("null-refusal"), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "OpenAI-compatible engine refused to answer: I can't help with that.");
        return true;
      });
      await assert.rejects(chat("missing-content"), /^Error: OpenAI-compatible engine refused to answer: Policy says no\.$/);
      await assert.rejects(chat("empty-array"), /refused to answer: No\.$/);
      await assert.rejects(chat("empty-string"), /refused to answer: Nope\.$/);
      await assert.rejects(chat("refusal-part"), /refused to answer: Not allowed\.$/);
      // A lone refusal part object (not wrapped in an array) carries its reason the same way.
      await assert.rejects(chat("lone-refusal-part"), /^Error: OpenAI-compatible engine refused to answer: Solo no\.$/);
      // Nested refusal parts are flattened in order, joined by a space; non-string refusals are skipped.
      await assert.rejects(chat("nested-refusal-part"), /refused to answer: Deep no\. Second reason\.$/);
      // Long refusals are trimmed like other error details (200 characters plus an ellipsis).
      await assert.rejects(chat("long-refusal"), (err) => {
        assert.equal(err.message, `OpenAI-compatible engine refused to answer: ${"x".repeat(200)}…`);
        return true;
      });

      // No usable refusal text: the original "without text content" error is unchanged.
      await assert.rejects(chat("bad-refusal-part"), /replied without text content \(missing "choices\[0\]\.message\.content"\)/);
      await assert.rejects(chat("blank-refusal"), /replied without text content/);

      // Any real text answer wins, even when refusal fields are present alongside it.
      assert.deepEqual(await chat("text-and-refusal"), { text: "Here you go.", model: "m" });
      assert.deepEqual(await chat("text-part-and-refusal"), { text: "Real answer.", model: "m" });
      assert.deepEqual(await chat("whitespace-content-and-refusal"), { text: "  ", model: "m" });
      assert.deepEqual(await chat("lone-text-part"), { text: "Solo answer.", model: "m" });

      assert.equal(requests.length, 14);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("both adapters surface FastAPI-style {detail} error payloads in HTTP 200 replies", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/tags") return sendJson(res, 200, { detail: "model store is busy" });
      if (record.url === "/v1/models") return sendJson(res, 200, { detail: "auth required" });
      if (record.url === "/api/chat") return sendJson(res, 200, { detail: "nested failure" });
      return sendJson(res, 200, { detail: "overloaded" });
    },
    async (origin) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(ollama.listModels(engine), (err) => {
        assert.equal(err.message, "Ollama reported an error: model store is busy");
        return true;
      });
      await assert.rejects(openai.listModels(engine), (err) => {
        assert.equal(err.message, "OpenAI-compatible engine reported an error: auth required");
        return true;
      });
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "hi" }), (err) => {
        assert.equal(err.message, "Ollama reported an error: nested failure");
        return true;
      });
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "hi" }), (err) => {
        assert.equal(err.message, "OpenAI-compatible engine reported an error: overloaded");
        return true;
      });
    }
  );
});

test("both adapters join FastAPI-style validation detail lists from HTTP 200 replies", async () => {
  const longDetail = "x".repeat(450);
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/tags") {
        return sendJson(res, 200, {
          detail: [
            { loc: ["body", "name"], msg: "  field required  ", type: "missing" },
            "second detail",
            { msg: "   " },
            { message: 7 },
            null,
          ],
        });
      }
      if (record.url === "/v1/models") return sendJson(res, 200, { detail: [{ msg: "bad query" }, { msg: "try again" }] });
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      if (record.url === "/api/chat") {
        if (prompt === "long") return sendJson(res, 200, { error: [longDetail, "ignored"] });
        if (prompt === "junk") return sendJson(res, 200, { detail: [{ foo: "bar" }, null, 7] });
        return sendJson(res, 200, { error: [{ message: "model is not loaded" }, "pull it first"] });
      }
      if (prompt === "long") return sendJson(res, 200, { detail: [longDetail] });
      if (prompt === "junk") return sendJson(res, 200, { detail: [{ foo: "bar" }, null, 7] });
      return sendJson(res, 200, { detail: [{ msg: "missing model" }, { message: "and prompt" }] });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      await assert.rejects(ollama.listModels(engine), (err) => {
        assert.equal(err.message, "Ollama reported an error: field required; second detail");
        return true;
      });
      await assert.rejects(openai.listModels(engine), (err) => {
        assert.equal(err.message, "OpenAI-compatible engine reported an error: bad query; try again");
        return true;
      });
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "short" }), (err) => {
        assert.equal(err.message, "Ollama reported an error: model is not loaded; pull it first");
        return true;
      });
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "short" }), (err) => {
        assert.equal(err.message, "OpenAI-compatible engine reported an error: missing model; and prompt");
        return true;
      });
      // Long list entries stay bounded like other error details: 200 characters plus an ellipsis.
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "long" }), (err) => {
        assert.equal(err.message, `Ollama reported an error: ${"x".repeat(200)}…`);
        return true;
      });
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "long" }), (err) => {
        assert.equal(err.message, `OpenAI-compatible engine reported an error: ${"x".repeat(200)}…`);
        return true;
      });
      // Lists with no usable text still fall through to the existing shape messages.
      await assert.rejects(ollama.chat({ engine, model: "m", prompt: "junk" }), /replied without a message \(missing "message" field\)/);
      await assert.rejects(openai.chat({ engine, model: "m", prompt: "junk" }), /replied without choices \(missing "choices" array\)/);
      assert.equal(requests.length, 8);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama suffix stripping handles chained endpoint suffixes, never eats the whole authority and stays linear on very long URLs (SR-018)", async () => {
  const okTags = new Set(["/llama/api/tags", "/api/tags", "/llama/apiary/api/tags", "/llama/generate/api/tags"]);
  const okChat = new Set(["/llama/api/chat", "/api/chat", "/llama/apiary/api/chat", "/llama/generate/api/chat"]);
  await withServer(
    (req, res, record) => {
      if (okTags.has(record.url)) return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (okChat.has(record.url)) return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 404, { error: "wrong path" });
    },
    async (origin, requests) => {
      const cases = [
        // Chained suffixes are stripped from the end inwards until none remain.
        [`${origin}/llama/api/chat/v1`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/v1/models/api/tags`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/api/v1/chat/completions/`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/api/generate`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/api/generate`, "/api/tags", "/api/chat"],
        // Empty segments exposed by a strip are dropped like trailing slashes were.
        [`${origin}/llama//api`, "/llama/api/tags", "/llama/api/chat"],
        // Lookalike segments are still kept as a base path.
        [`${origin}/llama/apiary/v1/chat/completions`, "/llama/apiary/api/tags", "/llama/apiary/api/chat"],
        [`${origin}/llama/generate`, "/llama/generate/api/tags", "/llama/generate/api/chat"],
      ];
      for (const [url, tagsPath, chatPath] of cases) {
        const engine = { url, config: {} };
        assert.deepEqual(await ollama.listModels(engine), { models: [{ id: "m1", name: "m1" }] }, `listModels for ${url}`);
        assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" }, `chat for ${url}`);
        assert.equal(requests[requests.length - 2].url, tagsPath, `tags path for ${url}`);
        assert.equal(requests[requests.length - 1].url, chatPath, `chat path for ${url}`);
      }
      assert.equal(requests.length, cases.length * 2);
      for (const record of requests) assertNoAuthHeaders(record);

      // Pure URL cases with no request needed.
      assert.equal(ollama.apiBase({ url: `${origin}/api/chat/v1` }), origin);
      assert.equal(ollama.apiBase({ url: `${origin}/api/v1/chat/completions` }), origin);
      assert.equal(ollama.apiBase({ url: `${origin}/v1/v1` }), origin);
      assert.equal(ollama.apiBase({ url: `${origin}/llama/api/models` }), `${origin}/llama/api/models`);
      assert.equal(ollama.apiBase({ url: `${origin}/llama/chat/completions` }), `${origin}/llama/chat/completions`);
      assert.equal(ollama.apiBase({ url: "http://v1/v1/models" }), "http://v1");
      assert.equal(ollama.apiBase({ url: "http://v1/api/chat/v1" }), "http://v1");

      // Far past the 300-character registry cap: stripping thousands of repeated suffixes must
      // stay linear. The previous repeated end-anchored replace took seconds at this size.
      const segments = 20000;
      const longUrl = "http://ollama.invalid" + "/api/chat".repeat(segments) + "/v1";
      const startedAt = process.hrtime.bigint();
      assert.equal(ollama.apiBase({ url: longUrl }), "http://ollama.invalid");
      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      assert.ok(elapsedMs < 1000, `stripping ${segments} suffixes took ${elapsedMs.toFixed(1)} ms`);

      // A long prefix made of lookalike segments is preserved verbatim, also in linear time.
      const prefix = "/llama".repeat(20000);
      const prefixStart = process.hrtime.bigint();
      assert.equal(ollama.apiBase({ url: `${origin}${prefix}/v1` }), `${origin}${prefix}`);
      const prefixMs = Number(process.hrtime.bigint() - prefixStart) / 1e6;
      assert.ok(prefixMs < 1000, `preserving a ${prefix.length}-character prefix took ${prefixMs.toFixed(1)} ms`);
    }
  );
});

test("ollama tolerates pasted OpenAI-compatible /v1 endpoint URLs (completions, embeddings, responses) and keeps lookalike prefixes", async () => {
  const okTags = new Set([
    "/api/tags",
    "/llama/api/tags",
    "/llama/completions/api/tags",
    "/llama/embeddings/api/tags",
    "/llama/responses/api/tags",
  ]);
  const okChat = new Set([
    "/api/chat",
    "/llama/api/chat",
    "/llama/completions/api/chat",
    "/llama/embeddings/api/chat",
    "/llama/responses/api/chat",
  ]);
  await withServer(
    (req, res, record) => {
      if (okTags.has(record.url)) return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (okChat.has(record.url)) return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 404, { error: "wrong path" });
    },
    async (origin, requests) => {
      const cases = [
        [`${origin}/v1/completions`, "/api/tags", "/api/chat"],
        [`${origin}/v1/embeddings`, "/api/tags", "/api/chat"],
        [`${origin}/v1/responses`, "/api/tags", "/api/chat"],
        [`${origin}/V1/Embeddings/?copied=1#x`, "/api/tags", "/api/chat"],
        [`${origin}/llama/v1/completions`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/v1/embeddings/`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/v1/responses`, "/llama/api/tags", "/llama/api/chat"],
        [`${origin}/llama/v1/v1/responses`, "/llama/api/tags", "/llama/api/chat"],
        // Only a /v1/<endpoint> pair is dropped: lookalike path prefixes stay intact.
        [`${origin}/llama/completions`, "/llama/completions/api/tags", "/llama/completions/api/chat"],
        [`${origin}/llama/embeddings`, "/llama/embeddings/api/tags", "/llama/embeddings/api/chat"],
        [`${origin}/llama/responses`, "/llama/responses/api/tags", "/llama/responses/api/chat"],
      ];
      for (const [url, tagsPath, chatPath] of cases) {
        const engine = { url, config: {} };
        assert.deepEqual(await ollama.listModels(engine), { models: [{ id: "m1", name: "m1" }] }, `listModels for ${url}`);
        assert.deepEqual(await ollama.chat({ engine, model: "m1", prompt: "hi" }), { text: "ok", model: "m1" }, `chat for ${url}`);
        assert.equal(requests[requests.length - 2].url, tagsPath, `tags path for ${url}`);
        assert.equal(requests[requests.length - 1].url, chatPath, `chat path for ${url}`);
      }
      assert.equal(requests.length, cases.length * 2);
      for (const record of requests) assertNoAuthHeaders(record);
      assert.equal(ollama.apiBase({ url: `${origin}/v1/embeddings` }), origin);
      assert.equal(ollama.apiBase({ url: `${origin}/llama/V1/Responses/` }), `${origin}/llama`);
    }
  );
});

test("both adapters accept an uppercase scheme in engine.url and fall back when the echoed model is not a usable string", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/llama/api/tags") return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url === "/llama/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }] });
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      const echoed = prompt === "number" ? 42 : prompt === "blank" ? "   " : null;
      if (record.url === "/llama/api/chat") return sendJson(res, 200, { model: echoed, message: { content: "ok" } });
      return sendJson(res, 200, { model: echoed, choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      const engine = { url: `${origin.replace("http://", "HTTP://")}/llama/`, config: {} };
      assert.deepEqual(await ollama.listModels(engine), { models: [{ id: "m1", name: "m1" }] });
      assert.deepEqual(await openai.listModels(engine), { models: [{ id: "m1" }] });
      for (const prompt of ["number", "blank", "null"]) {
        assert.deepEqual(await ollama.chat({ engine, model: "requested", prompt }), { text: "ok", model: "requested" });
        assert.deepEqual(await openai.chat({ engine, model: "requested", prompt }), { text: "ok", model: "requested" });
      }
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        [
          "GET /llama/api/tags",
          "GET /llama/v1/models",
          "POST /llama/api/chat",
          "POST /llama/v1/chat/completions",
          "POST /llama/api/chat",
          "POST /llama/v1/chat/completions",
          "POST /llama/api/chat",
          "POST /llama/v1/chat/completions",
        ]
      );
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("both adapters reject non-string system prompts before sending anything and treat null as absent", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const bad = [42, 0, true, false, ["You are terse."], { role: "system", content: "x" }, { text: "x" }];
      for (const system of bad) {
        await assert.rejects(
          ollama.chat({ engine, model: "m1", system, prompt: "hi" }),
          /Ollama chat option system must be a string\./
        );
        await assert.rejects(
          openai.chat({ engine, model: "m1", system, prompt: "hi" }),
          /OpenAI-compatible engine chat option system must be a string\./
        );
      }
      assert.equal(requests.length, 0, "invalid system prompts must be rejected before any request is sent");

      assert.deepEqual(await ollama.chat({ engine, model: "m1", system: null, prompt: "hi" }), { text: "ok", model: "m1" });
      assert.deepEqual(await openai.chat({ engine, model: "m1", system: null, prompt: "hi" }), { text: "ok", model: "m1" });
      assert.deepEqual(requests.map((r) => r.url), ["/api/chat", "/v1/chat/completions"]);
      for (const record of requests) {
        assert.deepEqual(record.json.messages, [{ role: "user", content: "hi" }]);
        assertNoAuthHeaders(record);
      }
    }
  );
});

test("both adapters accept numeric-string options and padded engine.urls, sending numbers in the body", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/llama/api/tags") return sendJson(res, 200, { models: [{ name: "m1" }] });
      if (record.url === "/llama/v1/models") return sendJson(res, 200, { data: [{ id: "m1" }] });
      if (record.url === "/llama/api/chat") return sendJson(res, 200, { message: { content: "ok" } });
      return sendJson(res, 200, { choices: [{ message: { content: "ok" } }] });
    },
    async (origin, requests) => {
      const engine = { url: `  ${origin}/llama/  `, config: {} };

      assert.deepEqual(await ollama.listModels(engine, { timeoutMs: "2000" }), { models: [{ id: "m1", name: "m1" }] });
      assert.deepEqual(await openai.listModels(engine, { timeoutMs: " 2000 " }), { models: [{ id: "m1" }] });

      const first = await ollama.chat({
        engine,
        model: "m1",
        prompt: "hi",
        temperature: " 0.25 ",
        maxTokens: "48",
        timeoutMs: "2000",
      });
      assert.deepEqual(first, { text: "ok", model: "m1" });
      const ollamaBody = requests[2].json;
      assert.equal(requests[2].url, "/llama/api/chat");
      assert.equal(ollamaBody.options.temperature, 0.25);
      assert.equal(typeof ollamaBody.options.temperature, "number");
      assert.equal(ollamaBody.options.num_predict, 48);
      assert.equal(typeof ollamaBody.options.num_predict, "number");
      assert.deepEqual(ollamaBody.messages, [{ role: "user", content: "hi" }]);

      const second = await openai.chat({
        engine,
        model: "m1",
        prompt: "hi",
        temperature: " 1.5 ",
        maxTokens: "32.9",
        timeoutMs: "2000",
      });
      assert.deepEqual(second, { text: "ok", model: "m1" });
      const openaiBody = requests[3].json;
      assert.equal(requests[3].url, "/llama/v1/chat/completions");
      assert.equal(openaiBody.temperature, 1.5);
      assert.equal(typeof openaiBody.temperature, "number");
      assert.equal(openaiBody.max_tokens, 32);
      assert.equal(typeof openaiBody.max_tokens, "number");

      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        ["GET /llama/api/tags", "GET /llama/v1/models", "POST /llama/api/chat", "POST /llama/v1/chat/completions"]
      );
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai.chat reports a content-filtered reply with no text as a clear error", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      const reply = (message, finish_reason) =>
        sendJson(res, 200, { model: "m", choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason }] });
      if (prompt === "filtered-null") return reply({ content: null }, "content_filter");
      if (prompt === "filtered-empty") return reply({ content: "" }, "content_filter");
      if (prompt === "filtered-empty-array") return reply({ content: [] }, "content_filter");
      if (prompt === "filtered-spelling") return reply({ content: null }, "  Content_Filter ");
      if (prompt === "filtered-with-refusal") return reply({ content: null, refusal: "No can do." }, "content_filter");
      if (prompt === "filtered-with-text") return reply({ content: "Partial answer." }, "content_filter");
      if (prompt === "filtered-with-text-part") return reply({ content: [{ type: "text", text: "Part answer." }] }, "content_filter");
      if (prompt === "stop-empty") return reply({ content: "" }, "stop");
      if (prompt === "stop-null") return reply({ content: null }, "stop");
      return reply({ content: "fine" }, "stop");
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const chat = (prompt) => openai.chat({ engine, model: "m", prompt });
      const filtered = /^Error: OpenAI-compatible engine blocked the reply with its content filter \(finish_reason "content_filter"\) and returned no text\.$/;

      await assert.rejects(chat("filtered-null"), filtered);
      await assert.rejects(chat("filtered-empty"), filtered);
      await assert.rejects(chat("filtered-empty-array"), filtered);
      // finish_reason is matched trimmed and case-insensitively.
      await assert.rejects(chat("filtered-spelling"), filtered);

      // The engine's own refusal reason is more specific than the filter and wins.
      await assert.rejects(chat("filtered-with-refusal"), /refused to answer: No can do\.$/);

      // Any real text answer still comes through, even when the filter fired.
      assert.deepEqual(await chat("filtered-with-text"), { text: "Partial answer.", model: "m" });
      assert.deepEqual(await chat("filtered-with-text-part"), { text: "Part answer.", model: "m" });

      // An empty answer with any other finish_reason keeps its existing behaviour.
      assert.deepEqual(await chat("stop-empty"), { text: "", model: "m" });
      await assert.rejects(chat("stop-null"), /replied without text content \(missing "choices\[0\]\.message\.content"\)/);

      assert.equal(requests.length, 9);
      for (const record of requests) {
        assert.equal(record.url, "/v1/chat/completions");
        assertNoAuthHeaders(record);
      }
    }
  );
});

test("openai.chat reports reasoning-only replies with no answer text as a clear error", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      const reply = (message, finish_reason) =>
        sendJson(res, 200, { model: "m", choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason }] });
      if (prompt === "reasoning-content-length") return reply({ content: "", reasoning_content: "Let me think..." }, "length");
      if (prompt === "reasoning-content-null-length") return reply({ content: null, reasoning_content: "Let me think..." }, "length");
      if (prompt === "reasoning-field-length") return reply({ content: [], reasoning: "Step one, step two." }, "length");
      if (prompt === "reasoning-upper-length") return reply({ content: "", reasoning_content: "Thinking." }, "  LENGTH ");
      if (prompt === "reasoning-stop") return reply({ content: "", reasoning_content: "Thinking." }, "stop");
      if (prompt === "reasoning-no-reason-field") return reply({ reasoning: "Thinking." });
      if (prompt === "reasoning-and-text") return reply({ content: "42", reasoning_content: "6 * 7 = 42" }, "length");
      if (prompt === "reasoning-and-refusal") return reply({ content: "", reasoning_content: "Thinking.", refusal: "No can do." }, "length");
      if (prompt === "reasoning-and-filtered") return reply({ content: null, reasoning_content: "Thinking." }, "content_filter");
      if (prompt === "reasoning-blank") return reply({ content: "", reasoning_content: "   ", reasoning: 7 }, "length");
      if (prompt === "no-reasoning-length") return reply({ content: "" }, "length");
      if (prompt === "no-reasoning-null-length") return reply({ content: null }, "length");
      return reply({ content: "fine" }, "stop");
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const chat = (prompt) => openai.chat({ engine, model: "m", prompt });
      const budget = /^Error: OpenAI-compatible engine spent its whole token budget on reasoning and returned no answer \(finish_reason "length"\)\. Raise maxTokens for this step\.$/;
      const noAnswer = /^Error: OpenAI-compatible engine returned reasoning but no answer\. Raise maxTokens for this step\.$/;

      await assert.rejects(chat("reasoning-content-length"), budget);
      await assert.rejects(chat("reasoning-content-null-length"), budget);
      await assert.rejects(chat("reasoning-field-length"), budget);
      // finish_reason is matched trimmed and case-insensitively.
      await assert.rejects(chat("reasoning-upper-length"), budget);
      await assert.rejects(chat("reasoning-stop"), noAnswer);
      await assert.rejects(chat("reasoning-no-reason-field"), noAnswer);

      // The engine's own refusal reason and the content filter stay more specific than reasoning.
      await assert.rejects(chat("reasoning-and-refusal"), /refused to answer: No can do\.$/);
      await assert.rejects(chat("reasoning-and-filtered"), /content filter \(finish_reason "content_filter"\)/);

      // A real answer still wins, even when reasoning is present alongside it.
      assert.deepEqual(await chat("reasoning-and-text"), { text: "42", model: "m" });

      // Blank or non-string reasoning values are not reasoning: plain empty answers keep working.
      assert.deepEqual(await chat("reasoning-blank"), { text: "", model: "m" });
      assert.deepEqual(await chat("no-reasoning-length"), { text: "", model: "m" });
      await assert.rejects(chat("no-reasoning-null-length"), /replied without text content \(missing "choices\[0\]\.message\.content"\)/);

      assert.equal(requests.length, 12);
      for (const record of requests) {
        assert.equal(record.url, "/v1/chat/completions");
        assertNoAuthHeaders(record);
      }
    }
  );
});

test("ollama.chat reports thinking-only replies with no answer text as a clear error", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      const reply = (message, done_reason) =>
        sendJson(res, 200, { model: "qwen3:8b", message: { role: "assistant", ...message }, done: true, ...(done_reason === undefined ? {} : { done_reason }) });
      if (prompt === "thinking-length") return reply({ content: "", thinking: "Let me think..." }, "length");
      if (prompt === "thinking-upper-length") return reply({ content: "", thinking: "Thinking." }, "  Length ");
      if (prompt === "thinking-stop") return reply({ content: "", thinking: "Thinking." }, "stop");
      if (prompt === "thinking-no-reason-field") return reply({ content: "", thinking: "Thinking." });
      if (prompt === "thinking-and-text") return reply({ content: "42", thinking: "6 * 7 = 42" }, "length");
      if (prompt === "thinking-blank") return reply({ content: "", thinking: "   " }, "length");
      if (prompt === "thinking-not-string") return reply({ content: "", thinking: { text: "Thinking." } }, "length");
      if (prompt === "no-thinking-length") return reply({ content: "" }, "length");
      if (prompt === "no-thinking-no-content") return reply({ thinking: "" }, "length");
      return reply({ content: "fine" }, "stop");
    },
    async (origin, requests) => {
      const engine = { url: origin, config: { think: true } };
      const chat = (prompt) => ollama.chat({ engine, model: "qwen3:8b", prompt });
      const budget = /^Error: Ollama spent its whole token budget on thinking and returned no answer \(done_reason "length"\)\. Raise maxTokens for this step or set think: false\.$/;
      const noAnswer = /^Error: Ollama returned thinking but no answer\. Raise maxTokens for this step or set think: false\.$/;

      await assert.rejects(chat("thinking-length"), budget);
      // done_reason is matched trimmed and case-insensitively.
      await assert.rejects(chat("thinking-upper-length"), budget);
      await assert.rejects(chat("thinking-stop"), noAnswer);
      await assert.rejects(chat("thinking-no-reason-field"), noAnswer);

      // A real answer still wins, even when thinking is present alongside it.
      assert.deepEqual(await chat("thinking-and-text"), { text: "42", model: "qwen3:8b" });

      // Blank or non-string thinking values are not thinking: plain empty answers keep working.
      assert.deepEqual(await chat("thinking-blank"), { text: "", model: "qwen3:8b" });
      assert.deepEqual(await chat("thinking-not-string"), { text: "", model: "qwen3:8b" });
      assert.deepEqual(await chat("no-thinking-length"), { text: "", model: "qwen3:8b" });
      await assert.rejects(chat("no-thinking-no-content"), /replied without text \(missing "message\.content" string\)/);

      assert.equal(requests.length, 9);
      for (const record of requests) {
        assert.equal(record.url, "/api/chat");
        assert.deepEqual(record.json.options, { temperature: 0.7, num_predict: 1024 });
        assertNoAuthHeaders(record);
      }
    }
  );
});

test("openai.chat treats Ollama-style message.thinking and thinking/reasoning content parts as reasoning, never as text", async () => {
  await withServer(
    (req, res, record) => {
      const prompt = record.json.messages[record.json.messages.length - 1].content;
      const reply = (message, finish_reason) =>
        sendJson(res, 200, { model: "m", choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason }] });
      // Gateways that pass Ollama-style messages through put the trace in message.thinking.
      if (prompt === "thinking-field-length") return reply({ content: "", thinking: "Let me think..." }, "length");
      if (prompt === "thinking-field-null-length") return reply({ content: null, thinking: "Let me think..." }, "length");
      if (prompt === "thinking-field-stop") return reply({ content: "", thinking: "Let me think..." }, "stop");
      if (prompt === "thinking-field-and-text") return reply({ content: "42", thinking: "6 * 7 = 42" }, "length");
      if (prompt === "thinking-field-not-string") return reply({ content: "", thinking: { text: "Thinking." } }, "length");
      // Newer gateways put reasoning blocks inside the content array instead of on the message.
      if (prompt === "thinking-part-length") {
        return reply({ content: [{ type: "thinking", thinking: "Step one." }, { type: "redacted_thinking", data: "abc" }] }, "length");
      }
      if (prompt === "thinking-part-upper-type") return reply({ content: [{ type: " Thinking ", thinking: "Step one." }] }, "length");
      if (prompt === "thinking-part-stop") return reply({ content: [{ type: "thinking", thinking: "Step one." }] }, "stop");
      if (prompt === "reasoning-part") return reply({ content: [{ type: "reasoning", text: "Because." }] }, "stop");
      if (prompt === "nested-thinking-part") return reply({ content: [[{ type: "reasoning", reasoning: "Nested trace." }]] }, "stop");
      if (prompt === "lone-thinking-part") return reply({ content: { type: "thinking", thinking: "Solo trace." } }, "stop");
      if (prompt === "thinking-part-and-text") {
        return reply({ content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Answer." }] }, "stop");
      }
      if (prompt === "blank-thinking-part") {
        return reply({ content: [{ type: "thinking", thinking: "   " }, { type: "image_url", image_url: { url: "x" } }] }, "length");
      }
      if (prompt === "bad-thinking-part") return reply({ content: [{ type: "thinking", thinking: 7 }] }, "stop");
      return reply({ content: "fine" }, "stop");
    },
    async (origin, requests) => {
      const engine = { url: origin, config: {} };
      const chat = (prompt) => openai.chat({ engine, model: "m", prompt });
      const budget = /^Error: OpenAI-compatible engine spent its whole token budget on reasoning and returned no answer \(finish_reason "length"\)\. Raise maxTokens for this step\.$/;
      const noAnswer = /^Error: OpenAI-compatible engine returned reasoning but no answer\. Raise maxTokens for this step\.$/;
      const missing = /^Error: OpenAI-compatible engine at http:\/\/127\.0\.0\.1:\d+\/v1 replied without text content \(missing "choices\[0\]\.message\.content"\)\.$/;

      await assert.rejects(chat("thinking-field-length"), budget);
      await assert.rejects(chat("thinking-field-null-length"), budget);
      await assert.rejects(chat("thinking-field-stop"), noAnswer);
      await assert.rejects(chat("thinking-part-length"), budget);
      await assert.rejects(chat("thinking-part-upper-type"), budget);
      await assert.rejects(chat("thinking-part-stop"), noAnswer);
      await assert.rejects(chat("reasoning-part"), noAnswer);
      await assert.rejects(chat("nested-thinking-part"), noAnswer);
      await assert.rejects(chat("lone-thinking-part"), noAnswer);

      // A real answer always wins, whether in the string content or in text parts beside the trace.
      assert.deepEqual(await chat("thinking-field-and-text"), { text: "42", model: "m" });
      assert.deepEqual(await chat("thinking-part-and-text"), { text: "Answer.", model: "m" });

      // Non-string thinking values and blank traces are not reasoning: plain behavior is unchanged.
      assert.deepEqual(await chat("thinking-field-not-string"), { text: "", model: "m" });
      await assert.rejects(chat("blank-thinking-part"), missing);
      await assert.rejects(chat("bad-thinking-part"), missing);

      assert.equal(requests.length, 14);
      for (const record of requests) {
        assert.equal(record.url, "/v1/chat/completions");
        assertNoAuthHeaders(record);
      }
    }
  );
});

test("openai.chat omits response_format by default and forwards engine.config.responseFormat", async () => {
  const schema = {
    type: "object",
    properties: { answer: { type: "string" } },
    required: ["answer"],
    additionalProperties: false,
  };
  const jsonSchema = { type: "json_schema", json_schema: { name: "answer_v1", strict: true, schema } };
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { role: "assistant", content: "ok" } });
      sendJson(res, 200, { model: "qwen3-8b", choices: [{ message: { role: "assistant", content: "{\"answer\":\"ok\"}" } }] });
    },
    async (origin, requests) => {
      // Default: the documented body only - no response_format field at all.
      const reply = await openai.chat({ engine: { url: origin, config: {} }, model: "qwen3-8b", prompt: "hi" });
      assert.deepEqual(reply, { text: "{\"answer\":\"ok\"}", model: "qwen3-8b" });
      assert.deepEqual(Object.keys(requests[0].json), ["model", "messages", "temperature", "max_tokens"]);
      assert.equal("response_format" in requests[0].json, false);

      // engine.config.responseFormat: the type is trimmed and lowercased; the rest passes through.
      const cases = [
        [{ type: "json_object" }, { type: "json_object" }],
        [{ type: " JSON_OBJECT " }, { type: "json_object" }],
        [{ type: "text" }, { type: "text" }],
        [jsonSchema, jsonSchema],
      ];
      for (const [configured, expected] of cases) {
        const engine = { url: origin, config: { responseFormat: configured } };
        const result = await openai.chat({ engine, model: "qwen3-8b", prompt: "hi" });
        assert.deepEqual(result, { text: "{\"answer\":\"ok\"}", model: "qwen3-8b" });
        const sent = requests[requests.length - 1].json;
        assert.deepEqual(sent.response_format, expected, `response_format for config ${JSON.stringify(configured)}`);
        assert.deepEqual(Object.keys(sent), ["model", "messages", "temperature", "max_tokens", "response_format"]);
        assert.deepEqual(sent.messages, [{ role: "user", content: "hi" }]);
      }
      // The configured object is copied, never mutated.
      const configured = { type: " JSON_OBJECT " };
      await openai.chat({ engine: { url: origin, config: { responseFormat: configured } }, model: "m", prompt: "hi" });
      assert.equal(configured.type, " JSON_OBJECT ");

      // The field belongs to the OpenAI-compatible API; Ollama's native body stays unchanged.
      const native = await ollama.chat({
        engine: { url: origin, config: { responseFormat: { type: "json_object" } } },
        model: "qwen3:8b",
        prompt: "hi",
      });
      assert.deepEqual(native, { text: "ok", model: "qwen3:8b" });
      assert.deepEqual(Object.keys(requests[requests.length - 1].json), ["model", "stream", "messages", "options"]);
      assert.equal("response_format" in requests[requests.length - 1].json, false);

      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai.chat lets an explicit responseFormat argument override engine.config.responseFormat (null clears it)", async () => {
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
  const jsonSchema = { type: "json_schema", json_schema: { name: "ok_v1", schema } };
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" }, choices: [{ message: { content: "ok" } }] }),
    async (origin, requests) => {
      const jsonMode = { url: origin, config: { responseFormat: { type: "json_object" } } };
      const schemaMode = { url: origin, config: { responseFormat: jsonSchema } };

      // Explicit value wins in either direction.
      assert.deepEqual(await openai.chat({ engine: jsonMode, model: "m", prompt: "hi", responseFormat: jsonSchema }), { text: "ok", model: "m" });
      assert.deepEqual(requests[0].json.response_format, jsonSchema);
      assert.deepEqual(await openai.chat({ engine: schemaMode, model: "m", prompt: "hi", responseFormat: { type: "TEXT" } }), { text: "ok", model: "m" });
      assert.deepEqual(requests[1].json.response_format, { type: "text" });
      assert.deepEqual(Object.keys(requests[1].json), ["model", "messages", "temperature", "max_tokens", "response_format"]);

      // undefined falls back to config; null explicitly clears it and omits the field.
      await openai.chat({ engine: schemaMode, model: "m", prompt: "hi", responseFormat: undefined });
      assert.deepEqual(requests[2].json.response_format, jsonSchema);
      await openai.chat({ engine: schemaMode, model: "m", prompt: "hi", responseFormat: null });
      assert.equal("response_format" in requests[3].json, false);
      assert.deepEqual(Object.keys(requests[3].json), ["model", "messages", "temperature", "max_tokens"]);

      // Works together with a system prompt and explicit options.
      await openai.chat({ engine: jsonMode, model: "m", system: "Be terse.", prompt: "hi", temperature: 0, maxTokens: 32 });
      assert.deepEqual(requests[4].json, {
        model: "m",
        messages: [
          { role: "system", content: "Be terse." },
          { role: "user", content: "hi" },
        ],
        temperature: 0,
        max_tokens: 32,
        response_format: { type: "json_object" },
      });

      assert.equal(requests.length, 5);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai.chat rejects unusable responseFormat values with a clear message before sending anything", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { choices: [{ message: { content: "ok" } }] }),
    async (origin, requests) => {
      const badValues = [
        "json",
        "",
        "   ",
        "json_object",
        1,
        true,
        [],
        [{ type: "json_object" }],
        {},
        { type: "" },
        { type: "xml" },
        { type: "json_schema" },
        { type: "json_schema", json_schema: null },
        { type: "json_schema", json_schema: [] },
        { type: "json_schema", json_schema: { name: "", schema: {} } },
        { type: "json_schema", json_schema: { name: "ok_v1" } },
        { type: "json_schema", json_schema: { name: "ok_v1", schema: "not-an-object" } },
        { type: "json_schema", json_schema: { name: "ok_v1", schema: [] } },
        { type: 7 },
      ];
      for (const responseFormat of badValues) {
        const engine = { url: origin, config: { responseFormat } };
        await assert.rejects(
          openai.chat({ engine, model: "m", prompt: "hi" }),
          /OpenAI-compatible engine chat option config\.responseFormat must be \{ type: "json_object" \}, \{ type: "json_schema", json_schema: \{ name, schema \} \} or \{ type: "text" \}\./,
          `config responseFormat ${JSON.stringify(responseFormat)}`
        );
        await assert.rejects(
          openai.chat({ engine: { url: origin, config: {} }, model: "m", prompt: "hi", responseFormat }),
          /OpenAI-compatible engine chat option responseFormat must be \{ type: "json_object" \}, \{ type: "json_schema", json_schema: \{ name, schema \} \} or \{ type: "text" \}\./,
          `explicit responseFormat ${JSON.stringify(responseFormat)}`
        );
      }
      // An explicit null clears even an unusable engine.config.responseFormat, and undefined falls back to it.
      const badConfig = { url: origin, config: { responseFormat: "yaml" } };
      assert.deepEqual(await openai.chat({ engine: badConfig, model: "m", prompt: "hi", responseFormat: null }), { text: "ok", model: "m" });
      assert.equal("response_format" in requests[0].json, false);
      await assert.rejects(
        openai.chat({ engine: badConfig, model: "m", prompt: "hi", responseFormat: undefined }),
        /chat option config\.responseFormat must be/
      );
      // A bad config value still yields to a valid explicit one.
      assert.deepEqual(
        await openai.chat({ engine: badConfig, model: "m", prompt: "hi", responseFormat: { type: "json_object" } }),
        { text: "ok", model: "m" }
      );
      assert.deepEqual(requests[1].json.response_format, { type: "json_object" });
      assert.equal(requests.length, 2);
    }
  );
});

test("ollama.chat omits keep_alive by default and forwards engine.config.keepAlive", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/chat") return sendJson(res, 200, { model: "qwen3:8b", message: { role: "assistant", content: "ok" } });
      return sendJson(res, 200, { model: "qwen3:8b", choices: [{ message: { role: "assistant", content: "ok" } }] });
    },
    async (origin, requests) => {
      // Default: the documented body only - no keep_alive field at all.
      const reply = await ollama.chat({ engine: { url: origin, config: {} }, model: "qwen3:8b", prompt: "hi" });
      assert.deepEqual(reply, { text: "ok", model: "qwen3:8b" });
      assert.deepEqual(Object.keys(requests[0].json), ["model", "stream", "messages", "options"]);
      assert.equal("keep_alive" in requests[0].json, false);

      // engine.config.keepAlive: numbers pass as seconds, duration strings are trimmed, whole-number
      // strings are sent as numbers (Ollama's duration parser needs a unit for strings).
      const cases = [
        [0, 0],
        [-1, -1],
        [300, 300],
        [1.5, 1.5],
        ["0", 0],
        ["-1", -1],
        [" 300 ", 300],
        ["10m", "10m"],
        [" 1h30m ", "1h30m"],
        ["30s", "30s"],
        ["500ms", "500ms"],
        ["-1m", "-1m"],
        [".5h", ".5h"],
      ];
      for (const [configured, expected] of cases) {
        const engine = { url: origin, config: { keepAlive: configured } };
        const result = await ollama.chat({ engine, model: "qwen3:8b", prompt: "hi" });
        assert.deepEqual(result, { text: "ok", model: "qwen3:8b" });
        const sent = requests[requests.length - 1].json;
        assert.strictEqual(sent.keep_alive, expected, `keep_alive for config ${JSON.stringify(configured)}`);
        assert.deepEqual(Object.keys(sent), ["model", "stream", "messages", "options", "keep_alive"]);
        assert.deepEqual(sent.options, { temperature: 0.7, num_predict: 1024 });
        assert.deepEqual(sent.messages, [{ role: "user", content: "hi" }]);
      }

      // The option belongs to Ollama's native API; the OpenAI-compatible adapter ignores
      // engine.config.keepAlive and keeps sending only the documented chat-completions body.
      assert.deepEqual(
        await openai.chat({ engine: { url: origin, config: { keepAlive: "10m" } }, model: "qwen3:8b", prompt: "hi" }),
        { text: "ok", model: "qwen3:8b" }
      );
      assert.equal(requests.length, 15);
      assert.deepEqual(Object.keys(requests[14].json), ["model", "messages", "temperature", "max_tokens"]);
      assert.equal("keep_alive" in requests[14].json, false);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama.chat lets an explicit keepAlive argument override engine.config.keepAlive (null clears it)", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" } }),
    async (origin, requests) => {
      const timed = { url: origin, config: { keepAlive: "10m" } };
      const pinned = { url: origin, config: { keepAlive: -1 } };

      // Explicit value wins in either direction.
      await ollama.chat({ engine: timed, model: "m", prompt: "hi", keepAlive: 0 });
      assert.strictEqual(requests[0].json.keep_alive, 0);
      await ollama.chat({ engine: pinned, model: "m", prompt: "hi", keepAlive: " 2h " });
      assert.equal(requests[1].json.keep_alive, "2h");
      assert.deepEqual(Object.keys(requests[1].json), ["model", "stream", "messages", "options", "keep_alive"]);

      // keepAlive combines with think and format in a stable key order.
      await ollama.chat({ engine: { url: origin, config: { think: false, format: "json", keepAlive: "5m" } }, model: "m", prompt: "hi" });
      assert.deepEqual(Object.keys(requests[2].json), ["model", "stream", "messages", "options", "think", "format", "keep_alive"]);
      assert.equal(requests[2].json.keep_alive, "5m");

      // undefined falls back to config; null explicitly clears it and omits the field.
      await ollama.chat({ engine: timed, model: "m", prompt: "hi", keepAlive: undefined });
      assert.equal(requests[3].json.keep_alive, "10m");
      await ollama.chat({ engine: timed, model: "m", prompt: "hi", keepAlive: null });
      assert.equal("keep_alive" in requests[4].json, false);
      assert.deepEqual(Object.keys(requests[4].json), ["model", "stream", "messages", "options"]);
      await ollama.chat({ engine: timed, model: "m", prompt: "hi" });
      assert.equal(requests[5].json.keep_alive, "10m");

      assert.equal(requests.length, 6);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("ollama.chat rejects unusable keepAlive values with a clear message before sending anything", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" } }),
    async (origin, requests) => {
      const message = /Ollama chat option (config\.)?keepAlive must be a number of seconds \(for example 300, -1 or 0\) or a duration string such as "10m" or "1h30m"\./;
      const badConfigs = ["forever", "", "   ", "m", "10 m", "10minutes", "1h 30m", "1d", "--1", "1e3", "0x10", NaN, Infinity, -Infinity, true, false, {}, [], ["10m"]];
      for (const keepAlive of badConfigs) {
        await assert.rejects(
          ollama.chat({ engine: { url: origin, config: { keepAlive } }, model: "m", prompt: "hi" }),
          /Ollama chat option config\.keepAlive must be/,
          `config keepAlive ${JSON.stringify(keepAlive)}`
        );
      }
      for (const keepAlive of ["soon", "", "1 h", NaN, Infinity, true, {}, []]) {
        await assert.rejects(
          ollama.chat({ engine: { url: origin, config: { keepAlive: "10m" } }, model: "m", prompt: "hi", keepAlive }),
          /Ollama chat option keepAlive must be/,
          `explicit keepAlive ${JSON.stringify(keepAlive)}`
        );
      }
      // A config value too large for a safe whole number is rejected like any other bad value.
      await assert.rejects(
        ollama.chat({ engine: { url: origin, config: { keepAlive: "99999999999999999999999" } }, model: "m", prompt: "hi" }),
        message
      );
      // An explicit null clears even an unusable engine.config.keepAlive, and undefined falls back to it.
      const badConfig = { url: origin, config: { keepAlive: "forever" } };
      assert.deepEqual(await ollama.chat({ engine: badConfig, model: "m", prompt: "hi", keepAlive: null }), { text: "ok", model: "m" });
      assert.equal("keep_alive" in requests[0].json, false);
      await assert.rejects(
        ollama.chat({ engine: badConfig, model: "m", prompt: "hi", keepAlive: undefined }),
        /Ollama chat option config\.keepAlive must be/
      );
      // A bad config value still yields to a valid explicit one.
      assert.deepEqual(await ollama.chat({ engine: badConfig, model: "m", prompt: "hi", keepAlive: "5m" }), { text: "ok", model: "m" });
      assert.equal(requests[1].json.keep_alive, "5m");
      assert.equal(requests.length, 2);
    }
  );
});

test("openai.chat sends max_tokens by default and honours engine.config.maxTokensField for max_completion_tokens", async () => {
  await withServer(
    (req, res, record) => {
      if (record.url === "/api/chat") return sendJson(res, 200, { message: { role: "assistant", content: "ok" } });
      sendJson(res, 200, { model: "o3-mini", choices: [{ message: { role: "assistant", content: "ok" } }] });
    },
    async (origin, requests) => {
      // Default: the documented body, with max_tokens.
      const reply = await openai.chat({ engine: { url: origin, config: {} }, model: "o3-mini", prompt: "hi" });
      assert.deepEqual(reply, { text: "ok", model: "o3-mini" });
      assert.deepEqual(Object.keys(requests[0].json), ["model", "messages", "temperature", "max_tokens"]);
      assert.equal(requests[0].json.max_tokens, 1024);

      // engine.config.maxTokensField: trimmed and lowercased, the limit moves to max_completion_tokens.
      const fieldCases = ["max_completion_tokens", " MAX_COMPLETION_TOKENS ", "Max_Tokens"];
      for (const [i, configured] of fieldCases.entries()) {
        const engine = { url: origin, config: { maxTokensField: configured } };
        const result = await openai.chat({ engine, model: "o3-mini", prompt: "hi", maxTokens: 64 + i });
        assert.deepEqual(result, { text: "ok", model: "o3-mini" });
        const sent = requests[requests.length - 1].json;
        const expectedKey = configured.trim().toLowerCase();
        assert.deepEqual(Object.keys(sent), ["model", "messages", "temperature", expectedKey]);
        assert.equal(sent[expectedKey], 64 + i);
        assert.equal("max_tokens" in sent, expectedKey === "max_tokens");
        assert.equal("max_completion_tokens" in sent, expectedKey === "max_completion_tokens");
      }

      // The switch belongs to the OpenAI-compatible API; Ollama's native body stays unchanged.
      const native = await ollama.chat({
        engine: { url: origin, config: { maxTokensField: "max_completion_tokens" } },
        model: "qwen3:8b",
        prompt: "hi",
        maxTokens: 32,
      });
      assert.deepEqual(native, { text: "ok", model: "qwen3:8b" });
      assert.deepEqual(Object.keys(requests[requests.length - 1].json), ["model", "stream", "messages", "options"]);
      assert.deepEqual(requests[requests.length - 1].json.options, { temperature: 0.7, num_predict: 32 });

      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai.chat lets an explicit maxTokensField argument override engine.config.maxTokensField (null clears it)", async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { message: { content: "ok" }, choices: [{ message: { content: "ok" } }] }),
    async (origin, requests) => {
      const defaultField = { url: origin, config: {} };
      const completionField = { url: origin, config: { maxTokensField: "max_completion_tokens" } };

      // Explicit value wins in either direction.
      assert.deepEqual(
        await openai.chat({ engine: defaultField, model: "m", prompt: "hi", maxTokensField: "max_completion_tokens", maxTokens: 100 }),
        { text: "ok", model: "m" }
      );
      assert.deepEqual(Object.keys(requests[0].json), ["model", "messages", "temperature", "max_completion_tokens"]);
      assert.equal(requests[0].json.max_completion_tokens, 100);
      assert.deepEqual(await openai.chat({ engine: completionField, model: "m", prompt: "hi", maxTokensField: " Max_Tokens " }), {
        text: "ok",
        model: "m",
      });
      assert.deepEqual(Object.keys(requests[1].json), ["model", "messages", "temperature", "max_tokens"]);
      assert.equal(requests[1].json.max_tokens, 1024);

      // undefined falls back to config; null explicitly clears it back to the default field.
      await openai.chat({ engine: completionField, model: "m", prompt: "hi", maxTokensField: undefined, maxTokens: 50 });
      assert.equal(requests[2].json.max_completion_tokens, 50);
      assert.equal("max_tokens" in requests[2].json, false);
      await openai.chat({ engine: completionField, model: "m", prompt: "hi", maxTokensField: null, maxTokens: 50 });
      assert.equal(requests[3].json.max_tokens, 50);
      assert.equal("max_completion_tokens" in requests[3].json, false);

      // Explicit null also clears an unusable config value, which is otherwise rejected.
      const badConfig = { url: origin, config: { maxTokensField: "max_new_tokens" } };
      assert.deepEqual(await openai.chat({ engine: badConfig, model: "m", prompt: "hi", maxTokensField: null }), { text: "ok", model: "m" });
      assert.equal(requests[4].json.max_tokens, 1024);
      await assert.rejects(
        openai.chat({ engine: badConfig, model: "m", prompt: "hi", maxTokensField: undefined }),
        /OpenAI-compatible engine chat option config\.maxTokensField must be "max_tokens" or "max_completion_tokens"\./
      );
      assert.equal(requests.length, 5);
      for (const record of requests) assertNoAuthHeaders(record);
    }
  );
});

test("openai.chat rejects unusable maxTokensField values before sending anything", async () => {
  await withServer(
    () => {
      throw new Error("the server must not be reached for an invalid maxTokensField");
    },
    async (origin, requests) => {
      const message = /OpenAI-compatible engine chat option maxTokensField must be "max_tokens" or "max_completion_tokens"\./;
      for (const maxTokensField of ["max_new_tokens", "max_completion", "", "   ", 42, true, ["max_tokens"], { field: "max_tokens" }]) {
        await assert.rejects(
          openai.chat({ engine: { url: origin, config: {} }, model: "m", prompt: "hi", maxTokensField }),
          message,
          `explicit maxTokensField ${JSON.stringify(maxTokensField)}`
        );
        await assert.rejects(
          openai.chat({ engine: { url: origin, config: { maxTokensField } }, model: "m", prompt: "hi" }),
          /OpenAI-compatible engine chat option config\.maxTokensField must be "max_tokens" or "max_completion_tokens"\./,
          `config maxTokensField ${JSON.stringify(maxTokensField)}`
        );
      }
      // A bad config value on its own is rejected like any other bad value.
      const badConfig = { url: origin, config: { maxTokensField: 42 } };
      await assert.rejects(openai.chat({ engine: badConfig, model: "m", prompt: "hi" }), /config\.maxTokensField must be/);
      assert.equal(requests.length, 0, "an invalid maxTokensField must never reach the engine");
    }
  );
});
