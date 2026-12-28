"use strict";

// Built-in demo engines for jackfield (docs/SPEC.md §6.2).
//
// These are simulated adapters: no weights, no network, no model inference. Text replies come
// from rule-based heuristics, speech is a short tone melody synthesized as 16-bit PCM WAV, and
// images are flat vector posters drawn from a hash of the prompt and seed. Every method is pure,
// deterministic and async like the real engine adapters.

const SAMPLE_RATE = 16000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;

const PALETTE = Object.freeze({
  ink: "#1C1B18",
  cream: "#EFEAE1",
  orange: "#E4572E",
  teal: "#1E7F78",
  gold: "#D9A21B",
  blue: "#4C7FB8",
});

const DEMO_MODELS = Object.freeze({
  llm: Object.freeze([Object.freeze({ id: "demo-text-1", name: "Demo Text" })]),
  stt: Object.freeze([Object.freeze({ id: "demo-whisper-1", name: "Demo Ears" })]),
  tts: Object.freeze([Object.freeze({ id: "demo-speech-1", name: "Demo Voice" })]),
  image: Object.freeze([Object.freeze({ id: "demo-canvas-1", name: "Demo Canvas" })]),
});
const CAPABILITIES = ["llm", "stt", "tts", "image"];
const DEFAULT_MODEL = Object.freeze({
  llm: "demo-text-1",
  stt: "demo-whisper-1",
  tts: "demo-speech-1",
  image: "demo-canvas-1",
});

// ---------------------------------------------------------------------------
// Deterministic helpers
// ---------------------------------------------------------------------------

function hashString(input) {
  const s = input === undefined || input === null ? "" : String(input);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cleanText(value) {
  return value === undefined || value === null ? "" : String(value);
}

function modelOrDefault(requested, fallback) {
  if (requested === undefined || requested === null) return fallback;
  const name = String(requested).trim();
  return name || fallback;
}

function collapse(value) {
  return cleanText(value).replace(/\s+/g, " ").trim();
}

function capitalize(value) {
  const s = cleanText(value);
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function listWords(words) {
  const w = (Array.isArray(words) ? words : []).filter(Boolean);
  if (!w.length) return "";
  if (w.length === 1) return w[0];
  if (w.length === 2) return `${w[0]} and ${w[1]}`;
  return `${w.slice(0, -1).join(", ")}, and ${w[w.length - 1]}`;
}

function trimToWord(text, maxLen) {
  const s = collapse(text);
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, Math.max(1, maxLen - 1));
  const space = cut.lastIndexOf(" ");
  const base = space > maxLen * 0.5 ? cut.slice(0, space) : cut;
  return base.replace(/[\s,;:.-]+$/, "") + "…";
}

function countWords(text) {
  const m = cleanText(text).trim().match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g);
  return m ? m.length : 0;
}

const STOP_WORDS = new Set(
  (
    "a an the and or but nor for yet so of in on at to from by with about into onto over under " +
    "again then than that this these those there here their them they his her hers him she he " +
    "its it our ours we us you your yours i me my mine who whom whose which what when where why " +
    "how is are was were am be been being do does did done have has had can could should would " +
    "will shall may might must not no yes if as up out off all any both each few more most some " +
    "such only own same too very just also well like get got make made please thanks thank help " +
    "take takes took taken " +
    "answer answers answering answered learn learns learning set sets setting " +
    "need want know tell explain describe compare give show write draft compose craft create " +
    "reply respond response email message note notes short brief calm polite friendly quick " +
    "simple summarize summary bullet bullets extract question questions wondering " +
    "based using use used better best good great thing things stuff really quite much many lot " +
    "lots okay ok hi hello hey over understand understands say says said something anything " +
    "between difference differences differ versus vs way ways keep keeps keeping little turn turns turning " +
    "trade-off trade-offs tradeoff tradeoffs pros cons " +
    "advantage advantages disadvantage disadvantages benefit benefits drawback drawbacks " +
    "new actually basically simply bit sort kind main key near walk through while " +
    "right now latest current currently today tomorrow yesterday tonight " +
    "someone anyone everyone sentences sentence words word paragraph paragraphs one two three " +
    "four five six seven eight nine ten first second third example examples work works working " +
    "i'm i've i'd i'll you're you've you'll we're we've we'll they're they've they'll " +
    "it's that's there's here's what's who's let's don't doesn't didn't can't couldn't won't " +
    "wouldn't shouldn't isn't aren't wasn't weren't haven't hasn't hadn't"
  ).split(/\s+/)
);

