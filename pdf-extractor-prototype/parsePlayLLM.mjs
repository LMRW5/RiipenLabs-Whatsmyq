/**
 * Fast context-driven play-script parser using a local Ollama LLM.
 * Streams live model tokens, timing metrics, and parsed turns as each batch runs.
 */

import {
  applyNonSpokenNumberRemovals,
  applyOcrFixes,
  buildLineChunks,
  cleanDialoguePrefix,
  cleanOcrArtifacts,
  normalizeSpans,
} from "./scriptUtils.mjs";

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";

const SPAN_SCHEMA = {
  type: "object",
  properties: {
    spans: {
      type: "array",
      items: {
        type: "object",
        properties: {
          start: { type: "integer" },
          type: {
            type: "string",
            enum: ["SCENE_HEADER", "STAGE_DIRECTION", "DIALOGUE", "NARRATION", "IGNORE"],
          },
          speaker: { type: ["string", "null"] },
        },
        required: ["start", "type", "speaker"],
      },
    },
    nonSpokenNumbers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          line: { type: "integer" },
          number: { type: "string" },
        },
        required: ["line", "number"],
      },
    },
    ocrFixes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          line: { type: "integer" },
          find: { type: "string" },
          replace: { type: "string" },
        },
        required: ["line", "find", "replace"],
      },
    },
  },
  required: ["spans", "nonSpokenNumbers", "ocrFixes"],
};

export async function getOllamaStatus() {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { available: false, models: [] };
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name);
    return { available: true, models };
  } catch {
    return { available: false, models: [] };
  }
}

