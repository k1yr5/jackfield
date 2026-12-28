# Demo mode

`--demo` lets jackfield run every pipeline on any machine without a single model installed. It
swaps the real engine adapters for **simulated engines** built into the same file.

The demo engines are **not models**. They do not load weights, do not understand language, do not
listen to audio and do not diffuse images. They are small, deterministic, rule-based simulators
that let you try the workbench, the pipeline editor, the runner, the API and the artifact viewer
end to end. Everything they return is honest about that:

- **Text** comes from a fixed set of heuristics (see below), not from a language model.
- **Speech** is a short, gentle tone melody written as a real 16-bit PCM WAV file. It is not a
  voice reading your text.
- **Transcripts** are scripted paragraphs built from the uploaded filename and byte length. No
  audio is analyzed.
- **Images** are flat vector posters (SVG) composed from a hash of the prompt and seed. They are
  not diffusion output and contain no lettering, only abstract bars.

Every method is pure and deterministic: the same input always produces the same bytes. Nothing in
demo mode touches the network.

## How `--demo` works

```
node jackfield.js --demo
node src/cli.js --demo --port 4340 --data ./my-demo-data
```

- The CLI starts jackfield in demo mode (the banner shows `mode  demo (simulated engines)`).
- A single engine named **Demo engines** (kind `demo`, always online) is seeded on first start.
  It exposes four models, one per capability:

  | Capability | Model id | Display name | What it returns |
  | --- | --- | --- | --- |
  | `llm` | `demo-text-1` | Demo Text | rule-based text replies |
  | `stt` | `demo-whisper-1` | Demo Ears | scripted transcript from the filename |
  | `tts` | `demo-speech-1` | Demo Voice | playable WAV tone melody |
  | `image` | `demo-canvas-1` | Demo Canvas | flat SVG poster |

- The runner sends every `llm`, `stt`, `tts` and `image` step to the built-in adapters; no real
  engine is contacted, even if real engines are registered. `template` and `output` steps work
  exactly as they do in live mode.
- Artifacts are real files: the WAV plays in the run view and the SVG renders as an image.
- `--data <dir>` chooses where the SQLite database and artifacts live (default `./jackfield-data`).
  For a throwaway session point it at a temp directory and delete it afterwards.
- The same simulated engines back the test suite and the documentation screenshots, so they never
  depend on a GPU or a running model server.

To leave demo mode, restart without `--demo`. Live mode uses the engines you register under
**Engines**.

## What each demo engine simulates

The adapter is created with `require("./src/demo.js").createDemo()` and exposes the same async
method names as the real adapters.

### `listModels(capability)`

Returns `[{ id, name }]` for `llm`, `stt`, `tts` or `image` (case and surrounding spaces are
ignored). With no argument (or `demo` / `all`) it returns all four models. Unknown capabilities,
including object member names such as `constructor` or `__proto__`, return an empty list rather
than throwing.

### `chat({ model, system, prompt, temperature, maxTokens }) → { text, model }`

The demo text engine inspects the system prompt and the prompt, in this order:

1. **Action items** — if the system prompt or prompt asks for action items, tasks or a to-do list,
   it answers with an `Action items` heading and a numbered list (at most six). Items are lines
   that start with `-`, `*`, a number (`1.`, `1)` or even `1.Send` without a space; decimal
   numbers like `3.5 hours` are not markers) or `TODO`, plus sentences containing cues such as `will`,
   `need to`, `should`, `must`, `by Friday`, `tomorrow`, `next week` or `owner`. Questions,
   marker-only placeholder lines such as `- - -`, `* ...` or `1. 7`, and duplicates are dropped,
   and items are kept to at most six. If nothing matches it says
   `No clear action items were found in the notes.` A question that only mentions a to-do list,
   task list or action items in passing ("How do I write a good to-do list?", "How do I track
   action items in a small team?", "What are the best action item tools?") is answered as a
   question. Direct asks ("What are the action items?", "Can you list action items from these
   notes?", "Could you extract key tasks?", "Which tasks are still open?", "Do we have any
   action items?", a bare heading like "Action items?" or "Tasks from Friday?" followed by notes)
   and notes opening with a non-question heading plus task lines still extract. A heading or
   request whose content starts on the same line after a colon works the same way:
   `Please make a list of the action items from this: - Ana will send the deck` (with more bullets
   below), `Action items: - Ana will send the deck`, a bare `Tasks:` heading followed by bullets,
   and an inline numbered run such as `Action items: 1. Ana will send the deck 2. Bo should book
   the room` all extract only the items after the colon. Markdown
   emphasis and inline code markers are dropped from each item (`- **Send the invoice** by
   Friday` → `Send the invoice by Friday`, `- [ ] Book the venue` → `Book the venue`) and
   markdown headings such as `## Standup` are skipped. A greeting addressed to a reader at the
   start of a task sentence (`Hi team, I will send the slides by Friday.`) is dropped and the task
   starts with a capital (`I will send the slides by Friday.`); text without that greeting comma
   (`Hello kitty stickers should be ordered`) is left alone. A leading source label on an item
   (`Notes from standup: Maya will finish the API docs.`, `Quick notes: we need to order chairs by
   Friday.`) is dropped so the task reads on its own. Pasted notes that do not ask for anything
   explicitly but open with a statement and carry at least two plain task sentences, even when a
   question is mixed in (`Notes from standup: Maya will finish the API docs. Arjun needs to review
   the PR. Should we move the release to next week? Owner: Priya.`), are treated as notes and get
   the extracted list; a real question with at most one task-like sentence still gets a question
   answer.
2. **Draft reply** — if the system prompt describes reply drafting ("You draft email replies",
   "You reply to customer emails", "Write a calm reply to the message", "Turn this message into a
   polite reply", "Rewrite the customer's note as a short reply", "You are a reply-writing
   assistant", "Your task is reply drafting", "For every email, produce a reply", "You answer
   customer emails with a short reply", "Compose an answer to the customer's email", "You are an
   email assistant who crafts responses", or names a person to reply to such as "Reply to Sam" or
   "Reply to Dana and Bo"), or the prompt itself
   asks for a reply, email or message ("Reply to Sam: …", "Write a short, calm reply to …",
   "Please draft an email to …", "Help me write a reply to …", "Reply in a friendly tone to this
   customer email: …", "Reply briefly to this: …", "Turn this into a polite reply: …", "I need a
   reply to this email: …", "Give me a reply to this: …", "Answer this email for me: …"), it drafts a calm three-sentence
   reply that quotes the first sentence of the message (closing it with punctuation if the
   source lacked it). Leading mail header lines (`Subject:`, `From:`, `To:`, `Date:` and
   similar) are skipped so the body is what gets quoted; when the prompt is only a subject
   line, its value is used as the gist. When the prompt is only an instruction, the reply
   reads the recipient and topic from it: "Write a reply to Dana about the launch delay" opens
   "Hi Dana, thank you for the note about the launch delay — …", "Reply to J. Smith about the
   invoice." opens "Hi J. Smith, …", a trailing participle clause is dropped so "Draft an email to
   Sam thanking him for the quick turnaround." opens "Hi Sam, …", a relative clause after the
   recipient is dropped the same way ("Draft a polite reply to a client who is asking for a
   refund after 40 days" opens "Dear client, …", "Draft a reply to Dana who is asking for an
   update" opens "Hi Dana, …"), and "Reply to Sam's email." greets Sam rather than "Sam's email".
   A role recipient takes a letter-style salutation instead of an address label: "my landlord",
   "the customer" and "a client" drop the leading "my/the/a" and open "Dear landlord, thank you
   for the note about the broken heater — …", "Dear billing team, …"). Short group words greet
   with "Hi" instead ("Hi team, thank you for your note — …", "Hi everyone, …"). A recipient that names the message itself ("this message", "the email below", "Reply
   to this:") is never greeted ("Thank you for your note — …"). A trailing request ("… and ask for a follow-up", ", please") is not part of the
   topic, and anything after "about"/"regarding" the recipient is never listed back as loose
   keywords. Abbreviations such as "Dr.", "Ms.", "e.g." and single-letter initials do not end a
   sentence, so "Dr. Patel confirmed …" stays one gist sentence. A request can also arrive as the closing line after the
   message ("The lamp arrived broken.\nDraft a reply to the customer."): the last line is treated
   as the instruction and the content above it is what gets quoted, including a closing line
   that only gives a manner, with or without a full stop ("…\nReply politely.", "…\nReply
   briefly.", "…\nRespond calmly!"). A greeting or sign-off that
   stands on its own line ("Hi Sam,", "Hello,", "Dear Priya,", "Good morning,", "Thanks,") is
   skipped, as is a greeting-only first sentence ("Hello Sam. Our team loved…" quotes "Our team
   loved…"), so the quoted gist is the first real sentence; a greeting inside a full sentence
   ("Hi, I ordered the lamp…") stays part of the quote. A bare instruction verb is not enough: "Write a
   haiku", "Give me ideas", "Make a packing list" or "Help me understand …" fall through to
   the question or generic branch below.
3. **Summary** — if the system prompt mentions summarize/summary/bullets, or the prompt asks
   for a summary ("Summarize…", "Create a summary of…", "Give me a quick summary of…",
   "Please provide a brief summary of…", "Help me summarize…", "I need a summary of…"), or asks
   "What are the key points of these notes?" with notes on the following lines, it answers with
   a `Summary` heading and
   exactly three short bullets taken from the first three sentences, padded with key terms or
   length notes for short inputs. A prompt that is only the instruction ("Give me a summary",
   "Can you summarize the key points of this article?", "Summarize the meeting notes please")
   has nothing to condense, so it is answered with the empty-input bullets instead of quoting
   the instruction back. The same applies when the bare instruction ends with a colon or names
   the document without supplying it ("Summarize:", "Summarize:⏎⏎", "Summarize the following:",
   "Please summarize the following:", "Summarize the text below:", "Summarize the key points of
   this article", "TL;DR:", "Summarize the meeting notes:"). A prompt that carries content after the instruction ("Summarize the
   bench is tidy", "Summarize this: …") is summarized normally. List markers (`- `, `1. `),
   checkboxes, emphasis markers and markdown headings are stripped before sentences are
   split, so a numbered list stays one bullet per item instead of turning `1.` into a bullet,
   and label lines such as `## Meeting`, `Meeting notes` or `Attendees: Ana, Bo` are skipped
   while real content remains (they only become a bullet when the input has nothing else), and
   an opening label sentence such as "Here are my meeting notes." is dropped when real points
   follow it. The request may also be the closing line after the notes ("…notes…\nPlease
   summarize."): the last line is the instruction and the content above it is summarized.
4. **Questions** — if the opening line of the prompt is a question (it contains `?`, or starts
   with a question word or "explain/compare/tell me"), it restates the prompt keywords, offers three
   structured thoughts and ends with the honest note: *"This answer comes from the built-in
   demo engine. Add a real engine in Engines to get real answers."* Lead-ins such as "Quick
   question:", "Question:" or "I have a question about X." are stripped first, so the rest of that
   line or the next line is what gets classified and shaped; "Quick question:\nHow do I back up
   the data directory" (no `?` needed) and "Question: Explain why the sky is blue." both reach the
   question branch, with factual lead-ins keeping the factual framing. A lead-in followed only by
   notes stays out of this branch. Only the opening line decides, so a block of notes that happens
   to mention a question later stays out of this branch. Imperative openings ("Do not summarize
   the notes. Give me the action items instead.",
   "Do the following: …", "Don't …", "Have a look at …") are instructions rather than questions,
   so the action-items, reply or generic branch handles them; real yes/no questions starting
   with do, does, did or have ("Do you think …?", "Have you tried …?", "Did the standup …?")
   still land here. Domain nouns such as `action`, `item`, `task` and `list` are kept as keywords
   rather than treated as filler, while comparison filler (`between`, `difference`, `versus`,
   `vs`), weak lead-ins (`way`, `keep`, `little`, `turn`, `new`, `actually`, `while`), filler verbs such as
   `answer`/`answers`, `learn`/`learning`, `set`/`setting` and common contractions (`i'm`, `you're`, `it's`, `don't`, `can't` and
   similar) are skipped so
   "What's the difference between HTTP and HTTPS?" answers about `http` and `https`, and "What
   is a good way to keep patch cables tidy on a small bench?" answers about `patch`, `cables`,
   `tidy` and `small`. When a how-to question opens with a generic action verb ("How do I
   choose a laptop…", "What should I cook for dinner?", "How do I fix a leaking tap?"), that
   first verb is skipped as filler so the keywords name the actual topic (`laptop`, `dinner`,
   `leaking` and `tap`); comparison subjects are left untouched.
   The three structured thoughts follow the shape of the opening line: a comparison ("difference
   between X and Y", "compare X vs Y", "how do X and Y differ", "how does X compare to Y",
   "which is better", "what is better: X or Y", "X vs Y", and choice questions such as "Should I
   learn Rust or Go?", "Should I buy or rent a car?", "How do I choose between X and Y?",
   "Which should I pick, X or Y?", "Torn between X and Y?") judges both
   sides against the same criteria ("judge sqlite and postgresql against the same few criteria").
   The two sides are kept as whole phrases, so multi-word subjects stay together, a trailing
   qualifier is dropped and a trailing "please"/"thanks" is trimmed: "What is the difference
   between a hash map and a balanced tree?" judges
   `hash map` and `balanced tree`, "Compare a sourdough starter versus a poolish for pizza
   dough" judges `sourdough starter` and `poolish`, "Is it better to rent or buy a car?" judges
   `rent` and `buy a car`, "Should I buy or rent a car?" judges `buy` and `rent`, "Should we
   hire a designer or an agency, please?" judges `designer` and `agency`, "Torn between
   renovating the kitchen and moving house?" judges `renovating the kitchen` and `moving
   house`, and "React vs Vue for a small app?" judges `react` and `vue`. Trade-off and
   pros-and-cons questions that name two sides are comparisons too: "What are the trade-offs
   between SQLite and PostgreSQL for a small internal tool?" judges `sqlite` and `postgresql`,
   "What are the pros and cons of Rust vs Go?" judges `rust` and `go`, "What are the advantages
   and disadvantages of a monolith and microservices?" judges `monolith` and `microservices`, and
   "Trade-offs between buying and renting a house?" judges `buying` and `renting a house`.
   Framing words (`trade-offs`, `tradeoff`, `pros`, `cons`, `advantages`, `disadvantages`,
   `benefits`, `drawbacks`, `between`, `difference`, `versus`) never appear in the opening line,
   and an open-ended question about a single subject ("What are the trade-offs of working from
   home?", "What are the pros and cons of remote work?") stays factual or advice because there
   are no two named sides to weigh. When
   the question does not name two clean sides, the first two keywords stand in. The third
   bullet names the first keyword that is not part of either side, or `The trade-offs` when
   every keyword is already covered; verbs that name the act of deciding (`choose`, `pick`,
   `decide`, `hire`) are skipped as opening keywords for comparisons while real options
   (`rent`, `buy`) stay. A question whose "or" opens a clause instead of naming an option
   ("Should I use the API or is there a CLI?", "Should I stay or should I go?") and an
   open-ended single-item question ("How do I choose a laptop for photo editing?") use the
   advice structure, not the comparison one. A
   factual prompt ("Why is the sky blue?", "How does a heat pump work?", "How much does a
   Tesla cost?", "How many legs does a spider have?", "How far is the moon?", "How long does it
   take to boil an egg?", "When does the workshop open?", "What's the capital of France?",
   "Who's Ada Lovelace?", "Explain why …",
   "Describe how …", "Walk me through …") says so and sketches
   an explanation instead of a goal-setting exercise, opening with "a straight answer starts with
   the key detail itself" rather than the advice wording ("it depends on what you want the outcome
   to be"). Advice questions ("How do I …", "Should
   I …", "What is a good way to …", "What is a good subject line …", "Where is a good place to
   …", "Is X worth it …", "Is it worth buying …", "Is it worth upgrading …", "Explain how to …") keep the goal-first structure, and so do
   questions framed around the asker with a generic action verb ("How do I start …",
   "Where can I get …", "What is a simple way to plan my week?", "What's a good way to …"). A plain third-person factual
   question stays factual even when it names one of those verbs ("When did the internet start?",
   "How do plants get water?", "How do magnets make electricity?", "Why does my phone get
   hot?"). Comparison filler
   (`between`, `difference`, `differences`, `differ`, `versus`), framing words (`main`, `key`,
   `top`) and weak lead-ins (`walk`, `through`, `near`) never appear in the opening line.
   Questions that need live facts ("What time is it in Tokyo right now?", "What's the weather in
   Paris tomorrow?", "Will it rain tomorrow?", "What's the latest news on the election?", "What's
   the forecast for Friday?") get an honest live-information answer instead: the demo engine has
   no clock, weather feed or news access, so it says plainly that it cannot look those up, names
   a live source to check, and keeps the same closing note. `Is it better to X or Y?` is treated
   as a comparison, while other `Is it better to …` and `Would it be better to …` questions use
   the advice structure rather than the factual one. Time and freshness fillers (`right`, `now`,
   `latest`, `current`, `currently`, `today`, `tomorrow`, `yesterday`, `tonight`) are skipped
   when picking keywords. A question too short to supply enough keywords ("Why?",
   "What is it?", "Which is better?", "Should I?") falls back to topics that fit its shape instead of
   reusing one generic set: factual answers talk about the subject, a concrete example and the
   wider context; comparisons weigh the first option against the second; advice questions name
   the main goal and the options in front of you; live questions point at real-time facts and
   your next step.
   Plain arithmetic is the one thing the demo engine computes for real: a question that is just
   an expression — "What is 17 * 23?", "What's 100 divided by 8?", "Calculate (12 + 8) × 3?",
   "What is 0.1 + 0.2?" — is evaluated exactly by a small parser (parentheses, then `*` `/`, then
   `+` `-`, with `x`/`×`, `÷`, `plus`, `minus`, `times`, `divided by` accepted) and answered with
   the expression, the result (`391`, `12.5`, `60`, `0.3`) and a one-line check, plus the usual
   honest note. The same works for plain instructions with no question mark ("Compute 7 x 6",
   "Calculate (12 + 8) * 3", "Please work out 100 divided by 8.", "Can you compute 0.1 + 0.2?").
   It handles no variables, units, percentages or word problems: "What is 17 * 23
   in binary?", "What is 6/2(1+2)?", "Solve for x in 2x + 3 = 11", "Compute 5 / 0" and
   "Calculate the total budget for the launch" fall back to the ordinary question or generic reply.
   Country capitals are the one small factual table the demo engine keeps: a plain question or
   direct ask — "What is the capital of France?", "What's the capital of Japan?", "Which city is
   the capital of Australia?", "Name the capital city of Germany.", "Tell me the capital of the
   United States.", "What is France's capital?" — answers "`<Capital>` is the capital of
   `<Country>` — one of the few facts the demo engine keeps in a short fixed list." with the
   country, the capital and a one-line "to check" bullet, plus the honest note once. The table
   covers around fifty-five well-known countries with undisputed capitals; anything not on it
   ("What is the capital of Atlantis?", "What is the capital of France's wine region?") falls
   back to the ordinary factual reply rather than guessing, and a request that only mentions a
   capital ("Write a poem about the capital of France") keeps its regular shape.
5. **Small talk about the demo itself** — a prompt that is nothing but a greeting ("Hi",
   "Hello!", "hey there", "Good morning") gets a short hello that names the demo engine, lists
   what it can help with and closes with the honest note. "Who are you?", "What model are you?",
   "Are you a real AI?" or "Are you a demo?" answer with a plain statement that the demo engine is
   a rule-based simulator, not a real language model, and name the four demo models. "What can
   you do?", "How can you help me?", "What can I ask you?" or a bare "help" list the four
   simulated capabilities with what each one really does. Joke requests ("Tell me a joke",
   "Make me laugh", "Say something funny", "Know any good jokes?", "What is a good joke?")
   instead get a short scripted joke from the demo's small fixed list, with the honest note once.
   A named topic picks a matching joke ("Tell me a joke about programmers" answers with the dark
   mode joke), while a topic outside the list is admitted rather than invented ("I don't have a
   scripted joke about volcanoes in my fixed list, so here is a general one instead.") before a
   general joke. A real task still wins ("Tell me a joke about the launch then extract action
   items: …" extracts), and a question that only mentions jokes ("What is a good joke tool for a
   small team?") stays a question. A greeting that opens a real task
   ("Hi, can you summarize this: …", "Hey, extract action items: …", "Hi, how do I …?") is not
   small talk: the greeting is treated as address and the rest is routed normally (summarized,
   extracted, answered as a question), and "Hello, please draft a reply to Sam: Thanks for the
   update." quotes "Thanks for the update." just like the same request without the greeting. A
   system prompt that asks for action items, a reply or a summary still wins over "Hello" or
   "Who are you?" in the prompt. Prompts made only of punctuation are not greetings: a bare "?"
   gets the question branch, and "…", "..." or "!!!" get the generic structured take.
6. **Anything else** — a short structured take with the first substantive sentence (list
   markers and heading or label lines such as "Meeting notes" or "Attendees: Ana, Bo" are
   skipped while later sentences remain), theme keywords and a suggested next step. List
   markers and markdown headings are removed per line before sentences are split, so numbered
   notes like `1. Water temperature matters` give the gist "Water temperature matters" rather
   than a stray `1.`, emphasis markers are dropped, and a note that is only a markdown heading
   falls back to its heading text.

Every branch closes with one short line naming the built-in demo engine, and no input (including
an empty prompt) ever produces empty text. `chat` reports `demo-text-1` unless a model name is
supplied, in which case that name is echoed back. System prompts that only shape tone or format
are not treated as reply or summary requests: "Reply in plain language", "reply concisely",
"respond in plain language", "format your response as a paragraph", "answer in prose, no
bullet points", "Do not summarize; answer directly" and "Never use bullets or summaries" all
leave the question or generic branch in charge. Mentioning bullets positively
("Summarize in bullets", "Reply with three bullet points") still selects the summary branch, and
a declined summary does not cancel a later positive bullet request ("Do not summarize. Reply
with three bullet points."). Declined action-item and reply rules are honoured the same way,
read clause by clause: "Do not extract action items. Summarize the notes instead." and "Never
draft a reply. Summarize the email instead." both summarize, and "You draft email replies. Do
not mention action items or summarize." drafts a reply. A positive request in another clause
still selects its branch, and so does a positive request that comes before the decline in the
same clause ("Extract action items without inventing tasks that are not in the notes.", "You
draft clear replies to customers. Do not use bullet points in replies.").

### `transcribe({ model, file, language }) → { text, model, durationSec }`

- `durationSec` = `bytes / 32000` clamped to `1..120` (16 kHz 16-bit mono is 32 000 bytes per
  second).
- The filename becomes a readable title (`voice-memo-2.wav` → `Voice memo 2`,
  `Quarterly_Budget_Review.m4a` → `Quarterly budget review`, camelCase is split too). A
  percent-encoded name from an upload link is decoded first when every escape is well-formed
  (`voice%20memo%202.wav` → `Voice memo 2`, `caf%C3%A9_notes.wav` → `Café notes`), so the title
  and topic keywords read as plain words; malformed escapes keep the raw filename.
- The transcript starts with `Transcript (demo):`, opens by naming the title and length, then
  adds two sentences about the memo topic using keywords from the filename (with only one topic
  keyword, the middle sentence refers to "the next steps" instead of echoing it). Generic names
  like `voice-memo-2` get a neutral recap instead.
- `language` is accepted for signature parity and does not change the output.
- `model` defaults to `demo-whisper-1`; a supplied model name is echoed back.

### `speak({ model, text, voice }) → { audio, mime, durationSec, model }`

- `audio` is a real, playable WAV: RIFF/WAVE header, `fmt ` chunk with PCM format 1, one channel,
  16 000 Hz, 16 bits per sample, byte rate 32 000, and a `data` chunk whose size matches the
  remaining bytes.
- Duration is derived from text length: 2 seconds for empty or very short text, growing by one
  second per 60 characters, capped at 6 seconds (in 0.1 s steps).
- The samples are a soft pentatonic tone melody: a random walk over a C-major pentatonic scale in
  a warm register, with a sine-based tone, a quiet low drone and smooth attack/release envelopes
  on every note plus a short fade in and out. The melody, register and note length are chosen
  from a hash of the text, so the same text always yields identical bytes and a different text
  yields different audio.
- `mime` is `"audio/wav"`, `model` defaults to `"demo-speech-1"` (a supplied model name is
  echoed back). `voice` is accepted for parity and does not change the audio.

### `generate({ model, prompt, negative, width, height, seed }) → { image, mime, width, height, seed }`

- `image` is a UTF-8 SVG buffer, `mime` is `"image/svg+xml"`.
- `width` and `height` are clamped to `64..4096` (defaults `768 × 512`); `seed` defaults to `0`.
- The poster is a flat composition drawn entirely from the jackfield palette — `#1C1B18` ink,
  `#EFEAE1` cream, `#E4572E` orange, `#1E7F78` teal, `#D9A21B` mustard, `#4C7FB8` blue — with no
  gradients, no external resources and no `<script>` elements:
  - background colour and two decorative bands,
  - a sun or moon disc, sometimes with an offset risograph-style ring or a small companion disc,
  - a horizon with a ground plane and a thin rule,
  - three layers of rolling hills drawn as smooth curves,
  - a title plate holding abstract bar strips and a socket dot — bars, never real lettering.
- The composition, palette and geometry are chosen from a hash of the prompt and seed, so the same
  prompt and seed always produce identical bytes and a different seed always produces a
  different poster. The prompt and negative prompt are only hashed; their text never appears in
  the SVG, so hostile markup cannot leak into the output.

## What to connect for real

Demo mode is a rehearsal space. When you want real output, run without `--demo` and register real
engines under **Engines** (or let discovery find local ones):

| Capability | Demo model | Real engines to connect |
| --- | --- | --- |
| `llm` | `demo-text-1` | Ollama, llama.cpp server, LM Studio, vLLM or any OpenAI-compatible chat server |
| `stt` | `demo-whisper-1` | whisper.cpp server, faster-whisper, speaches (OpenAI-compatible `/v1/audio/transcriptions`) |
| `tts` | `demo-speech-1` | Kokoro, openedai-speech, Piper HTTP (OpenAI-compatible `/v1/audio/speech`) |
| `image` | `demo-canvas-1` | ComfyUI or AUTOMATIC1111 / Forge |

Starter pipelines name models loosely (empty or `auto`), so the same pipeline can run against the
demo engine today and a real engine tomorrow. See [ENGINES.md](ENGINES.md) for adapter details and
default URLs.

## Testing

`tests/demo.test.js` covers all four capabilities, the WAV header and sample statistics, SVG
validity, palette and determinism, prompt-injection safety, every chat branch, and transcript
derivation. Run just the demo tests with:

```
node --test tests/demo.test.js
```