function keywords(text, limit = 5) {
  const out = [];
  const seen = new Set();
  const re = /[A-Za-z0-9][A-Za-z0-9'’-]*/g;
  let m;
  while ((m = re.exec(cleanText(text))) !== null) {
    const raw = m[0].replace(/['’]s$/i, "").replace(/^[-'’-]+|[-'’-]+$/g, "");
    const lower = raw.toLowerCase();
    if (lower.length < 3 || STOP_WORDS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(lower);
    if (out.length >= limit) break;
  }
  return out;
}

// "Dr.", "Ms.", "e.g." and single-letter initials end with a period but do not end a sentence.
const ABBREV_END =
  /\b(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|Mt|vs|etc|approx|No|Fig|Vol|Rev|Gen|Col|Lt|Capt|Sgt|e\.g|i\.e)\.$|(?:^|\s)[A-Z]\.$/;

function splitSentences(text) {
  const s = cleanText(text).replace(/\r/g, "");
  const out = [];
  for (const line of s.split(/\n+/)) {
    const merged = [];
    for (const piece of line.split(/(?<=[.!?…])\s+/)) {
      const t = piece.trim();
      if (!t) continue;
      // A piece right after an abbreviation ("… to Dr." + "Patel regarding …") belongs to it.
      if (merged.length && ABBREV_END.test(merged[merged.length - 1])) merged[merged.length - 1] += " " + t;
      else merged.push(t);
    }
    out.push(...merged);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Demo chat: rule-based, context-aware, honest about being the demo
// ---------------------------------------------------------------------------

const DEMO_NOTE_QUESTION =
  "This answer comes from the built-in demo engine. Add a real engine in Engines to get real answers.";
const DEMO_NOTE_GENERAL =
  "This response comes from the built-in demo engine. Connect a real model in Engines for fuller results.";

const WANTS_ACTIONS =
  /\b(action items?|action points?|task list|to-?do list|(?:extract|list|pull out|find|identify|collect|give me|create|make|turn)\b[^.\n]{0,48}\b(?:tasks?|todos?|to-dos?|action items?|next steps?))\b/i;
const ACTION_QUESTION_LEAD =
  "(?:(?:please|kindly|now|just|so|and|ok(?:ay)?)\\s+)*" +
  "(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?|(?:i(?:'d| would) like(?: you to)?|i need(?: you to)?|help me|help us)\\s+)?";
const ACTION_QUESTION_VERB =
  "(?:extract|list|pull(?:\\s+out)?|pick(?:\\s+out)?|find|identify|collect|give(?:\\s+me)?|show(?:\\s+me)?|create|make|write|draft|prepare|turn\\b[^.\\n?]{0,30}\\binto)";
const ACTION_QUESTION_OBJECT =
  "(?:action items?|action points?|tasks?|to-?dos?|to-?do lists?|task lists?|next steps?)";
const ACTION_QUESTION_MODIFIER =
  "(?:all|any|the|our|my|your|their|his|her|its|these|those|some|a|an|\\d+|key|main|clear|actionable|important|relevant|open|remaining|top|next|concrete|specific)";
// Direct questions that ask for a list ("Can you list the action items?", "What are the
// action items?"). Advice questions such as "How do I track action items?" are not requests
// to extract anything from notes and stay in the question branch.
const ACTION_QUESTION_ASK = new RegExp(
  "^" +
    ACTION_QUESTION_LEAD +
    ACTION_QUESTION_VERB +
    "\\s+(?:" +
    ACTION_QUESTION_MODIFIER +
    "\\s+){0,2}" +
    ACTION_QUESTION_OBJECT +
    "\\b",
  "i"
);
const ACTION_WHAT_ARE = new RegExp(
  "^(?:what|which)\\s+(?:are|were)\\s+" +
    "(?:(?:the|our|my|your|their|his|her|its|all|any|these|those)\\s+){0,2}" +
    "(?:action items?|action points?|tasks?|to-?dos?|next steps?)" +
    "(?:\\s+(?:from|for|of|in|on|after|regarding)\\b[^?\\n]{0,40})?\\s*\\??$",
  "i"
);
const ACTION_STATE = new RegExp(
  "^(?:what|which)\\s+(?:action items?|action points?|tasks?|to-?dos?|next steps?)\\s+(?:are|were)\\s+" +
    "(?:still\\s+)?(?:open|left|remaining|outstanding|pending|due|assigned|unfinished|unresolved|missing|needed|clear|there|in|from|for|on)\\b[^?\\n]*\\??$",
  "i"
);
const ACTION_WHAT_DO =
  /^(?:what|which)\s+(?:action items?|action points?|tasks?|to-?dos?|next steps?)\s+(?:do|did|should|remain|need|have|still)\b[^?\n]*\??$/i;
// A bare heading such as "Action items?" or "Tasks from Friday?" (or "Tasks:" alone on a line,
// followed by notes) is a direct ask too.
const ACTION_BARE_ASK = new RegExp(
  "^(?:(?:the|any|our|my|your|all|key|main)\\s+)?(?:action items?|action points?|tasks?|to-?dos?|next steps?)" +
    "(?:\\s+(?:from|for|of|in|on|after|regarding)\\b[^?\\n]{0,40})?\\s*(?:\\??|:)\\s*$",
  "i"
);
const ACTION_ANY = new RegExp(
  "^(?:(?:are|were)\\s+there|do\\s+(?:we|i)\\b(?:\\s+have\\b)?|did\\s+(?:we|i)\\b(?:\\s+have\\b)?|any)\\s+" +
    "(?:(?:any|some|the|our|my|your|more|new|open|remaining)\\s+){0,2}" +
    "(?:action items?|action points?|tasks?|to-?dos?|next steps?)" +
    "(?:\\s+(?:from|for|after)\\b[^?\\n]{0,30})?\\s*\\??$",
  "i"
);
const REPLY_RECIPIENT =
  "(?:[\\w'’-]+\\s+){0,2}(?:e-?mails?|messages?|letters?|repl(?:y|ies)|customers?|clients?|senders?|inquir(?:y|ies)|requests?|complaints?|reviews?|comments?|threads?|invitations?)";
// A system prompt describes reply drafting when it talks about replies as an artifact
// ("draft email replies", "write a calm reply", "reply to customer emails") — not when it only
// tells the model how to answer ("Reply in plain language", "reply concisely", "reply to the user").
const WANTS_REPLY_SYSTEM = new RegExp(
  "\\b(?:" +
    "replies\\b(?!\\s+(?:in|with|using|as|concisely|briefly|plainly|only)\\b)" +
    `(?!\\s+to\\s+(?:the\\s+|each\\s+|every\\s+)?(?:user|users|question|questions)\\b)` +
    `|(?:draft|write|compose|craft|create|make|prepare|type|send|put together)\\b[^.\\n]{0,40}\\breply\\b` +
    `|(?:turn|transform|convert|rewrite|reword|rephrase)\\b[^.\\n]{0,60}\\b(?:into|as)\\s+(?:a\\s+|an\\s+|the\\s+|my\\s+|our\\s+)?(?:\\w+,?\\s+){0,3}repl(?:y|ies)\\b` +
    `|repl(?:y|ying)\\s+to\\s+${REPLY_RECIPIENT}` +
    "|reply[\\s-]+(?:drafts?|writers?|writing|drafting|composer|generator|assistants?|templates?)\\b" +
    "|write\\s+back\\b" +
    `|(?:produce|output|return|deliver|provide|yield)\\s+(?:me\\s+|us\\s+)?(?:a\\s+|an\\s+|the\\s+|one\\s+)?(?:\\w+\\s+){0,3}reply\\b` +
    `|(?:draft|write|compose|craft|create|make|prepare)\\s+(?:me\\s+|us\\s+)?(?:a\\s+|an\\s+|the\\s+)?(?:answer|response|reply)\\s+to\\s+(?:the\\s+|this\\s+|that\\s+|each\\s+|every\\s+|my\\s+|our\\s+|their\\s+|his\\s+|her\\s+)?(?:[\\w'-]+\\s+){0,2}(?:e-?mails?|messages?|inquir(?:y|ies)|requests?|complaints?|reviews?|comments?|threads?|letters?|notes?)\\b` +
    `|answer(?:s|ing)?\\s+(?:[\\w'-]+\\s+){0,2}(?:e-?mails?|messages?)\\s+with\\s+(?:a\\s+|an\\s+|the\\s+)?(?:\\w+\\s+){0,3}(?:reply|response|answer)\\b` +
    `|(?:e-?mail|support|customer|client|inbox)\\s+(?:[\\w-]+\\s+){0,2}(?:assistant|helper|writer|composer)\\b[^.\\n]{0,60}\\b(?:crafts?|writes?|drafts?|composes?|creates?|prepares?|produces?|responds?|replies)\\b[^.\\n]{0,20}\\b(?:responses?|replies|answers?)\\b` +
    `|(?:draft|write|compose|craft|prepare)\\s+(?:me\\s+|us\\s+)?(?:a\\s+|an\\s+|the\\s+)?(?:\\w+\\s+){0,3}(?:responses?|e-?mails?|messages?)\\b` +
    `|create\\s+(?:me\\s+)?(?:a\\s+|an\\s+|the\\s+)?(?:\\w+\\s+){0,2}(?:reply|response)\\b` +
    `|respond(?:s|ing)?\\s+to\\s+(?:[\\w-]+\\s+){0,2}(?:e-?mails?|messages?|replies?|customers?|clients?)\\b` +
    ")",
  "i"
);
// A prompt asks for a reply only when it actually names a reply, email or message
// ("Reply to Sam: …", "Write a short, calm reply to …", "Help me draft an email to …").
// Bare instruction verbs ("Write a haiku", "Give me ideas", "Help me understand") must fall
// through to the question or generic branch instead of being treated as reply requests.
const REPLY_LEAD =
  "(?:(?:please|kindly|now|just|can you|could you|would you|will you|help me|help us|i need you to|i want you to|i'd like you to)\\s+)*";
const REPLY_VERB = "(?:draft|write|compose|craft|create|make|prepare|type|send|put together)";
const REPLY_QUALIFIER =
  "(?:a|an|the|some|my|our|your|their|his|her|this|that|quick|short|brief|calm|polite|friendly|warm|kind|simple|clear|concise|thoughtful|careful|professional|formal|casual|new|good|nice|better),?";
const REPLY_OBJECT = "(?:reply|response|e-?mail|message)";
// A manner phrase between "reply" and "to" ("Reply in a friendly tone to this customer email: …",
// "Reply briefly to this: …") still asks for a reply draft.
const REPLY_MANNER =
  "(?:\\s+(?:briefly|concisely|calmly|warmly|politely|kindly|directly|simply|plainly|promptly|courteously|professionally|respectfully|firmly" +
  "|in\\s+(?:a|an|the)?\\s*(?:[\\w'’-]+\\s+){0,3}(?:tone|voice|style|way|manner|language)))";
const REPLY_INSTRUCTION = new RegExp(
  "^" +
    REPLY_LEAD +
    "(?:" +
    "(?:reply|respond)(?:\\s+all)?" +
      `(?:${REPLY_MANNER}\\s+(?:to|with)\\b|\\s+(?:to|with)\\b|\\s*[:,-]|\\s*$)` +
    "|write\\s+back\\b" +
    `|${REPLY_VERB}\\s+(?:${REPLY_QUALIFIER}\\s+){0,5}${REPLY_OBJECT}\\b` +
    // "Turn this into a polite reply: …", "Rewrite this message as a short reply: …"
    "|(?:turn|transform|convert|rewrite|reword|rephrase)\\s+(?:this|that|it|the\\s+(?:message|note|e-?mail|text|request|complaint))\\s+" +
      `(?:into|as)\\s+(?:${REPLY_QUALIFIER}\\s+){0,4}(?:reply|response|e-?mail|message)\\b` +
    // "I need a reply to this email: …", "Give me a short reply to this: …"
    `|(?:i\\s+(?:need|want)|i(?:'d| would)\\s+like|give|get|provide|make|produce|prepare)\\s+(?:(?:me|us)\\s+)?(?:${REPLY_QUALIFIER}\\s+){0,4}(?:reply|response|e-?mail|message)\\s+to\\b` +
    // "Answer this email for me: …" (not "answer this question")
    "|answer\\s+(?:this|that|the|my|our|their|his|her|an?|some|\\w+'s)\\s+(?:e-?mail|message|note|letter|request|complaint|inquiry|enquiry)\\b" +
    ")",
  "i"
);
// Closing-line request with only a manner ("…\nReply politely.", "Respond calmly!").
const TRAILING_REPLY_INSTRUCTION = new RegExp(
  "^" + REPLY_LEAD + "(?:reply|respond)(?:\\s+all)?" + REPLY_MANNER + "\\s*(?:to|with)?\\s*[.!]?$",
  "i"
);
const WANTS_SUMMARY_SYSTEM =
  /\b(summari[sz]e|summari[sz]ing|summary|summaries|key points|takeaways?|tl;?dr|condense|condensing|digest)\b/i;
const SUMMARY_TERMS =
  "(?:summari[sz]e|summari[sz]ing|summary|summaries|key points|takeaways?|tl;?dr|condens(?:e|ing)|digest)";
const DECLINES_SUMMARY_SYSTEM = new RegExp(
  "\\b(?:no|not|never|without|avoid|skip|omit|drop|don'?t|do not|doesn'?t|does not|instead of|rather than|free of|steer clear of|refrain from)\\b" +
    "(?:(?!\\bbut\\b)[^.\\n]){0,40}\\b" +
    SUMMARY_TERMS +
    "\\b|\\b" +
    SUMMARY_TERMS +
    "\\b[^.\\n]{0,24}\\b(?:not|never|avoided|discouraged|optional|unnecessary)\\b",
  "i"
);
const MENTIONS_BULLETS_SYSTEM = /\bbullets?\b|\bbullet points?\b/i;
const DECLINES_BULLETS_SYSTEM =
  /\b(?:no|not|never|without|avoid|skip|omit|drop|don'?t|do not|doesn'?t|does not|instead of|rather than|free of|steer clear of|refrain from)\b(?:(?!\bbut\b)[^.\n]){0,28}\bbullets?\b|\bbullets?\b[^.\n]{0,24}\b(?:not|never|avoided|discouraged|optional)\b/i;

// "Summarize into bullets" asks for a summary; "Answer in prose, no bullet points" does not.
// A declined summary ("Do not summarize") is skipped on its own, so a later bullet request
// ("Do not summarize. Reply with three bullet points.") still selects the summary branch.
function systemWantsSummary(system) {
  const s = cleanText(system);
  if (WANTS_SUMMARY_SYSTEM.test(s) && !DECLINES_SUMMARY_SYSTEM.test(s)) return true;
  return MENTIONS_BULLETS_SYSTEM.test(s) && !DECLINES_BULLETS_SYSTEM.test(s);
}
const SUMMARY_INSTRUCTION =
  /\b(summari[sz]e|summari[sz]ing|summary|tl;?dr|bullets?|key points|takeaways?|condense|digest|main points|brief me)\b/i;
const SUMMARY_REQUEST_LEAD =
  "(?:(?:please|kindly)\\s+)?(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?|(?:i\\s+need\\s+you\\s+to|i\\s+want\\s+you\\s+to|i(?:'d| would)\\s+like\\s+you\\s+to|help\\s+me|help\\s+us)\\s+)?";
const SUMMARY_REQUEST_OBJECT = "(?:summary|bullets?|bullet points?|key points|takeaways?|tl;?dr|digest)";
const SUMMARY_VERBS = "(?:give|write|make|pull|produce|create|draft|prepare|build|put\\s+together|get|provide|offer)";
// "What are the key points of these notes?\n…" asks for a summary when notes follow the question.
const SUMMARY_QUESTION =
  /^(?:(?:so|and|but|ok(?:ay)?|well)\s+)*(?:what|which)\s+(?:are|were)\s+(?:(?:the|all|some|a\s+few)\s+)?(?:key\s+points|main\s+points|key\s+takeaways|takeaways|highlights|gist|tl;?dr|bullets?|bullet\s+points?)\b[^?\n]*\?/i;
const PROMPT_SUMMARY_REQUEST = new RegExp(
  "^" +
    SUMMARY_REQUEST_LEAD +
    "(?:" +
    "summari[sz]e|condense|digest|tl;?dr" +
    "|(?:i\\s+(?:need|want)|i(?:'d| would)\\s+like)\\s+(?:a\\s+|an\\s+|the\\s+)?" +
    SUMMARY_REQUEST_OBJECT +
    "\\b" +
    "|" + SUMMARY_VERBS + "\\b[^.\\n]{0,36}\\b" +
    SUMMARY_REQUEST_OBJECT +
    "|list\\b[^.\\n]{0,24}\\b(?:key points|takeaways?|main points)" +
    ")\\b",
  "i"
);

const TRAILING_SUMMARY_REQUEST = new RegExp(
  "^" +
    "(?:" +
    SUMMARY_REQUEST_LEAD +
    "(?:summari[sz]e|condense|digest|tl;?dr)\\b[^.\\n]{0,60}" +
    "|" +
    SUMMARY_REQUEST_LEAD +
    SUMMARY_VERBS + "\\s+(?:me\\s+|us\\s+)?(?:a\\s+|an\\s+|the\\s+)?(?:quick\\s+|short\\s+|brief\\s+|simple\\s+)?(?:summary|bullets?|bullet points?|key points|takeaways?|tl;?dr|digest)\\b[^.\\n]{0,40}" +
    "|" +
    "(?:i\\s+(?:need|want)|i(?:'d| would)\\s+like)\\s+(?:a\\s+|an\\s+|the\\s+)?(?:quick\\s+|short\\s+)?(?:summary|tl;?dr|digest|bullets?)\\b[^.\\n]{0,40}" +
    ")" +
    "\\s*(?:please)?\\s*[.!]?$",
  "i"
);
// True when at least one non-blank line follows the first ("What are the key points?\n<notes>").
function hasFollowingContent(prompt) {
  const lines = cleanText(prompt).replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.length > 1;
}
// A greeting addressed to a reader ("Hi team, I will send the slides…") is not part of the task.
const ACTION_GREETING =
  /^(?:hi|hello|hey|dear|good\s+(?:morning|afternoon|evening))\b(?:\s+(?:all|team|everyone|there|both|again|[A-Z][\w'’-]*)){0,3}\s*[,:]\s+/i;
const ACTION_CUE =
  /\b(will|need(?:s)? to|should|must|have to|has to|had to|by (?:mon|tues|wednes|thurs|fri|satur|sun)day|by (?:tomorrow|tonight|next week|the end of (?:the )?(?:day|week|month))|end of (?:the )?(?:day|week|month)|tomorrow|next week|owner|follow[- ]?up)\b/i;
const INSTRUCTION_WORDS = new Set(
  "draft write compose craft create make prepare reply respond response email message note notes short brief calm polite friendly quick simple please help back give someone them him her thank thanks thanking regards dear greetings sincerely cheers warm".split(
    " "
  )
);
// Requests that open with an imperative ("Do not summarize…", "Do this:", "Have a look…")
// are instructions, not yes/no questions, even though they start with do/have.
const IMPERATIVE_OPENING =
  /^(?:do\s+not\b|don'?t\b|do\s+(?:this|that|these|those|it|one|the\s+following|both|all|a|an|some)\b|have\s+(?:a|another|one)\b)/i;
const QUESTION_START =
  /^(?:what|how|why|when|where|who|whom|whose|which|can|could|should|would|will|is|are|am|do|does|did|have|has|had|may|might|explain|describe|compare|tell me|help me understand|walk me through)\b/i;
// Lead-ins such as "Quick question:", "Question: …" or "I have a question about X. …" are not
// the question itself. Strip them so the rest of the line (or the next line) is classified and
// shaped. A bare "question" without punctuation ("Question everything …") is left alone.
const QUESTION_LEAD_IN =
  /^(?:(?:i\s+(?:have|had|got)|here(?:'s| is)|my|one|another|a|the|quick|short|small|simple|follow[- ]?up|honest)\s+)*question\b(?:\s+is\b)?(?:\s+about\s+[^.!?\n]{1,80})?\s*[:.!?,;–—-]+\s*/i;

function stripQuestionLeadIn(line) {
  let s = String(line || "").trim();
  for (let i = 0; i < 2; i++) {
    const next = s.replace(QUESTION_LEAD_IN, "").trim();
    if (next === s) break;
    s = next;
  }
  return s;
}

function questionCandidate(prompt) {
  const lines = cleanText(prompt).replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const stripped = stripQuestionLeadIn(line);
    if (stripped) return stripped;
  }
  return "";
}

function isBulletLine(line) {
  return /^(?:[-*•–—+]\s+|\d{1,2}[.)](?:\s+|(?=[A-Za-z]))|\[\s?[xX]?\s*\]\s*|(?:TODO|TASK|ACTION|TO-?DO)\b)/.test(line);
}

function stripListMarker(line) {
  let s = String(line).trim();
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(/^[-*•–—+]\s+/, "");
    s = s.replace(/^\d{1,2}[.)](?:\s+|(?=[A-Za-z]))/, "");
    s = s.replace(/^\[\s?[xX]?\s*\]\s*/, "");
    s = s.replace(/^(?:TODO|TASK|ACTION|TO-?DO)\b\s*[:\-–]?\s*/i, "");
    if (s === before) break;
  }
  return s.trim();
}

// Light markdown cleanup for quoted notes: keeps the words, drops emphasis markers and
// inline-code backticks so "**Send the report**" reads as "Send the report".
function stripInlineMarkdown(value) {
  let s = cleanText(value);
  s = s.replace(/`([^`\n]+)`/g, "$1");
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "$1");
  s = s.replace(/__([^_\n]+)__/g, "$1");
  s = s.replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,;:!?…]|$)/g, "$1$2");
  s = s.replace(/(^|[\s(])_([^_\s][^_\n]*?)_(?=[\s).,;:!?…]|$)/g, "$1$2");
  return s;
}

function isMarkdownHeading(line) {
  return /^#{1,6}\s+\S/.test(line);
}

function isCueSentence(sentence) {
  const s = sentence.trim();
  if (!s || /\?\s*$/.test(s)) return false;
  return ACTION_CUE.test(s);
}

function extractActionItems(prompt) {
  const items = [];
  const seen = new Set();
  const lines = cleanText(prompt).replace(/\r/g, "").split("\n");
  const push = (raw) => {
    let candidate = stripInlineMarkdown(raw)
      .replace(/^[\s"'“”]+|[\s"'“”]+$/g, "");
    if (ACTION_GREETING.test(candidate)) {
      candidate = candidate.replace(ACTION_GREETING, "");
      candidate = candidate.charAt(0).toUpperCase() + candidate.slice(1);
    }
    // "Notes from standup: Maya will finish the docs." names the source, not the task.
    candidate = candidate.replace(
      /^(?:(?:quick|short|raw|rough|meeting|standup|team|weekly|daily|call|project|design|launch)\s+)?notes(?:\s+from\s+[^:]{1,30})?:\s+(?=\S)/i,
      ""
    );
    candidate = candidate
      .replace(/\s+/g, " ")
      .replace(/[:\s]+$/, "");
    if (!candidate) return;
    // A marker-only line ("- - -", "* ...", "1. 7") is punctuation or a placeholder, not a task.
    if ((candidate.match(/[\p{L}\p{N}]/gu) || []).length < 2) return;
    if (candidate.length > 180) candidate = trimToWord(candidate, 180);
    const key = candidate.toLowerCase();
    if (seen.has(key) || items.length >= 6) return;
    seen.add(key);
    items.push(candidate);
  };
  for (const rawLine of lines) {
    if (items.length >= 6) break;
    const line = rawLine.trim();
    if (!line) continue;
    if (isMarkdownHeading(line)) continue; // "## Standup" labels the notes, it is not a task
    if (isBulletLine(line)) {
      const body = stripListMarker(line);
      if (!body) continue;
      if (/^[^.!?]{1,40}:$/.test(body)) continue; // a bare label, not a task
      push(body);
      continue;
    }
    // Skip heading-like lines such as "Action items:" or "Notes from standup:".
    if (/^[^.!?]{1,48}:$/.test(line) && line.split(/\s+/).length <= 6) continue;
    // Free text: pick out each sentence that reads like a task.
    for (const sentence of line.split(/(?<=[.!?])\s+/)) {
      if (isCueSentence(sentence)) push(sentence);
      if (items.length >= 6) break;
    }
  }
  return items;
}

// A heading or request split by a colon with inline content ("Please make a list of the action
// items from this: - Ana will send the deck", "Action items: - Ana …", "Tasks: - send invoice")
// names the task on the first line; the content after the colon is what should be extracted.
const ACTION_HEADING_ONLY = new RegExp(
  "^(?:(?:the|these|our|my|your|all|key|main|here\\s+(?:are|is)|below\\s+(?:are|is))\\s+)*" +
    "(?:action items?|action points?|tasks?|to-?dos?|to-?do lists?|task lists?|next steps?)" +
    "(?:\\s+(?:from|for|of|in|on|after|regarding)\\b[^:\\n]{0,50})?$",
  "i"
);

function actionLeadMatch(line) {
  const first = cleanText(line).trim();
  if (!first || isBulletLine(first)) return null;
  const m = first.match(/^([^:]{1,160}):\s*(.*)$/);
  if (!m) return null;
  const prefix = m[1].trim();
  const rest = m[2].trim();
  if (!rest) return null;
  if (!WANTS_ACTIONS.test(prefix) && !ACTION_HEADING_ONLY.test(prefix)) return null;
  return { prefix, rest };
}

function stripActionLeadInstruction(prompt) {
  const lines = cleanText(prompt).replace(/\r/g, "").split("\n");
  let idx = 0;
  while (idx < lines.length && !lines[idx].trim()) idx++;
  if (idx >= lines.length) return prompt;
  const lead = actionLeadMatch(lines[idx]);
  if (!lead) return prompt;
  let replacement = lead.rest;
  // An inline numbered run after the heading ("Action items: 1. … 2. …") becomes separate lines.
  if (/^\d{1,2}[.)]\s+\S/.test(replacement)) {
    replacement = replacement.replace(/\s+(?=\d{1,2}[.)]\s+\S)/g, "\n");
  }
  lines[idx] = replacement;
  return lines.join("\n");
}

function actionItemsReply(prompt) {
  const items = extractActionItems(stripActionLeadInstruction(prompt));
  const body = items.length
    ? items.map((item, i) => `${i + 1}. ${item}`).join("\n")
    : "No clear action items were found in the notes.";
  return (
    `Action items\n${body}\n\n` +
    "Extracted with the built-in demo engine. Connect a real model in Engines for deeper note-taking."
  );
}

// Drop a leading instruction line/sentence (e.g. "Summarize these notes:") so the content below
// is what actually gets handled.
function stripLeadInstruction(text, instructionRe) {
  const lines = cleanText(text)
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return "";
  const first = lines[0];
  const colon = first.match(/^([^:]{1,140}):\s*(.+)$/);
  if (colon && instructionRe.test(colon[1])) {
    lines[0] = colon[2].trim();
    return lines.join("\n");
  }
  if (lines.length > 1 && instructionRe.test(first) && !/[.!?]\s+\S/.test(first)) {
    return lines.slice(1).join("\n");
  }
  const sents = splitSentences(first);
  if (sents.length > 1 && instructionRe.test(sents[0])) {
    lines[0] = sents.slice(1).join(" ");
  }
  return lines.join("\n");
}

const MAIL_HEADER = /^(?:subject|from|to|cc|bcc|date|sent|reply-to|in reply to)\s*:\s*/i;

// "Subject: Late delivery\nHi, my order ..." should quote the message body, not the header line.
// If the prompt is only a subject line, its value is the best gist available.
function stripMailHeaders(text) {
  const lines = cleanText(text).replace(/\r/g, "").split("\n");
  let i = 0;
  while (i < lines.length && MAIL_HEADER.test(lines[i].trim())) i++;
  const rest = lines.slice(i).join("\n").trim();
  if (rest) return rest;
  for (const line of lines) {
    const m = line.trim().match(/^subject\s*:\s*(.+)$/i);
    if (m && m[1].trim()) return m[1].trim();
  }
  return "";
}

// A greeting that stands alone ("Hi Sam,", "Hello,", "Dear Priya,", "Good morning team,") is
// address, not the gist of the message. The same greeting at the start of a full sentence
// ("Hi, I ordered the lamp last week...") is part of the sentence and stays.
const SALUTATION_SENTENCE =
  /^(?:hi|hiya|hello|hey|greetings|dear|good\s+(?:morning|afternoon|evening)|to\s+whom\s+it\s+may\s+concern)(?:\s+(?:there|all|everyone|team|both|again))?(?:\s*,?\s+[A-Z][\w'’-]*)?\s*[,!.:]?$/i;
// A sign-off line ("Thanks,", "Best regards,", "Cheers, Dana") ends the message; nothing after it
// is the gist either.
const SIGN_OFF_ONLY =
  /^(?:thanks?(?:\s+(?:so|very)\s+much|\s+again)?|thank\s+you(?:\s+(?:so|very)\s+much|\s+again)?|many\s+thanks|cheers|best|best\s+regards|regards|kind\s+regards|warm\s+regards|warmly|sincerely|yours\s+(?:truly|sincerely)|take\s+care|all\s+the\s+best)(?:\s*,?\s*[A-Z][\w'’-]*)?\s*[,!.]?$/i;

function dropLeadingSalutationLine(body) {
  const lines = cleanText(body).replace(/\r/g, "").split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length) return body;
  if (!lines.slice(i + 1).some((l) => l.trim())) return body;
  if (!SALUTATION_SENTENCE.test(lines[i].trim())) return body;
  return lines.slice(i + 1).join("\n");
}

// "Write a reply to Dana about the launch delay" names a recipient and a topic but carries no
// message body. Read both from the instruction so the draft can greet Dana by name and talk
// about "the launch delay" instead of listing "dana, launch, and delay" as keywords.
const REPLY_ADDRESS =
  /\b(?:reply|respond|write\s+back|answer|e-?mails?|messages?|write|draft|compose|send)\s+to\s+((?:(?:Dr|Mr|Mrs|Ms|Prof)\.?\s+)?(?:[A-Z]\.\s+)?[^,.;:!?\n]{1,48}?)(?=\s+(?:about|regarding|re|on|for|and)\b|\s*[,.;:!?\n]|$)/i;
const REPLY_ABOUT = /\b(?:about|regarding|re)\s+([^.;!?\n]{2,70})/i;
const REPLY_TOPIC_STOP =
  /\s*,?\s*(?:and\s+)?(?:please|ask|tell|say|mention|thank|confirm|decline|accept|apologi[sz]e|explain|invite|offer|include|remind|update|let)\b.*$/i;
const REPLY_ROLE_WORDS = new Set(
  "customer client sir madam everyone all support billing team folks there manager boss landlord".split(" ")
);
// "this message", "the email below", "this" name the thing being answered, not a person to greet.
const REPLY_OBJECT_RECIPIENT =
  /^(?:(?:this|that|these|those|the|a|an|my|your|our|their|his|her|its|some|any)\s+)?(?:e-?mails?|messages?|notes?|letters?|texts?|repl(?:y|ies)|responses?|requests?|complaints?|inquir(?:y|ies)|enquir(?:y|ies)|questions?|one)(?:\s+(?:below|above|here|for\s+me|in\s+question|attached))?$|^(?:this|that|it)$/i;
// "Reply to Sam's email" greets Sam, not "Sam's email".
const REPLY_POSSESSIVE = /^([A-Z][\w'’-]+)(?:'s|’s)\s+(?:e-?mails?|messages?|notes?|letters?|repl(?:y|ies)|responses?|requests?|questions?|texts?)$/;
// A recipient that is a role rather than a person ("my landlord", "the team", "a client")
// takes a role salutation. "To my landlord," reads like an address label; "Dear landlord,"
// and "Hi team," read like the opening of a letter.
const REPLY_GROUP_ROLE =
  /^(?:team|everyone|all|folks|friends|there|both|guys|gang|family|neighbou?rs|colleagues|customers|clients|tenants|residents|members)(?:\s+(?:and\s+\w+|members?))?$/i;
const REPLY_LEADING_DETERMINER =
  /^(?:the|my|our|your|their|his|her|its|a|an|this|that|these|those|some|any)\s+/i;

function roleGreeting(recipient) {
  const role = recipient.replace(REPLY_LEADING_DETERMINER, "").trim() || recipient;
  return REPLY_GROUP_ROLE.test(role) ? `Hi ${role}, ` : `Dear ${role}, `;
}

function replyAddress(instruction) {
  const s = collapse(instruction);
  let name = "";
  let recipient = "";
  const addr = s.match(REPLY_ADDRESS);
  if (addr) {
    // "Draft an email to Sam thanking him for the quick turnaround" names Sam; the trailing
    // participle clause describes the message, not the recipient.
    const who = addr[1]
      // A relative clause describes the recipient, it is not part of the address:
      // "a client who is asking for a refund" is still "a client".
      .replace(/\s+(?:who|whose|that|which)\b.*$/i, "")
      .replace(
        /\s+(?:thanking|asking|telling|inviting|apologi[sz]ing|confirming|declining|accepting|updating|reminding|letting|wishing|checking|following\s+up|to\s+thank|to\s+ask|to\s+confirm|to\s+apologi[sz]e)\b.*$/i,
        ""
      )
      .replace(/[.,;:!?\s]+$/, "")
      .trim();
    const possessive = who.match(REPLY_POSSESSIVE);
    const bare = who.replace(/^(?:dr|mr|mrs|ms|prof)\.?\s+/i, "").replace(/^[A-Z]\.\s+/, "");
    if (possessive && !REPLY_ROLE_WORDS.has(possessive[1].toLowerCase())) {
      name = possessive[1];
    } else if (
      /^(?:(?:Dr|Mr|Mrs|Ms|Prof)\.?\s+)?(?:[A-Z]\.\s+)?[A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+)?$/.test(who) &&
      !REPLY_ROLE_WORDS.has(bare.toLowerCase()) &&
      !/^(?:the|my|our|your|their|a|an|his|her|its)$/i.test(bare)
    ) {
      name = who;
    } else if (who && countWords(who) <= 5 && !REPLY_OBJECT_RECIPIENT.test(who)) {
      recipient = who;
    }
  }
  let topic = "";
  const about = s.match(REPLY_ABOUT);
  if (about) {
    topic = about[1]
      .replace(REPLY_TOPIC_STOP, "")
      .replace(/^[\s"'“”]+|[\s,;:–—-]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (topic.length > 70) topic = trimToWord(topic, 70);
    if (!/[A-Za-z0-9]/.test(topic)) topic = "";
  }
  return { name, recipient, topic, addressed: Boolean(addr) };
}

function replyDraft(prompt) {
  const body = dropLeadingSalutationLine(
    stripMailHeaders(stripLeadInstruction(stripGreetingBeforeRequest(prompt), REPLY_INSTRUCTION))
  );
  const sentences = splitSentences(stripInlineMarkdown(body));
  let gist = "";
  for (const sentence of sentences) {
    const candidate = sentence.replace(/^[\s"'“”]+|[\s"'“”]+$/g, "").trim();
    if (!candidate) continue;
    if (SALUTATION_SENTENCE.test(candidate)) continue;
    if (SIGN_OFF_ONLY.test(candidate)) break;
    gist = candidate;
    break;
  }
  if (REPLY_INSTRUCTION.test(gist) && sentences.length <= 1) gist = "";
  gist = gist.replace(/[\s,;:]+$/, "");
  if (gist.length > 170) gist = trimToWord(gist, 170);
  if (gist && !/[.!?…]["'”’)]*$/.test(gist)) gist += ".";
  const topic = keywords(prompt, 12)
    .filter((w) => !INSTRUCTION_WORDS.has(w) && !/ing$/.test(w))
    .slice(0, 3);

  const subject = gist
    ? { name: "", recipient: "", topic: "", addressed: false }
    : replyAddress(splitSentences(cleanText(prompt))[0] || "");
  const hello = subject.name ? `Hi ${subject.name}, ` : subject.recipient ? roleGreeting(subject.recipient) : "";
  const closing = [
    "I will look into the details and get back to you shortly.",
    "If anything is urgent before then, just say so and I will move it to the front.",
  ];
  const lines = [];
  if (gist) {
    lines.push(`Thank you for the note — I have read it carefully, and the main point I am taking away is: "${gist}"`);
    lines.push("That makes sense, and I would rather give it a considered answer than a rushed one.");
    lines.push(
      "I will look into the details and get back to you shortly; if anything is urgent before then, just say so and I will move it to the front."
    );
  } else if (subject.topic) {
    lines.push(`${hello}${hello ? "t" : "T"}hank you for the note about ${subject.topic} — I have read it and want to give it a proper answer.`);
    lines.push(...closing);
  } else if (subject.name || subject.addressed || subject.topic) {
    lines.push(`${hello}${hello ? "t" : "T"}hank you for your note — I have read it and want to give it a proper answer.`);
    lines.push(...closing);
  } else if (topic.length) {
    lines.push(
      `Thank you for reaching out about ${listWords(topic)} — I have read your message and want to give it a proper answer.`
    );
    lines.push("I will look into the details and get back to you shortly.");
    lines.push("If anything is urgent before then, just say so and I will move it to the front.");
  } else {
    lines.push("Thank you for your message — I have read it and want to give it a proper answer.");
    lines.push("I will look into the details and get back to you shortly.");
    lines.push("If anything is urgent before then, just say so and I will move it to the front.");
  }
  return (
    `Draft reply\n\n${lines.join(" ")}\n\n` +
    "Written by the built-in demo engine. Connect a real model in Engines to draft in your own voice."
  );
}

// Turn notes into clean summary sentences: markdown headings label the notes rather than
// becoming bullets, list markers ("- ", "1. ", checkbox, TODO) and emphasis markers are
// dropped before sentences are split, so "1. Kitchen over budget" is one sentence, not "1.".
const LEAD_IN_LABEL =
  /^(?:here (?:are|is)|below (?:are|is)|these are|the following are)\b[^.!?\n]{0,60}\b(?:notes?|memo|minutes|transcript|text|e-?mails?|messages?|recap|summary|document)\b[.!]?$/i;

function summarySentences(body) {
  const lines = cleanText(body).replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const isLabel = (line) => isMarkdownHeading(line) || looksLikeHeading(stripListMarker(line), true);
  const hasContent = lines.some((l) => !isLabel(l));
  const out = [];
  for (const line of lines) {
    if (isLabel(line)) {
      // Markdown headings and label lines ("Meeting notes", "Attendees: Ana, Bo") describe
      // the notes; they only become a bullet when the input has nothing else to condense.
      if (hasContent) continue;
      const label = stripInlineMarkdown(stripListMarker(line).replace(/^#{1,6}\s+/, "")).trim();
      if (/[A-Za-z0-9]/.test(label) && !out.includes(label)) out.push(label);
      continue;
    }
    const cleaned = stripInlineMarkdown(stripListMarker(line));
    for (const piece of splitSentences(cleaned)) {
      const text = piece.replace(/^[-*•–—+]\s+/, "").trim();
      if (/[A-Za-z0-9]/.test(text)) out.push(text);
    }
  }
  // "Here are my meeting notes." introduces the notes; it is not one of their points.
  while (out.length > 1 && LEAD_IN_LABEL.test(out[0])) out.shift();
  return out;
}

// A prompt that is nothing but the summarising instruction ("Summarize:", "Summarize the
// following:", "Please summarize the text below:", "TL;DR:") has no content to condense, even
// when it ends with a colon or names the document. Anything that carries real content after the
// instruction ("Summarize this: The bench is tidy.") or spans several lines is still summarized.
const SUMMARY_ONLY = new RegExp(
  "^(?:(?:please|kindly)\\s+)?" +
    "(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?" +
    "(?:" +
    "(?:summari[sz]e|condense|digest|tl;?dr)" +
      "(?:\\s+(?:(?:the|these|this|those|that|my|our|your)\\s+)?" +
      "(?:[\\w'’-]+\\s+){0,4}?" +
      "(?:notes?|text|document|article|page|content|paragraph|passage|e-?mails?|transcript|following|below|above|it|this|that)" +
      "(?:\\s+(?:below|above|for me|please|in bullets?|in bullet points?|into bullets?|as bullets?))*" +
    ")?" +
    "|(?:give|write|make|pull|produce|create|draft|prepare|build|put together|get)\\s+(?:me\\s+|us\\s+)?" +
      "(?:a\\s+|an\\s+|the\\s+)?(?:quick\\s+|short\\s+|brief\\s+)?(?:summary|summaries|tl;?dr|digest|bullets?|bullet points?|key points|takeaways?)" +
      "(?:\\s+(?:please|for me))?" +
    "|(?:i\\s+(?:need|want)|i(?:'d| would)\\s+like)\\s+(?:a\\s+|an\\s+|the\\s+)?(?:quick\\s+|short\\s+)?(?:summary|summaries|tl;?dr|digest)" +
    ")$",
  "i"
);

function isSummaryInstructionOnly(compact) {
  if (!compact || /\n/.test(compact)) return false;
  const s = collapse(compact).replace(/[\s:;,.!]+$/, "");
  return Boolean(s) && SUMMARY_ONLY.test(s);
}

function summaryReply(prompt) {
  const raw = stripGreetingBeforeRequest(cleanText(prompt)).replace(/\r/g, "").trim();
  const compact = raw.split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
  const stripped = stripLeadInstruction(raw, SUMMARY_INSTRUCTION);
  // A prompt that is only the instruction ("Give me a summary", "Summarize the following:",
  // "Can you summarize the key points of this article?", "Summarize the meeting notes please")
  // has nothing to condense; quoting the instruction back as a bullet would be noise, so treat
  // it as an empty input. "Summarize the bench is tidy" carries real content and is still
  // summarized normally.
  const nounRequest =
    /\b(?:give|write|make|create|draft|prepare|produce|build|need|want|like|get|provide|offer)\b[^.\n]{0,36}\b(?:summary|summaries|tl;?dr|digest|bullets?|bullet points?|key points|takeaways?)\b/i.test(compact);
  const docOnly = isSummaryInstructionOnly(compact);
  const questionForm = /\?\s*$/.test(compact);
  const bareInstruction =
    stripped === compact && !/\n/.test(compact) && PROMPT_SUMMARY_REQUEST.test(compact) && (nounRequest || docOnly || questionForm);
  const body = bareInstruction ? "" : stripped;
  const sentences = summarySentences(body);
  const kws = keywords(body, 4);
  const wordCount = countWords(body);
  const candidates = [];
  for (const s of sentences.slice(0, 3)) candidates.push(trimToWord(s, 150));
  if (kws.length) candidates.push(`Key terms: ${kws.join(", ")}`);
  if (wordCount > 0) {
    candidates.push(`Length: ${wordCount} word${wordCount === 1 ? "" : "s"} of input, condensed to its main thread.`);
  }
  const fillers = [
    "No text was provided, so there is nothing to summarize yet.",
    "Share a few sentences and the main points will be pulled out here.",
    "Short notes work best as a single topic; longer ones give more to condense.",
  ];
  for (const filler of fillers) {
    if (candidates.length >= 3) break;
    candidates.push(filler);
  }
  const bullets = candidates.slice(0, 3).map((b) => `- ${b}`);
  return (
    `Summary\n${bullets.join("\n")}\n\n` +
    "Summarized by the built-in demo engine. Connect a real model in Engines for fuller summaries."
  );
}

// Shape of a question, so the structured thoughts fit what is being asked instead of repeating
// one generic take on every prompt. Only the opening line decides.
// - live: "what time is it in Tokyo", "what's the weather in Paris", "the latest news on …" — things
//   that need a clock, a feed or the internet, which the demo engine does not have.
// - comparison: "difference between X and Y", "compare X vs Y", "which is better", "is it better to X or Y"
// - factual: "why …", "what is …", "how does …", "when …" that does not ask for advice or a plan
// - advice: everything else ("how do I …", "should I …", "what is a good way to …")
const LIVE_QUESTION = new RegExp(
  [
    // clock and calendar
    "\\bwhat\\s+time\\s+(?:is\\s+it\\b|is\\s+it\\s+in\\b|in\\b[^?\\n]{1,40}\\bis\\s+it\\b)",
    "\\bwhat(?:'s| is| was)\\s+the\\s+(?:time|date|day)\\b",
    "\\bwhat\\s+day\\s+is\\s+(?:it|today)\\b",
    "\\bwhat(?:'s| is| was)\\s+today(?:'s)?\\s+date\\b",
    // weather
    "\\bwhat(?:'s| is| will| does)\\s+(?:the\\s+)?(?:weather|forecast)\\b",
    "\\bhow(?:'s| is)\\s+the\\s+weather\\b",
    "\\bweather\\s+(?:like\\s+)?(?:in|for|today|tomorrow|this\\s+(?:morning|afternoon|evening|week|weekend)|right\\s+now)\\b",
    "\\bforecast\\s+(?:for|in|today|tomorrow)\\b",
    "\\bis\\s+it\\s+(?:going\\s+to\\s+|gonna\\s+)?(?:rain|snow|sunny|hot|cold|windy)\\b",
    "\\bwill\\s+it\\s+(?:rain|snow|be\\s+(?:hot|cold|sunny|warm|windy))\\b",
    "\\btemperature\\s+(?:in|today|tomorrow|right\\s+now)\\b",
    // news, scores, markets
    "\\b(?:latest|today(?:'s)?|breaking|current|live)\\s+(?:news|headlines?|scores?|stock\\s+prices?|share\\s+prices?|weather|exchange\\s+rates?)\\b",
    "\\b(?:news|headlines?|scores?|stock\\s+prices?|share\\s+prices?|exchange\\s+rates?)\\s+(?:of|for|on|in|from|today|right\\s+now|this\\s+(?:morning|week|weekend))\\b",
    "\\bstock\\s+price\\s+(?:of|for)\\b",
  ].join("|"),
  "i"
);
// Choice questions ("Should I learn Rust or Go?", "How do I choose between a laptop and a
// tablet?", "Which should I pick, Rust or Go?") compare two options just like "X vs Y" does.
const CHOICE_VERBS =
  "(?:choose|pick|get|buy|learn|use|take|study|try|go\\s+with|opt\\s+for|start\\s+with|invest\\s+in|hire|rent|build|book|watch|read|play|visit|switch\\s+to|stick\\s+with)";
// "… or is there a CLI?", "… or not": an or-clause asks a separate question instead of naming
// a second option, so it does not turn a should-question into a comparison.
const OPTION_OR =
  "\\bor\\b(?!\\s+(?:is|are|was|were|do|does|did|can|could|should|would|will|what|how|why|when|where|who|which|not|no)\\b)";
const COMPARISON_QUESTION = new RegExp(
  [
    "\\b(?:difference between|differences?|differ|compare|comparison|versus|vs\\.?|better than|worse than|which is (?:better|faster|cheaper|safer|easier|more))\\b",
    "\\b(?:trade-?offs?|pros?\\s+and\\s+cons?|advantages?\\s+and\\s+disadvantages?|benefits?\\s+and\\s+drawbacks?)\\s+(?:between|of|for|in|with)\\s+.+?\\s+(?:and|vs\\.?|versus|or)\\s+.+",
    "\\bis\\s+(?:it|this|that)\\s+better\\s+to\\b[^?\\n]*\\bor\\b",
    "\\bwhat(?:'s|\\s+is)\\s+better\\b[^?\\n]*\\bor\\b",
    "\\b(?:choos(?:e|ing)|decid(?:e|ing)|pick(?:ing)?|select(?:ing)?|opt(?:ing)?|torn)\\s+between\\b",
    `\\bshould\\s+(?:i|we)\\s+${CHOICE_VERBS}\\b[^?\\n]*${OPTION_OR}`,
    `\\b(?:which|what)\\s+(?:one\\s+)?should\\s+(?:i|we)\\s+(?:choose|pick|get|buy|use|take)\\b[^?\\n]*${OPTION_OR}`,
  ].join("|"),
  "i"
);
// A side that opens like a clause ("… or is there a CLI?", "… or not") is not an option.
const NON_OPTION_LEAD =
  /^(?:is|are|was|were|do|does|did|can|could|should|would|will|what|how|why|when|where|who|which|if|whether|not|no)\b/;

function questionShape(prompt) {
  const first = questionCandidate(prompt);
  const q = collapse(first).toLowerCase();
  if (LIVE_QUESTION.test(q)) return "live";
  if (COMPARISON_QUESTION.test(q)) {
    return "comparison";
  }
  const qualifier =
    "(?:way|place|time|option|choice|idea|subject|name|title|approach|tool|strategy|routine|method|routine)";
  const goalOrAdvice =
    new RegExp(
      "\\b(?:should|could|would|ideas?|suggest\\w*|recommend\\w*|tips?|advice|help\\s+me|how\\s+to|" +
        "how\\s+(?:do|can|could|should|would)\\s+(?:i|we|you)|" +
        "where\\s+(?:can|could|should|would)\\s+(?:i|we|you)\\b|" +
        `(?:good|best|simple|easy|quick|great|nice|cheap|safe|healthy|effective)\\s+${qualifier}|` +
        "worth (?:it\\b|\\w+ing\\b|the|a|an)|(?:is|would)\\s+(?:it|this|that)\\s+better\\s+(?:to|for))\\b"
    ).test(q);
  const howMany =
    "(?:much|many|long|far|old|tall|big|large|small|fast|slow|soon|heavy|hot|cold|deep|high|wide|often)\\b";
  const factualLead =
    new RegExp(
      "^(?:(?:so|and|but|then|also|ok(?:ay)?|well)\\s+)*(?:why|when|where|who|whom|whose|what(?:'s|\\s+(?:is|are|was|were|does|causes|happens|makes))|" +
        `how(?:'s|\\s+(?:(?:does|do|did|is|are)\\b|${howMany}))` +
        "|is|are|was|were|does|do|did|can|will|explain|describe|tell\\s+me\\s+about|walk\\s+me\\s+through)\\b"
    ).test(q);
  // Generic action verbs ("start", "get", "make", "plan") only point to advice when the question
  // is framed around the asker ("How do I start …", "Where can we get …"). In a plain
  // third-person factual question they name the topic itself ("When did the internet start?",
  // "How do plants get water?"), so those stay factual.
  const plainFactual =
    new RegExp(
      "^(?:(?:so|and|but|then|also|ok(?:ay)?|well)\\s+)*(?:why|when|where|who|whom|whose|what(?:'s|\\s+(?:is|are|was|were|does|causes|happens|makes))|" +
        `how(?:'s|\\s+(?:(?:does|do|did)\\s+(?!i\\b|we\\b|you\\b)|(?:is|are)\\b|${howMany}))` +
        "|is|are|was|were|does|do|did|explain|describe|tell\\s+me\\s+about|walk\\s+me\\s+through)\\b"
    ).test(q);
  const askerFramed = /\b(?:i|i'm|we|we're|my|our|your|me|us)\b/.test(q);
  return factualLead && !goalOrAdvice && !(askerFramed && !plainFactual) ? "factual" : "advice";
}

// Generic action verbs that often open advice questions ("How do I choose…", "What should I
// cook…"). They are skipped only when they are the first topic word of an advice question, so
// domain nouns elsewhere ("a business plan", "buy or rent") stay in the keyword list.
const QUESTION_LEAD_VERBS = new Set(
  (
    "choose pick start started starting begin build plan cook fix improve avoid deal handle manage " +
    "solve save lose gain look buy prepare clean stop quit try include"
  ).split(" ")
);
// "How do I choose between…", "Should I pick…", "Torn between…": only the act of deciding is
// skipped when picking keywords for a comparison, so real options like "rent or buy" stay listed.
const DECISION_VERBS = new Set("choose choosing pick picking decide deciding select selecting opt opting torn hire hiring".split(" "));
const CHOICE_VERB_WORDS = new Set(
  "choose pick get buy learn use take study try go opt start invest hire rent build book watch read play visit switch stick".split(" ")
);

function questionKeywords(prompt, limit, shape) {
  const list = keywords(prompt, limit + 1);
  // "How do I choose between…" / "Should I pick…": the opening verb names the act of deciding,
  // not the topic, so it is skipped. Real options ("rent or buy") stay listed.
  if (shape === "advice" && list.length && QUESTION_LEAD_VERBS.has(list[0])) list.shift();
  if (shape === "comparison" && list.length && DECISION_VERBS.has(list[0])) list.shift();
  return list.slice(0, limit);
}

// Trailing context that qualifies the comparison rather than naming the second side
// ("… coffee for a morning routine" → "coffee").
const COMPARISON_TAIL =
  /\s+(?:for|when|if|in\s+terms\s+of|regarding|at|in|on|under|during|while|from)\s+.*$/;

function cleanComparisonSide(raw) {
  return collapse(raw || "")
    .toLowerCase()
    .replace(/^[\s"'“”‘’(]+|[\s"'“”‘’().,!?:;]+$/g, "")
    .replace(/[,\s]+(?:please|thanks|thank you)$/i, "")
    .replace(/^[\s"'“”‘’(]+|[\s"'“”‘’().,!?:;]+$/g, "")
    .replace(/^(?:the|a|an)\s+/, "")
    .replace(/^to\s+/, "")
    .trim();
}

// The two subjects a comparison question names, in order ("hash map" and "balanced tree"), so
// multi-word subjects are judged as whole phrases rather than split into loose keywords. Returns
// null when the question does not name two cleanly separated sides; the caller then falls back
// to the question keywords.
function comparisonSides(prompt) {
  const first = questionCandidate(prompt);
  if (!first) return null;
  const q = collapse(first).toLowerCase().replace(/[?!.]+$/, "").trim();
  if (!q) return null;
  const patterns = [
    /\bhow\s+(?:do|does|are|is)\s+(.+?)\s+(?:and|vs\.?|versus)\s+(.+?)\s+(?:differ|different|compare|compared)\b/,
    /\bhow\s+(?:does|do|is|are)\s+(.+?)\s+(?:differ|different)\s+from\s+(.+)$/,
    /\bhow\s+(?:does|do)\s+(.+?)\s+compare\s+(?:to|with|against)\s+(.+)$/,
    /\b(?:differences?|differ|comparison|compare|contrast)\s+(?:between|of|among)\s+(.+?)\s+(?:and|vs\.?|versus)\s+(.+)$/,
    /\b(?:trade-?offs?|pros?\s+and\s+cons?|advantages?\s+and\s+disadvantages?|benefits?\s+and\s+drawbacks?)\s+(?:between|of|for|in|with)\s+(.+?)\s+(?:and|vs\.?|versus|or)\s+(.+)$/,
    /\bcompare\s+(.+?)\s+(?:and|vs\.?|versus|with|to)\s+(.+)$/,
    /\bwhich\s+(?:is|are|one\s+is|of\s+these\s+is)\s+(?:\w+\s+)?better\s*[:,]?\s*(?:for\s+.+?,\s*)?(.+?)\s+(?:or|vs\.?|versus)\s+(.+)$/,
    /\bwhat(?:'s|\s+is)\s+better\s*[:,]?\s*(?:for\s+.+?,\s*)?(.+?)\s+(?:or|vs\.?|versus)\s+(.+)$/,
    /\bis\s+(?:it|this|that)\s+better\s+to\s+(.+?)\s+(?:or|than)\s+(.+)$/,
    /\b(?:choos(?:e|ing)|decid(?:e|ing)|pick(?:ing)?|select(?:ing)?|opt(?:ing)?|torn)\s+between\s+(.+?)\s+(?:and|or|vs\.?|versus)\s+(.+)$/,
    new RegExp(`\\bshould\\s+(?:i|we)\\s+${CHOICE_VERBS}\\s+(.+?)\\s+(?:or|vs\\.?|versus)\\s+(.+)$`),
    /\b(?:which|what)\s+(?:one\s+)?should\s+(?:i|we)\s+(?:choose|pick|get|buy|use|take)\s*,?\s*(.+?)\s+(?:or|vs\.?|versus)\s+(.+)$/,
    /^(.+?)\s+(?:vs\.?|versus|compared\s+(?:to|with))\s+(.+)$/,
  ];
  for (const re of patterns) {
    const m = re.exec(q);
    if (!m) continue;
    const a = cleanComparisonSide(m[1]);
    const b = cleanComparisonSide(m[2].replace(COMPARISON_TAIL, ""));
    if (!a || !b || a === b) continue;
    if (!/^[a-z0-9][a-z0-9 '’/&+.-]*$/.test(a) || !/^[a-z0-9][a-z0-9 '’/&+.-]*$/.test(b)) continue;
    if (NON_OPTION_LEAD.test(a) || NON_OPTION_LEAD.test(b)) continue;
    if (a.length > 44 || b.length > 44 || countWords(a) > 6 || countWords(b) > 6) continue;
    return [a, b];
  }
  return null;
}

// Fallback topic words for each question shape when the prompt is too short to give three
// keywords ("Why?", "What is 2 + 2?"). They keep the structured thoughts grammatical and
// on-topic for that shape instead of reusing the goal-setting wording for a factual question.
const QUESTION_FALLBACKS = Object.freeze({
  live: Object.freeze(["real-time facts", "the context around it", "your next step"]),
  comparison: Object.freeze(["the first option", "the second option", "the trade-offs"]),
  factual: Object.freeze(["the subject", "a concrete example", "the wider context"]),
  advice: Object.freeze(["the main goal", "the options in front of you", "the trade-offs"]),
});

// Plain arithmetic ("What is 17 * 23?", "Calculate (12 + 8) / 4"): the demo engine cannot reason,
// but it can evaluate a bare expression exactly with a small parser, so it gives the real number
// instead of only describing how to approach the sum. Word problems and anything else fall through.
const ARITH_LEAD =
  /^(?:(?:so|and|but|then|also|ok(?:ay)?|well)\s+)*(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:what(?:'s|s|\s+is|\s+does|\s+do\s+you\s+get\s+(?:for|when\s+you\s+\w+))|how\s+much\s+is|calculate|compute|work\s+out|evaluate|solve)\s+(.+)$/i;

function arithmeticExpression(prompt) {
  const first = questionCandidate(prompt);
  if (!first || first.length > 160) return null;
  const lead = ARITH_LEAD.exec(first);
  if (!lead) return null;
  let expr = lead[1]
    .trim()
    .replace(/(?:\s+please)?[?.!\s]*$/i, "")
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/[×✕]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–]/g, "-")
    .replace(/\bmultiplied\s+by\b/g, "*")
    .replace(/\bdivided\s+by\b/g, "/")
    .replace(/\bplus\b/g, "+")
    .replace(/\bminus\b/g, "-")
    .replace(/\btimes\b/g, "*")
    .replace(/(\d)\s*x\s*(?=[\d(])/g, "$1*")
    .replace(/\s+/g, " ")
    .trim();
  if (expr.length > 120 || !/^[\d\s+\-*/().]+$/.test(expr) || !/\d/.test(expr) || !/[+\-*/]/.test(expr)) return null;
  return expr;
}

function parseArithmetic(src) {
  let i = 0;
  const skip = () => {
    while (i < src.length && src[i] === " ") i++;
  };
  function primary() {
    skip();
    if (src[i] === "(") {
      i++;
      const v = sum();
      skip();
      if (src[i] !== ")") throw new Error("paren");
      i++;
      return v;
    }
    const m = /^\d+(?:\.\d+)?|^\.\d+/.exec(src.slice(i));
    if (!m) throw new Error("number");
    i += m[0].length;
    return Number(m[0]);
  }
  function unary() {
    skip();
    if (src[i] === "-") {
      i++;
      return -unary();
    }
    if (src[i] === "+") {
      i++;
      return unary();
    }
    return primary();
  }
  function product() {
    let v = unary();
    for (;;) {
      skip();
      const op = src[i];
      if (op !== "*" && op !== "/") return v;
      i++;
      const rhs = unary();
      if (op === "/" && rhs === 0) throw new Error("zero");
      v = op === "*" ? v * rhs : v / rhs;
    }
  }
  function sum() {
    let v = product();
    for (;;) {
      skip();
      const op = src[i];
      if (op !== "+" && op !== "-") return v;
      i++;
      const rhs = product();
      v = op === "+" ? v + rhs : v - rhs;
    }
  }
  const value = sum();
  skip();
  if (i !== src.length || !Number.isFinite(value)) throw new Error("syntax");
  return value;
}

function formatArithmetic(value) {
  if (Number.isInteger(value)) return String(value);
  const tidy = Number(value.toPrecision(12));
  return String(tidy);
}

// A short fixed list of country capitals: the one factual lookup the demo engine keeps.
// Keys are lowercase country names and common aliases; values are [display country, capital].
const CAPITALS = new Map([
  ["france", ["France", "Paris"]],
  ["germany", ["Germany", "Berlin"]],
  ["italy", ["Italy", "Rome"]],
  ["spain", ["Spain", "Madrid"]],
  ["portugal", ["Portugal", "Lisbon"]],
  ["united kingdom", ["the United Kingdom", "London"]],
  ["uk", ["the United Kingdom", "London"]],
  ["great britain", ["the United Kingdom", "London"]],
  ["ireland", ["Ireland", "Dublin"]],
  ["netherlands", ["the Netherlands", "Amsterdam"]],
  ["the netherlands", ["the Netherlands", "Amsterdam"]],
  ["belgium", ["Belgium", "Brussels"]],
  ["switzerland", ["Switzerland", "Bern"]],
  ["austria", ["Austria", "Vienna"]],
  ["sweden", ["Sweden", "Stockholm"]],
  ["norway", ["Norway", "Oslo"]],
  ["denmark", ["Denmark", "Copenhagen"]],
  ["finland", ["Finland", "Helsinki"]],
  ["iceland", ["Iceland", "Reykjavik"]],
  ["poland", ["Poland", "Warsaw"]],
  ["czech republic", ["the Czech Republic", "Prague"]],
  ["czechia", ["Czechia", "Prague"]],
  ["hungary", ["Hungary", "Budapest"]],
  ["greece", ["Greece", "Athens"]],
  ["romania", ["Romania", "Bucharest"]],
  ["ukraine", ["Ukraine", "Kyiv"]],
  ["russia", ["Russia", "Moscow"]],
  ["turkey", ["Turkey", "Ankara"]],
  ["canada", ["Canada", "Ottawa"]],
  ["united states", ["the United States", "Washington, D.C."]],
  ["usa", ["the United States", "Washington, D.C."]],
  ["us", ["the United States", "Washington, D.C."]],
  ["mexico", ["Mexico", "Mexico City"]],
  ["brazil", ["Brazil", "Brasilia"]],
  ["argentina", ["Argentina", "Buenos Aires"]],
  ["chile", ["Chile", "Santiago"]],
  ["peru", ["Peru", "Lima"]],
  ["colombia", ["Colombia", "Bogota"]],
  ["japan", ["Japan", "Tokyo"]],
  ["china", ["China", "Beijing"]],
  ["south korea", ["South Korea", "Seoul"]],
  ["india", ["India", "New Delhi"]],
  ["thailand", ["Thailand", "Bangkok"]],
  ["vietnam", ["Vietnam", "Hanoi"]],
  ["indonesia", ["Indonesia", "Jakarta"]],
  ["philippines", ["the Philippines", "Manila"]],
  ["australia", ["Australia", "Canberra"]],
  ["new zealand", ["New Zealand", "Wellington"]],
  ["egypt", ["Egypt", "Cairo"]],
  ["morocco", ["Morocco", "Rabat"]],
  ["kenya", ["Kenya", "Nairobi"]],
  ["nigeria", ["Nigeria", "Abuja"]],
  ["ethiopia", ["Ethiopia", "Addis Ababa"]],
  ["saudi arabia", ["Saudi Arabia", "Riyadh"]],
  ["iran", ["Iran", "Tehran"]],
  ["iraq", ["Iraq", "Baghdad"]],
  ["pakistan", ["Pakistan", "Islamabad"]],
  ["malaysia", ["Malaysia", "Kuala Lumpur"]],
  ["singapore", ["Singapore", "Singapore"]],
  ["nepal", ["Nepal", "Kathmandu"]],
  ["cuba", ["Cuba", "Havana"]],
]);

// Only a question or a direct ask for the capital qualifies; a request that merely mentions a
// capital ("Write a poem about the capital of France") is left to the regular reply shapes.
const CAPITAL_ASK_LEAD = /^(?:what|which|who|is|was|were|are|name|tell\s+me|list|give|do\s+you\s+know|can\s+you\s+(?:name|tell|say)|could\s+you\s+(?:name|tell|say)|please\s+(?:name|tell|say)|i(?:'m| am)\s+curious)\b/i;
const CAPITAL_ASK_PATTERNS = [
  /\bcapital(?:\s+city)?\s+of\s+(?:the\s+)?([a-z][a-z .'-]{1,40})$/,
  /\b([a-z][a-z .'-]{1,40}?)'s\s+capital(?:\s+city)?$/,
];

function capitalReply(prompt) {
  const candidate = questionCandidate(prompt);
  if (!candidate || !CAPITAL_ASK_LEAD.test(candidate)) return null;
  const normalized = candidate.toLowerCase().replace(/[?!.\s]+$/, "").replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  // Drop the ask lead-in ("what is", "tell me the", ...) so the country is all that is left to match.
  const subject = normalized
    .replace(/^(?:(?:please|tell\s+me|name|list|give|do\s+you\s+know|what(?:'s)?|which|who|is|was|are|were|can\s+you|could\s+you|i(?:'m| am)\s+curious(?:\s+about)?)\s+)*(?:the\s+)?/, "")
    .trim();
  if (!subject) return null;
  let entry = null;
  for (const re of CAPITAL_ASK_PATTERNS) {
    const m = re.exec(subject);
    if (!m) continue;
    const key = m[1].trim().replace(/^the /, "");
    if (CAPITALS.has(key)) {
      entry = CAPITALS.get(key);
      break;
    }
  }
  if (!entry) return null;
  const [country, capital] = entry;
  return [
    `${capital} is the capital of ${country} — one of the few facts the demo engine keeps in a short fixed list.`,
    "",
    `- Country: ${country}`,
    `- Capital: ${capital}`,
    "- To check: a map or encyclopedia confirms it in seconds; for anything outside this list, a real model is the better guide.",
    "",
    "That answer is a rule-based lookup, not a language model, so connect a real engine in Engines when you need more than plain capitals.",
    "",
    DEMO_NOTE_QUESTION,
  ].join("\n");
}

function arithmeticReply(prompt) {
  const expr = arithmeticExpression(prompt);
  if (!expr) return null;
  let value;
  try {
    value = parseArithmetic(expr);
  } catch {
    return null;
  }
  if (!Number.isFinite(value) || Math.abs(value) >= 1e15) return null;
  const result = formatArithmetic(value);
  return [
    `The demo engine can work that one out exactly: ${expr} = ${result}.`,
    "",
    `- Expression: ${expr}`,
    `- Result: ${result}`,
    "- To check it: work from the inside out — parentheses first, then multiplication and division, then addition and subtraction.",
    "",
    "This is a rule-based calculation, not a language model, so a real engine in Engines is still the better choice for word problems or anything beyond plain numbers.",
    "",
    DEMO_NOTE_QUESTION,
  ].join("\n");
}

function questionReply(prompt) {
  const arithmetic = arithmeticReply(prompt);
  if (arithmetic) return arithmetic;
  const shape = questionShape(prompt);
  const kws = questionKeywords(prompt, 4, shape);
  const fallback = QUESTION_FALLBACKS[shape] || QUESTION_FALLBACKS.advice;
  const k1 = kws[0] || fallback[0];
  const k2 = kws[1] || fallback[1];
  const k3 = kws[2] || fallback[2];
  // A factual question is not a goal-setting exercise, so it does not open with the advice
  // disclaimer ("it depends on what you want the outcome to be"); it says plainly where a real
  // explanation would start.
  let s1;
  if (shape === "factual") {
    s1 = kws.length
      ? `Your question touches on ${listWords(kws)}, and a straight answer starts with the key detail itself.`
      : "Your question is broad, and a straight answer starts with the key detail itself.";
  } else {
    s1 = kws.length
      ? `Your question touches on ${listWords(kws)}, and the short answer is that it depends on what you want the outcome to be.`
      : "Your question is broad, and the short answer is that it depends on what you want the outcome to be.";
  }
  let s2;
  let bullets;
  let s3;
  if (shape === "live") {
    // The demo engine has no clock, weather feed or internet access, so say that plainly instead
    // of pretending to answer. Fall back to neutral wording when the question has no keywords.
    const topic = kws[0] || "real-time facts";
    const also = kws.length >= 2 ? ` or ${kws[1]}` : "";
    const about = kws.length >= 2 ? ` about ${kws[1]}` : "";
    const second = kws[1] || "the context around it";
    const third = kws[2] || "your next step";
    s2 = `This asks for live information, and the demo engine has no clock, weather feed or news access, so it cannot look up live details about ${topic}${also} for you.`;
    bullets = [
      `- ${capitalize(topic)}: check a live source such as a clock, weather service or news site, because the demo only answers from fixed rules offline.`,
      `- ${capitalize(second)}: a real model can help you reason about it, but only when it is connected to fresh data.`,
      `- ${capitalize(third)}: write down what you already know, so the next step is easier to judge once you have the current facts.`,
    ];
    s3 = `Putting it together: check a live source for current ${topic} information${about}, then bring the result to a real engine in Engines if you want help reasoning about it.`;
  } else if (shape === "comparison") {
    // Keep "between", "difference" and "versus" out of this sentence: they are filler, not topics.
    const sides = comparisonSides(prompt);
    const a = sides ? sides[0] : k1;
    const b = sides ? sides[1] : k2;
    const sideWords = new Set(`${a} ${b}`.split(/[^a-z0-9]+/).filter(Boolean));
    const third = kws.find((k) => !sideWords.has(k) && !CHOICE_VERB_WORDS.has(k)) || "the trade-offs";
    s2 =
      sides !== null || kws.length >= 2
        ? `Since this is a comparison, judge ${a} and ${b} against the same few criteria instead of each one on its own.`
        : "Since this is a comparison, judge the choices against the same few criteria instead of each one on its own.";
    bullets = [
      `- ${capitalize(a)}: note what it is best at, and where it falls short.`,
      `- ${capitalize(b)}: ask the same two questions of the other side so the comparison stays fair.`,
      `- ${capitalize(third)}: decide which of those differences actually matters for your situation.`,
    ];
    s3 = `Putting it together: list what matters most to you, weigh ${a} and ${b} against each point, and let the strongest fit decide.`;
  } else if (shape === "factual") {
    s2 = `This reads as a factual prompt, so a real model would explain ${k1} step by step and then give one concrete example.`;
    bullets = [
      `- ${capitalize(k1)}: the key idea to explain first, in one plain sentence.`,
      `- ${capitalize(k2)}: the detail or everyday example that makes it click.`,
      `- ${capitalize(k3)}: a common misconception worth ruling out.`,
    ];
    s3 = `Putting it together: start from ${k1}, connect it to ${k2}, and check the explanation against ${k3}.`;
  } else {
    s2 =
      "A useful way to approach it is to name the goal first, then test the simplest option that could get you there.";
    bullets = [
      `- ${capitalize(k1)}: decide what a good result looks like for this part before comparing options.`,
      `- ${capitalize(k2)}: start with the simplest approach, change one thing at a time, and note what shifts.`,
      `- ${capitalize(k3)}: keep the real constraints (time, cost, information) visible while you decide.`,
    ];
    s3 = `Putting it together: begin with ${k1}, use what you learn to refine ${k2}, and revisit ${k3} once you have a concrete result.`;
  }
  return `${s1} ${s2}\n\n${bullets.join("\n")}\n\n${s3}\n\n${DEMO_NOTE_QUESTION}`;
}

// A request that arrives as the closing line after the content ("...notes...\nPlease summarize.",
// "The lamp arrived broken.\nDraft a reply to the customer."): the closing line must read as an
// instruction on its own, so notes that merely end with a question or a task line stay notes.
function stripTrailingRequest(prompt, isRequest) {
  const lines = cleanText(prompt).replace(/\r/g, "").split("\n");
  let end = lines.length - 1;
  while (end > 0 && !lines[end].trim()) end--;
  if (end <= 0) return null;
  if (!isRequest(lines[end].trim())) return null;
  const rest = lines.slice(0, end).join("\n").trim();
  return rest || null;
}

// Headings and label lines ("Meeting notes", "Attendees: Ana, Bo") are poor gists when real
// sentences follow them.
function looksLikeHeading(sentence, hasMore) {
  if (!hasMore) return false;
  const s = sentence.trim();
  if (!s || /[.!?…]["'”’)]*$/.test(s)) return false;
  if (/^[^:]{1,48}:\s*$/.test(s)) return true;
  if (/^[A-Z][^:]{0,30}:\s*\S[^.!?]{0,50}$/.test(s) && countWords(s) <= 7) return true;
  return countWords(s) <= 4 && /\b(notes?|memo|agenda|minutes|attendees?|standup|recap|summary|overview|topics?|outline|todo|to-do|tasks?|action items?|transcript)\b/i.test(s);
}

// Strip list markers and markdown headings line by line before splitting sentences, so numbered
// notes give a real gist ("Water temperature matters") instead of a stray marker fragment ("1.").
function firstSubstantiveSentence(text) {
  const lines = cleanText(text).replace(/\r/g, "").split("\n");
  const sentences = [];
  const headings = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (isMarkdownHeading(line)) {
      const label = stripInlineMarkdown(line.replace(/^#{1,6}\s+/, "")).trim();
      if (/[A-Za-z0-9]/.test(label)) headings.push(label);
      continue;
    }
    const body = stripListMarker(line);
    if (!body) continue;
    for (const piece of splitSentences(body)) {
      const cleaned = stripInlineMarkdown(stripListMarker(piece)).trim();
      if (/[A-Za-z0-9]/.test(cleaned)) sentences.push(cleaned);
    }
  }
  if (!sentences.length) return headings.length ? trimToWord(headings[0], 140) : "";
  for (let i = 0; i < sentences.length; i++) {
    if (!looksLikeHeading(sentences[i], i < sentences.length - 1)) return trimToWord(sentences[i], 140);
  }
  return trimToWord(sentences[sentences.length - 1], 140);
}

function genericReply(prompt) {
  const body = cleanText(prompt).trim();
  const kws = keywords(body, 4);
  const gist = firstSubstantiveSentence(body);
  const lines = [
    "Here is a short, structured take on what you shared.",
    "",
    `- Gist: ${gist || "no prompt text was provided, so there is nothing specific to work from yet."}`,
    kws.length
      ? `- Themes: ${listWords(kws)}.`
      : "- Themes: add a sentence or two about the outcome you want and they will be picked out here.",
    "- Suggested next step: write down the single result you want, then list the smallest step that moves toward it.",
    "",
    "If you want a different angle, rephrase the note as a question or ask for a summary, action items, or a draft reply.",
    "",
    DEMO_NOTE_GENERAL,
  ];
  return lines.join("\n");
}

// Only the opening line decides: a block of notes that happens to end with a question
// ("... notes ...\n- Ana will send the deck\nShould I call the bank?") is still notes, not a
// question. A lead-in like "Quick question:" or "Question:" is stripped first, so the rest of
// that line or the next line decides ("Quick question:\nExplain how a heat pump works.").
function looksLikeQuestion(prompt) {
  const lines = cleanText(prompt).replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const first = lines[0];
  if (first.includes("?")) return true;
  const hasLeadIn = stripQuestionLeadIn(first) !== first;
  if (hasLeadIn) {
    if (/\b(question|wondering|wonder|asking|ask)\b/i.test(first) && lines.slice(1).some((l) => l.includes("?"))) {
      return true;
    }
    const candidate = questionCandidate(prompt);
    if (candidate.includes("?")) return true;
    return QUESTION_START.test(candidate) && countWords(candidate) <= 40;
  }
  if (/\b(question|wondering|wonder|asking|ask)\b/i.test(first) && lines.slice(1).some((l) => l.includes("?"))) {
    return true;
  }
  if (IMPERATIVE_OPENING.test(first)) return false;
  return QUESTION_START.test(first) && countWords(first) <= 40;
}

// A prompt that asks for action items gets the action-items reply, but a question that only
// mentions a "to-do list" or "task list" in passing ("How do I write a good to-do list?") is
// asking for advice, not asking for tasks to be extracted from notes.
function promptWantsActions(prompt) {
  const firstLine = cleanText(prompt).split(/\n/).map((line) => line.trim()).find(Boolean) || "";
  const directAsk =
    ACTION_QUESTION_ASK.test(firstLine) ||
    ACTION_WHAT_ARE.test(firstLine) ||
    ACTION_STATE.test(firstLine) ||
    ACTION_WHAT_DO.test(firstLine) ||
    ACTION_BARE_ASK.test(firstLine) ||
    ACTION_ANY.test(firstLine) ||
    Boolean(actionLeadMatch(firstLine));
  if (!directAsk && !WANTS_ACTIONS.test(prompt)) return false;
  if (!looksLikeQuestion(prompt)) return true;
  if (directAsk) return true;
  // Notes that merely contain a question later ("... Who owns the rollout?") are still notes
  // when the opening line is not a question and task lines are present.
  return !looksLikeQuestion(firstLine) && extractActionItems(prompt).length > 0;
}

// System prompts are read clause by clause so a rule that declines one kind of output
// ("Do not extract action items. Summarize instead.") is honoured without cancelling a
// separate positive request in another clause. A positive request that comes before the
// decline inside the same clause ("Extract action items without inventing tasks") also wins.
function systemClauses(system) {
  return cleanText(system)
    .replace(/\r/g, "")
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
}
const DECLINES_ACTIONS_CLAUSE = new RegExp(
  "\\b(?:do not|don'?t|never|without|avoid|skip|omit|refrain from|stop|no need to|not)\\b" +
    "(?:(?!\\bbut\\b)[^.\\n;,]){0,24}?\\b(?:" +
    "extract(?:ing)?|list(?:ing)?|pull(?:ing)? out|find(?:ing)?|identify(?:ing)?|collect(?:ing)?|" +
    "creat(?:e|ing)|mak(?:e|ing)|prepar(?:e|ing)|writ(?:e|ing)|build(?:ing)?|add(?:ing)?|includ(?:e|ing)|" +
    "giv(?:e|ing)|show(?:ing)?|turn(?:ing)?|format(?:ting)?|organi[sz](?:e|ing)|track(?:ing)?|" +
    "scan(?:ning)?|pars(?:e|ing)|mention(?:ing)?|discuss(?:ing)?|us(?:e|ing)|focus(?:ing)?|refer(?:ring)?|" +
    "talk(?:ing)? about|suggest(?:ing)?|recommend(?:ing)?" +
    ")\\b(?:(?!\\bbut\\b)[^.\\n;,]){0,40}?\\b" +
    "(?:action items?|action points?|tasks?|to-?dos?|to-?do lists?|task lists?|next steps?)\\b" +
    "|\\b(?:no|without|not|never|skip|omit|avoid|exclude|drop)\\s+" +
    "(?:(?!(?:in|inside|within|for|to|when|while|from|on|if|that|which)\\b)\\w+\\s+){0,2}?" +
    "(?:action items?|action points?|tasks?|to-?dos?|to-?do lists?|task lists?|next steps?)\\b",
  "i"
);
const DECLINES_REPLY_CLAUSE = new RegExp(
  "\\b(?:do not|don'?t|never|without|avoid|skip|omit|refrain from|stop|no need to|not)\\b" +
    "(?:(?!\\bbut\\b)[^.\\n;,]){0,24}?\\b(?:" +
    "draft(?:ing)?|writ(?:e|ing)|compos(?:e|ing)|craft(?:ing)?|creat(?:e|ing)|mak(?:e|ing)|prepar(?:e|ing)|" +
    "typ(?:e|ing)|send(?:ing)?|produc(?:e|ing)|generat(?:e|ing)|respond(?:ing)?|repl(?:y|ying)|" +
    "answer(?:ing)?|mention(?:ing)?|includ(?:e|ing)|add(?:ing)?" +
    ")\\b(?:(?!\\bbut\\b)[^.\\n;,]){0,40}?\\b" +
    "(?:replies|reply drafts?|reply|responses?|e-?mails?|messages?|write back|back)\\b" +
    "|\\b(?:no|not|never|without|avoid|skip|omit|refrain from|stop)\\s+" +
    "(?:(?!(?:in|inside|within|for|to|when|while|from|on|if|that|which)\\b)\\w+\\s+){0,2}?" +
    "(?:replies|reply drafts?|a reply|an? e-?mail|an? response|an? message)\\b" +
    "|\\b(?:replies|reply drafts?|reply drafting|responding)\\s+(?:is|are)\\s+" +
    "(?:not|never|unnecessary|optional|discouraged)\\b",
  "i"
);
function systemWantsActions(system) {
  for (const clause of systemClauses(system)) {
    const decline = DECLINES_ACTIONS_CLAUSE.exec(clause);
    if (decline) {
      if (!WANTS_ACTIONS.test(clause.slice(0, decline.index))) continue;
      return true;
    }
    if (WANTS_ACTIONS.test(clause)) return true;
  }
  return false;
}
// "Reply to Sam" / "Reply to Dana and Bo" name a real recipient, so a reply draft is the task;
// generic style rules such as "Reply to the user's questions" stay excluded above.
const WANTS_REPLY_TO_NAME = /\b[Rr]eply\s+to\s+(?:[A-Z][\w'-]+(?:\s+[A-Z][\w'-]+){0,2})\b/;
function systemWantsReply(system) {
  for (const clause of systemClauses(system)) {
    if (WANTS_REPLY_TO_NAME.test(clause)) return true;
    const decline = DECLINES_REPLY_CLAUSE.exec(clause);
    if (decline) {
      if (!WANTS_REPLY_SYSTEM.test(clause.slice(0, decline.index))) continue;
      return true;
    }
    if (WANTS_REPLY_SYSTEM.test(clause)) return true;
  }
  return false;
}

// A greeting addressed to the engine before a real task ("Hi, can you summarize this: …",
// "Hello, please draft a reply to Sam: …", "Hey, extract action items: …", "Hi, how do I …?")
// is read as address, not as part of the instruction, so routing and shaping look past it.
const GREETING_PREFIX =
  /^(?:(?:hi|hiya|hello|hey|howdy|greetings|yo|good\s+(?:morning|afternoon|evening))(?:\s+(?:there|again|team|all|everyone|folks|jackfield|demo))?)\s*[,!.:;\-–—]+\s*/i;

function stripGreetingPrefix(prompt) {
  const p = cleanText(prompt).replace(/\r/g, "");
  const stripped = p.replace(GREETING_PREFIX, "");
  return stripped.trim() ? stripped : p;
}

// In a reply or summary body the greeting is only address when a request follows it ("Hello,
// please draft a reply to Sam: …"). "Hi, I ordered the lamp…" is the message itself and keeps
// its greeting inside the quote.
const GREETING_THEN_REQUEST =
  /^(?:please|kindly|can\s+you|could\s+you|would\s+you|will\s+you|help\s+(?:me|us)|i\s+need\s+you|i\s+want\s+you|i'd\s+like\s+you|(?:reply|respond|write|write\s+back|draft|compose|craft|create|make|prepare|type|send|put\s+together|summari[sz]e|condense|digest|extract|list|pull\s+out|find|identify|collect|give|show|turn)\b)/i;

function stripGreetingBeforeRequest(prompt) {
  const p = cleanText(prompt).replace(/\r/g, "");
  const stripped = p.replace(GREETING_PREFIX, "");
  return stripped.trim() && GREETING_THEN_REQUEST.test(stripped.trim()) ? stripped : p;
}

// Greetings and questions about the demo itself ("Hi", "Who are you?", "What can you do?") get a
// direct, honest introduction instead of a generic take on a one-line prompt. Only a prompt that
// is nothing but small talk qualifies; system-level work instructions (reply / summary / action
// items) are handled before this, and a greeting attached to a real task falls through to the
// question or generic branch as before.
const SMALL_TALK_GREETING_LEAD =
  /^(?:(?:hi|hiya|hello|hey|howdy|greetings|yo|good\s+(?:morning|afternoon|evening))(?:\s+(?:there|again|jackfield|demo))?)\s*[,!.:;\-–—]+\s*/i;
const SMALL_TALK_GREETING =
  /^(?:hi|hiya|hello|hey|howdy|greetings|yo|good\s+(?:morning|afternoon|evening)|morning|evening)(?:\s+(?:there|again|jackfield|demo|everyone|all))?$/;
const SMALL_TALK_IDENTITY = [
  /^(?:who|what)\s+are\s+you(?:\s+(?:exactly|really|actually|then))?$/,
  /^who\s+is\s+this$/,
  /^what\s+is\s+this(?:\s+(?:app|tool|thing|demo|engine))?$/,
  /^what(?:'s|\s+is)\s+your\s+name$/,
  /^(?:which|what)\s+(?:model|llm|engine)\s+(?:are\s+you|is\s+this|is\s+behind\s+this|powers\s+this)$/,
  /^(?:are\s+you|is\s+this)\s+(?:an?\s+)?(?:real\s+|actual\s+)?(?:human|person|ai|llm|language\s+model|model|assistant|demo|simulation)$/,
  /^(?:are\s+you|is\s+this)\s+(?:real|human)$/,
];
const SMALL_TALK_CAPABILITIES = [
  /^what\s+can\s+(?:you|this|jackfield)\s+do(?:\s+for\s+(?:me|us))?$/,
  /^what\s+do\s+you\s+do$/,
  /^what\s+does\s+(?:this|it|jackfield)\s+do$/,
  /^what\s+can\s+(?:you|jackfield)\s+help(?:\s+(?:me|us))?(?:\s+with)?$/,
  /^how\s+can\s+(?:you|this|jackfield)\s+help(?:\s+(?:me|us))?$/,
  /^what\s+are\s+you\s+capable\s+of$/,
  /^what\s+(?:features|skills|tools|models|capabilities)\s+(?:do\s+you\s+have|are\s+there|does\s+this\s+have)$/,
  /^what\s+(?:can|should)\s+i\s+(?:ask|try)(?:\s+you)?$/,
  /^what\s+can\s+i\s+do(?:\s+(?:here|with\s+this|with\s+you))?$/,
  /^how\s+do\s+i\s+(?:use|try)\s+(?:this|you|it|jackfield|the\s+demo)$/,
  /^help$/,
];

const SMALL_TALK_JOKE = [
  /^(?:please\s+)?(?:tell|give|share|read)\s+(?:(?:me|us)\s+)?(?:a\s+|one\s+|another\s+)?(?:(?:short|quick|good|funny|clean)\s+)*joke(?:\s+about\s+(.+))?$/,
  /^(?:please\s+)?(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell|give|share|read)\s+(?:(?:me|us)\s+)?(?:a\s+|one\s+|another\s+)?(?:(?:short|quick|good|funny|clean)\s+)*joke(?:\s+about\s+(.+))?$/,
  /^(?:please\s+)?(?:do\s+you\s+)?know\s+(?:any|a|some)\s+(?:(?:good|funny|short|clean)\s+)*jokes?(?:\s+about\s+(.+))?$/,
  /^(?:please\s+)?(?:(?:have|got)\s+you\s+got\s+|(?:have|got)\s+you\s+|got\s+)(?:(?:any|a|some)\s+)?(?:(?:good|funny|short|clean)\s+)*jokes?(?:\s+about\s+(.+))?$/,
  /^(?:please\s+)?(?:what(?:'s|\s+is)\s+(?:a|one)\s+(?:(?:good|funny|short|clean)\s+)*joke|(?:a\s+)?joke(?:\s+please)?|make\s+me\s+laugh|say\s+something\s+funny|something\s+funny|tell\s+(?:me\s+)?something\s+funny)(?:\s+about\s+(.+))?$/,
];
const SCRIPTED_JOKES = [
  {
    topic: /\b(?:programm(?:er|ers|ing)|cod(?:e|er|ers|ing)|software|developer|developers|computer|computers|tech|engineer|debug(?:ging)?)\b/i,
    setup: "Why do programmers prefer dark mode?",
    punchline: "Because light attracts bugs.",
  },
  {
    topic: /\b(?:coffee|tea|espresso)\b/i,
    setup: "I told my coffee a joke.",
    punchline: "It didn't laugh, but it did perk up.",
  },
  {
    topic: /\b(?:cat|cats|kitten|kittens)\b/i,
    setup: "Why did the cat sit on the computer?",
    punchline: "To keep an eye on the mouse.",
  },
  {
    topic: /\b(?:dog|dogs|puppy|puppies)\b/i,
    setup: "Why did the dog sit in the shade?",
    punchline: "It didn't want to be a hot dog.",
  },
  {
    topic: /\b(?:meeting|meetings|work|office|job)\b/i,
    setup: "Why did the meeting go to therapy?",
    punchline: "It had too many unresolved issues.",
  },
  {
    topic: /\b(?:pizza|food|lunch|dinner|pasta|noodle|noodles)\b/i,
    setup: "I wanted to tell a pizza joke.",
    punchline: "But it was too cheesy.",
  },
];
const GENERAL_JOKES = [
  ["Why did the scarecrow win an award?", "Because it was outstanding in its field."],
  ["Why did the bicycle fall over?", "It was two-tired."],
  ["What do you call a fake noodle?", "An impasta."],
  ["Why did the math book look sad?", "It had too many problems."],
];

function smallTalkText(prompt) {
  let s = cleanText(prompt).replace(/\r/g, "").trim().toLowerCase();
  if (!s || s.length > 80) return { text: "", sawGreeting: false };
  // Only text that actually opened with a greeting counts as small talk once stripped: a prompt
  // that is nothing but punctuation ("?", "...", "!!!") is not a hello.
  let sawGreeting = false;
  for (let i = 0; i < 2; i++) {
    const next = s.replace(SMALL_TALK_GREETING_LEAD, "").trim();
    if (next === s) break;
    sawGreeting = true;
    s = next;
  }
  s = s
    .replace(/^quick question\s*[:,-]\s*/, "")
    .replace(/[\s,]+\bplease[\s.!?…]*$/, "")
    .replace(/^[\s"'“”]+|["'“”?\s.!…,]+$/g, "")
    .trim();
  return { text: s, sawGreeting };
}

function smallTalkKind(prompt) {
  const { text: s, sawGreeting } = smallTalkText(prompt);
  if (!s) return sawGreeting ? "greeting" : "";
  if (SMALL_TALK_JOKE.some((re) => re.test(s))) return "joke";
  if (SMALL_TALK_IDENTITY.some((re) => re.test(s))) return "identity";
  if (SMALL_TALK_CAPABILITIES.some((re) => re.test(s))) return "capabilities";
  if (SMALL_TALK_GREETING.test(s)) return "greeting";
  return "";
}

function demoIdentityReply() {
  return [
    "I'm the demo engine that ships inside jackfield: a small, rule-based simulator, not a real language model and not a person.",
    "",
    "There are four demo models behind me: Demo Text (demo-text-1) for short structured replies, Demo Ears (demo-whisper-1) for a scripted transcript, Demo Voice (demo-speech-1) for a tone melody saved as a real WAV, and Demo Canvas (demo-canvas-1) for a flat SVG poster.",
    "",
    DEMO_NOTE_QUESTION,
  ].join("\n");
}

function demoCapabilitiesReply() {
  return [
    "Here is what the demo engine can do, and what each part really is:",
    "",
    "- Text (demo-text-1): pulls action items out of notes, drafts a calm reply, summarizes text into three bullets, or gives a structured take on a question — all from fixed rules.",
    "- Speech to text (demo-whisper-1): returns a scripted transcript built from the audio filename and byte length; it does not listen to the audio.",
    "- Text to speech (demo-speech-1): composes a short tone melody as a real, playable WAV file rather than speaking the words.",
    "- Image (demo-canvas-1): draws a flat, palette-only SVG poster from a hash of the prompt and seed, with abstract bars instead of lettering.",
    "",
    "Try pasting notes to extract action items from, a message to draft a reply to, text to summarize, or any question.",
    "",
    DEMO_NOTE_QUESTION,
  ].join("\n");
}

function demoGreetingReply() {
  return [
    "Hello! I'm the demo engine in jackfield: a rule-based simulator that answers from fixed rules rather than a real model.",
    "",
    "I can pull action items out of notes, draft a calm reply, summarize text into three bullets, or give a structured take on a question. Paste some notes or ask something to get started.",
    "",
    DEMO_NOTE_QUESTION,
  ].join("\n");
}

function jokeTopic(prompt) {
  const { text } = smallTalkText(prompt);
  if (!text) return "";
  for (const re of SMALL_TALK_JOKE) {
    const match = re.exec(text);
    if (match) return (match[1] || "").replace(/[\s?.!,;:]+$/g, "").trim();
  }
  return "";
}

function demoJokeReply(prompt) {
  const topic = jokeTopic(prompt);
  let joke = null;
  let fallback = "";
  if (topic) {
    const matched = SCRIPTED_JOKES.find((entry) => entry.topic.test(topic));
    if (matched) joke = [matched.setup, matched.punchline];
    else {
      const shown = trimToWord(topic.replace(/^[\s"'“”]+|[\s"'“”?.!]+$/g, ""), 48);
      if (shown) fallback = `I don't have a scripted joke about ${shown} in my fixed list, so here is a general one instead.`;
    }
  }
  if (!joke) joke = GENERAL_JOKES[hashString(topic || cleanText(prompt)) % GENERAL_JOKES.length];
  const lines = ["The demo engine keeps a small fixed list of jokes; here is one of them:"];
  if (fallback) lines.push("", fallback);
  lines.push("", `${joke[0]} ${joke[1]}`, "", DEMO_NOTE_QUESTION);
  return lines.join("\n");
}

// Notes pasted as several statements can end with a question ("... Should we move the release?
// Owner: Priya."). When the opening line is not itself a question and at least two plain task
// sentences sit alongside it, treat the paste as notes to extract tasks from rather than as a
// question to answer.
function notesWithTasks(prompt) {
  const lines = cleanText(prompt)
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return false;
  const opening = splitSentences(lines[0])[0] || lines[0];
  if (looksLikeQuestion(opening)) return false;
  const items = extractActionItems(prompt).filter((item) => !/\?$/.test(item));
  return items.length >= 2;
}

function buildChatReply(system, prompt) {
  const sys = cleanText(system);
  const p = cleanText(prompt).replace(/\r/g, "");
  const promptTrim = p.trim();
  const core = stripGreetingPrefix(p).trim();
  // Instruction checks run on a space-collapsed copy so long runs of spaces or tabs cannot slow
  // the regexes down. The reply text itself still comes from the spaced prompt.
  const flat = (value) => cleanText(value).replace(/[^\S\r\n]+/g, " ");
  const coreFlat = flat(core);
  const pFlat = flat(p);

  if (systemWantsActions(sys) || promptWantsActions(core)) return actionItemsReply(core);

  if (systemWantsReply(sys) || REPLY_INSTRUCTION.test(coreFlat)) return replyDraft(pFlat);
  // The closing line may be only a manner with a full stop ("Reply politely.", "Respond calmly!").
  const replyBody = stripTrailingRequest(
    p,
    (line) => REPLY_INSTRUCTION.test(flat(line)) || TRAILING_REPLY_INSTRUCTION.test(flat(line))
  );
  if (replyBody) return replyDraft(replyBody);

  if (
    systemWantsSummary(sys) ||
    PROMPT_SUMMARY_REQUEST.test(coreFlat) ||
    (SUMMARY_QUESTION.test(coreFlat) && hasFollowingContent(core))
  ) {
    return summaryReply(p);
  }
  const summaryBody = stripTrailingRequest(p, (line) => TRAILING_SUMMARY_REQUEST.test(flat(line)));
  if (summaryBody) return summaryReply(summaryBody);

  const smallTalk = smallTalkKind(core);
  if (smallTalk === "joke") return demoJokeReply(core);
  if (smallTalk === "identity") return demoIdentityReply();
  if (smallTalk === "capabilities") return demoCapabilitiesReply();
  if (smallTalk === "greeting") return demoGreetingReply();

  const capital = capitalReply(core);
  if (capital) return capital;

  if (looksLikeQuestion(core)) {
    if (notesWithTasks(core)) return actionItemsReply(core);
    return questionReply(core);
  }
  // Imperative arithmetic ("Compute 7 x 6", "Please evaluate (12 + 8) * 3") has no question
  // mark and no question word, so it reaches the exact calculation here or falls through.
  const arithmetic = arithmeticReply(core);
  if (arithmetic) return arithmetic;
  return genericReply(promptTrim);
}

// ---------------------------------------------------------------------------
// Demo speech: a gentle pentatonic tone melody packed as a real WAV file
// ---------------------------------------------------------------------------

function encodeWav(pcm, sampleRate) {
  const dataSize = pcm.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(CHANNELS, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * CHANNELS * (BITS_PER_SAMPLE / 8), 28);
  buf.writeUInt16LE(CHANNELS * (BITS_PER_SAMPLE / 8), 32);
  buf.writeUInt16LE(BITS_PER_SAMPLE, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < pcm.length; i++) buf.writeInt16LE(pcm[i], 44 + i * 2);
  return buf;
}

function synthesizeSpeech(text) {
  const source = cleanText(text);
  const chars = source.trim().length;
  // 2 s for empty or very short input, growing with the text up to 6 s, in 0.1 s steps.
  const tenths = Math.max(20, Math.min(60, Math.round(20 + (chars * 10) / 60)));
  const samples = tenths * (SAMPLE_RATE / 10); // 1600 samples per tenth of a second
  const durationSec = samples / SAMPLE_RATE;

  const h = hashString(source);
  const rng = mulberry32((h ^ 0x5bd1e995) >>> 0);
  const pick = (n) => Math.floor(rng() * n);

  // C major pentatonic across two octaves, shifted into a warm register.
  const scale = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0];
  const transpose = [0.5, 0.5612, 0.5946, 0.7492][pick(4)];
  const noteLen = [3200, 4000, 4800][pick(3)]; // 0.2 s, 0.25 s or 0.3 s per note
  const noteCount = Math.ceil(samples / noteLen);

  // Random-walk melody on the scale; it opens and closes on the tonic so it sounds settled.
  const notes = [];
  let deg = 2 + pick(5);
  for (let i = 0; i < noteCount; i++) {
    const roll = rng();
    let step = 0;
    if (roll < 0.34) step = 1;
    else if (roll < 0.58) step = -1;
    else if (roll < 0.74) step = 2;
    else if (roll < 0.88) step = -2;
    deg = Math.max(0, Math.min(scale.length - 1, deg + step));
    const rest = i > 0 && i < noteCount - 2 && pick(10) === 0;
    notes.push({ rest, freq: scale[deg] * transpose });
  }
  notes[0] = { rest: false, freq: scale[0] * transpose };
  notes[noteCount - 1] = { rest: false, freq: scale[0] * transpose };

  const attack = Math.max(1, Math.min(Math.floor(0.02 * SAMPLE_RATE), Math.floor(noteLen / 4)));
  const release = Math.max(1, Math.min(Math.floor(0.07 * SAMPLE_RATE), Math.floor(noteLen / 2)));
  const gain = 0.42;
  const droneFreq = scale[0] * transpose * 0.75; // a fourth below the tonic, soft bed under the melody
  const fadeIn = 0.05 * SAMPLE_RATE;
  const fadeOut = 0.07 * SAMPLE_RATE;
  const pcm = new Int16Array(samples);

  for (let n = 0; n < samples; n++) {
    const noteIndex = Math.min(noteCount - 1, Math.floor(n / noteLen));
    const note = notes[noteIndex];
    const pos = n - noteIndex * noteLen;
    const globalEnv = Math.min(1, n / fadeIn) * Math.min(1, (samples - 1 - n) / fadeOut);
    let value = 0;
    if (!note.rest) {
      let env;
      if (pos < attack) env = 0.5 - 0.5 * Math.cos((Math.PI * pos) / attack);
      else if (pos > noteLen - release) env = 0.5 - 0.5 * Math.cos((Math.PI * (noteLen - pos)) / release);
      else env = 1;
      const decay = 0.82 + 0.18 * Math.exp(-3.2 * (pos / noteLen));
      const phase = (2 * Math.PI * note.freq * n) / SAMPLE_RATE;
      const tone = Math.sin(phase) + 0.16 * Math.sin(2 * phase) + 0.05 * Math.sin(3 * phase);
      value = tone * env * decay * gain;
    }
    value += 0.09 * Math.sin((2 * Math.PI * droneFreq * n) / SAMPLE_RATE);
    value *= globalEnv;
    const s = Math.round(value * 32767);
    pcm[n] = Math.max(-32768, Math.min(32767, s));
  }

  return { audio: encodeWav(pcm, SAMPLE_RATE), durationSec, samples };
}

// ---------------------------------------------------------------------------
// Demo transcripts: filename + byte length become a plausible spoken memo
// ---------------------------------------------------------------------------

const FILENAME_NOISE = new Set(
  "voice memo memos audio recording record clip note notes message new final untitled sound file track take copy demo wav mp3 m4a ogg flac webm opus".split(
    " "
  )
);

// Upload links can carry a percent-encoded filename ("voice%20memo%202.wav", "caf%C3%A9_notes.wav").
// Decode it when every escape is well-formed so the title reads naturally, and keep the raw text
// for anything malformed. Decoding happens before the path split so an encoded slash is harmless.
function readableFilename(filename) {
  const raw = cleanText(filename);
  if (!/%[0-9A-Fa-f]{2}/.test(raw)) return raw;
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.trim() ? decoded : raw;
  } catch (_) {
    return raw;
  }
}

function titleFromFilename(filename) {
  const base = readableFilename(filename)
    .split(/[\\/]/)
    .pop()
    .replace(/\.[A-Za-z0-9]{1,5}$/, "");
  const spaced = base
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/[_\-.\s]+/g, " ")
    .replace(/[^\p{L}\p{N} ']+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!spaced) return "Voice memo";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function filenameKeywords(title) {
  const words = cleanText(title).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const out = [];
  for (const w of words) {
    if (w.length < 3 || /^\d+$/.test(w) || FILENAME_NOISE.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

function buildTranscript(filename, durationSec) {
  const title = titleFromFilename(filename);
  const secs = Math.max(1, Math.round(durationSec));
  const secLabel = secs === 1 ? "1 second" : `${secs} seconds`;
  const kws = filenameKeywords(title);
  const h = hashString(`${title}|${Math.floor(durationSec * 1000)}`);

  const openers = [
    `This is "${title}", a voice memo of about ${secLabel}.`,
    `In "${title}" the speaker shares a quick update that runs about ${secLabel}.`,
    `"${title}" is a short recording, roughly ${secLabel} long, with the speaker talking through the main points.`,
  ];

  let middle;
  let closing;
  if (kws.length) {
    const k1 = kws[0];
    const k2 = kws[1] || "the next steps";
    const kLast = kws.length > 1 ? kws[kws.length - 1] : "the topic";
    const topics = listWords(kws.slice(0, 3));
    const middles = [
      `The main point is that progress on ${k1} is steady, though a few details around ${k2} still need a decision before the next check-in.`,
      `The speaker walks through recent work on ${k1}, raises an open question about ${k2}, and asks everyone to review the details before moving on.`,
      `Most of the time goes to ${topics}, with a brief aside on what it means for the plan and who needs to weigh in next.`,
    ];
    const closings = [
      `It closes with a reminder to share updates on ${kLast} by the end of the week.`,
      `The note ends by asking for feedback on ${kLast} and confirming the next steps.`,
      `Overall it is an informal recap of ${kLast}, with no urgent issues raised.`,
    ];
    middle = middles[(h >>> 3) % middles.length];
    closing = closings[(h >>> 6) % closings.length];
  } else {
    const middles = [
      "The main point is that things are moving along, with a couple of details still to be confirmed before the next check-in.",
      "The speaker gives a quick recap of where things stand, mentions one open question, and asks for a second opinion before moving on.",
      "Most of the time goes to a short recap of recent progress and what it means for the plan.",
    ];
    const closings = [
      "It closes with a reminder to share any updates with the group by the end of the week.",
      "The note ends by asking for feedback and confirming the next steps.",
      "Overall it is an informal recap with no urgent issues raised.",
    ];
    middle = middles[(h >>> 3) % middles.length];
    closing = closings[(h >>> 6) % closings.length];
  }
  const opener = openers[h % openers.length];
  return `Transcript (demo): ${opener} ${middle} ${closing}`;
}

function bufferBytes(buf) {
  if (Buffer.isBuffer(buf)) return buf.length;
  if (buf instanceof Uint8Array) return buf.byteLength;
  if (typeof buf === "string") return Buffer.byteLength(buf);
  if (buf && typeof buf.byteLength === "number") return buf.byteLength;
  return 0;
}

// ---------------------------------------------------------------------------
// Demo posters: flat vector compositions from the prompt + seed hash
// ---------------------------------------------------------------------------

const P = PALETTE;
const SCHEMES = [
  {
    sky: P.cream, band: P.gold, sun: P.orange, ring: P.ink,
    field: P.teal, far: P.blue, mid: P.teal, near: P.ink,
    accent: P.gold, plate: P.orange, stripe: P.cream, bar: P.cream, socket: P.ink, rule: P.ink,
  },
  {
    sky: P.ink, band: P.teal, sun: P.cream, ring: P.gold,
    field: P.blue, far: P.blue, mid: P.teal, near: P.orange,
    accent: P.gold, plate: P.cream, stripe: P.orange, bar: P.ink, socket: P.orange, rule: P.cream,
  },
  {
    sky: P.orange, band: P.cream, sun: P.gold, ring: P.ink,
    field: P.blue, far: P.teal, mid: P.ink, near: P.blue,
    accent: P.cream, plate: P.cream, stripe: P.orange, bar: P.ink, socket: P.orange, rule: P.ink,
  },
  {
    sky: P.blue, band: P.cream, sun: P.gold, ring: P.orange,
    field: P.cream, far: P.teal, mid: P.ink, near: P.cream,
    accent: P.orange, plate: P.ink, stripe: P.orange, bar: P.cream, socket: P.gold, rule: P.ink,
  },
  {
    sky: P.teal, band: P.gold, sun: P.cream, ring: P.ink,
    field: P.ink, far: P.blue, mid: P.gold, near: P.orange,
    accent: P.blue, plate: P.cream, stripe: P.blue, bar: P.ink, socket: P.teal, rule: P.cream,
  },
  {
    sky: P.cream, band: P.blue, sun: P.orange, ring: P.teal,
    field: P.ink, far: P.blue, mid: P.teal, near: P.ink,
    accent: P.orange, plate: P.gold, stripe: P.ink, bar: P.ink, socket: P.orange, rule: P.ink,
  },
  {
    sky: P.gold, band: P.ink, sun: P.orange, ring: P.cream,
    field: P.ink, far: P.teal, mid: P.blue, near: P.ink,
    accent: P.cream, plate: P.cream, stripe: P.orange, bar: P.ink, socket: P.teal, rule: P.ink,
  },
  {
    sky: P.cream, band: P.orange, sun: P.teal, ring: P.ink,
    field: P.gold, far: P.blue, mid: P.teal, near: P.ink,
    accent: P.orange, plate: P.blue, stripe: P.gold, bar: P.cream, socket: P.orange, rule: P.ink,
  },
];

function fnum(n) {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function clampDim(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(4096, Math.max(64, Math.round(n)));
}

function normalizeSeed(seed) {
  if (seed === undefined || seed === null || seed === "") return 0;
  const n = Number(seed);
  if (!Number.isFinite(n)) return 0;
  return Math.trunc(n);
}

function ridgePoints(W, H, baseY, amp, rng, lowBound) {
  const count = 7;
  const humps = 1 + Math.floor(rng() * 2);
  const phase = rng() * Math.PI * 2;
  const top = Math.max(0, lowBound - amp * 1.05);
  const bottom = Math.min(H * 0.95, H - 2);
  const pts = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const wave = Math.sin(phase + t * humps * Math.PI * 2);
    const jitter = (rng() * 2 - 1) * 0.35;
    const y = baseY - amp * (0.62 * wave + jitter);
    pts.push({ x: t * W, y: Math.max(top, Math.min(bottom, y)) });
  }
  return pts;
}

function ridgePath(points, W, H) {
  const p = points;
  let d = `M ${fnum(p[0].x)} ${fnum(p[0].y)}`;
  for (let i = 1; i < p.length - 1; i++) {
    const mx = (p[i].x + p[i + 1].x) / 2;
    const my = (p[i].y + p[i + 1].y) / 2;
    d += ` Q ${fnum(p[i].x)} ${fnum(p[i].y)} ${fnum(mx)} ${fnum(my)}`;
  }
  const last = p[p.length - 1];
  d += ` Q ${fnum(last.x)} ${fnum(last.y)} ${fnum(W)} ${fnum(last.y)} L ${fnum(W)} ${fnum(H)} L 0 ${fnum(H)} Z`;
  return d;
}

function buildPoster(promptText, seed, W, H) {
  const pHash = hashString(cleanText(promptText));
  const sHash = hashString("seed:" + String(seed));
  const rng = mulberry32((pHash ^ Math.imul(sHash, 0x9e3779b1) ^ Math.imul(seed >>> 0, 0x85ebca6b)) >>> 0);
  const pick = (n) => Math.floor(rng() * n);
  const range = (a, b) => a + rng() * (b - a);
  const scheme = SCHEMES[pick(SCHEMES.length)];
  const unit = Math.min(W, H);
  const out = [];

  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-seed="${seed}">`
  );
  out.push(`<rect width="${W}" height="${H}" fill="${scheme.sky}"/>`);

  // Background bands: one broad stripe high in the sky, one secondary stripe or side panel.
  const bandTop = H * range(0.07, 0.14);
  const bandH = H * range(0.07, 0.12);
  out.push(`<rect x="0" y="${fnum(bandTop)}" width="${W}" height="${fnum(bandH)}" fill="${scheme.band}"/>`);
  const vertical = pick(2) === 1;
  if (vertical) {
    const bandW = W * range(0.04, 0.075);
    const bx = pick(2) === 1 ? W - bandW : 0;
    out.push(`<rect x="${fnum(bx)}" y="0" width="${fnum(bandW)}" height="${fnum(H * range(0.55, 0.72))}" fill="${scheme.far}"/>`);
  } else {
    const band2Top = H * range(0.26, 0.36);
    const band2H = Math.max(2, H * range(0.012, 0.024));
    out.push(`<rect x="0" y="${fnum(band2Top)}" width="${W}" height="${fnum(band2H)}" fill="${scheme.accent}"/>`);
  }

  // Sun / moon circle with an optional risograph-style offset ring and a small companion disc.
  const horizonY = H * range(0.56, 0.67);
  const sunR = unit * range(0.12, 0.19);
  const sunX = W * range(0.24, 0.76);
  const sunY = Math.max(sunR * 1.05, Math.min(horizonY - sunR * 0.45, H * range(0.2, 0.4)));
  if (pick(2) === 0) {
    out.push(
      `<circle cx="${fnum(sunX + sunR * 0.14)}" cy="${fnum(sunY - sunR * 0.1)}" r="${fnum(sunR * 1.16)}" fill="none" stroke="${scheme.ring}" stroke-width="${fnum(Math.max(2, unit * 0.013))}"/>`
    );
  }
  out.push(`<circle cx="${fnum(sunX)}" cy="${fnum(sunY)}" r="${fnum(sunR)}" fill="${scheme.sun}"/>`);
  if (pick(2) === 1) {
    const cx = sunX < W / 2 ? W * range(0.76, 0.88) : W * range(0.12, 0.24);
    const cy = H * range(0.11, 0.19);
    out.push(`<circle cx="${fnum(cx)}" cy="${fnum(cy)}" r="${fnum(Math.max(2, sunR * 0.26))}" fill="${scheme.accent}"/>`);
  }

  // Horizon: a flat ground plane plus a thin rule, then three layers of rolling hills.
  const ruleH = Math.max(2, unit * 0.008);
  out.push(`<rect x="0" y="${fnum(horizonY)}" width="${W}" height="${fnum(H - horizonY)}" fill="${scheme.field}"/>`);
  out.push(`<rect x="0" y="${fnum(horizonY - ruleH / 2)}" width="${W}" height="${fnum(ruleH)}" fill="${scheme.rule}"/>`);
  const layers = [
    { color: scheme.far, base: horizonY + H * range(0.0, 0.03), amp: H * range(0.04, 0.07) },
    { color: scheme.mid, base: horizonY + H * range(0.085, 0.125), amp: H * range(0.045, 0.075) },
    { color: scheme.near, base: horizonY + H * range(0.16, 0.21), amp: H * range(0.035, 0.06) },
  ];
  for (const layer of layers) {
    const pts = ridgePoints(W, H, layer.base, layer.amp, rng, horizonY);
    out.push(`<path d="${ridgePath(pts, W, H)}" fill="${layer.color}"/>`);
  }

  // Title plate with abstract bar strips (no real lettering) and a small socket dot.
  const plateH = Math.min(unit * range(0.2, 0.26), H * 0.24);
  const plateW = Math.min(W * range(0.36, 0.5), plateH * range(2.4, 3.1));
  const marginX = W * range(0.05, 0.09);
  const marginY = H * range(0.05, 0.085);
  const onRight = pick(2) === 1;
  const px = onRight ? W - marginX - plateW : marginX;
  const py = H - marginY - plateH;
  const stripeW = Math.max(2, plateH * 0.1);
  out.push(`<rect x="${fnum(px)}" y="${fnum(py)}" width="${fnum(plateW)}" height="${fnum(plateH)}" fill="${scheme.plate}"/>`);
  out.push(`<rect x="${fnum(px)}" y="${fnum(py)}" width="${fnum(stripeW)}" height="${fnum(plateH)}" fill="${scheme.stripe}"/>`);

  const pad = plateH * 0.2;
  const socketR = Math.max(1.5, plateH * 0.085);
  const barsX = px + stripeW + pad;
  const barsAvail = plateW - stripeW - pad * 2 - socketR * 2 - pad * 0.6;
  if (barsAvail > 2) {
    const fractions = [range(0.68, 0.86), range(0.44, 0.62), range(0.24, 0.38)];
    const barH = Math.max(1.5, plateH * 0.11);
    const gap = Math.max(1.5, plateH * 0.09);
    let by = py + (plateH - (barH * 3 + gap * 2)) / 2;
    for (const frac of fractions) {
      out.push(
        `<rect x="${fnum(barsX)}" y="${fnum(by)}" width="${fnum(Math.max(2, barsAvail * frac))}" height="${fnum(barH)}" fill="${scheme.bar}"/>`
      );
      by += barH + gap;
    }
  }
  out.push(
    `<circle cx="${fnum(px + plateW - pad - socketR)}" cy="${fnum(py + plateH / 2)}" r="${fnum(socketR)}" fill="${scheme.socket}"/>`
  );

  out.push("</svg>");
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Public adapter
// ---------------------------------------------------------------------------

function createDemo() {
  async function listModels(capability) {
    const key = capability === undefined || capability === null ? "" : String(capability).trim().toLowerCase();
    if (key === "" || key === "demo" || key === "all") {
      const all = [];
      for (const cap of CAPABILITIES) for (const m of DEMO_MODELS[cap]) all.push({ id: m.id, name: m.name });
      return all;
    }
    // Own properties only: names such as "constructor" or "__proto__" are unknown capabilities, not
    // inherited object members.
    const list = Object.prototype.hasOwnProperty.call(DEMO_MODELS, key) ? DEMO_MODELS[key] : null;
    return list ? list.map((m) => ({ id: m.id, name: m.name })) : [];
  }

  async function chat(input) {
    const { model, system, prompt } = input || {};
    return { text: buildChatReply(system, prompt), model: modelOrDefault(model, DEFAULT_MODEL.llm) };
  }

  async function transcribe(input) {
    const { model, file } = input || {};
    const bytes = bufferBytes(file && file.buffer);
    const durationSec = Math.min(120, Math.max(1, bytes / 32000));
    const filename = file && file.filename ? String(file.filename) : "";
    return {
      text: buildTranscript(filename, durationSec),
      model: modelOrDefault(model, DEFAULT_MODEL.stt),
      durationSec,
    };
  }

  async function speak(input) {
    const { model, text } = input || {};
    const result = synthesizeSpeech(text);
    return {
      audio: result.audio,
      mime: "audio/wav",
      durationSec: result.durationSec,
      model: modelOrDefault(model, DEFAULT_MODEL.tts),
    };
  }

  async function generate(input) {
    const { prompt, width, height, seed } = input || {};
    const W = clampDim(width, 768);
    const H = clampDim(height, 512);
    const seedInt = normalizeSeed(seed);
    const svg = buildPoster(prompt, seedInt, W, H);
    return {
      image: Buffer.from(svg, "utf8"),
      mime: "image/svg+xml",
      width: W,
      height: H,
      seed: seedInt,
    };
  }

  return { listModels, chat, transcribe, speak, generate };
}

module.exports = {
  createDemo,
  PALETTE,
  DEMO_MODELS,
  DEFAULT_MODEL,
  SAMPLE_RATE,
  hashString,
};