export async function parsePlayWithOllama(extracted, modelName, onEvent) {
  const status = await getOllamaStatus();
  if (!status.available || status.models.length === 0) {
    throw new Error(
      "Local Ollama server is not running or has no models installed. Run: ollama pull qwen2.5:3b"
    );
  }

  const chosenModel =
    modelName && status.models.includes(modelName)
      ? modelName
      : status.models.find((m) => m.includes("qwen")) || status.models[0];

  const allLines = [];
  for (const page of extracted.pages || []) {
    for (const line of page.lines || []) {
      const text = (line.text || "").trim();
      if (text) {
        allLines.push({ page: page.pageNumber, text });
      }
    }
  }

  if (allLines.length === 0) {
    return { model: chosenModel, cast: [], turns: [] };
  }

  const chunks = buildLineChunks(allLines, 90, 3800);
  const turns = [];
  const knownCast = new Set();
  let lastSpeaker = null;

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const chunk = chunks[cIdx];
    const startPage = chunk[0].page;
    const endPage = chunk[chunk.length - 1].page;
    const numbered = chunk.map((l, i) => `${i}: ${l.text}`).join("\n");

    onEvent?.({
      event: "chunk_start",
      chunkIndex: cIdx + 1,
      totalChunks: chunks.length,
      lineCount: chunk.length,
      startPage,
      endPage,
      model: chosenModel,
    });

    const prompt = [
      "Identify speakers and block types in this numbered play script excerpt.",
      "Output ONLY the line indices (`start`) where a NEW block or speaker turn begins (sorted ascending, starting at 0).",
      "Do NOT treat ordinary words with colons inside a sentence (e.g. 'Obedience: ...') as speakers unless context clearly shows a character cue.",
      lastSpeaker ? `Active speaker before line 0: ${lastSpeaker}` : "",
      knownCast.size > 0 ? `Known characters so far: ${[...knownCast].slice(0, 25).join(", ")}` : "",
      "",
      "Types:",
      '- SCENE_HEADER (speaker: null) for actual act/scene beginnings (NOT running page headers)',
      '- STAGE_DIRECTION (speaker: null) for action/setting/parenthetical directions',
      '- DIALOGUE (speaker: CHARACTER NAME in UPPERCASE) for natural spoken lines; if line 0 continues the previous speaker, use that speaker',
      '- NARRATION (speaker: null) for cast lists/front matter',
      '- IGNORE (speaker: null) for running page headers/titles (e.g. "31 Act I. Sc. ii. THE LIFE OF"), page numbers, or standalone line-number-only lines',
      "",
      "For EVERY number appearing in any line, ask: is this number actually spoken/part of the content, or is it a verse line number, page number, or footnote marker (whether counting by 2s, 3s, 5s, 10s, etc.)?",
      "List every non-spoken number in `nonSpokenNumbers` as { line: <line_index>, number: \"<exact_number>\" }. Do NOT list numbers that a character is actually saying (e.g. '4 o'clock', '100 men').",
      "Also list obvious OCR glitches in `ocrFixes` as { line: <line_index>, find: \"<bad_substring>\", replace: \"<fixed_substring>\" } (e.g., stray '^' like 'w^ish'->'wish', '*' used instead of quote \"'\", or garbled words).",
      "",
      "Lines:",
      numbered,
    ]
      .filter(Boolean)
      .join("\n");

    const t0 = Date.now();
    const res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: chosenModel,
        stream: true,
        format: SPAN_SCHEMA,
        options: { temperature: 0, num_ctx: 4096 },
        messages: [{ role: "user", content: prompt }],
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Ollama error (${res.status}): ${errText}`);
    }

    const { content, evalCount, evalDurationNs } = await readOllamaStream(res.body, (token) => {
      onEvent?.({
        event: "llm_token",
        chunkIndex: cIdx + 1,
        token,
      });
    });

    const durationMs = Date.now() - t0;
    const tokPerSec =
      evalCount && evalDurationNs
        ? Math.round((evalCount / (evalDurationNs / 1e9)) * 10) / 10
        : null;

    const parsed = JSON.parse(content || '{"spans":[],"nonSpokenNumbers":[],"ocrFixes":[]}');
    applyNonSpokenNumberRemovals(chunk, parsed.nonSpokenNumbers);
    applyOcrFixes(chunk, parsed.ocrFixes);
    const spans = normalizeSpans(parsed.spans || [], chunk.length, lastSpeaker);

    const chunkTurns = [];
    for (let s = 0; s < spans.length; s++) {
      const cur = spans[s];
      const nextStart = s + 1 < spans.length ? spans[s + 1].start : chunk.length;
      const slice = chunk.slice(cur.start, nextStart);
      if (slice.length === 0 || cur.type === "IGNORE") continue;

      let text = slice.map((l) => l.text).join(" ").trim();
      const speaker = cur.speaker ? cur.speaker.trim().toUpperCase() : null;

      if (cur.type === "DIALOGUE" && speaker) {
        if (slice.length > 1) {
          const firstClean = slice[0].text.replace(/[:.\s]+$/, "").trim().toUpperCase();
          if (firstClean === speaker) {
            text = slice.slice(1).map((l) => l.text).join(" ").trim();
          }
        }
        text = cleanDialoguePrefix(text, speaker);
      }
      text = cleanOcrArtifacts(text);
      if (!text) continue;

      if (cur.type === "DIALOGUE" && speaker) {
        lastSpeaker = speaker;
        knownCast.add(speaker);
      }

      const turn = {
        type: cur.type,
        page: slice[0].page,
        speaker,
        text,
      };
      turns.push(turn);
      chunkTurns.push(turn);
    }

    onEvent?.({
      event: "chunk_done",
      chunkIndex: cIdx + 1,
      totalChunks: chunks.length,
      currentPage: endPage,
      totalPages: extracted.numPages,
      durationMs,
      evalCount: evalCount || null,
      tokPerSec,
      spansCount: spans.length,
      activeSpeaker: lastSpeaker,
      knownCast: [...knownCast],
      newTurns: chunkTurns,
    });
  }

  const turnCounts = new Map();
  for (const t of turns) {
    if (t.type === "DIALOGUE" && t.speaker) {
      turnCounts.set(t.speaker, (turnCounts.get(t.speaker) || 0) + 1);
    }
  }

  const cast = [...turnCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, turns: count }));

  return { model: chosenModel, cast, turns };
}

async function readOllamaStream(body, onToken) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let evalCount = null;
  let evalDurationNs = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.trim()) continue;
      const chunk = JSON.parse(line);
      const token = chunk.message?.content || "";
      if (token) {
        content += token;
        onToken?.(token);
      }
      if (chunk.done) {
        evalCount = chunk.eval_count ?? null;
        evalDurationNs = chunk.eval_duration ?? null;
      }
    }
  }

  return { content, evalCount, evalDurationNs };
}
