// Starter pipelines seeded on first run (builtin = true). See docs/SPEC.md §7, §10.

"use strict";

function starters() {
  return [
    {
      name: "Ask a local model",
      description: "One question in, one plain answer out. The simplest way to check that a chat engine is wired up.",
      inputs: [
        { key: "question", label: "Your question", type: "text", required: true, placeholder: "e.g. Explain database write-ahead logs in two sentences." },
      ],
      steps: [
        {
          id: "answer",
          type: "llm",
          title: "Ask the model",
          engine: "",
          model: "",
          system: "You are a careful, concise assistant. Answer in plain language.",
          prompt: "{{inputs.question}}",
          temperature: 0.7,
          maxTokens: 1024,
        },
        { id: "out", type: "output", title: "Answer", value: "{{prev}}" },
      ],
    },
    {
      name: "Meeting notes → action items",
      description: "Paste raw notes or a transcript and get a short numbered list of who does what.",
      inputs: [
        { key: "notes", label: "Meeting notes", type: "text", required: true, placeholder: "Paste raw notes, bullets or a transcript…" },
      ],
      steps: [
        {
          id: "extract",
          type: "llm",
          title: "Extract action items",
          engine: "",
          model: "",
          system: "You read meeting notes and extract clear action items with owners and dates. If none are stated, say so.",
          prompt: "{{inputs.notes}}",
          temperature: 0.3,
          maxTokens: 800,
        },
        { id: "out", type: "output", title: "Action items", value: "{{prev}}" },
      ],
    },
    {
      name: "Voice memo → summary",
      description: "Upload an audio clip, transcribe it with a speech-to-text engine, then summarize the transcript.",
      inputs: [{ key: "memo", label: "Voice memo", type: "audio", required: true }],
      steps: [
        { id: "hear", type: "stt", title: "Transcribe", engine: "", model: "", audio: "{{inputs.memo}}", language: "" },
        {
          id: "sum",
          type: "llm",
          title: "Summarize",
          engine: "",
          model: "",
          system: "Summarize the transcript in three short bullets.",
          prompt: "{{prev}}",
          temperature: 0.3,
          maxTokens: 500,
        },
        { id: "out", type: "output", title: "Summary", value: "{{prev}}" },
      ],
    },
    {
      name: "Draft reply → read aloud",
      description: "Write a calm reply to a message, then turn the reply into audio with a text-to-speech engine.",
      inputs: [
        { key: "message", label: "Message to reply to", type: "text", required: true, placeholder: "Paste the message you want to answer…" },
      ],
      steps: [
        {
          id: "reply",
          type: "llm",
          title: "Draft a reply",
          engine: "",
          model: "",
          system: "Write a calm, short, friendly reply to the message.",
          prompt: "{{inputs.message}}",
          temperature: 0.6,
          maxTokens: 600,
        },
        { id: "voice", type: "tts", title: "Read it aloud", engine: "", model: "", text: "{{steps.reply.text}}", voice: "" },
        { id: "out", type: "output", title: "Reply", value: "{{steps.reply.text}}" },
      ],
    },
    {
      name: "Prompt → image",
      description: "Describe a picture and let an image engine paint it. On demo engines this produces a procedural SVG poster.",
      inputs: [
        { key: "idea", label: "Picture idea", type: "text", required: true, placeholder: "e.g. A quiet lighthouse on a cliff at dawn" },
      ],
      steps: [
        {
          id: "draw",
          type: "image",
          title: "Paint the picture",
          engine: "",
          model: "",
          prompt: "{{inputs.idea}}",
          negative: "",
          width: 768,
          height: 512,
          steps: 20,
          seed: -1,
        },
        { id: "out", type: "output", title: "Picture", value: "{{prev}}" },
      ],
    },
  ];
}

module.exports = { starters };
