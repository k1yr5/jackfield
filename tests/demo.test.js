"use strict";

// Tests for the simulated demo engines (docs/SPEC.md §6.2). Zero dependencies: node:test only.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDemo, PALETTE, DEMO_MODELS } = require("../src/demo.js");

const demo = createDemo();
const PALETTE_SET = new Set(Object.values(PALETTE).map((c) => c.toUpperCase()));
const DEMO_NOTE =
  "This answer comes from the built-in demo engine. Add a real engine in Engines to get real answers.";

function parseWav(buf) {
  assert.ok(Buffer.isBuffer(buf), "audio is a Buffer");
  assert.ok(buf.length > 44, "audio has samples");
  assert.equal(buf.toString("ascii", 0, 4), "RIFF");
  assert.equal(buf.readUInt32LE(4), buf.length - 8, "RIFF chunk size covers the whole file minus 8 bytes");
  assert.equal(buf.toString("ascii", 8, 12), "WAVE");
  assert.equal(buf.toString("ascii", 12, 16), "fmt ");
  assert.equal(buf.readUInt32LE(16), 16, "fmt chunk is 16 bytes (PCM)");
  assert.equal(buf.readUInt16LE(20), 1, "audio format is PCM");
  assert.equal(buf.readUInt16LE(22), 1, "mono");
  assert.equal(buf.readUInt32LE(24), 16000, "16 kHz sample rate");
  assert.equal(buf.readUInt32LE(28), 32000, "byte rate = 16000 * 1 * 2");
  assert.equal(buf.readUInt16LE(32), 2, "block align = 2 bytes");
  assert.equal(buf.readUInt16LE(34), 16, "16-bit samples");
  assert.equal(buf.toString("ascii", 36, 40), "data");
  const dataSize = buf.readUInt32LE(40);
  assert.equal(dataSize, buf.length - 44, "data chunk size matches the remaining bytes");
  assert.equal(dataSize % 2, 0, "whole 16-bit samples only");
  const samples = new Int16Array(dataSize / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(44 + i * 2);
  return { samples, dataSize };
}

// ---------------------------------------------------------------------------
// listModels
// ---------------------------------------------------------------------------

test("listModels returns the four demo models with {id, name}", async () => {
  const expected = {
    llm: [{ id: "demo-text-1", name: "Demo Text" }],
    stt: [{ id: "demo-whisper-1", name: "Demo Ears" }],
    tts: [{ id: "demo-speech-1", name: "Demo Voice" }],
    image: [{ id: "demo-canvas-1", name: "Demo Canvas" }],
  };
  for (const [cap, models] of Object.entries(expected)) {
    const list = await demo.listModels(cap);
    assert.deepEqual(list, models);
    assert.deepEqual(Object.keys(list[0]).sort(), ["id", "name"]);
    assert.deepEqual(list, DEMO_MODELS[cap].map((m) => ({ id: m.id, name: m.name })));
  }

  const all = await demo.listModels();
  assert.equal(all.length, 4);
  assert.deepEqual(
    all.map((m) => m.id).sort(),
    ["demo-canvas-1", "demo-speech-1", "demo-text-1", "demo-whisper-1"]
  );
  for (const m of all) assert.deepEqual(Object.keys(m).sort(), ["id", "name"]);
  assert.deepEqual(await demo.listModels("demo"), all);
  assert.deepEqual(await demo.listModels("all"), all);
  assert.deepEqual(await demo.listModels("video"), []);
});

test("listModels hands out copies that cannot corrupt the shared table", async () => {
  const first = await demo.listModels("llm");
  first[0].name = "changed";
  first.push({ id: "extra", name: "Extra" });
  assert.deepEqual(await demo.listModels("llm"), [{ id: "demo-text-1", name: "Demo Text" }]);
});

test("listModels treats inherited object names as unknown capabilities and normalises case and spacing", async () => {
  const all = await demo.listModels();
  for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "prototype", "toLocaleString", "isPrototypeOf"]) {
    assert.deepEqual(await demo.listModels(name), [], `${name} is not a capability`);
  }
  assert.deepEqual(await demo.listModels("LLM"), [{ id: "demo-text-1", name: "Demo Text" }]);
  assert.deepEqual(await demo.listModels("  tts  "), [{ id: "demo-speech-1", name: "Demo Voice" }]);
  assert.deepEqual(await demo.listModels("Demo"), all);
  assert.deepEqual(await demo.listModels(" ALL "), all);
  assert.deepEqual(await demo.listModels("Image"), [{ id: "demo-canvas-1", name: "Demo Canvas" }]);
  assert.equal((await demo.listModels("toString")).length, 0);
});

// ---------------------------------------------------------------------------
// chat: action items
// ---------------------------------------------------------------------------

test("chat extracts action items from bullets, markers and task-like sentences", async () => {
  const prompt = [
    "Action items from the Tuesday standup:",
    "- Send the invoice to Priya by Friday",
    "* Review the budget with finance",
    "TODO: book the venue for the launch",
    "1. Update the status page",
    "We should finalize the plan tomorrow.",
    "Bob will call the vendor next week.",
    "The weather was nice and the coffee was warm.",
    "Who will own the rollout?",
    "- Send the invoice to Priya by Friday",
    "- Seventh bullet that must be cut by the six-item cap",
  ].join("\n");
  const res = await demo.chat({ model: "demo-text-1", system: "", prompt, temperature: 0.2, maxTokens: 512 });
  assert.equal(res.model, "demo-text-1");
  assert.match(res.text, /^Action items\n/);
  const numbered = res.text.split("\n").filter((l) => /^\d+\. /.test(l));
  assert.equal(numbered.length, 6, "at most six items");
  assert.ok(res.text.includes("1. Send the invoice to Priya by Friday"));
  assert.ok(res.text.includes("2. Review the budget with finance"));
  assert.ok(res.text.includes("3. book the venue for the launch"));
  assert.ok(res.text.includes("4. Update the status page"));
  assert.ok(/5\. .*finalize the plan tomorrow/.test(res.text));
  assert.ok(/6\. .*call the vendor next week/.test(res.text));
  assert.ok(!res.text.includes("weather was nice"), "plain narration is not an action item");
  assert.ok(!res.text.includes("Who will own the rollout"), "questions are not extracted as tasks");
  assert.ok(!res.text.includes("Seventh bullet"), "items beyond six are dropped");
  assert.ok(!res.text.includes("Action items from the Tuesday standup"));
  assert.match(res.text, /demo engine/i);
});

test("chat detects action-item requests from the system prompt and reports when none are found", async () => {
  const none = await demo.chat({
    system: "You extract action items from meeting notes.",
    prompt: "The team met on Tuesday. The weather was nice.",
  });
  assert.match(none.text, /^Action items\n/);
  assert.ok(none.text.includes("No clear action items were found in the notes."));
  assert.ok(!/^\d+\. /m.test(none.text), "no numbered items when nothing matched");

  const instructionOnly = await demo.chat({ prompt: "Extract the action items from these notes:\nAction items\n- Ship the beta" });
  assert.match(instructionOnly.text, /^Action items\n/);
  assert.ok(instructionOnly.text.includes("1. Ship the beta"));

  const cue = await demo.chat({
    system: "Pull out tasks for the team.",
    prompt: "Owner: Maya. The report must go out by Friday. Sam needs to book the room. Lunch was good.",
  });
  assert.ok(cue.text.includes("Owner: Maya."));
  assert.ok(cue.text.includes("The report must go out by Friday."));
  assert.ok(cue.text.includes("Sam needs to book the room."));
  assert.ok(!cue.text.includes("Lunch was good."));
});

test("chat skips marker-only and placeholder lines when extracting action items", async () => {
  const prompt = [
    "Action items:",
    "- - -",
    "* ...",
    "- ?",
    "1. 7",
    "- ***",
    "– —",
    "TODO",
    "- 9. **",
    "- Ship the beta by Friday",
    "- Email Ana tomorrow",
  ].join("\n");
  const res = await demo.chat({ model: "demo-text-1", prompt });
  assert.match(res.text, /^Action items\n/);
  const numbered = res.text.split("\n").filter((l) => /^\d+\. /.test(l));
  assert.deepEqual(numbered, ["1. Ship the beta by Friday", "2. Email Ana tomorrow"]);
  assert.ok(!res.text.includes("No clear action items"));

  const onlyJunk = await demo.chat({ prompt: "Extract the action items now: - - -\n* ...\n—\n**1.**" });
  assert.match(onlyJunk.text, /^Action items\n/);
  assert.ok(onlyJunk.text.includes("No clear action items were found in the notes."));
  assert.ok(!/^\d+\. /m.test(onlyJunk.text), "no numbered items when only markers matched");
});

test("chat treats questions about to-do lists as questions, not extraction requests", async () => {
  for (const prompt of [
    "How do I write a good to-do list?",
    "What is the best way to keep a task list?",
    "How do I make a to-do list I actually follow?",
    "What's a simple task list routine for a small studio?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question touches on /, prompt);
    assert.ok(!res.text.startsWith("Action items"), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
  }

  // Action-item requests still win: named action items with notes, an imperative to-do list,
  // and any prompt whose system message asks for extraction.
  const named = await demo.chat({
    prompt: "What are the action items?\n- Ana will send the deck by Friday\n- Bo should call the vendor",
  });
  assert.match(named.text, /^Action items\n1\. Ana will send the deck by Friday\n2\. Bo should call the vendor/);
  const todo = await demo.chat({ prompt: "Make a to-do list for the launch\n- Book the venue\n- Print posters" });
  assert.match(todo.text, /^Action items\n1\. Book the venue\n2\. Print posters/);
  const systemLed = await demo.chat({
    system: "You extract action items from meeting notes.",
    prompt: "How do we usually plan the week? We should review the backlog tomorrow.",
  });
  assert.match(systemLed.text, /^Action items\n/);
  assert.ok(systemLed.text.includes("1. We should review the backlog tomorrow."));
});

test("chat never returns empty text, even for empty or missing input", async () => {
  for (const input of [{}, { prompt: "" }, { system: "", prompt: "   " }, { system: "Extract tasks.", prompt: "" }, null]) {
    const res = await demo.chat(input);
    assert.equal(typeof res.text, "string");
    assert.ok(res.text.trim().length > 0, `non-empty for ${JSON.stringify(input)}`);
    assert.equal(res.model, "demo-text-1");
    assert.ok(!res.text.includes("[demo]"));
  }
  const missing = await demo.chat();
  assert.ok(missing.text.trim().length > 0);
});

// ---------------------------------------------------------------------------
// chat: draft reply
// ---------------------------------------------------------------------------

test("chat drafts a calm three-sentence reply that quotes the first sentence", async () => {
  const res = await demo.chat({
    system: "You write short, calm replies to customers.",
    prompt: "Hi, I ordered the lamp last week and it arrived broken. Can you send a replacement? The order number is 4821.",
  });
  assert.match(res.text, /^Draft reply\n/);
  assert.ok(res.text.includes('"Hi, I ordered the lamp last week and it arrived broken."'));
  const body = res.text.split("\n\n")[1];
  const sentences = body.split(/(?<=[.!?])\s+/).filter(Boolean);
  assert.ok(sentences.length >= 2 && sentences.length <= 3, `expected 2-3 sentences, got ${sentences.length}`);
  assert.ok(body.includes("I will look into the details and get back to you shortly"));
  assert.match(res.text, /demo engine/i);
  const again = await demo.chat({
    system: "You write short, calm replies to customers.",
    prompt: "Hi, I ordered the lamp last week and it arrived broken. Can you send a replacement? The order number is 4821.",
  });
  assert.equal(again.text, res.text);
});

test("chat handles reply instructions in the prompt itself", async () => {
  const colon = await demo.chat({ prompt: "Reply to Sam: Thanks for the update. Can we move the review to Thursday?" });
  assert.match(colon.text, /^Draft reply\n/);
  assert.ok(colon.text.includes('"Thanks for the update."'));
  assert.ok(!colon.text.includes("Reply to Sam"));

  const inline = await demo.chat({ prompt: "Draft a reply to the landlord: The heater broke again on Monday. When can someone come?" });
  assert.match(inline.text, /^Draft reply\n/);
  assert.ok(inline.text.includes('"The heater broke again on Monday."'));

  const instructionOnly = await demo.chat({ prompt: "Write a calm reply to my landlord about the broken heater." });
  assert.match(instructionOnly.text, /^Draft reply\n/);
  assert.ok(instructionOnly.text.includes("landlord"));
  assert.ok(instructionOnly.text.includes("heater"));
  assert.ok(!instructionOnly.text.includes("Write a calm reply"));
  const sentences = instructionOnly.text.split("\n\n")[1].split(/(?<=[.!?])\s+/).filter(Boolean);
  assert.ok(sentences.length >= 2 && sentences.length <= 3);

  const empty = await demo.chat({ system: "You draft email replies.", prompt: "" });
  assert.match(empty.text, /^Draft reply\n/);
  assert.ok(empty.text.trim().length > 40);
});

test("chat reply branch also recognises polite and qualified reply phrasings", async () => {
  const replyRequests = [
    ["Help me write a reply to Sam: Thanks for the update. Can we move the review to Thursday?", '"Thanks for the update."'],
    ["Write a short, calm reply to the customer: My lamp arrived broken yesterday.", '"My lamp arrived broken yesterday."'],
    ["Write a brief, calm, friendly reply to Priya: The invoice is attached.", '"The invoice is attached."'],
    ["Reply all: sounds good, see you on Thursday.", '"sounds good, see you on Thursday."'],
    ["Write back to Sam: Thanks for the update. Let us talk on Monday.", '"Thanks for the update."'],
    ["I need you to reply to the team: The release moves to Thursday.", '"The release moves to Thursday."'],
    ["Can you compose a message to the customer? Sorry for the delay.", '"Sorry for the delay."'],
  ];
  for (const [prompt, quote] of replyRequests) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Draft reply\n/, `reply branch for: ${prompt}`);
    assert.ok(res.text.includes(quote), `quotes the message gist for: ${prompt}`);
    const body = res.text.split("\n\n")[1];
    const sentences = body.split(/(?<=[.!?])\s+/).filter(Boolean);
    assert.ok(sentences.length >= 2 && sentences.length <= 3, `2-3 sentences for: ${prompt}`);
    assert.equal(res.text.match(/built-in demo engine/gi).length, 1);
    const again = await demo.chat({ prompt });
    assert.equal(again.text, res.text, `deterministic for: ${prompt}`);
  }

  const email = await demo.chat({ prompt: "Write an email to the landlord about the broken heater." });
  assert.match(email.text, /^Draft reply\n/);
  assert.ok(email.text.includes("landlord"));
  assert.ok(email.text.includes("heater"));
  assert.ok(!email.text.includes("Write an email"));

  const polite = await demo.chat({ prompt: "Please draft a short email to the team about Friday." });
  assert.match(polite.text, /^Draft reply\n/);
  assert.ok(polite.text.includes("team"));
  assert.match(polite.text, /friday/i); // the topic keeps its original casing: "about Friday"
  assert.ok(polite.text.includes("about Friday"));
});

test("chat does not treat every instruction that starts with write, make, give, create or help as a reply", async () => {
  const plain = [
    "Write a haiku about rain on a tin roof.",
    "Create a list of names for a small coffee shop.",
    "Give me three ideas for a birthday gift for a gardener.",
    "Make a packing list for a weekend hiking trip.",
  ];
  for (const prompt of plain) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Here is a short, structured take/, `generic branch for: ${prompt}`);
    assert.ok(!res.text.startsWith("Draft reply"), `not a reply for: ${prompt}`);
    assert.ok(res.text.includes(prompt), `gist quotes the note for: ${prompt}`);
    assert.equal(res.text.match(/built-in demo engine/gi).length, 1);
    const again = await demo.chat({ prompt });
    assert.equal(again.text, res.text, `deterministic for: ${prompt}`);
  }

  const understand = await demo.chat({ prompt: "Help me understand how a heat pump works in winter." });
  assert.match(understand.text, /^Your question touches on /);
  assert.ok(understand.text.includes("heat"));
  assert.ok(understand.text.includes("pump"));
  assert.ok(understand.text.includes(DEMO_NOTE));
  assert.equal(understand.text.split("built-in demo engine").length - 1, 1);

  const summary = await demo.chat({
    prompt: "Make a summary of these notes: The kitchen is over budget. The tiles arrived late. We picked a new date for the inspection.",
  });
  assert.match(summary.text, /^Summary\n/);
  assert.equal(summary.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);
  assert.ok(summary.text.includes("- The kitchen is over budget."));
  assert.ok(!summary.text.includes("Make a summary"));

  // A system prompt that asks for a summary still wins over a prompt beginning with "Write ...".
  const systemLed = await demo.chat({ system: "You summarize meeting notes into bullets.", prompt: "Write down the key points." });
  assert.match(systemLed.text, /^Summary\n/);
});

test("chat ignores generic respond/response wording in the system prompt", async () => {
  const systems = [
    "Respond in plain language and keep answers concise.",
    "Answer questions clearly. Format your response as a short paragraph.",
    "You are a careful, concise assistant. Answer in plain language.",
  ];
  for (const system of systems) {
    const res = await demo.chat({ system, prompt: "What is a patch panel?" });
    assert.match(res.text, /^Your question touches on /, system);
    assert.ok(res.text.includes("patch"));
    assert.ok(res.text.includes("panel"));
    assert.ok(!res.text.startsWith("Draft reply"), system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
  }

  const aboutEmail = await demo.chat({
    system: "You are a concise assistant.",
    prompt: "Explain how to write an email that gets a reply.",
  });
  assert.match(aboutEmail.text, /^Your question touches on /);
  assert.ok(!aboutEmail.text.startsWith("Draft reply"));

  // Systems that really describe reply drafting still reach the reply branch.
  for (const system of [
    "You draft helpful responses for customers.",
    "You write short, calm replies to customers.",
    "You respond to customer emails in a warm tone.",
    "Write a calm, short, friendly reply to the message.",
  ]) {
    const res = await demo.chat({ system, prompt: "The lamp arrived broken." });
    assert.match(res.text, /^Draft reply\n/, system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
  }
});

test("chat ignores reply and bullet-point rules that only set tone or format", async () => {
  for (const system of [
    "Reply in plain language.",
    "Always reply concisely and clearly.",
    "You are a helpful assistant. Reply in one paragraph.",
    "You are a helpful assistant who replies in plain text.",
    "Reply to the user's questions in a friendly tone.",
  ]) {
    const res = await demo.chat({ system, prompt: "What is a patch panel?" });
    assert.match(res.text, /^Your question touches on /, system);
    assert.ok(!res.text.startsWith("Draft reply"), system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
  }

  // "No bullet points" is a formatting rule, not a request for a summary.
  for (const system of [
    "Answer in a single paragraph, no bullet points.",
    "Format the answer as prose without bullet points.",
    "Keep it short — do not use bullet points or lists.",
  ]) {
    const res = await demo.chat({ system, prompt: "What is a patch panel?" });
    assert.match(res.text, /^Your question touches on /, system);
    assert.ok(!res.text.startsWith("Summary"), system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
  }

  // Asking for bullets in the system prompt still selects the summary branch, never the reply branch.
  const bullets = await demo.chat({ system: "Reply with three bullet points.", prompt: "How do I back up the data directory?" });
  assert.match(bullets.text, /^Summary\n/);
  assert.equal(bullets.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);

  // Systems that describe reply drafting with the word "reply" still reach the reply branch.
  for (const system of [
    "You are a support assistant and reply to customer emails.",
    "You draft email replies.",
    "You reply to incoming messages in a warm tone.",
    "You are the reply writer for our team.",
  ]) {
    const res = await demo.chat({ system, prompt: "The lamp arrived broken." });
    assert.match(res.text, /^Draft reply\n/, system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
  }
});

test("chat, transcribe and speak echo a supplied model name and fall back to the demo id", async () => {
  const custom = "my-local-model";
  assert.equal((await demo.chat({ model: custom, prompt: "What is a patch panel?" })).model, custom);
  const heard = await demo.transcribe({ model: custom, file: { buffer: Buffer.alloc(32000), filename: "voice-memo-2.wav" } });
  assert.equal(heard.model, custom);
  const spoken = await demo.speak({ model: custom, text: "Hello" });
  assert.equal(spoken.model, custom);

  for (const blank of [undefined, null, "", "   "]) {
    assert.equal((await demo.chat({ model: blank, prompt: "Hello" })).model, "demo-text-1");
    assert.equal(
      (await demo.transcribe({ model: blank, file: { buffer: Buffer.alloc(32000), filename: "memo.wav" } })).model,
      "demo-whisper-1"
    );
    assert.equal((await demo.speak({ model: blank, text: "Hello" })).model, "demo-speech-1");
  }
});

// ---------------------------------------------------------------------------
// chat: summary
// ---------------------------------------------------------------------------

test("chat summarizes into exactly three short bullets", async () => {
  const prompt = "The launch is Friday. We need the landing page ready. Testing starts Monday. Extra detail is dropped.";
  const res = await demo.chat({ system: "You summarize text into bullets.", prompt });
  assert.match(res.text, /^Summary\n/);
  const bullets = res.text.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(bullets.length, 3);
  assert.ok(res.text.includes("- The launch is Friday."));
  assert.ok(res.text.includes("- We need the landing page ready."));
  assert.ok(res.text.includes("- Testing starts Monday."));
  assert.ok(!res.text.includes("Extra detail is dropped."));
  assert.match(res.text, /demo engine/i);

  const again = await demo.chat({ system: "You summarize text into bullets.", prompt });
  assert.equal(again.text, res.text);
});

test("chat summary branch works from prompt instructions and pads short inputs to three bullets", async () => {
  const promptReq = await demo.chat({
    prompt: "Can you summarize these notes?\nThe kitchen renovation is over budget. The tiles arrived late. We picked a new date for the inspection.",
  });
  assert.match(promptReq.text, /^Summary\n/);
  assert.equal(promptReq.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);
  assert.ok(promptReq.text.includes("- The kitchen renovation is over budget."));
  assert.ok(promptReq.text.includes("- The tiles arrived late."));
  assert.ok(!promptReq.text.includes("Can you summarize"));

  const inline = await demo.chat({ prompt: "Summarize this in bullet points: The bench is tidy. The cables are labeled." });
  assert.match(inline.text, /^Summary\n/);
  assert.ok(inline.text.includes("- The bench is tidy."));
  assert.ok(inline.text.includes("- The cables are labeled."));
  assert.equal(inline.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);

  const oneLine = await demo.chat({ system: "Summarize in bullets.", prompt: "Only one sentence about the budget." });
  const bullets = oneLine.text.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(bullets.length, 3);
  assert.ok(oneLine.text.includes("Only one sentence about the budget."));
  assert.ok(/Key terms:/.test(oneLine.text));

  const empty = await demo.chat({ system: "Summarize the text.", prompt: "" });
  assert.match(empty.text, /^Summary\n/);
  assert.equal(empty.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);
  assert.ok(empty.text.trim().length > 60);
});

// ---------------------------------------------------------------------------
// chat: questions
// ---------------------------------------------------------------------------

test("chat answers questions with keywords from the prompt and an honest demo note once", async () => {
  const prompt = "How do I brew better pour-over coffee at home?";
  const res = await demo.chat({ model: "demo-text-1", system: "You are a concise assistant.", prompt, temperature: 0.7, maxTokens: 256 });
  assert.equal(res.model, "demo-text-1");
  assert.match(res.text, /^Your question touches on /);
  assert.ok(res.text.includes("coffee"), "restates a prompt keyword");
  assert.ok(res.text.includes("home"), "restates a prompt keyword");
  assert.ok(res.text.includes("brew"));
  assert.ok(/putting it together/i.test(res.text), "structured closing thought");
  assert.ok(res.text.includes(DEMO_NOTE), "names the built-in demo engine and how to connect a real model");
  assert.equal(res.text.split("built-in demo engine").length - 1, 1, "the honest note appears exactly once");
  assert.ok(!res.text.includes("[demo]"));
  assert.ok(res.text.split("\n").filter((l) => l.startsWith("- ")).length >= 2, "offers structured thoughts");

  const again = await demo.chat({ model: "demo-text-1", system: "You are a concise assistant.", prompt, temperature: 0.7, maxTokens: 256 });
  assert.equal(again.text, res.text, "deterministic for identical inputs");

  const different = await demo.chat({ system: "You are a concise assistant.", prompt: "What should I look for when buying a used bicycle?" });
  assert.ok(different.text.includes("bicycle"));
  assert.ok(different.text.includes(DEMO_NOTE));
  assert.notEqual(different.text, res.text);
});

test("chat question branch handles questions without a question mark and very short questions", async () => {
  const noMark = await demo.chat({ prompt: "Explain how a heat pump works in winter" });
  assert.match(noMark.text, /^Your question touches on /);
  assert.ok(noMark.text.includes("heat"));
  assert.ok(noMark.text.includes("pump"));
  assert.ok(noMark.text.includes(DEMO_NOTE));

  const why = await demo.chat({ prompt: "Why?" });
  assert.ok(why.text.trim().length > 40);
  assert.ok(why.text.includes(DEMO_NOTE));
  assert.equal(why.text.split("built-in demo engine").length - 1, 1);
});

// ---------------------------------------------------------------------------
// chat: generic branch
// ---------------------------------------------------------------------------

test("chat falls back to a short structured reply for plain notes", async () => {
  const prompt = "Bench notes: the kettle is warm and the cables are labeled. The summary is due Friday.";
  const res = await demo.chat({ prompt });
  assert.match(res.text, /^Here is a short, structured take/);
  assert.ok(res.text.includes("Bench notes: the kettle is warm and the cables are labeled."));
  assert.match(res.text, /Themes: .*kettle/);
  assert.match(res.text, /demo engine/i);
  assert.ok(!res.text.startsWith("Action items"));
  assert.ok(!res.text.startsWith("Summary"));
  assert.ok(!res.text.startsWith("Draft reply"));
  const again = await demo.chat({ prompt });
  assert.equal(again.text, res.text);

  const other = await demo.chat({ prompt: "The workshop opens at nine on Saturday." });
  assert.notEqual(other.text, res.text);
  assert.ok(other.text.includes("workshop opens at nine on Saturday."));
});

test("chat is honest about being the demo in every branch", async () => {
  const inputs = [
    { system: "Extract action items.", prompt: "- Send the report by Friday" },
    { system: "You write replies.", prompt: "Thanks for the note about the schedule." },
    { system: "Summarize in bullets.", prompt: "First point. Second point. Third point." },
    { prompt: "How do I start a raised garden bed?" },
    { prompt: "A plain note with no special request." },
  ];
  for (const input of inputs) {
    const res = await demo.chat(input);
    assert.match(res.text, /built-in demo engine/i, `honest note for ${JSON.stringify(input)}`);
    assert.equal(res.text.match(/built-in demo engine/gi).length, 1, "honest note appears once");
    assert.ok(!res.text.includes("[demo]"));
  }
});

// ---------------------------------------------------------------------------
// transcribe
// ---------------------------------------------------------------------------

test("transcribe builds a deterministic transcript from the filename and byte length", async () => {
  const file = { buffer: Buffer.alloc(64000), filename: "voice-memo-2.wav", mime: "audio/wav" };
  const res = await demo.transcribe({ model: "demo-whisper-1", file, language: "en" });
  assert.equal(res.model, "demo-whisper-1");
  assert.equal(res.durationSec, 2, "64000 bytes / 32000 bytes per second");
  assert.match(res.text, /^Transcript \(demo\): /);
  assert.ok(res.text.includes('"Voice memo 2"'), "filename becomes a readable title");
  const sentences = res.text.replace(/^Transcript \(demo\): /, "").split(/(?<=[.!?])\s+/).filter(Boolean);
  assert.ok(sentences.length >= 2 && sentences.length <= 3, `expected 2-3 sentences, got ${sentences.length}`);

  const again = await demo.transcribe({ model: "demo-whisper-1", file, language: "en" });
  assert.deepEqual(again, res, "deterministic for identical input");
});

test("transcribe derives topic keywords from the filename", async () => {
  const named = await demo.transcribe({
    file: { buffer: Buffer.alloc(96000), filename: "quarterly_budget_review.m4a", mime: "audio/mp4" },
  });
  assert.equal(named.durationSec, 3);
  assert.ok(named.text.includes('"Quarterly budget review"'));
  assert.match(named.text, /quarterly/);
  assert.match(named.text, /budget/);
  assert.match(named.text, /review/);

  const topic = await demo.transcribe({ file: { buffer: Buffer.alloc(32000 * 5), filename: "garden_irrigation_plan-notes.mp3" } });
  assert.equal(topic.durationSec, 5);
  assert.ok(topic.text.includes('"Garden irrigation plan notes"'));
  assert.match(topic.text, /garden/);
  assert.match(topic.text, /irrigation/);
  assert.match(topic.text, /plan/);

  const camel = await demo.transcribe({ file: { buffer: Buffer.alloc(32000 * 4), filename: "TeamStandupNotes.m4a" } });
  assert.ok(camel.text.includes('"Team standup notes"'));
  assert.match(camel.text, /standup/);

  const other = await demo.transcribe({ file: { buffer: Buffer.alloc(96000), filename: "budget_review.wav" } });
  assert.equal(other.durationSec, named.durationSec);
  assert.notEqual(other.text, named.text, "a different filename gives a different transcript");
  assert.ok(other.text.includes('"Budget review"'));
  assert.ok(!other.text.includes("quarterly"));
});

test("transcribe reads percent-encoded filenames as plain words and survives malformed escapes", async () => {
  const encoded = await demo.transcribe({
    file: { buffer: Buffer.alloc(64000), filename: "voice%20memo%202.wav", mime: "audio/wav" },
  });
  assert.equal(encoded.durationSec, 2);
  assert.ok(encoded.text.includes('"Voice memo 2"'), encoded.text);
  assert.ok(!encoded.text.includes("20memo"), "the escape is not read as a keyword");
  assert.ok(!encoded.text.includes("%20"));
  const plain = await demo.transcribe({
    file: { buffer: Buffer.alloc(64000), filename: "voice memo 2.wav", mime: "audio/wav" },
  });
  assert.equal(encoded.text, plain.text, "an encoded name gives the same transcript as the plain one");

  const unicode = await demo.transcribe({
    file: { buffer: Buffer.alloc(96000), filename: "caf%C3%A9_notes.wav" },
  });
  assert.ok(unicode.text.includes('"Café notes"'), unicode.text);
  assert.match(unicode.text, /café/);

  const withPath = await demo.transcribe({
    file: { buffer: Buffer.alloc(64000), filename: "%2Ftmp%2Fquarterly_budget_review.wav" },
  });
  assert.ok(withPath.text.includes('"Quarterly budget review"'), withPath.text);
  assert.match(withPath.text, /budget/);

  for (const [bad, title] of [
    ["100%_done.wav", "100 done"],
    ["report%E0%A4%A.wav", "Report e 0 a 4 a"],
    ["%E0%A4%A.wav", "E 0 a 4 a"],
  ]) {
    const res = await demo.transcribe({ file: { buffer: Buffer.alloc(32000), filename: bad } });
    assert.match(res.text, /^Transcript \(demo\): /, bad);
    assert.ok(res.text.includes(`"${title}"`), `malformed escapes keep the raw name for ${bad}: ${res.text}`);
    assert.equal(res.durationSec, 1);
    assert.deepEqual(await demo.transcribe({ file: { buffer: Buffer.alloc(32000), filename: bad } }), res);
  }
});

test("transcribe clamps durationSec to 1..120 and survives missing input", async () => {
  const tiny = await demo.transcribe({ file: { buffer: Buffer.alloc(10), filename: "tiny.wav" } });
  assert.equal(tiny.durationSec, 1);
  assert.match(tiny.text, /^Transcript \(demo\): /);
  assert.ok(tiny.text.includes("1 second"));

  const huge = await demo.transcribe({ file: { buffer: Buffer.alloc(32000 * 500), filename: "long.wav" } });
  assert.equal(huge.durationSec, 120);
  assert.ok(huge.text.includes("120 seconds"));

  const nothing = await demo.transcribe({});
  assert.equal(nothing.durationSec, 1);
  assert.equal(nothing.model, "demo-whisper-1");
  assert.match(nothing.text, /^Transcript \(demo\): /);
  assert.ok(nothing.text.trim().length > 60);

  const noFile = await demo.transcribe();
  assert.ok(noFile.text.startsWith("Transcript (demo): "));
});

// ---------------------------------------------------------------------------
// speak
// ---------------------------------------------------------------------------

test("speak returns a valid 16-bit mono 16 kHz WAV that is audible and clipped-free", async () => {
  const short = await demo.speak({ model: "demo-speech-1", text: "Hi there", voice: "calm" });
  assert.equal(short.mime, "audio/wav");
  assert.equal(short.model, "demo-speech-1");
  assert.ok(short.durationSec >= 2 && short.durationSec <= 6);
  const { samples, dataSize } = parseWav(short.audio);
  assert.equal(samples.length, Math.round(short.durationSec * 16000));
  assert.equal(short.audio.length, 44 + samples.length * 2);
  assert.ok(dataSize >= 64000 && dataSize <= 192000, "2-6 seconds of 32 kB/s audio");

  let peak = 0;
  let energy = 0;
  let nonZero = 0;
  for (const s of samples) {
    const a = Math.abs(s);
    if (a > peak) peak = a;
    energy += s * s;
    if (s !== 0) nonZero++;
  }
  assert.ok(peak > 2000, `peak ${peak} should be clearly audible`);
  assert.ok(peak < 32767, `peak ${peak} should not clip`);
  assert.ok(nonZero > samples.length * 0.9, "tone is present through almost the whole clip");
  assert.ok(Math.sqrt(energy / samples.length) > 500, "audio has real energy");

  // Soft envelope: the clip starts and ends at silence and fades in/out rather than jumping.
  assert.equal(samples[0], 0);
  assert.equal(samples[samples.length - 1], 0);
  assert.ok(Math.abs(samples[2]) < 60, "gentle fade-in");
  assert.ok(Math.abs(samples[samples.length - 3]) < 60, "gentle fade-out");

  // A melody, not one constant drone: the second half does not repeat the first.
  const half = Math.floor(samples.length / 2);
  let different = 0;
  for (let i = 0; i + half < samples.length; i++) {
    if (Math.abs(samples[i] - samples[i + half]) > 100) different++;
  }
  assert.ok(different > half * 0.2, "melody varies over time");

  // Adjacent samples stay smooth (no hard clicks at note boundaries).
  let maxJump = 0;
  for (let i = 1; i < samples.length; i++) {
    const jump = Math.abs(samples[i] - samples[i - 1]);
    if (jump > maxJump) maxJump = jump;
  }
  assert.ok(maxJump < 6000, `largest sample-to-sample jump ${maxJump} should stay click-free`);
});

test("speak is deterministic per text and different texts give different audio", async () => {
  const a = await demo.speak({ model: "demo-speech-1", text: "Plug your local models together.", voice: "warm" });
  const b = await demo.speak({ model: "demo-speech-1", text: "Plug your local models together.", voice: "warm" });
  assert.ok(a.audio.equals(b.audio));
  assert.equal(a.durationSec, b.durationSec);

  const other = await demo.speak({ text: "A completely different sentence about lamps and cables." });
  assert.ok(!a.audio.equals(other.audio));
  parseWav(other.audio);

  const voiceOther = await demo.speak({ text: "Plug your local models together.", voice: "bright" });
  assert.equal(voiceOther.audio.length, a.audio.length, "voice is metadata only; duration follows the text");
});

test("speak duration grows with text length and stays within 2-6 seconds", async () => {
  const texts = [
    "",
    "Short",
    "A medium sized sentence that keeps going for a little while longer.",
    "Long text goes in here. ".repeat(40),
    "Long text goes in here. ".repeat(400),
  ];
  let last = 0;
  const durations = [];
  for (const text of texts) {
    const res = await demo.speak({ text });
    parseWav(res.audio);
    assert.ok(res.durationSec >= 2 && res.durationSec <= 6, `duration ${res.durationSec} out of range`);
    assert.ok(res.durationSec + 1e-9 >= last, "duration is non-decreasing with text length");
    assert.equal(res.audio.length, 44 + Math.round(res.durationSec * 32000));
    last = res.durationSec;
    durations.push(res.durationSec);
  }
  assert.equal(durations[0], 2);
  assert.ok(durations[2] > durations[1], "longer text gives a longer tone");
  assert.equal(durations[durations.length - 1], 6);

  const missing = await demo.speak({});
  assert.equal(missing.durationSec, 2);
  parseWav(missing.audio);
  const noArgs = await demo.speak();
  assert.equal(noArgs.mime, "audio/wav");
  parseWav(noArgs.audio);
});

// ---------------------------------------------------------------------------
// generate
// ---------------------------------------------------------------------------

test("generate returns a deterministic flat-palette SVG poster", async () => {
  const args = {
    model: "demo-canvas-1",
    prompt: "a warm workshop with patch cables",
    negative: "blurry, text",
    width: 768,
    height: 512,
    seed: 42,
  };
  const a = await demo.generate(args);
  assert.equal(a.mime, "image/svg+xml");
  assert.equal(a.width, 768);
  assert.equal(a.height, 512);
  assert.equal(a.seed, 42);
  assert.ok(Buffer.isBuffer(a.image));
  assert.equal(typeof a.image.toString("utf8"), "string");

  const svg = a.image.toString("utf8");
  assert.ok(svg.startsWith("<svg "), "SVG starts with <svg");
  assert.ok(svg.trimEnd().endsWith("</svg>"));
  assert.match(svg, /<svg[^>]*\bwidth="768"/);
  assert.match(svg, /<svg[^>]*\bheight="512"/);
  assert.match(svg, /<svg[^>]*\bviewBox="0 0 768 512"/);
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));

  // Only the six palette colours appear, and all of them are used somewhere across seeds.
  const used = svg.match(/#[0-9A-Fa-f]{6}\b/g) || [];
  assert.ok(used.length > 5);
  for (const c of used) assert.ok(PALETTE_SET.has(c.toUpperCase()), `colour ${c} is outside the palette`);
  assert.ok(!/gradient/i.test(svg), "flat poster: no gradients");
  assert.ok(!svg.includes("<script"), "no scripts");
  assert.ok(!/<text\b/i.test(svg), "title strips are bars, not real lettering");
  assert.ok(!svg.includes("warm workshop"), "prompt text is not embedded");
  assert.ok(!svg.includes("blurry"));

  // Composition parts: bands, sun/moon disc, horizon/ground, layered hills and title strips.
  assert.ok((svg.match(/<path /g) || []).length >= 3, "layered hills");
  assert.ok((svg.match(/<circle /g) || []).length >= 1, "sun or moon disc");
  assert.ok((svg.match(/<rect /g) || []).length >= 6, "bands, title plate and strips");
});

test("generate uses the whole palette across a spread of prompts and seeds", async () => {
  const seenColors = new Set();
  for (let seed = 0; seed < 24; seed++) {
    const res = await demo.generate({ prompt: `poster study ${seed % 7}`, width: 480, height: 320, seed });
    const svg = res.image.toString("utf8");
    for (const c of svg.match(/#[0-9A-Fa-f]{6}\b/g) || []) {
      assert.ok(PALETTE_SET.has(c.toUpperCase()), `colour ${c} is outside the palette`);
      seenColors.add(c.toUpperCase());
    }
  }
  assert.deepEqual([...seenColors].sort(), [...PALETTE_SET].sort());
});

test("generate is deterministic per prompt+seed and changes with the seed or prompt", async () => {
  const base = { prompt: "sun over teal hills", width: 512, height: 512, seed: 3 };
  const one = await demo.generate(base);
  const two = await demo.generate(base);
  assert.ok(one.image.equals(two.image), "identical bytes for identical inputs");

  const otherSeed = await demo.generate({ ...base, seed: 4 });
  assert.ok(!one.image.equals(otherSeed.image), "a different seed gives a different poster");
  assert.equal(otherSeed.seed, 4);

  const otherPrompt = await demo.generate({ ...base, prompt: "moon over ink water" });
  assert.ok(!one.image.equals(otherPrompt.image), "a different prompt gives a different poster");

  const defaultSeed = await demo.generate({ prompt: "sun over teal hills", width: 512, height: 512 });
  assert.equal(defaultSeed.seed, 0, "seed defaults to 0");
  assert.ok(!defaultSeed.image.equals(one.image));

  const nullSeed = await demo.generate({ prompt: "sun over teal hills", width: 512, height: 512, seed: null });
  assert.equal(nullSeed.seed, 0);
  assert.ok(nullSeed.image.equals(defaultSeed.image));

  const seen = new Set();
  for (let seed = 0; seed < 12; seed++) {
    const r = await demo.generate({ prompt: "seed spread", width: 320, height: 240, seed });
    seen.add(r.image.toString("base64"));
  }
  assert.equal(seen.size, 12, "every seed in the spread gives distinct bytes");
});

test("generate clamps width and height to 64..4096", async () => {
  const tiny = await demo.generate({ prompt: "tiny", width: 1, height: -50, seed: 1 });
  assert.equal(tiny.width, 64);
  assert.equal(tiny.height, 64);
  assert.match(tiny.image.toString("utf8"), /width="64" height="64" viewBox="0 0 64 64"/);
  for (const c of tiny.image.toString("utf8").match(/#[0-9A-Fa-f]{6}\b/g) || []) assert.ok(PALETTE_SET.has(c.toUpperCase()));

  const huge = await demo.generate({ prompt: "huge", width: 99999, height: 5000.4, seed: 2 });
  assert.equal(huge.width, 4096);
  assert.equal(huge.height, 4096);
  assert.match(huge.image.toString("utf8"), /width="4096" height="4096" viewBox="0 0 4096 4096"/);

  const edgeLow = await demo.generate({ prompt: "edge", width: 64, height: 64, seed: 0 });
  assert.equal(edgeLow.width, 64);
  assert.equal(edgeLow.height, 64);
  const edgeHigh = await demo.generate({ prompt: "edge", width: 4096, height: 4096, seed: 0 });
  assert.equal(edgeHigh.width, 4096);
  assert.equal(edgeHigh.height, 4096);
  assert.ok(edgeHigh.image.toString("utf8").startsWith("<svg "));

  const odd = await demo.generate({ prompt: "wide", width: "640", height: "360.6", seed: "nonsense" });
  assert.equal(odd.width, 640);
  assert.equal(odd.height, 361);
  assert.equal(odd.seed, 0, "a non-numeric seed falls back to 0");
  assert.match(odd.image.toString("utf8"), /viewBox="0 0 640 361"/);

  const defaults = await demo.generate({});
  assert.equal(defaults.width, 768);
  assert.equal(defaults.height, 512);
  assert.equal(defaults.seed, 0);
  assert.equal(defaults.mime, "image/svg+xml");
  assert.ok(defaults.image.toString("utf8").startsWith("<svg "));
  const noArgs = await demo.generate();
  assert.equal(noArgs.width, 768);
});

test("generate never injects prompt or negative text, even hostile markup", async () => {
  const prompt = '<script>alert("x")</script> & <foreignObject><img src=x onerror=alert(1)> UNIQUE_PROMPT_TOKEN';
  const res = await demo.generate({ prompt, negative: "NEGATIVE_TOKEN blurry", width: 400, height: 300, seed: 9 });
  const svg = res.image.toString("utf8");
  assert.ok(svg.startsWith("<svg "));
  assert.ok(!svg.includes("UNIQUE_PROMPT_TOKEN"));
  assert.ok(!svg.includes("NEGATIVE_TOKEN"));
  assert.ok(!/script/i.test(svg));
  assert.ok(!svg.includes("foreignObject"));
  assert.ok(!svg.includes("<img"));
  assert.ok(!svg.includes("onerror"));
  assert.ok(!svg.includes("&"), "no unescaped markup from the prompt can survive");
  assert.equal((res.image.toString("utf8").match(/<svg\b/g) || []).length, 1);

  for (const [width, height, seed] of [[360, 640, 11], [1024, 256, -7], [64, 4096, 2147483647], [512, 512, 0]]) {
    const r = await demo.generate({ prompt: "aspect study", width, height, seed });
    const s = r.image.toString("utf8");
    assert.equal(r.width, width);
    assert.equal(r.height, height);
    assert.equal(r.seed, seed);
    assert.ok(s.startsWith("<svg "));
    assert.match(s, new RegExp(`viewBox="0 0 ${width} ${height}"`));
    for (const c of s.match(/#[0-9A-Fa-f]{6}\b/g) || []) assert.ok(PALETTE_SET.has(c.toUpperCase()));
  }
});

// ---------------------------------------------------------------------------
// chat: follow-up routing cases (advice questions, declined summaries, request phrasing)
// ---------------------------------------------------------------------------

test("chat keeps advice questions about action items in the question branch", async () => {
  const advice = [
    "How do I track action items in a small team?",
    "What are some good ways to manage action items?",
    "How do I extract action items from emails?",
    "What are the best action item tools?",
    "What makes a good task list?",
    "Which tasks are best for a task list?",
    "Can you list some good task list methods?",
    "Are there any good task list apps?",
    "How do I write a good to-do list?\n- Send the invoice by Friday\n- Call the vendor tomorrow",
  ];
  for (const prompt of advice) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question (?:touches on|is broad)/, prompt);
    assert.ok(!res.text.startsWith("Action items"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.ok(!res.text.includes("[demo]"));
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for ${prompt}`);
  }

  const direct = [
    ["Action items?\n- Ana will send the deck by Friday\n- Bo should call the vendor", "1. Ana will send the deck by Friday"],
    ["Tasks from Friday?\n- Priya should call the vendor", "1. Priya should call the vendor"],
    ["What are the action items?", "No clear action items were found in the notes."],
    ["What are the action items?\n- Ana will send the deck by Friday", "1. Ana will send the deck by Friday"],
    ["Can you list action items from the meeting?\n- Ana will send the deck by Friday", "1. Ana will send the deck by Friday"],
    ["Could you extract key tasks from these notes?\nThe report must go out by Friday.", "1. The report must go out by Friday."],
    ["Any action items from Friday?\n- Priya should call the vendor", "1. Priya should call the vendor"],
    ["Which tasks are still open?\n- Ana will send the deck by Friday", "1. Ana will send the deck by Friday"],
    ["Which tasks are assigned to Maya?\n- Bo needs to book the room", "1. Bo needs to book the room"],
    ["What action items do we have?\n- Bo needs to book the room", "1. Bo needs to book the room"],
    ["What tasks are left?\n- Priya should call the vendor", "1. Priya should call the vendor"],
    ["What action items are there?\n- Sam must review the draft", "1. Sam must review the draft"],
    ["Do we have any action items?\n- Sam must review the draft", "1. Sam must review the draft"],
    ["Did we have any action items?\n- Sam must review the draft", "1. Sam must review the draft"],
    ["Are there any action items?\n- Bo needs to book the room", "1. Bo needs to book the room"],
  ];
  for (const [prompt, expected] of direct) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Action items\n/, prompt);
    assert.ok(res.text.includes(expected), `${prompt} -> ${expected}`);
    if (expected.startsWith("No clear")) {
      assert.ok(!/^\d+\. /m.test(res.text), "no numbered items when nothing matched");
    }
    assert.match(res.text, /built-in demo engine/i, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for ${prompt}`);
  }

  // A system prompt that asks for extraction still wins over an advice-shaped prompt.
  const systemLed = await demo.chat({
    system: "You extract action items from meeting notes.",
    prompt: "How do I track action items in a small team?",
  });
  assert.match(systemLed.text, /^Action items\n/);
  assert.ok(systemLed.text.includes("No clear action items were found in the notes."));
});

test("chat honours system prompts that decline summaries and bullet lists", async () => {
  const prompt = "The launch is Friday. Testing starts Monday. Extra detail.";
  const declined = [
    "Do not summarize; answer directly.",
    "Never summarize. Reply in plain prose.",
    "Answer without a summary or bullet points.",
    "Avoid summaries and use plain paragraphs.",
    "Never use bullets or summaries.",
    "Respond in plain language without a summary.",
  ];
  for (const system of declined) {
    const res = await demo.chat({ system, prompt });
    assert.match(res.text, /^Here is a short, structured take/, system);
    assert.ok(!res.text.startsWith("Summary\n"), system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
    assert.equal((await demo.chat({ system, prompt })).text, res.text, `deterministic for ${system}`);
  }

  // Declining summarization does not cancel a later positive bullet request, and declining
  // bullets does not cancel a positive summary request.
  const mixed = await demo.chat({
    system: "Do not summarize. Reply with three bullet points.",
    prompt: "How do I back up the data directory?",
  });
  assert.match(mixed.text, /^Summary\n/);
  assert.equal(mixed.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);
  assert.ok(mixed.text.includes("- How do I back up the data directory?"));

  const prose = await demo.chat({
    system: "Never use bullet points, but summarize the key points in prose.",
    prompt,
  });
  assert.match(prose.text, /^Summary\n/);
  assert.equal(prose.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);
  assert.ok(prose.text.includes("- The launch is Friday."));
});

test("chat recognises natural prompt requests for a summary", async () => {
  const notes = "The launch is Friday. Testing starts Monday. Tea is at four.";
  const requests = [
    [`Create a summary of these notes: ${notes}`, "- The launch is Friday."],
    [`Help me summarize these notes: ${notes}`, "- Testing starts Monday."],
    [`I need a summary of the launch: ${notes}`, "- Tea is at four."],
    [`I'd like you to summarize this: ${notes}`, "- The launch is Friday."],
    [`Give me a quick summary of the launch: ${notes}`, "- Testing starts Monday."],
    [`Could you please write a short summary of the plan? ${notes}`, "- Tea is at four."],
  ];
  const instructionLeads = [
    "Create a summary",
    "Help me summarize",
    "I need a summary",
    "I'd like you to summarize",
    "Give me a quick summary",
    "Could you please write",
  ];
  for (let i = 0; i < requests.length; i++) {
    const [prompt, expected] = requests[i];
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Summary\n/, prompt);
    assert.equal(res.text.split("\n").filter((l) => l.startsWith("- ")).length, 3, prompt);
    assert.ok(res.text.includes(expected), `${prompt} -> ${expected}`);
    assert.ok(!res.text.includes(instructionLeads[i]), `lead instruction is stripped for ${prompt}`);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for ${prompt}`);
  }
});

test("chat reply drafts skip a greeting or sign-off line and quote the first real sentence", async () => {
  const system = "You write calm replies.";
  const cases = [
    ["Hi Sam,\nI wanted to ask about the invoice from March. It still shows as unpaid.\nThanks,\nDana", '"I wanted to ask about the invoice from March."'],
    ["Hello,\nOur team loved the demo on Tuesday. Could you send the pricing sheet?", '"Our team loved the demo on Tuesday."'],
    ["Dear Priya,\nThe heater is still not working after the repair on Monday. When can someone come back?", '"The heater is still not working after the repair on Monday."'],
    ["Reply to Sam:\nGood morning,\nThe report is ready for review.", '"The report is ready for review."'],
    ["Hello Sam. Our team loved the demo on Tuesday. Could you send pricing?", '"Our team loved the demo on Tuesday."'],
  ];
  for (const [prompt, quote] of cases) {
    const res = await demo.chat({ system, prompt });
    assert.match(res.text, /^Draft reply\n/, prompt);
    assert.ok(res.text.includes(quote), `expected ${quote} for: ${prompt}`);
    for (const bad of ['"Hi Sam', '"Hello', '"Dear', '"Good morning', '"Thanks', '".', ',"']) {
      assert.ok(!res.text.includes(bad), `no ${bad} artifact for: ${prompt}`);
    }
    assert.equal(res.text.match(/built-in demo engine/gi).length, 1, prompt);
    const body = res.text.split("\n\n")[1];
    const sentences = body.split(/(?<=[.!?])\s+/).filter(Boolean);
    assert.ok(sentences.length >= 2 && sentences.length <= 3, `2-3 sentences for: ${prompt}`);
    assert.equal((await demo.chat({ system, prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // A greeting that is part of a full sentence stays in the quote (it carries the opening context).
  const inline = await demo.chat({ system, prompt: "Hi, I ordered a lamp and it arrived broken. What now?" });
  assert.ok(inline.text.includes('"Hi, I ordered a lamp and it arrived broken."'));

  // A message that is only a sign-off still gets a calm, non-empty draft without stray punctuation.
  const onlySignOff = await demo.chat({ system, prompt: "Thanks!" });
  assert.match(onlySignOff.text, /^Draft reply\n/);
  assert.ok(onlySignOff.text.includes("I will look into the details and get back to you shortly."));
  assert.ok(!onlySignOff.text.includes('"Thanks!"'));
  assert.ok(!/,\."/.test(onlySignOff.text));

  // The trailing request line can follow a greeting; the salutation before it is still skipped.
  const trailing = await demo.chat({
    prompt: "Dear Sam,\nThe invoice from March is still unpaid and the portal will not let me pay it. Could you take a look?\nDraft a polite reply.",
  });
  assert.match(trailing.text, /^Draft reply\n/);
  assert.ok(trailing.text.includes('"The invoice from March is still unpaid and the portal will not let me pay it."'));
});

test("chat closes the quoted reply gist when the source lacks end punctuation", async () => {
  const res = await demo.chat({ prompt: "Reply to Sam: Thanks for the update" });
  assert.match(res.text, /^Draft reply\n/);
  assert.ok(res.text.includes('"Thanks for the update."'));
  const body = res.text.split("\n\n")[1];
  assert.ok(body.includes("That makes sense"));
  assert.ok(body.includes("I will look into the details"));
  assert.ok(body.trim().endsWith("front."));
  assert.equal(res.text.split("built-in demo engine").length - 1, 1);
  assert.equal((await demo.chat({ prompt: "Reply to Sam: Thanks for the update" })).text, res.text);

  const other = await demo.chat({ prompt: "Reply to Priya: The invoice is attached" });
  assert.match(other.text, /^Draft reply\n/);
  assert.ok(other.text.includes('"The invoice is attached."'));
  assert.ok(!other.text.includes('"The invoice is attached" That'));
});

// ---------------------------------------------------------------------------
// chat: routing and gist quality for notes, mail headers and bare instructions
// ---------------------------------------------------------------------------

test("chat reply drafts quote the message body, not mail header lines", async () => {
  const system = "You help write short replies. Keep it calm.";
  const prompt = "Subject: Late delivery\nHi, my order was supposed to arrive Tuesday and it still has not come. Can you check?";
  const res = await demo.chat({ system, prompt });
  assert.match(res.text, /^Draft reply\n/);
  assert.ok(res.text.includes('"Hi, my order was supposed to arrive Tuesday and it still has not come."'));
  assert.ok(!res.text.includes("Subject:"));
  assert.ok(!res.text.includes("Late delivery"));
  assert.equal(res.text.split("built-in demo engine").length - 1, 1);
  assert.equal((await demo.chat({ system, prompt })).text, res.text);

  const stripped = await demo.chat({ prompt: "Reply to Sam: Subject: Quick question\nThanks for the update. Let us talk Monday." });
  assert.match(stripped.text, /^Draft reply\n/);
  assert.ok(stripped.text.includes('"Thanks for the update."'));
  assert.ok(!stripped.text.includes("Subject:"));

  const subjectOnly = await demo.chat({ system: "You draft email replies.", prompt: "Subject: Invoice 4821" });
  assert.match(subjectOnly.text, /^Draft reply\n/);
  assert.ok(subjectOnly.text.includes('"Invoice 4821."'));
  assert.ok(!subjectOnly.text.includes("Subject:"));
});

test("chat keeps notes that mention a question later out of the question branch", async () => {
  const notes = [
    "Here are my meeting notes:",
    "- Priya will send the deck by Friday",
    "- Book the venue",
    "Owner: Sam",
    "We need to update the budget by next week",
    "Should I call the bank?",
  ].join("\n");
  const res = await demo.chat({ prompt: notes });
  assert.match(res.text, /^Here is a short, structured take/);
  assert.ok(!res.text.startsWith("Your question"));
  assert.ok(res.text.includes("- Gist: Priya will send the deck by Friday"), "heading and list marker are skipped for the gist");
  assert.ok(!res.text.includes("- Gist: Here are my meeting notes"));
  assert.equal(res.text.split("built-in demo engine").length - 1, 1);
  assert.equal((await demo.chat({ prompt: notes })).text, res.text);

  const withLabels = "Meeting notes\nAttendees: Ana, Bo\nAna will send the deck by Friday\nBo needs to book the room\nLunch was good";
  const labelled = await demo.chat({ prompt: withLabels });
  assert.match(labelled.text, /^Here is a short, structured take/);
  assert.ok(labelled.text.includes("- Gist: Ana will send the deck by Friday"));

  const numbered = await demo.chat({ prompt: "1) Send invoice\n2) Review budget" });
  assert.ok(numbered.text.includes("- Gist: Send invoice"), "short task lines are not mistaken for headings");
  assert.ok(numbered.text.includes("- Gist: Review budget") === false);

  // A genuine multi-line question (lead-in plus a question mark) still reaches the question branch.
  const lead = await demo.chat({ prompt: "Quick question:\nHow do I back up the data directory?" });
  assert.match(lead.text, /^Your question touches on /);
  assert.ok(lead.text.includes("data"));
  assert.ok(lead.text.includes("directory"));
  assert.equal(lead.text.split(DEMO_NOTE).length - 1, 1);

  // Notes that open with a question still count as questions.
  const opened = await demo.chat({ prompt: "Should we move the launch?\n- Ana will check the calendar\n- Bo should tell the team" });
  assert.match(opened.text, /^Your question touches on /);
  assert.ok(opened.text.includes(DEMO_NOTE));
});

test("chat strips question lead-ins before classifying and shaping the prompt", async () => {
  const factual = [
    ["Quick question:\nExplain how a heat pump works.", /^Your question touches on heat and pump, /],
    ["Question: Explain why the sky is blue.", /^Your question touches on sky and blue, /],
  ];
  for (const [prompt, opening] of factual) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, opening, prompt);
    assert.ok(res.text.includes("This reads as a factual prompt"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, prompt);
  }

  const advice = [
    "Quick question:\nHow do I back up the data directory",
    "Quick question: how do I back up my data?",
    "I have a question about backups. How do I back up the data directory",
  ];
  for (const prompt of advice) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question touches on /, prompt);
    assert.ok(res.text.includes("A useful way to approach it"), prompt);
    assert.ok(res.text.includes("data"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, prompt);
  }

  // A lead-in followed only by notes, or a bare statement beginning with "Question", stays generic.
  for (const prompt of [
    "Quick question:\n- Ana will send the deck by Friday\n- Book the venue",
    "Question everything in the notes.\n- Ana will send the deck by Friday",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Here is a short, structured take/, prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
  }
});

test("chat does not quote a bare summary instruction back as a bullet", async () => {
  for (const prompt of [
    "Give me a summary",
    "Give me a quick summary of the launch",
    "Can you summarize the key points of this article?",
    "Summarize the meeting notes please",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Summary\n/, prompt);
    const bullets = res.text.split("\n").filter((l) => l.startsWith("- "));
    assert.equal(bullets.length, 3, prompt);
    assert.ok(bullets[0].includes("No text was provided"), `first bullet is the empty-input line for: ${prompt}`);
    assert.ok(!res.text.toLowerCase().includes(prompt.toLowerCase().replace(/\?$/, "")), `instruction not echoed for: ${prompt}`);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // Summarize + real content still quotes that content.
  const content = await demo.chat({ prompt: "Summarize the bench is tidy" });
  assert.match(content.text, /^Summary\n/);
  assert.ok(content.text.includes("the bench is tidy"));
  assert.equal(content.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);

  // Summaries with real content are untouched.
  const real = await demo.chat({ prompt: "Give me a quick summary of the launch: The date is set. The venue is booked. Tickets go live Monday." });
  assert.match(real.text, /^Summary\n/);
  assert.ok(real.text.includes("- The date is set."));
  assert.ok(real.text.includes("- The venue is booked."));
  assert.ok(real.text.includes("- Tickets go live Monday."));
});

test("chat question answers keep domain nouns such as action, item, task and list as keywords", async () => {
  const prompt = "How do I write an action item list that people actually follow?";
  const res = await demo.chat({ prompt });
  assert.match(res.text, /^Your question touches on /);
  assert.ok(res.text.includes("action"));
  assert.ok(res.text.includes("item"));
  assert.ok(res.text.includes("list"));
  assert.ok(!/touches on [^.]*\bquestion\b/i.test(res.text.split("\n")[0]));
  assert.equal(res.text.split(DEMO_NOTE).length - 1, 1);

  const quick = await demo.chat({ prompt: "Quick question:\nHow do I back up the data directory?" });
  assert.ok(quick.text.includes("data"));
  assert.ok(quick.text.includes("directory"));
  assert.ok(!/touches on [^.]*\bquestion\b/i.test(quick.text.split("\n")[0]), "the word question is not treated as a topic");
});

test("chat treats a bare action-items heading followed by notes as an extraction request", async () => {
  const ask = await demo.chat({ prompt: "Action items?\n- Ana will send the deck by Friday\n- Bo should call the vendor" });
  assert.match(ask.text, /^Action items\n1\. Ana will send the deck by Friday\n2\. Bo should call the vendor/);

  const from = await demo.chat({ prompt: "Tasks from Friday?\n- Priya should call the vendor" });
  assert.match(from.text, /^Action items\n1\. Priya should call the vendor/);

  const none = await demo.chat({ prompt: "Action items?\nThe weather was nice." });
  assert.match(none.text, /^Action items\n/);
  assert.ok(none.text.includes("No clear action items were found in the notes."));
});

// ---------------------------------------------------------------------------
// chat: markdown notes, numbered lists and comparison questions
// ---------------------------------------------------------------------------

test("chat reads markdown notes cleanly in the summary branch", async () => {
  const numbered = await demo.chat({
    system: "You summarize meeting notes.",
    prompt: "Meeting notes\n1. Kitchen over budget\n2. Tiles late\n3. Inspection Monday",
  });
  assert.match(numbered.text, /^Summary\n/);
  assert.deepEqual(
    numbered.text.split("\n").filter((l) => l.startsWith("- ")),
    ["- Kitchen over budget", "- Tiles late", "- Inspection Monday"]
  );

  const heading = await demo.chat({
    system: "You summarize meeting notes.",
    prompt: "## Meeting\n- **The kitchen** is over budget.\n- Tiles arrived *late*.\n- `Inspection` is on Monday.",
  });
  assert.match(heading.text, /^Summary\n/);
  assert.deepEqual(
    heading.text.split("\n").filter((l) => l.startsWith("- ")),
    ["- The kitchen is over budget.", "- Tiles arrived late.", "- Inspection is on Monday."]
  );
  assert.ok(!heading.text.includes("##"));
  assert.ok(!heading.text.includes("**"));
  assert.equal(heading.text.split("built-in demo engine").length - 1, 1);
  assert.equal((await demo.chat({ system: "You summarize meeting notes.", prompt: "## Meeting\n- **The kitchen** is over budget.\n- Tiles arrived *late*.\n- `Inspection` is on Monday." })).text, heading.text);

  // A heading-only note still yields three bullets.
  const only = await demo.chat({ system: "Summarize in bullets.", prompt: "## Agenda" });
  assert.equal(only.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);
  assert.ok(only.text.includes("- Agenda"));
});

test("chat strips markdown emphasis from extracted action items and quoted reply gists", async () => {
  const items = await demo.chat({
    prompt: "Extract action items:\n## Standup\n- **Send the invoice** by Friday\n- [ ] Book the venue\n* Review *budget* with finance\n**Ana** will send the deck by Friday",
  });
  assert.match(items.text, /^Action items\n/);
  assert.ok(items.text.includes("1. Send the invoice by Friday"));
  assert.ok(items.text.includes("2. Book the venue"));
  assert.ok(items.text.includes("3. Review budget with finance"));
  assert.ok(items.text.includes("4. Ana will send the deck by Friday"));
  assert.ok(!items.text.includes("**"));
  assert.ok(!items.text.includes("##"));
  assert.ok(!/^\d+\. \* /m.test(items.text));

  const reply = await demo.chat({ prompt: "Reply to Sam: **Thanks for the update.** Can we move the review?" });
  assert.match(reply.text, /^Draft reply\n/);
  assert.ok(reply.text.includes('"Thanks for the update."'));
  assert.ok(!reply.text.includes("**"));

  // Plain arithmetic with asterisks is not touched.
  const plain = await demo.chat({ prompt: "The estimate is 2 * 3 * 4 euros for the bench." });
  assert.ok(plain.text.includes("2 * 3 * 4"));
});

test("chat question answers skip comparison filler words when picking keywords", async () => {
  const res = await demo.chat({ prompt: "What's the difference between HTTP and HTTPS?" });
  assert.match(res.text, /^Your question touches on http and https, /);
  assert.ok(!/\bdifference\b/i.test(res.text.split("\n")[0]));
  assert.ok(!/\bbetween\b/i.test(res.text.split("\n")[0]));
  assert.equal(res.text.split(DEMO_NOTE).length - 1, 1);

  const versus = await demo.chat({ prompt: "Compare tea versus coffee for a morning routine" });
  assert.ok(/touches on .*tea/.test(versus.text));
  assert.ok(versus.text.includes("coffee"));
  assert.ok(!/\bversus\b/i.test(versus.text.split("\n")[0]));
});

test("chat question answers skip weak filler words when picking keywords", async () => {
  const bench = await demo.chat({ prompt: "What is a good way to keep patch cables tidy on a small bench?" });
  assert.match(bench.text, /^Your question touches on patch, cables, tidy, and small, /);
  const opening = bench.text.split(/\n/)[0].split(". ")[0];
  for (const filler of ["way", "keep"]) assert.ok(!new RegExp(`\\b${filler}\\b`, "i").test(opening), filler);
  assert.ok(bench.text.includes(DEMO_NOTE));
  assert.equal(bench.text.split("built-in demo engine").length - 1, 1);

  const laptop = await demo.chat({ prompt: "Tell me a little about how local language models run on a laptop." });
  assert.match(laptop.text, /^Your question touches on local, language, models, and /);
  assert.ok(!/\blittle\b/i.test(laptop.text.split(/\n/)[0].split(". ")[0]));
  assert.ok(laptop.text.includes("local") && laptop.text.includes("language"));

  const notes = await demo.chat({ prompt: "Can you turn these notes into a short announcement?\n- New studio hours start Monday" });
  assert.match(notes.text, /^Your question touches on announcement, studio, hours, and start, /);
  assert.ok(!/\bturn\b/i.test(notes.text.split(/\n/)[0].split(". ")[0]));

  assert.equal((await demo.chat({ prompt: "Tell me a little about how local language models run on a laptop." })).text, laptop.text);
});

test("chat generic gist reads numbered notes and markdown headings cleanly", async () => {
  const numbered = await demo.chat({ prompt: "3 things to know about brewing tea:\n1. Water temperature matters\n2. Steep for three minutes\n3. Warm the pot first" });
  assert.match(numbered.text, /^Here is a short, structured take/);
  assert.ok(numbered.text.includes("- Gist: Water temperature matters"));
  assert.ok(!numbered.text.includes("- Gist: 1."));
  assert.ok(!numbered.text.includes("- Gist: 3 things"));
  assert.equal(numbered.text.split("built-in demo engine").length - 1, 1);

  const markdown = await demo.chat({ prompt: "## Bench notes\n**The kettle** is warm and the cables are labeled." });
  assert.ok(markdown.text.includes("- Gist: The kettle is warm and the cables are labeled."));
  assert.ok(!markdown.text.includes("##"));
  assert.ok(!markdown.text.includes("**"));

  const headingOnly = await demo.chat({ prompt: "## Agenda" });
  assert.ok(headingOnly.text.includes("- Gist: Agenda"));
  assert.ok(!headingOnly.text.trim().endsWith("- Gist:"));

  const again = await demo.chat({ prompt: "3 things to know about brewing tea:\n1. Water temperature matters\n2. Steep for three minutes\n3. Warm the pot first" });
  assert.equal(again.text, numbered.text);
});

// ---------------------------------------------------------------------------
// chat: requests that arrive as the closing line after the content
// ---------------------------------------------------------------------------

test("chat honours a summary or reply request written as the last line after the content", async () => {
  const notes = "Here are my meeting notes. The launch is Friday. Testing starts Monday. Tickets go live Tuesday.\nPlease summarize.";
  const summary = await demo.chat({ prompt: notes });
  assert.match(summary.text, /^Summary\n/);
  assert.deepEqual(
    summary.text.split("\n").filter((l) => l.startsWith("- ")),
    ["- The launch is Friday.", "- Testing starts Monday.", "- Tickets go live Tuesday."]
  );
  assert.ok(!summary.text.includes("meeting notes"), "the lead-in label is not a bullet");
  assert.ok(!summary.text.includes("Please summarize"));
  assert.equal(summary.text.split("built-in demo engine").length - 1, 1);
  assert.equal((await demo.chat({ prompt: notes })).text, summary.text);

  const asked = await demo.chat({
    prompt: "The kitchen is over budget. The tiles arrived late.\nCan you summarize these notes?",
  });
  assert.match(asked.text, /^Summary\n/);
  assert.ok(asked.text.includes("- The kitchen is over budget."));
  assert.ok(asked.text.includes("- The tiles arrived late."));
  assert.ok(!asked.text.includes("Can you summarize"));
  assert.equal(asked.text.split("\n").filter((l) => l.startsWith("- ")).length, 3);

  const reply = await demo.chat({ prompt: "The lamp arrived broken.\nDraft a reply to the customer." });
  assert.match(reply.text, /^Draft reply\n/);
  assert.ok(reply.text.includes('"The lamp arrived broken."'));
  assert.ok(!reply.text.includes("Draft a reply"));
  const body = reply.text.split("\n\n")[1];
  const sentences = body.split(/(?<=[.!?])\s+/).filter(Boolean);
  assert.ok(sentences.length >= 2 && sentences.length <= 3);
  assert.equal(reply.text.split("built-in demo engine").length - 1, 1);
  assert.equal((await demo.chat({ prompt: "The lamp arrived broken.\nDraft a reply to the customer." })).text, reply.text);

  // Notes that merely end with a question or a task line are still not requests.
  const later = [
    "Meeting notes\n- Ana will send the deck\nWe should ask: will the vendor deliver?",
    "Meeting notes\n- Ana will send the deck\nWe need to summarize the report by Friday.",
    "Meeting notes\n- Ana will send the deck\nThe summary is due Friday.",
  ];
  for (const prompt of later) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Here is a short, structured take/, prompt);
    assert.ok(!res.text.startsWith("Summary"), prompt);
    assert.ok(!res.text.startsWith("Draft reply"), prompt);
  }
});

test("chat extracts numbered lines written without a space after the marker", async () => {
  const res = await demo.chat({ prompt: "Extract action items:\n1.Send invoice by Friday\n2)Review budget\n3.5 hours were spent on planning" });
  assert.match(res.text, /^Action items\n/);
  assert.ok(res.text.includes("1. Send invoice by Friday"));
  assert.ok(res.text.includes("2. Review budget"));
  assert.ok(!res.text.includes("5 hours"), "a decimal number is not a list marker");

  // A decimal line at the start of plain notes is not stripped either.
  const plain = await demo.chat({ prompt: "3.5 hours were spent on planning. The kettle is warm." });
  assert.ok(plain.text.includes("- Gist: 3.5 hours were spent on planning."));
});

test("chat does not quote a bare summary instruction with a colon or document reference", async () => {
  for (const prompt of [
    "Summarize:",
    "Summarize:\n\n",
    "Summarize the following:",
    "Please summarize the following:",
    "Summarize the text below:",
    "Summarize these notes below:",
    "Please summarize the notes below.",
    "Summarize the key points of this article",
    "TL;DR:",
    "Summarize the meeting notes:",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Summary\n/, JSON.stringify(prompt));
    const bullets = res.text.split("\n").filter((l) => l.startsWith("- "));
    assert.equal(bullets.length, 3, JSON.stringify(prompt));
    assert.ok(bullets[0].includes("No text was provided"), `empty-input bullets for: ${JSON.stringify(prompt)}`);
    const instruction = prompt.trim().replace(/[:.]+$/, "").toLowerCase();
    assert.ok(!bullets.some((b) => b.toLowerCase().startsWith(`- ${instruction}`)), `instruction not echoed for: ${JSON.stringify(prompt)}`);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, JSON.stringify(prompt));
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${JSON.stringify(prompt)}`);
  }

  // Real content after the instruction, with or without a colon or a newline, is still summarized.
  const colon = await demo.chat({ prompt: "Summarize the following: The bench is tidy. The cables are labeled. The kettle is warm." });
  assert.match(colon.text, /^Summary\n/);
  assert.deepEqual(
    colon.text.split("\n").filter((l) => l.startsWith("- ")),
    ["- The bench is tidy.", "- The cables are labeled.", "- The kettle is warm."]
  );
  const lines = await demo.chat({ prompt: "Summarize:\nThe launch is Friday. Testing starts Monday. Tickets go live Tuesday." });
  assert.match(lines.text, /^Summary\n/);
  assert.ok(lines.text.includes("- The launch is Friday."));
  assert.ok(!lines.text.includes("No text was provided"));

  // A request written as the closing line after the notes keeps working too.
  const closing = await demo.chat({ prompt: "The kitchen is over budget. The tiles arrived late.\nSummarize the notes above." });
  assert.match(closing.text, /^Summary\n/);
  assert.ok(closing.text.includes("- The kitchen is over budget."));
  assert.ok(closing.text.includes("- The tiles arrived late."));
  assert.ok(!closing.text.includes("above."));
});

test("chat question answers skip filler contractions when picking keywords", async () => {
  const res = await demo.chat({ prompt: "Explain event loops like I'm five." });
  assert.match(res.text, /^Your question touches on event and loops, /);
  const opening = res.text.split("\n")[0];
  assert.ok(!/\bi'm\b/i.test(opening));
  assert.ok(!/\bfive\b/i.test(opening));
  assert.equal(res.text.split(DEMO_NOTE).length - 1, 1);

  const other = await demo.chat({ prompt: "How do I keep a sourdough starter healthy if I'm away?" });
  assert.match(other.text, /^Your question touches on /);
  assert.ok(other.text.includes("sourdough"));
  assert.ok(other.text.includes("starter"));
  assert.ok(other.text.includes("healthy"));
  assert.ok(!/\bi'm\b/i.test(other.text.split("\n")[0]));
  assert.equal(other.text.split(DEMO_NOTE).length - 1, 1);
});

test("chat recognises system prompts that ask to turn or rewrite a message into a reply", async () => {
  const prompt = "The heater is broken again. Please fix it.";
  for (const system of [
    "Turn this message into a polite reply.",
    "Rewrite the customer's note as a short reply.",
    "Transform the email into a calm, helpful reply.",
    "Convert this complaint into a reply for the customer.",
    "Rephrase the message into two friendly replies.",
  ]) {
    const res = await demo.chat({ system, prompt });
    assert.match(res.text, /^Draft reply\n/, system);
    assert.ok(res.text.includes('"The heater is broken again."'), system);
    assert.equal(res.text.match(/built-in demo engine/gi).length, 1, system);
    assert.equal((await demo.chat({ system, prompt })).text, res.text, `deterministic for: ${system}`);
  }

  // Turning notes into something that is not a reply stays in the generic branch.
  const other = await demo.chat({ system: "Turn these notes into a short announcement.", prompt: "The studio opens at nine on Monday." });
  assert.match(other.text, /^Here is a short, structured take/);
  assert.ok(!other.text.startsWith("Draft reply"));
});

test("chat question answers skip answer and answers as filler keywords", async () => {
  const res = await demo.chat({ prompt: "How do I make a local LLM answer faster on a laptop?" });
  assert.match(res.text, /^Your question touches on local, llm, faster, and laptop, /);
  assert.ok(!/\banswers?\b/i.test(res.text.split("touches on ")[1].split(", and the short answer")[0]));
  assert.equal(res.text.split(DEMO_NOTE).length - 1, 1);
  assert.equal((await demo.chat({ prompt: "How do I make a local LLM answer faster on a laptop?" })).text, res.text);

  const other = await demo.chat({ prompt: "How can I answer customer emails faster?" });
  assert.match(other.text, /^Your question touches on customer, emails, and faster, /);
  assert.ok(!/\banswers?\b/i.test(other.text.split("touches on ")[1].split(", and the short answer")[0]));
});

test("chat action items drop a leading greeting from the extracted task", async () => {
  const res = await demo.chat({
    prompt:
      "Can you list the action items from this email?\n" +
      "Hi team, I will send the slides by Friday. Priya should book the room. Bob must confirm the caterer. Thanks!",
  });
  assert.match(res.text, /^Action items\n1\. I will send the slides by Friday\.\n2\. Priya should book the room\.\n3\. Bob must confirm the caterer\./);
  assert.ok(!res.text.includes("Hi team"));

  const bullet = await demo.chat({
    prompt: "Action items:\n- Hi Sam, please send the deck by Friday\n- Hello kitty stickers should be ordered\n- Good morning team, we must review the budget tomorrow",
  });
  assert.ok(bullet.text.includes("1. Please send the deck by Friday"));
  assert.ok(bullet.text.includes("2. Hello kitty stickers should be ordered"), "text without a greeting comma is untouched");
  assert.ok(bullet.text.includes("3. We must review the budget tomorrow"));
  assert.equal((await demo.chat({ prompt: "Action items:\n- Hi Sam, please send the deck by Friday" })).text.split("\n")[1], "1. Please send the deck by Friday");
});

test("chat question answers adapt their thoughts to comparison and factual questions", async () => {
  const compare = await demo.chat({ prompt: "What is the difference between a router and a modem?" });
  assert.match(compare.text, /^Your question touches on router and modem, /);
  const firstLine = compare.text.split("\n")[0];
  assert.ok(firstLine.includes("Since this is a comparison, judge router and modem against the same few criteria"), firstLine);
  assert.ok(!/\b(?:difference|between|versus)\b/i.test(firstLine), "comparison filler stays out of the opening");
  assert.ok(compare.text.includes("- Router: note what it is best at"));
  assert.ok(compare.text.includes("weigh router and modem against each point"));
  assert.ok(!compare.text.includes("A useful way to approach it"));
  assert.equal(compare.text.split(DEMO_NOTE).length - 1, 1);
  assert.equal((await demo.chat({ prompt: "What is the difference between a router and a modem?" })).text, compare.text);

  const why = await demo.chat({ prompt: "Why is the sky blue?" });
  assert.match(why.text, /^Your question touches on sky and blue, /);
  assert.ok(why.text.includes("This reads as a factual prompt"));
  assert.ok(why.text.includes("explain sky step by step"));
  assert.ok(why.text.includes("- Blue: the detail or everyday example"));
  assert.ok(!why.text.includes("A useful way to approach it"));
  assert.equal(why.text.split(DEMO_NOTE).length - 1, 1);

  const mechanism = await demo.chat({ prompt: "How does a heat pump work?" });
  assert.ok(mechanism.text.includes("This reads as a factual prompt"));
  assert.ok(mechanism.text.includes("connect it to pump"));

  // Advice questions keep the goal-first structure even when they start with a question word.
  for (const prompt of [
    "How do I brew better pour-over coffee at home?",
    "How can I answer customer emails faster?",
    "What is a good way to keep patch cables tidy on a small bench?",
    "Is a heat pump worth it in winter?",
  ]) {
    const advice = await demo.chat({ prompt });
    assert.ok(advice.text.includes("A useful way to approach it is to name the goal first"), prompt);
    assert.ok(!advice.text.includes("This reads as a factual prompt"), prompt);
    assert.ok(!advice.text.includes("Since this is a comparison"), prompt);
    assert.equal(advice.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }
});

test("transcribe does not repeat a lone topic keyword when the filename gives just one", async () => {
  const res = await demo.transcribe({ file: { buffer: Buffer.alloc(96000), filename: "standup.ogg" } });
  assert.ok(res.text.includes('"Standup"'));
  assert.ok(!/"Standup"[^"]*\bstandup\b[^"]*\bstandup\b/i.test(res.text));
  assert.ok(res.text.includes('"Standup"'));
  assert.match(res.text, /(?:about|on) standup/);
  assert.match(res.text, /the next steps/);
  assert.ok((res.text.match(/\bstandup\b/gi) || []).length <= 2, "the topic is not echoed in every sentence");
  const again = await demo.transcribe({ file: { buffer: Buffer.alloc(96000), filename: "standup.ogg" } });
  assert.equal(again.text, res.text);
});

test("chat comparison answers compare the real subjects, not framing words", async () => {
  const db = await demo.chat({ prompt: "What are the main differences between SQLite and PostgreSQL for a small local app?" });
  const dbOpen = db.text.split("\n")[0];
  assert.match(dbOpen, /^Your question touches on sqlite, postgresql, small, and local, /);
  assert.ok(dbOpen.includes("judge sqlite and postgresql against the same few criteria"), dbOpen);
  assert.ok(!/\bmain\b/i.test(dbOpen), "framing word 'main' is not treated as a subject");
  assert.ok(db.text.includes("- Sqlite: note what it is best at"));
  assert.ok(db.text.includes("- Postgresql: ask the same two questions"));
  assert.equal(db.text.split(DEMO_NOTE).length - 1, 1);
  assert.equal((await demo.chat({ prompt: "What are the main differences between SQLite and PostgreSQL for a small local app?" })).text, db.text);

  const key = await demo.chat({ prompt: "What are the key differences between HTTP and HTTPS?" });
  assert.match(key.text.split("\n")[0], /^Your question touches on http and https, /);
  assert.ok(key.text.split("\n")[0].includes("judge http and https"));
  assert.ok(key.text.includes("- Http: note what it is best at"));
  assert.ok(key.text.includes("- Https: ask the same two questions"));

  const differ = await demo.chat({ prompt: "How do cats and dogs differ?" });
  const differOpen = differ.text.split("\n")[0];
  assert.match(differOpen, /^Your question touches on cats and dogs, /);
  assert.ok(differOpen.includes("judge cats and dogs against the same few criteria"));
  assert.ok(!/\bdiffer\b/i.test(differOpen), "the verb 'differ' is not treated as a subject");
  assert.ok(differ.text.includes("- Cats: note what it is best at"));
  assert.ok(differ.text.includes("- Dogs: ask the same two questions"));
  assert.equal(differ.text.split(DEMO_NOTE).length - 1, 1);
  assert.equal((await demo.chat({ prompt: "How do cats and dogs differ?" })).text, differ.text);
});

test("chat treats explain, describe and walk-me-through prompts as factual unless they ask how to do something", async () => {
  const factual = [
    ["Explain why the sky is blue in one paragraph.", /touches on sky and blue, /],
    ["Describe how a heat pump works.", /touches on heat and pump, /],
    ["Walk me through how TCP works.", /touches on tcp, /],
    ["Explain event loops like I'm five.", /touches on event and loops, /],
  ];
  for (const [prompt, opening] of factual) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, opening, prompt);
    assert.ok(res.text.includes("This reads as a factual prompt"), prompt);
    assert.ok(res.text.includes("a real model would explain"), prompt);
    assert.ok(!res.text.includes("A useful way to approach it"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }
  const tcpOpening = (await demo.chat({ prompt: "Walk me through how TCP works." })).text.split("\n")[0];
  assert.ok(!/\bwalk\b|\bthrough\b/i.test(tcpOpening), "lead-in words are not keywords");

  const howTo = await demo.chat({ prompt: "Explain how to make bread at home." });
  assert.ok(howTo.text.includes("A useful way to approach it is to name the goal first"), "how-to prompts stay advice");
  assert.ok(!howTo.text.includes("This reads as a factual prompt"));
  assert.equal(howTo.text.split(DEMO_NOTE).length - 1, 1);
});

test("chat keeps good-choice questions in the advice shape and drops near as filler", async () => {
  for (const prompt of [
    "What is a good subject line for a reply email?",
    "What is the best name for a small coffee shop?",
    "Where is a good place to eat near the station?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question touches on /, prompt);
    assert.ok(res.text.includes("A useful way to approach it is to name the goal first"), prompt);
    assert.ok(!res.text.includes("This reads as a factual prompt"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  const place = await demo.chat({ prompt: "Where is a good place to eat near the station?" });
  assert.match(place.text.split("\n")[0], /^Your question touches on place, eat, and station, /);
  assert.ok(!/\bnear\b/i.test(place.text.split("\n")[0]), "near is filler, not a topic");
  assert.ok(!place.text.startsWith("Draft reply"));
});

// ---------------------------------------------------------------------------
// chat: declined system rules and imperative openings
// ---------------------------------------------------------------------------

test("chat honours system rules that decline action items or replies", async () => {
  const summarySystem = await demo.chat({
    system: "Do not extract action items. Summarize the notes instead.",
    prompt: "The bench is tidy. The lamp works.",
  });
  assert.match(summarySystem.text, /^Summary\n/);
  assert.ok(!summarySystem.text.startsWith("Action items"));

  const summaryFallback = await demo.chat({
    system: "Never draft a reply. Summarize the email instead.",
    prompt: "The lamp arrived broken. Please send a replacement.",
  });
  assert.match(summaryFallback.text, /^Summary\n/);
  assert.ok(!summaryFallback.text.startsWith("Draft reply"));

  const reply = await demo.chat({
    system: "You draft email replies. Do not mention action items or summarize.",
    prompt: "Subject: Late delivery\nHi, my lamp arrived three days late.",
  });
  assert.match(reply.text, /^Draft reply\n/);
  assert.ok(!reply.text.includes("Action items"));
  assert.ok(reply.text.includes("my lamp arrived three days late"));

  for (const [system, prompt, expected] of [
    ["Do not draft a reply to the customer. Summarize the message instead.", "My order arrived late.", /^Summary\n/],
    ["Never create a reply.\nJust list the action items.", "- Ana will send the deck by Friday", /^Action items\n1\. Ana will send the deck by Friday/],
    ["Reply with a short summary only. Never write replies to customers.", "The bench is tidy. The lamp works.", /^Summary\n/],
  ]) {
    const res = await demo.chat({ system, prompt });
    assert.match(res.text, expected, system);
    assert.equal((await demo.chat({ system, prompt })).text, res.text, `deterministic for: ${system}`);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
  }

  // A positive request before the decline inside one clause wins, and style rules do not cancel it.
  for (const system of [
    "You extract action items without inventing tasks that are not in the notes.",
    "Extract action items. Do not add tasks that are not in the notes.",
    "You draft clear replies to customers. Do not use bullet points in replies.",
  ]) {
    const res = await demo.chat({ system, prompt: "- Ana will send the deck by Friday\n- Bo should call the vendor" });
    const expected = /action items without/.test(system) || /^Extract/.test(system) ? /^Action items\n1\. Ana/ : /^Draft reply\n/;
    assert.match(res.text, expected, system);
  }
  const replyToNotes = await demo.chat({
    system: "You draft clear replies to customers. Do not use bullet points in replies.",
    prompt: "Hi, my lamp arrived broken.",
  });
  assert.match(replyToNotes.text, /^Draft reply\n/);
  assert.ok(replyToNotes.text.includes('"Hi, my lamp arrived broken."'));
  assert.equal(replyToNotes.text.split("built-in demo engine").length - 1, 1, "reply drafts mention the demo engine once");
});

test("chat reads imperative openings as instructions, not questions", async () => {
  const actions = await demo.chat({
    prompt: "Do not summarize the notes. Give me the action items instead.\n- Ana will send the deck by Friday\n- Bo should book the room",
  });
  assert.match(actions.text, /^Action items\n1\. Ana will send the deck by Friday\n2\. Bo should book the room/);
  assert.equal(actions.text.split("built-in demo engine").length - 1, 1);

  for (const prompt of [
    "Do the following: book the room, call Sam and send the invoice.\n- Ana will send the deck by Friday",
    "Have a look at these notes and tidy them up.\nThe bench is tidy.",
    "Don't summarize these notes, they are fine as they are.\nThe lamp works.",
  ]) {
    const res = await demo.chat({ prompt });
    assert.ok(!res.text.startsWith("Your question "), prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // Real yes/no questions that open with do/have still take the question branch.
  for (const prompt of ["Do you think we should ship on Friday?", "Have you tried restarting the engine?", "Did the standup move to Tuesday?"]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question /, prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }
});

test("chat live questions admit the demo cannot fetch current facts", async () => {
  const time = await demo.chat({ prompt: "What time is it in Tokyo right now?" });
  assert.match(time.text, /^Your question touches on time and tokyo, /);
  assert.ok(time.text.includes("This asks for live information, and the demo engine has no clock, weather feed or news access"));
  assert.ok(time.text.includes("cannot look up live details about time or tokyo for you"));
  assert.ok(time.text.includes("check a live source for current time information about tokyo"));
  assert.ok(!time.text.includes("A useful way to approach it"));
  assert.equal(time.text.split(DEMO_NOTE).length - 1, 1);
  assert.equal(time.text.split("built-in demo engine").length - 1, 1);
  assert.equal((await demo.chat({ prompt: "What time is it in Tokyo right now?" })).text, time.text);

  const weather = await demo.chat({ prompt: "What's the weather in Paris tomorrow?" });
  assert.match(weather.text, /^Your question touches on weather and paris, /);
  assert.ok(weather.text.includes("cannot look up live details about weather or paris"));
  assert.ok(!weather.text.includes("This reads as a factual prompt"));
  assert.equal(weather.text.split("built-in demo engine").length - 1, 1);

  for (const prompt of ["What's the latest news on the election?", "Will it rain tomorrow?", "What's the forecast for Friday?"]) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes("This asks for live information"), prompt);
    assert.match(res.text, /^Your question touches on /, prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }

  // A question with no topic keywords still gets neutral wording instead of "undefined".
  const bare = await demo.chat({ prompt: "What time is it?" });
  assert.ok(bare.text.includes("cannot look up live details about time for you"));
  assert.ok(bare.text.includes("- Time: check a live source"));
  assert.ok(bare.text.includes(DEMO_NOTE));

  // General questions about weather, forecasts or routines are not live lookups.
  const how = await demo.chat({ prompt: "How does weather forecasting work?" });
  assert.ok(how.text.includes("This reads as a factual prompt"));
  const habit = await demo.chat({ prompt: "What is a good way to start the morning?" });
  assert.ok(habit.text.includes("A useful way to approach it"));
});

test("chat reads 'is it better to X or Y' as a comparison and other better questions as advice", async () => {
  const choice = await demo.chat({ prompt: "Is it better to rent or buy a car?" });
  assert.match(choice.text, /^Your question touches on rent, buy, and car, /);
  assert.ok(choice.text.includes("Since this is a comparison, judge rent and buy a car against the same few criteria"));
  assert.ok(choice.text.includes("- Rent: note what it is best at"));
  assert.ok(choice.text.includes("- Buy a car: ask the same two questions"));
  assert.ok(choice.text.includes("- The trade-offs: decide which of those differences"));
  assert.ok(!choice.text.includes("This reads as a factual prompt"));
  assert.equal(choice.text.split(DEMO_NOTE).length - 1, 1);
  assert.equal((await demo.chat({ prompt: "Is it better to rent or buy a car?" })).text, choice.text);

  for (const prompt of ["Is it better to exercise in the morning?", "Would it be better to take the train?"]) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes("A useful way to approach it"), prompt);
    assert.ok(!res.text.includes("This reads as a factual prompt"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }

  // Other "is" questions stay factual and are untouched by the comparison rule.
  const fact = await demo.chat({ prompt: "Is water heavier than ice?" });
  assert.ok(fact.text.includes("This reads as a factual prompt"));
  assert.ok(!fact.text.includes("Since this is a comparison"));
});

test("chat reply instructions without a message address the recipient by name and keep the topic phrase", async () => {
  const named = await demo.chat({ prompt: "Write a reply to Dana about the launch delay" });
  assert.match(named.text, /^Draft reply\n/);
  assert.ok(named.text.includes("Hi Dana, thank you for the note about the launch delay — I have read it and want to give it a proper answer."));
  assert.ok(!/about dana/i.test(named.text));
  assert.ok(!named.text.includes("Write a reply"));
  const namedBody = named.text.split("\n\n")[1];
  assert.equal(namedBody.split(/(?<=[.!?])\s+/).filter(Boolean).length, 3);
  assert.equal((await demo.chat({ prompt: "Write a reply to Dana about the launch delay" })).text, named.text);

  const polite = await demo.chat({ prompt: "Write a short reply to Dana about the launch delay, please." });
  assert.equal(polite.text, named.text);

  const role = await demo.chat({ prompt: "Write a calm reply to my landlord about the broken heater." });
  assert.match(role.text, /^Draft reply\n/);
  assert.ok(role.text.includes("Dear landlord, thank you for the note about the broken heater — I have read it and want to give it a proper answer."));
  assert.ok(!role.text.includes("To my landlord"));
  assert.ok(!role.text.includes("Write a calm reply"));
  const roleBody = role.text.split("\n\n")[1];
  assert.equal(roleBody.split(/(?<=[.!?])\s+/).filter(Boolean).length, 3);

  const titled = await demo.chat({ prompt: "Help me write a reply to Dr. Patel regarding the test results and ask for a follow-up" });
  assert.match(titled.text, /^Draft reply\n/);
  assert.ok(titled.text.includes("Hi Dr. Patel, thank you for the note about the test results — I have read it and want to give it a proper answer."));
  assert.ok(!titled.text.includes("ask for a follow-up"));
  assert.ok(!titled.text.includes('"Patel regarding'));

  const initials = await demo.chat({ prompt: "Reply to J. Smith about the invoice." });
  assert.ok(initials.text.includes("Hi J. Smith, thank you for the note about the invoice — "));

  const bare = await demo.chat({ prompt: "Draft a reply to Sam" });
  assert.match(bare.text, /^Draft reply\n/);
  assert.ok(bare.text.includes("Hi Sam, thank you for your note — I have read it and want to give it a proper answer."));

  const generic = await demo.chat({ prompt: "Can you write a reply to the team?" });
  assert.match(generic.text, /^Draft reply\n/);
  assert.ok(generic.text.includes("Hi team, thank you for your note — "));
  assert.ok(!generic.text.includes("To the team"));
  assert.ok(!generic.text.includes("about team"));

  // Role recipients take a letter-style salutation instead of an address label: a group keeps
  // its wording after "Hi", any other role drops "my/the/a" and follows "Dear".
  const billing = await demo.chat({ prompt: "Draft a reply to the billing team about the late invoice." });
  assert.ok(billing.text.includes("Dear billing team, thank you for the note about the late invoice — "));
  const everyone = await demo.chat({ prompt: "Reply to everyone about the schedule change." });
  assert.ok(everyone.text.includes("Hi everyone, thank you for the note about the schedule change — "));
  const bareLandlord = await demo.chat({ prompt: "Reply to landlord about the broken heater." });
  assert.ok(bareLandlord.text.includes("Dear landlord, thank you for the note about the broken heater — "));
  const roleList = await demo.chat({ prompt: "Write a reply to the customer who complained about the late delivery" });
  assert.ok(roleList.text.includes("Dear customer, "));
  assert.ok(!roleList.text.includes("To the customer"));
  for (const prompt of ["Write a calm reply to my landlord about the broken heater.", "Can you write a reply to the team?", "Draft a polite reply to a client who is asking for a refund after 40 days"]) {
    const first = await demo.chat({ prompt });
    assert.equal((await demo.chat({ prompt })).text, first.text, `deterministic for: ${prompt}`);
    assert.ok(!/\bTo (?:my|the|a|our) /.test(first.text), `no address label for: ${prompt}`);
  }

  // Weird recipients and empty prompts still produce a calm, non-empty draft.
  for (const prompt of ["Write a reply to the customer who complained about the late delivery", "Write a reply", ""]) {
    const res = await demo.chat({ system: "You draft email replies.", prompt });
    assert.match(res.text, /^Draft reply\n/, prompt);
    assert.ok(res.text.split("\n\n")[1].length > 40, prompt);
    assert.ok(!/\bundefined\b|\bnull\b/.test(res.text), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
  }

  // A greeting or sign-off is not quoted as the gist even when the instruction names a recipient.
  const body = await demo.chat({ prompt: "Reply to Dr. Patel: Dr. Patel confirmed the clinic opens at nine. Please bring the form." });
  assert.ok(body.text.includes('"Dr. Patel confirmed the clinic opens at nine."'));
  assert.ok(!body.text.includes("Hi Dr. Patel"));
});

test("chat question keywords skip filler verbs like learn and set", async () => {
  const learn = await demo.chat({ prompt: "What is a good way to learn sourdough baking?" });
  assert.match(learn.text, /^Your question touches on sourdough and baking, /);
  assert.ok(!/touches on [^.]*\blearn\b/i.test(learn.text.split("\n")[0]));
  assert.ok(!learn.text.includes("- Learn:"));
  assert.equal(learn.text.split(DEMO_NOTE).length - 1, 1);

  const setUp = await demo.chat({ prompt: "How do I set up a local song engine?" });
  assert.match(setUp.text, /^Your question touches on local, song, and engine, /);
  assert.ok(!setUp.text.includes("- Set:"));
  assert.equal(setUp.text.split(DEMO_NOTE).length - 1, 1);

  const answer = await demo.chat({ prompt: "What is a good way to set up a quiet reading corner?" });
  assert.ok(!/touches on [^.]*\bset\b/i.test(answer.text.split("\n")[0]));
  assert.equal(answer.text.split(DEMO_NOTE).length - 1, 1);
});

test("chat question answers skip generic action verbs that open how-to advice", async () => {
  for (const [prompt, opening] of [
    ["How do I choose a laptop for photo editing?", /^Your question touches on laptop, photo, and editing, /],
    ["How should I start a small garden?", /^Your question touches on small and garden, /],
    ["How can I improve my sleep?", /^Your question touches on sleep, /],
    ["How do I avoid procrastination?", /^Your question touches on procrastination, /],
    ["How do I build a raised garden bed?", /^Your question touches on raised, garden, and bed, /],
    ["How do I fix a leaking tap?", /^Your question touches on leaking and tap, /],
    ["What should I cook for dinner?", /^Your question touches on dinner, /],
    ["How do I plan a weekend trip?", /^Your question touches on weekend and trip, /],
    ["How do I deal with a noisy neighbor?", /^Your question touches on noisy and neighbor, /],
    ["How do I get started with woodworking?", /^Your question touches on woodworking, /],
    ["What should I include in a business plan?", /^Your question touches on business and plan, /],
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, opening, prompt);
    assert.ok(res.text.includes("A useful way to approach it"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // A bare how-to verb leaves no topic words, so the answer falls back to neutral wording.
  const bare = await demo.chat({ prompt: "What should I cook?" });
  assert.match(bare.text, /^Your question is broad, /);
  assert.ok(!/\bcook\b/i.test(bare.text.split("\n")[0]));
  assert.ok(bare.text.includes("A useful way to approach it"));

  // Comparison subjects that happen to be action verbs keep their place.
  const rentBuy = await demo.chat({ prompt: "Is it better to rent or buy a car?" });
  assert.match(rentBuy.text, /^Your question touches on rent, buy, and car, /);
  assert.ok(rentBuy.text.includes("judge rent and buy a car against the same few criteria"));
});

test("chat keeps third-person factual questions factual when they contain action verbs", async () => {
  for (const [prompt, opening] of [
    ["When did the internet start?", /^Your question touches on internet and start, /],
    ["How do plants get water?", /^Your question touches on plants and water, /],
    ["How did the internet begin?", /^Your question touches on internet and begin, /],
    ["How do magnets make electricity?", /^Your question touches on magnets and electricity, /],
    ["Why does my phone get hot?", /^Your question touches on phone and hot, /],
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, opening, prompt);
    assert.ok(res.text.includes("This reads as a factual prompt"), prompt);
    assert.ok(!res.text.includes("A useful way to approach it"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // Questions framed around the asker keep the advice shape.
  for (const prompt of [
    "How do I get started with woodworking?",
    "How do I start a small garden?",
    "What is a simple way to plan my week?",
    "Where can I get good coffee beans in Leeds?",
    "What should I make with leftover rice?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes("A useful way to approach it is to name the goal first"), prompt);
    assert.ok(!res.text.includes("This reads as a factual prompt"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }
});

// ---------------------------------------------------------------------------
// chat: greetings and questions about the demo engine itself
// ---------------------------------------------------------------------------

test("chat introduces itself honestly for identity prompts about the demo engine", async () => {
  for (const prompt of [
    "Who are you?",
    "what are you",
    "What model are you?",
    "Are you a real AI?",
    "is this a real model?",
    "Are you a demo?",
    "Hi, who are you?",
    "Quick question: who are you?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(
      res.text,
      /^I'm the demo engine that ships inside jackfield: a small, rule-based simulator, not a real language model/,
      prompt
    );
    for (const id of ["demo-text-1", "demo-whisper-1", "demo-speech-1", "demo-canvas-1"]) {
      assert.ok(res.text.includes(id), `lists ${id} for: ${prompt}`);
    }
    assert.ok(res.text.includes(DEMO_NOTE), prompt);
    assert.equal((res.text.match(/built-in demo engine/gi) || []).length, 1, prompt);
    assert.ok(!res.text.startsWith("Your question"), prompt);
    assert.ok(!res.text.includes("[demo]"), prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }
});

test("chat lists its four simulated capabilities honestly when asked what it can do", async () => {
  for (const prompt of [
    "What can you do?",
    "what do you do",
    "How can you help me?",
    "What are you capable of?",
    "Hello, what can you do?",
    "Hey there, what can you do for me?",
    "help",
    "What can I ask you?",
    "What does this do?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Here is what the demo engine can do, and what each part really is:\n/, prompt);
    assert.equal(res.text.split("\n").filter((l) => l.startsWith("- ")).length, 4, prompt);
    for (const id of ["demo-text-1", "demo-whisper-1", "demo-speech-1", "demo-canvas-1"]) {
      assert.ok(res.text.includes(id), `lists ${id} for: ${prompt}`);
    }
    assert.ok(res.text.includes("does not listen to the audio"), prompt);
    assert.ok(res.text.includes("tone melody"), prompt);
    assert.ok(res.text.includes("abstract bars"), prompt);
    assert.ok(res.text.includes(DEMO_NOTE), prompt);
    assert.equal((res.text.match(/built-in demo engine/gi) || []).length, 1, prompt);
    assert.ok(!res.text.startsWith("Your question"), prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }
});

test("chat greets on a bare hello and still offers its honest demo answer", async () => {
  for (const prompt of ["Hi", "Hello!", "hey there", "Good morning", "hi there, hello!", "Hi Jackfield, hey there!"]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Hello! I'm the demo engine in jackfield: a rule-based simulator/, prompt);
    assert.ok(res.text.includes("action items"), prompt);
    assert.ok(res.text.includes(DEMO_NOTE), prompt);
    assert.equal((res.text.match(/built-in demo engine/gi) || []).length, 1, prompt);
    assert.ok(!res.text.startsWith("Your question"), prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }
});

test("chat small talk does not hijack real tasks, system instructions or notes that only open with a greeting", async () => {
  const summary = await demo.chat({ prompt: "Hi, can you summarize this: The launch is Friday. Testing starts Monday." });
  assert.match(summary.text, /^Summary\n/);
  assert.ok(summary.text.includes("- The launch is Friday."));

  const reply = await demo.chat({ prompt: "Hello, please draft a reply to Sam: Thanks for the update." });
  assert.match(reply.text, /^Draft reply\n/);
  assert.ok(reply.text.includes('"Thanks for the update."'));

  const actions = await demo.chat({ prompt: "Hey, extract action items:\n- Ana will send the deck by Friday" });
  assert.match(actions.text, /^Action items\n1\. Ana will send the deck by Friday/);

  const question = await demo.chat({ prompt: "Hi, how do I back up the data directory?" });
  assert.match(question.text, /^Your question touches on /);
  assert.ok(question.text.includes(DEMO_NOTE));

  const aboutDemo = await demo.chat({ prompt: "Can you help me understand how the demo engine works?" });
  assert.match(aboutDemo.text, /^Your question touches on demo and engine, /, "help inside a real question is not the bare help command");
  assert.ok(aboutDemo.text.includes(DEMO_NOTE));

  const longGreeting = await demo.chat({
    prompt: "Hello, I wanted to ask whether the shop opens on Monday because we are planning a trip.",
  });
  assert.match(longGreeting.text, /^Here is a short, structured take/);

  // System-level work instructions still win over small talk in the prompt.
  const systemReply = await demo.chat({ system: "You draft email replies.", prompt: "Hello" });
  assert.match(systemReply.text, /^Draft reply\n/);
  const systemSummary = await demo.chat({ system: "Summarize in bullets.", prompt: "Who are you?" });
  assert.match(systemSummary.text, /^Summary\n/);
  const systemActions = await demo.chat({ system: "Extract action items.", prompt: "Hi" });
  assert.match(systemActions.text, /^Action items\n/);
  assert.ok(systemActions.text.includes("No clear action items were found in the notes."));
});

// ---------------------------------------------------------------------------
// chat: contracted factual questions, manner reply prompts, named recipients
// ---------------------------------------------------------------------------

test("chat keeps contracted what's and how's questions in the factual shape unless they ask for advice", async () => {
  const boiling = await demo.chat({ prompt: "What's the boiling point of water?" });
  assert.match(boiling.text, /^Your question touches on boiling, point, and water, /);
  assert.ok(boiling.text.includes("This reads as a factual prompt"));
  assert.ok(boiling.text.includes("explain boiling step by step"));
  assert.ok(!boiling.text.includes("A useful way to approach it"));
  assert.equal(boiling.text.split(DEMO_NOTE).length - 1, 1);
  assert.equal((await demo.chat({ prompt: "What's the boiling point of water?" })).text, boiling.text);

  const who = await demo.chat({ prompt: "Who's Ada Lovelace?" });
  assert.match(who.text, /^Your question touches on ada and lovelace, /);
  assert.ok(who.text.includes("This reads as a factual prompt"));

  const where = await demo.chat({ prompt: "Where's the nearest pharmacy?" });
  assert.ok(where.text.includes("This reads as a factual prompt"));
  assert.match(where.text, /^Your question touches on nearest and pharmacy, /);

  // Advice and comparison shapes are unchanged by the contracted forms.
  for (const prompt of [
    "What's a good way to keep patch cables tidy on a small bench?",
    "What's the best way to learn sourdough baking?",
  ]) {
    const advice = await demo.chat({ prompt });
    assert.ok(advice.text.includes("A useful way to approach it is to name the goal first"), prompt);
    assert.ok(!advice.text.includes("This reads as a factual prompt"), prompt);
    assert.equal(advice.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }
  const diff = await demo.chat({ prompt: "What's the difference between a router and a modem?" });
  assert.ok(diff.text.includes("judge router and modem against the same few criteria"));
  const live = await demo.chat({ prompt: "What's the weather in Paris?" });
  assert.ok(live.text.includes("This asks for live information"));
});

test("chat drafts a reply for prompt-level reply instructions with a manner phrase", async () => {
  const friendly = await demo.chat({
    prompt: "Reply in a friendly tone to this customer email: My order #4412 arrived with a cracked lid.",
  });
  assert.match(friendly.text, /^Draft reply\n/);
  assert.ok(friendly.text.includes('"My order #4412 arrived with a cracked lid."'));
  assert.ok(!friendly.text.includes("Reply in a friendly tone"));
  const friendlyBody = friendly.text.split("\n\n")[1];
  assert.equal((friendlyBody.match(/[.!?]["”']?(?=\s|$)/g) || []).length, 3);
  assert.equal(friendly.text.split("built-in demo engine").length - 1, 1);
  assert.equal(
    (await demo.chat({ prompt: "Reply in a friendly tone to this customer email: My order #4412 arrived with a cracked lid." })).text,
    friendly.text
  );

  const brief = await demo.chat({ prompt: "Reply briefly to this: The lamp arrived broken yesterday." });
  assert.match(brief.text, /^Draft reply\n/);
  assert.ok(brief.text.includes('"The lamp arrived broken yesterday."'));

  const calm = await demo.chat({ prompt: "Can you respond calmly to this note? The invoice total is wrong." });
  assert.match(calm.text, /^Draft reply\n/);
  assert.ok(calm.text.includes('"The invoice total is wrong."'));

  // A style-only instruction with nothing to reply to is still not a reply request.
  for (const prompt of ["Reply in plain language", "Reply in a friendly tone"]) {
    const res = await demo.chat({ prompt });
    assert.ok(!res.text.startsWith("Draft reply"), prompt);
    assert.ok(res.text.length > 20, prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
  }
});

test("chat reply drafts name the recipient when a participle clause follows the name", async () => {
  const thanks = await demo.chat({ prompt: "Draft an email to Sam thanking him for the quick turnaround." });
  assert.match(thanks.text, /^Draft reply\n/);
  assert.ok(thanks.text.includes("Hi Sam, thank you for your note — I have read it and want to give it a proper answer."));
  assert.ok(!/thanking/i.test(thanks.text));
  assert.ok(!thanks.text.includes("Sam thanking"));
  const body = thanks.text.split("\n\n")[1];
  assert.equal(body.split(/(?<=[.!?])\s+/).filter(Boolean).length, 3);
  assert.equal((await demo.chat({ prompt: "Draft an email to Sam thanking him for the quick turnaround." })).text, thanks.text);

  const quote = await demo.chat({ prompt: "Write an email to Priya asking for the updated quote." });
  assert.match(quote.text, /^Draft reply\n/);
  assert.ok(quote.text.includes("Hi Priya, thank you for your note — "));
  assert.ok(!/asking/i.test(quote.text));
});

test("chat reply drafts drop relative clauses from the recipient and greet a named person", async () => {
  const client = await demo.chat({ prompt: "Draft a polite reply to a client who is asking for a refund after 40 days" });
  assert.match(client.text, /^Draft reply\n/);
  assert.ok(client.text.includes("Dear client, thank you for your note — "));
  assert.ok(!/who is|asking/i.test(client.text));
  assert.ok(!client.text.includes("a client who"));

  const dana = await demo.chat({ prompt: "Draft a reply to Dana who is asking for an update on the invoice" });
  assert.ok(dana.text.includes("Hi Dana, thank you for your note — "));
  assert.ok(!/asking/i.test(dana.text));

  const sam = await demo.chat({ prompt: "Write a reply to Sam, who asked about the invoice" });
  assert.ok(sam.text.includes("Hi Sam, thank you for the note about the invoice — "));

  // A message that names a relative clause after the greeting still quotes its first sentence.
  const quoted = await demo.chat({ prompt: "Reply to a client who is asking for a refund after 40 days: The item never arrived." });
  assert.ok(quoted.text.includes('"The item never arrived."'));

  // Deterministic and honest like every other reply draft.
  assert.equal(
    (await demo.chat({ prompt: "Draft a polite reply to a client who is asking for a refund after 40 days" })).text,
    client.text
  );
  assert.equal(client.text.split("built-in demo engine").length - 1, 1);
});

test("chat treats a closing reply-manner line as the request even with closing punctuation", async () => {
  const parcel =
    "Email from a customer: The parcel arrived two days late and the box was crushed. Please advise.\nReply politely.";
  const res = await demo.chat({ prompt: parcel });
  assert.match(res.text, /^Draft reply\n/);
  assert.ok(res.text.includes('"Email from a customer: The parcel arrived two days late and the box was crushed."'));
  assert.ok(!res.text.includes("Reply politely"));
  const body = res.text.split("\n\n")[1];
  assert.equal((body.match(/[.!?]["'”’]?(?=\s|$)/g) || []).length, 3);
  assert.equal((await demo.chat({ prompt: parcel })).text, res.text);

  for (const prompt of [
    "The lamp arrived broken yesterday.\nReply briefly.",
    "The heater is still not working.\nRespond calmly!",
    "Thanks for the update.\nPlease reply directly.",
  ]) {
    const out = await demo.chat({ prompt });
    assert.match(out.text, /^Draft reply\n/, prompt);
    assert.ok(!out.text.includes("Gist:"), prompt);
  }

  // Tone-only lines without a closing punctuation mark keep their previous routing.
  const plain = await demo.chat({ prompt: "Reply in plain language" });
  assert.ok(!plain.text.startsWith("Draft reply"));
  assert.equal(plain.text.split("built-in demo engine").length - 1, 1);
});

test("chat extracts action items after a heading or request with inline content", async () => {
  for (const prompt of [
    "Please make a list of the action items from this: - Ana will send the deck\n- Bo should book the room",
    "Action items: - Ana will send the deck\n- Bo should book the room",
    "Here are the action items: - Ana will send the deck\n- Bo should book the room",
  ]) {
    const res = await demo.chat({ prompt });
    const numbered = res.text.split("\n").filter((l) => /^\d+\. /.test(l));
    assert.deepEqual(numbered, ["1. Ana will send the deck", "2. Bo should book the room"], prompt);
    assert.ok(!/Please make|Here are|Action items: -|Tasks: -/.test(res.text), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // A bare "Tasks:" heading with inline bullets, and inline numbered runs after a heading.
  const tasks = await demo.chat({ prompt: "Tasks: - send invoice\n- book venue" });
  const taskItems = tasks.text.split("\n").filter((l) => /^\d+\. /.test(l));
  assert.deepEqual(taskItems, ["1. send invoice", "2. book venue"]);
  assert.ok(!tasks.text.includes("Tasks:"));

  const inlineNumbers = await demo.chat({ prompt: "Action items: 1. Ana will send the deck 2. Bo should book the room" });
  const numbered = inlineNumbers.text.split("\n").filter((l) => /^\d+\. /.test(l));
  assert.deepEqual(numbered, ["1. Ana will send the deck", "2. Bo should book the room"]);
  assert.ok(!inlineNumbers.text.includes("deck 2."));

  // A request followed by colon and plain task sentences splits them cleanly too.
  const sentences = await demo.chat({
    prompt: "Please extract tasks from this: Ana will send the deck. Bo should book the room.",
  });
  const sentenceItems = sentences.text.split("\n").filter((l) => /^\d+\. /.test(l));
  assert.deepEqual(sentenceItems, ["1. Ana will send the deck.", "2. Bo should book the room."]);
  assert.ok(!sentences.text.includes("Please extract"));
});

test("chat recognises reply-to-a-person system rules without hijacking generic reply rules", async () => {
  for (const system of ["Reply to Sam", "Reply to Dana and Bo.", "You are a helpful assistant. Reply to Sam."]) {
    const res = await demo.chat({ system, prompt: "Thanks for the update." });
    assert.match(res.text, /^Draft reply\n/, system);
    assert.ok(res.text.includes('"Thanks for the update."'), system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
    assert.equal((await demo.chat({ system, prompt: "Thanks for the update." })).text, res.text, `deterministic for: ${system}`);
  }
  const styleOnly = await demo.chat({
    system: "Reply to the user's questions in a friendly tone.",
    prompt: "What is a patch panel?",
  });
  assert.match(styleOnly.text, /^Your question touches on /);
  assert.ok(!styleOnly.text.startsWith("Draft reply"));
  assert.equal(styleOnly.text.split("built-in demo engine").length - 1, 1);
});

test("chat recognises reply-writing roles and output rules in the system prompt", async () => {
  const prompt = "The lamp arrived broken.";
  for (const system of [
    "You are a reply-writing assistant.",
    "You are a reply-drafting helper.",
    "For every email, produce a reply.",
    "Output a short reply for each message.",
    "Your task is reply drafting.",
    "You answer customer emails with a short reply.",
    "Compose an answer to the customer's email.",
    "You are an email assistant who crafts responses.",
    "You are an inbox assistant who writes short answers.",
    "Draft a response to the customer's message.",
  ]) {
    const res = await demo.chat({ system, prompt });
    assert.match(res.text, /^Draft reply\n/, system);
    assert.ok(res.text.includes('"The lamp arrived broken."'), system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
    assert.equal((await demo.chat({ system, prompt })).text, res.text, `deterministic for: ${system}`);
  }

  // Tone and format rules, declined reply drafting and answer-only instructions stay out of the branch.
  for (const system of [
    "You are a helpful email assistant who replies in plain text.",
    "You are a support assistant. Return answers in plain language.",
    "Write answers to the user's questions clearly.",
    "Answer in short clear sentences.",
    "You summarize customer emails into short notes.",
  ]) {
    const res = await demo.chat({ system, prompt });
    assert.ok(!res.text.startsWith("Draft reply"), system);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, system);
  }

  const declined = await demo.chat({ system: "Never produce a reply. Summarize the email instead.", prompt });
  assert.match(declined.text, /^Summary\n/);
  assert.equal((await demo.chat({ system: "Never produce a reply. Summarize the email instead.", prompt })).text, declined.text);
});

test("chat treats 'is it worth doing' questions as advice rather than facts", async () => {
  for (const prompt of [
    "Is it worth buying a standing desk?",
    "Is it worth getting a second monitor?",
    "Is it worth upgrading to a new laptop this year?",
    "Is it worth switching to a standing desk?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question touches on /, prompt);
    assert.ok(!res.text.includes("reads as a factual prompt"), prompt);
    assert.ok(res.text.includes("A useful way to approach it"), prompt);
    assert.ok(res.text.includes(DEMO_NOTE), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }
});

test("chat drafts replies for prompt-level reply phrasings and never greets the email itself", async () => {
  const cases = [
    ["Turn this into a polite reply: The order is late and I am frustrated.", "The order is late and I am frustrated."],
    ["I need a reply to this email: The invoice total looks wrong.", "The invoice total looks wrong."],
    ["Give me a reply to this: Thanks for the update.", "Thanks for the update."],
    ["Answer this email for me: Could you confirm the meeting time?", "Could you confirm the meeting time?"],
  ];
  for (const [prompt, gist] of cases) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Draft reply\n/, prompt);
    assert.ok(res.text.includes(`"${gist}"`), prompt);
    assert.ok(!res.text.includes("To this"), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }
  for (const prompt of ["Can you reply to this message?", "Write a reply to this email.", "Draft a reply to the email below.", "Reply to this:"]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Draft reply\n\nThank you for your note/, prompt);
    assert.ok(!res.text.includes("To this"), prompt);
    assert.ok(!res.text.includes("To the email"), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
  }
  const possessive = await demo.chat({ prompt: "Reply to Sam's email." });
  assert.match(possessive.text, /^Draft reply\n\nHi Sam, thank you for your note/, "greets Sam, not Sam's email");
  const relative = await demo.chat({ prompt: "Can you help me write a reply to a customer whose order is late?" });
  assert.match(relative.text, /^Draft reply\n\nDear customer, thank you for your note/, "keeps the role recipient");
  const note = await demo.chat({ prompt: "Write a note about the meeting." });
  assert.ok(!note.text.startsWith("Draft reply"), "a plain note request is not a reply draft");
});

test("chat recognises provide-a-summary wording and key-points questions followed by notes", async () => {
  const provided = await demo.chat({
    prompt:
      "Please provide a brief summary of the text below:\nThe garden opened in spring. It has three beds of herbs and a small greenhouse. Volunteers water the plants every morning.",
  });
  assert.match(provided.text, /^Summary\n- The garden opened in spring\.\n- It has three beds of herbs and a small greenhouse\.\n- Volunteers water the plants every morning\.\n/);
  assert.equal(provided.text.split("built-in demo engine").length - 1, 1);
  assert.equal(
    (await demo.chat({ prompt: "Please provide a brief summary of the text below:\nThe garden opened in spring. It has three beds of herbs and a small greenhouse. Volunteers water the plants every morning." })).text,
    provided.text
  );

  const keyPoints = await demo.chat({
    prompt: "What are the key points of these notes?\nThe library closes early Friday.\nBooks can go in the drop box.\nIt reopens Saturday.",
  });
  assert.match(keyPoints.text, /^Summary\n- The library closes early Friday\.\n- Books can go in the drop box\.\n- It reopens Saturday\.\n/);
  assert.ok(!keyPoints.text.includes("Your question touches on"));
  assert.equal(keyPoints.text.split("built-in demo engine").length - 1, 1);

  const noNotes = await demo.chat({ prompt: "What are the key points of a good cover letter?" });
  assert.match(noNotes.text, /^Your question touches on /, "a question with no notes behind it stays a question");
  assert.ok(!noNotes.text.startsWith("Summary"));
  assert.equal(noNotes.text.split("built-in demo engine").length - 1, 1);
});

test("chat answers how-much and how-many facts factually and keeps asker-framed advice as advice", async () => {
  for (const prompt of [
    "How much does a Tesla cost?",
    "How many legs does a spider have?",
    "How far is the moon?",
    "How long does it take to boil an egg?",
    "How old is the universe?",
    "Can birds fly?",
    "Is my sourdough starter dead?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes("reads as a factual prompt"), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }
  const egg = await demo.chat({ prompt: "How long does it take to boil an egg?" });
  assert.match(egg.text, /^Your question touches on long, boil, and egg, /);
  for (const prompt of ["Can I freeze cooked rice?", "Can I start a business with no money?", "What is a good way to keep cables tidy?"]) {
    const res = await demo.chat({ prompt });
    assert.ok(!res.text.includes("reads as a factual prompt"), prompt);
    assert.ok(res.text.includes("A useful way to approach it"), prompt);
  }
});

test("chat classifies reply prompts with very long runs of spaces without slowing down", async () => {
  const prompt = "reply" + " ".repeat(20000) + "to Sam: Thanks for the update.";
  const started = Date.now();
  const res = await demo.chat({ prompt });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1500, `took ${elapsed} ms`);
  assert.match(res.text, /^Draft reply\n/);
  assert.ok(res.text.includes('"Thanks for the update."') || res.text.includes("Thanks for the update"));
  assert.equal(res.text.split("built-in demo engine").length - 1, 1);
});

test("chat comparison answers keep multi-word subjects together as whole phrases", async () => {
  const cases = [
    [
      "What is the difference between a hash map and a balanced tree?",
      ["judge hash map and balanced tree against the same few criteria", "- Hash map: note what it is best at", "- Balanced tree: ask the same two questions", "- The trade-offs: decide which of those differences", "weigh hash map and balanced tree against each point"],
    ],
    [
      "Compare a sourdough starter versus a poolish for pizza dough",
      ["judge sourdough starter and poolish against the same few criteria", "- Sourdough starter: note what it is best at", "- Poolish: ask the same two questions", "weigh sourdough starter and poolish against each point"],
    ],
    [
      "Which is better for a small team, Slack or Discord?",
      ["judge slack and discord against the same few criteria", "- Slack: note what it is best at", "- Discord: ask the same two questions"],
    ],
    [
      "What is better: React or Vue for a dashboard?",
      ["judge react and vue against the same few criteria", "- React: note what it is best at", "- Vue: ask the same two questions"],
    ],
    [
      "How does SQLite compare to PostgreSQL?",
      ["judge sqlite and postgresql against the same few criteria", "- Sqlite: note what it is best at", "- Postgresql: ask the same two questions"],
    ],
    [
      "How do cats differ from dogs?",
      ["judge cats and dogs against the same few criteria", "- Cats: note what it is best at", "- Dogs: ask the same two questions"],
    ],
    [
      "React vs Vue for a small app?",
      ["judge react and vue against the same few criteria", "- React: note what it is best at", "- Vue: ask the same two questions"],
    ],
  ];
  for (const [prompt, expected] of cases) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question touches on /, prompt);
    assert.ok(res.text.includes("Since this is a comparison"), prompt);
    for (const piece of expected) assert.ok(res.text.includes(piece), `${prompt} -> ${piece}\n${res.text}`);
    assert.ok(!/\b(?:difference|between|versus)\b/i.test(res.text.split("\n")[0]), prompt);
    assert.ok(!res.text.includes("A useful way to approach it"), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // The opening line still lists the loose keywords, so the multi-word sides are not lost.
  const hash = await demo.chat({ prompt: "What is the difference between a hash map and a balanced tree?" });
  assert.match(hash.text, /^Your question touches on hash, map, balanced, and tree, /);
  assert.ok(!hash.text.includes("judge hash and map"), "the two words of one subject are never split into two sides");
});

test("chat question keywords drop the filler word 'while'", async () => {
  const res = await demo.chat({ prompt: "How do I keep my sourdough starter alive while travelling?" });
  assert.match(res.text, /^Your question touches on sourdough, starter, alive, and travelling, /);
  assert.ok(!/\bwhile\b/i.test(res.text.split("\n")[0]), "the filler word is not listed as a topic");
  assert.equal(res.text.split("built-in demo engine").length - 1, 1);
});

test("chat factual questions keep factual fallback wording when keywords run out", async () => {
  // Two keywords: the third thought names the wider context, not a comparison trade-off.
  for (const prompt of ["How does a heat pump work?", "Why is the sky blue?"]) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes("This reads as a factual prompt"), prompt);
    assert.ok(res.text.includes("- The wider context: a common misconception worth ruling out."), prompt);
    assert.ok(res.text.includes("check the explanation against the wider context."), prompt);
    assert.ok(!res.text.includes("The trade-offs"), `${prompt} should not borrow comparison wording`);
    assert.ok(!res.text.includes("the main goal"), `${prompt} should not borrow advice wording`);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // One keyword: the second and third thoughts use factual fallbacks.
  const one = await demo.chat({ prompt: "What is photosynthesis?" });
  assert.ok(one.text.includes("This reads as a factual prompt"));
  assert.ok(one.text.includes("explain photosynthesis step by step"));
  assert.ok(one.text.includes("- A concrete example: the detail or everyday example that makes it click."));
  assert.ok(one.text.includes("connect it to a concrete example"));
  assert.ok(one.text.includes("- The wider context: a common misconception worth ruling out."));
  assert.ok(!one.text.includes("The trade-offs"));

  // No keywords at all ("What is it?"): still factual, still non-empty and honest.
  const none = await demo.chat({ prompt: "What is it?" });
  assert.match(none.text, /^Your question is broad, /);
  assert.ok(none.text.includes("This reads as a factual prompt"));
  assert.ok(none.text.includes("- The subject: the key idea to explain first, in one plain sentence."));
  assert.ok(none.text.includes("start from the subject, connect it to a concrete example, and check the explanation against the wider context."));
  assert.ok(!none.text.includes("The trade-offs"));
  assert.ok(!none.text.includes("the main goal"));
  assert.equal(none.text.split(DEMO_NOTE).length - 1, 1);

  // Comparison and advice fallbacks still read as themselves when no keywords are available.
  const compare = await demo.chat({ prompt: "Which is better?" });
  assert.ok(compare.text.includes("Since this is a comparison"));
  assert.ok(compare.text.includes("- The first option: note what it is best at, and where it falls short."));
  assert.ok(compare.text.includes("- The second option: ask the same two questions of the other side so the comparison stays fair."));
  assert.ok(compare.text.includes("- The trade-offs: decide which of those differences actually matters for your situation."));
  assert.ok(compare.text.includes("weigh the first option and the second option against each point"));

  const advice = await demo.chat({ prompt: "Should I?" });
  assert.ok(advice.text.includes("A useful way to approach it is to name the goal first"));
  assert.ok(advice.text.includes("- The main goal: decide what a good result looks like for this part before comparing options."));
  assert.ok(advice.text.includes("- The options in front of you: start with the simplest approach"));
  assert.ok(advice.text.includes("- The trade-offs: keep the real constraints"));
});

test("chat reads trade-off and pros-and-cons questions as comparisons between the named options", async () => {
  const cases = [
    [
      "What are the trade-offs between SQLite and PostgreSQL for a small internal tool?",
      [
        "Your question touches on sqlite, postgresql, small, and internal, ",
        "judge sqlite and postgresql against the same few criteria",
        "- Sqlite: note what it is best at",
        "- Postgresql: ask the same two questions",
      ],
    ],
    [
      "What are the pros and cons of Rust vs Go?",
      [
        "judge rust and go against the same few criteria",
        "- Rust: note what it is best at",
        "- Go: ask the same two questions",
        "- The trade-offs: decide which of those differences",
      ],
    ],
    [
      "What are the advantages and disadvantages of a monolith and microservices?",
      [
        "Your question touches on monolith and microservices, ",
        "judge monolith and microservices against the same few criteria",
        "- Monolith: note what it is best at",
        "- Microservices: ask the same two questions",
        "- The trade-offs: decide which of those differences",
      ],
    ],
    [
      "Trade-offs between buying and renting a house?",
      [
        "Your question touches on buying, renting, and house, ",
        "judge buying and renting a house against the same few criteria",
        "- Buying: note what it is best at",
        "- Renting a house: ask the same two questions",
      ],
    ],
    [
      "Compare the benefits and drawbacks of a heat pump or a gas boiler, please.",
      [
        "judge heat pump and gas boiler against the same few criteria",
      ],
    ],
  ];
  for (const [prompt, expected] of cases) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question touches on /, prompt);
    assert.ok(res.text.includes("Since this is a comparison"), prompt);
    for (const piece of expected) assert.ok(res.text.includes(piece), `${prompt} -> ${piece}\n${res.text}`);
    const opening = res.text.split("\n")[0];
    assert.ok(!/\b(?:trade-?offs?|pros|cons|advantages?|disadvantages?|benefits?|drawbacks?)\b/i.test(opening), `framing words are not subjects: ${opening}`);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // Open-ended questions about trade-offs or pros and cons of a single subject stay advice/factual,
  // not comparisons: there are no two named sides to weigh.
  for (const prompt of [
    "What are the trade-offs of working from home?",
    "What are the pros and cons of remote work?",
    "Should I weigh the pros and cons before choosing a laptop?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.ok(!res.text.includes("Since this is a comparison"), `${prompt}\n${res.text}`);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }
  const single = await demo.chat({ prompt: "What are the trade-offs of working from home?" });
  assert.ok(!/\btrade-?offs?\b/i.test(single.text.split("\n")[0]), "trade-offs is framing, not a topic keyword");
});

test("chat reads choice questions as comparisons between the named options", async () => {
  const cases = [
    [
      "Should I learn Rust or Go?",
      [
        "judge rust and go against the same few criteria",
        "- Rust: note what it is best at",
        "- Go: ask the same two questions",
        "- The trade-offs: decide which of those differences",
        "weigh rust and go against each point",
      ],
    ],
    [
      "Should I choose a laptop or a tablet for photo editing?",
      [
        "judge laptop and tablet against the same few criteria",
        "- Laptop: note what it is best at",
        "- Tablet: ask the same two questions",
        "- Photo: decide which of those differences",
        "weigh laptop and tablet against each point",
      ],
    ],
    [
      "How do I choose between a laptop and a tablet?",
      [
        "judge laptop and tablet against the same few criteria",
        "- Laptop: note what it is best at",
        "- Tablet: ask the same two questions",
        "- The trade-offs: decide which of those differences",
      ],
    ],
    [
      "Which should I pick, Rust or Go?",
      [
        "judge rust and go against the same few criteria",
        "- Rust: note what it is best at",
        "- Go: ask the same two questions",
      ],
    ],
    [
      "Should we hire a designer or an agency, please?",
      [
        "judge designer and agency against the same few criteria",
        "- Designer: note what it is best at",
        "- Agency: ask the same two questions",
        "- The trade-offs: decide which of those differences",
      ],
    ],
    [
      "How do I decide between a monolith and microservices?",
      [
        "judge monolith and microservices against the same few criteria",
        "- Monolith: note what it is best at",
        "- Microservices: ask the same two questions",
      ],
    ],
    [
      "Should I buy or rent a car?",
      [
        "judge buy and rent against the same few criteria",
        "- Buy: note what it is best at",
        "- Rent: ask the same two questions",
        "- Car: decide which of those differences",
      ],
    ],
    [
      "Torn between renovating the kitchen and moving house?",
      [
        "judge renovating the kitchen and moving house against the same few criteria",
        "- Renovating the kitchen: note what it is best at",
        "- Moving house: ask the same two questions",
        "- The trade-offs: decide which of those differences",
      ],
    ],
  ];
  for (const [prompt, expected] of cases) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Your question touches on /, prompt);
    assert.ok(res.text.includes("Since this is a comparison"), prompt);
    for (const piece of expected) assert.ok(res.text.includes(piece), `${prompt} -> ${piece}\n${res.text}`);
    assert.ok(!/\b(?:between|versus|vs)\b/i.test(res.text.split("\n")[0]), prompt);
    assert.ok(!res.text.includes("A useful way to approach it"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // The verbs that name the act of deciding do not leak into the opening topics.
  const designer = await demo.chat({ prompt: "Should we hire a designer or an agency, please?" });
  assert.match(designer.text, /^Your question touches on designer and agency, /);
  assert.ok(!/\b(?:hire|please|between)\b/i.test(designer.text.split("\n")[0]));

  const choose = await demo.chat({ prompt: "How do I choose between a laptop and a tablet?" });
  assert.match(choose.text, /^Your question touches on laptop and tablet, /);
  assert.ok(!/\b(?:choose|between)\b/i.test(choose.text.split("\n")[0]));

  // An "or" clause that asks something else, an open choice and a single-item question stay advice.
  for (const prompt of [
    "Should I use the API or is there a CLI?",
    "Should I stay or should I go?",
    "How do I choose a laptop for photo editing?",
  ]) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes("A useful way to approach it is to name the goal first"), `${prompt}\n${res.text}`);
    assert.ok(!res.text.includes("Since this is a comparison"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }
});

test("chat does not mistake punctuation-only prompts for a greeting", async () => {
  const note = "This answer comes from the built-in demo engine. Add a real engine in Engines to get real answers.";
  const ask = await demo.chat({ prompt: "?" });
  assert.match(ask.text, /^Your question is broad, /);
  assert.ok(ask.text.includes(note));
  assert.ok(!ask.text.includes("Hello! I'm the demo engine"));
  assert.equal(ask.text.split(note).length - 1, 1);

  for (const prompt of ["...", "!!!", "—", "…"]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Here is a short, structured take on what you shared\./, prompt);
    assert.ok(res.text.includes("built-in demo engine"), prompt);
    assert.ok(!res.text.includes("Hello! I'm the demo engine"), prompt);
    assert.ok(res.text.trim().length > 40, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // A greeting with trailing punctuation or dots is still a greeting.
  for (const prompt of ["Hi!", "Hello...", "hey there!!"]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^Hello! I'm the demo engine in jackfield/, prompt);
  }
});

test("chat answers plain capital questions from its short fixed list and leaves the rest to the factual shape", async () => {
  const cases = [
    ["What is the capital of France?", "Paris is the capital of France", "Country: France", "Capital: Paris"],
    ["What's the capital of Japan?", "Tokyo is the capital of Japan", "Country: Japan", "Capital: Tokyo"],
    [
      "Quick question:\nWhich city is the capital of Australia?",
      "Canberra is the capital of Australia",
      "Country: Australia",
      "Capital: Canberra",
    ],
    [
      "Tell me the capital of the United States.",
      "Washington, D.C. is the capital of the United States",
      "Country: the United States",
      "Capital: Washington, D.C.",
    ],
    ["Name the capital city of Germany.", "Berlin is the capital of Germany", "Country: Germany", "Capital: Berlin"],
    ["What is France's capital?", "Paris is the capital of France", "Country: France", "Capital: Paris"],
  ];
  for (const [prompt, opening, countryLine, capitalLine] of cases) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.startsWith(opening), `${prompt}\n${res.text}`);
    assert.ok(res.text.includes(`- ${countryLine}`), prompt);
    assert.ok(res.text.includes(`- ${capitalLine}`), prompt);
    assert.ok(res.text.includes("rule-based lookup, not a language model"), prompt);
    assert.ok(res.text.endsWith(DEMO_NOTE), prompt);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // Unknown places and requests that only mention a capital keep their regular shape.
  for (const [prompt, expected] of [
    ["What is the capital of Atlantis?", "This reads as a factual prompt"],
    ["What is the capital of France's wine region?", "This reads as a factual prompt"],
    ["Write a poem about the capital of France", "Here is a short, structured take on what you shared."],
  ]) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes(expected), `${prompt}\n${res.text}`);
    assert.equal(res.text.split("built-in demo engine").length - 1, 1, prompt);
  }
  const unknown = await demo.chat({ prompt: "What is the capital of Atlantis?" });
  assert.ok(!unknown.text.includes("rule-based lookup"), "unknown countries are never guessed");
});

test("chat factual questions open with a straight-answer line instead of advice wording", async () => {
  for (const [prompt, opening] of [
    ["What is the boiling point of water?", /^Your question touches on boiling, point, and water, and a straight answer starts with the key detail itself\./],
    ["Why is the sky blue?", /^Your question touches on sky and blue, and a straight answer starts with the key detail itself\./],
    ["How does a heat pump work?", /^Your question touches on heat and pump, and a straight answer starts with the key detail itself\./],
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, opening, prompt);
    assert.ok(res.text.includes("This reads as a factual prompt, so a real model would explain"), prompt);
    assert.ok(!res.text.includes("it depends on what you want the outcome to be"), prompt);
    assert.ok(!res.text.includes("short answer depends on the detail itself"), prompt);
    assert.ok(res.text.includes("A useful way to approach it") === false, prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for: ${prompt}`);
  }

  // A factual question with no usable keywords keeps the same straight-answer opening.
  const broad = await demo.chat({ prompt: "How does it work?" });
  assert.match(broad.text, /^Your question is broad, and a straight answer starts with the key detail itself\./);
  assert.ok(broad.text.includes("This reads as a factual prompt"));
  assert.ok(broad.text.includes("- The subject:"));
  assert.equal(broad.text.split(DEMO_NOTE).length - 1, 1);

  // Advice, comparison and live questions keep their original opening line.
  for (const prompt of ["How do I back up my data?", "Should I learn Rust or Go?", "What time is it in Tokyo right now?"]) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes("and the short answer is that it depends on what you want the outcome to be."), prompt);
    assert.ok(!res.text.includes("and a straight answer starts with the key detail itself."), prompt);
  }
});

test("chat extracts action items from pasted notes that end with an embedded question", async () => {
  const notes =
    "Notes from standup: Maya will finish the API docs. Arjun needs to review the PR. " +
    "Should we move the release to next week? Owner: Priya.";
  const res = await demo.chat({ model: "demo-text-1", prompt: notes });
  assert.match(res.text, /^Action items\n/);
  assert.ok(res.text.includes("1. Maya will finish the API docs."), "source label is dropped from the first item");
  assert.ok(res.text.includes("2. Arjun needs to review the PR."));
  assert.ok(res.text.includes("3. Owner: Priya."));
  assert.ok(!res.text.includes("Should we move the release"), "the embedded question is not listed as a task");
  assert.equal((await demo.chat({ model: "demo-text-1", prompt: notes })).text, res.text, "deterministic");

  const inline = await demo.chat({
    prompt: "Quick notes: we need to order chairs by Friday. Jonas should call the bank tomorrow. Was lunch provided?",
  });
  assert.match(inline.text, /^Action items\n/);
  assert.ok(inline.text.includes("1. we need to order chairs by Friday."));
  assert.ok(inline.text.includes("2. Jonas should call the bank tomorrow."));
  assert.ok(!inline.text.includes("Was lunch provided"));

  // A genuine question with only one task-like statement keeps the question answer.
  for (const prompt of [
    "I have a meeting tomorrow. Should I prepare slides?",
    "Should we move the release to next week?",
    "Our team met on Tuesday. The weather was nice. What should we do next?",
  ]) {
    const answer = await demo.chat({ prompt });
    assert.match(answer.text, /^Your question/, prompt);
    assert.equal(answer.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }
});

test("chat answers plain arithmetic questions exactly and leaves word problems to the question shape", async () => {
  const simple = await demo.chat({ prompt: "What is 17 * 23?" });
  assert.ok(simple.text.includes("17 * 23 = 391"));
  assert.ok(simple.text.includes("- Expression: 17 * 23"));
  assert.ok(simple.text.includes("- Result: 391"));
  assert.ok(simple.text.includes("rule-based calculation, not a language model"));
  assert.equal(simple.text.split(DEMO_NOTE).length - 1, 1, "honest demo note appears once");
  assert.equal((await demo.chat({ prompt: "What is 17 * 23?" })).text, simple.text, "deterministic");

  const cases = [
    ["Quick question: calculate (12 + 8) × 3?", "60"],
    ["What's 100 divided by 8?", "12.5"],
    ["What is 0.1 + 0.2?", "0.3"],
    ["What is 7 x 6?", "42"],
    ["what is -5 + 12?", "7"],
    ["What is 2 + 2?", "4"],
  ];
  for (const [prompt, expected] of cases) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes(`- Result: ${expected}`), `${prompt} → ${expected}: ${res.text}`);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
  }

  // Division by zero, malformed expressions and word problems stay on the regular question reply.
  for (const prompt of [
    "What is 5 / 0?",
    "What is 17 * 23 in binary?",
    "What is 6/2(1+2)?",
    "What is the speed of light in a vacuum?",
    "The estimate is 2 * 3 * 4 euros for the bench.",
  ]) {
    const res = await demo.chat({ prompt });
    assert.ok(!res.text.includes("- Result:"), prompt);
    assert.ok(res.text.length > 0, prompt);
  }
});

test("chat also answers imperative arithmetic requests without a question mark", async () => {
  const cases = [
    ["Compute 7 x 6", "7*6", "42"],
    ["Calculate (12 + 8) * 3", "(12 + 8) * 3", "60"],
    ["Please work out 100 divided by 8.", "100 / 8", "12.5"],
    ["Hey, evaluate 2 + 3 * 4", "2 + 3 * 4", "14"],
    ["Please calculate 19 - 4", "19 - 4", "15"],
    ["Can you compute 0.1 + 0.2?", "0.1 + 0.2", "0.3"],
    ["Compute 9 * 9 please.", "9 * 9", "81"],
  ];
  for (const [prompt, expr, expected] of cases) {
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes(`- Expression: ${expr}`), `${prompt} -> ${expr}: ${res.text}`);
    assert.ok(res.text.includes(`- Result: ${expected}`), `${prompt} -> ${expected}: ${res.text}`);
    assert.ok(res.text.includes("rule-based calculation, not a language model"), prompt);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for ${prompt}`);
  }

  // Imperatives that are not bare numbers keep their ordinary branches.
  for (const prompt of [
    "Compute 5 / 0",
    "Solve for x in 2x + 3 = 11",
    "Calculate the total budget for the launch",
    "Work out the kinks in the onboarding flow tomorrow",
    "Evaluate three vendor proposals for the new bench",
  ]) {
    const res = await demo.chat({ prompt });
    assert.ok(!res.text.includes("- Result:"), prompt);
    assert.ok(res.text.trim().length > 0, prompt);
  }
  const notes = await demo.chat({ prompt: "Calculate the shipping cost.\n- Priya will send the quote by Friday" });
  assert.match(notes.text, /^Here is a short, structured take/, "plain notes stay on the generic branch");
});

test("chat tells scripted jokes honestly instead of routing them to the advice shape", async () => {
  const generalJokes = [
    "Why did the scarecrow win an award? Because it was outstanding in its field.",
    "Why did the bicycle fall over? It was two-tired.",
    "What do you call a fake noodle? An impasta.",
    "Why did the math book look sad? It had too many problems.",
  ];
  for (const prompt of [
    "Tell me a joke",
    "Tell me a joke?",
    "Tell me another joke, please",
    "Can you tell me a short joke?",
    "Say something funny",
    "Make me laugh",
    "Know any good jokes?",
    "Have you got any good jokes?",
    "What is a good joke?",
    "Tell me a joke.",
  ]) {
    const res = await demo.chat({ prompt });
    assert.match(res.text, /^The demo engine keeps a small fixed list of jokes; here is one of them:\n\n/, prompt);
    assert.ok(generalJokes.some((joke) => res.text.includes(joke)), `${prompt}: ${res.text}`);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.ok(!res.text.includes("Your question touches on"), prompt);
    assert.ok(!res.text.includes("A useful way to approach it"), prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for ${prompt}`);
  }

  const cases = [
    "Tell me a joke about programmers",
    "Can you share a funny joke about software?",
    "Know any jokes about code?",
    ["Tell me a joke about cats", "Why did the cat sit on the computer? To keep an eye on the mouse."],
    ["Hi, tell me a joke about dogs", "Why did the dog sit in the shade? It didn't want to be a hot dog."],
    ["Have you got any good jokes about coffee?", "I told my coffee a joke. It didn't laugh, but it did perk up."],
    ["Make me laugh about meetings", "Why did the meeting go to therapy? It had too many unresolved issues."],
    ["What is a good joke about pizza?", "I wanted to tell a pizza joke. But it was too cheesy."],
  ];
  for (const entry of cases) {
    const [prompt, expected] = Array.isArray(entry)
      ? entry
      : [entry, "Why do programmers prefer dark mode? Because light attracts bugs."];
    const res = await demo.chat({ prompt });
    assert.ok(res.text.includes(expected), `${prompt}: ${res.text}`);
    assert.equal(res.text.split(DEMO_NOTE).length - 1, 1, prompt);
    assert.equal((await demo.chat({ prompt })).text, res.text, `deterministic for ${prompt}`);
  }

  // A topic outside the fixed list is admitted rather than invented, then a general joke follows.
  const unknown = await demo.chat({ prompt: "Tell me a joke about volcanoes" });
  assert.ok(
    unknown.text.includes("I don't have a scripted joke about volcanoes in my fixed list, so here is a general one instead."),
    unknown.text
  );
  assert.ok(generalJokes.some((joke) => unknown.text.includes(joke)), unknown.text);
  assert.equal(unknown.text.split(DEMO_NOTE).length - 1, 1);

  // Real tasks still win over a joke request, and a question that mentions jokes stays a question.
  const tasks = await demo.chat({ prompt: "Tell me a joke about the launch then extract action items: - Ana will send the deck" });
  assert.match(tasks.text, /^Action items\n1\. Ana will send the deck/);
  const tool = await demo.chat({ prompt: "What is a good joke tool for a small team?" });
  assert.match(tool.text, /^Your question touches on/);
  assert.ok(!tool.text.includes("fixed list of jokes"));
});
