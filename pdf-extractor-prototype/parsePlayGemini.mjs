/**
 * Fast context-driven play-script parser using the Gemini API (SSE streaming).
 * Uses larger batches (~400 lines) and structured JSON output for near-instant parsing.
 */

import {
  applyNonSpokenNumberRemovals,
  applyOcrFixes,
  buildLineChunks,
  cleanDialoguePrefix,
  cleanOcrArtifacts,
  normalizeSpans,
} from "./scriptUtils.mjs";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const GEMINI_SPAN_SCHEMA = {
  type: "OBJECT",
  properties: {
    spans: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          start: { type: "INTEGER" },
          type: {
            type: "STRING",
            enum: ["SCENE_HEADER", "STAGE_DIRECTION", "DIALOGUE", "NARRATION", "IGNORE"],
          },
          speaker: { type: "STRING", nullable: true },
        },
        required: ["start", "type", "speaker"],
      },
    },
    nonSpokenNumbers: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          line: { type: "INTEGER" },
          number: { type: "STRING" },
        },
        required: ["line", "number"],
      },
    },
    ocrFixes: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          line: { type: "INTEGER" },
          find: { type: "STRING" },
          replace: { type: "STRING" },
        },
        required: ["line", "find", "replace"],
      },
    },
  },
  required: ["spans", "nonSpokenNumbers", "ocrFixes"],
};

export async function parsePlayWithGemini(extracted, apiKey, modelName = "gemini-3.8-flash", onEvent) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Gemini API key is required.");
  }

  const chosenModel = modelName || "gemini-3.8-flash";
  const allLines = [];
  for (const page of extracted.pages || []) {
    for (const line of page.lines || []) {
      const text = (line.text || "").trim();
      if (text) allLines.push({ page: page.pageNumber, text });
    }
  }

  if (allLines.length === 0) {
    return { model: chosenModel, cast: [], turns: [] };
  }

  // Gemini handles large context fast — 400 lines / ~18k chars per batch
  const chunks = buildLineChunks(allLines, 400, 18000);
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
      knownCast.size > 0 ? `Known characters so far: ${[...knownCast].slice(0, 40).join(", ")}` : "",
      "",
      "Types:",
      '- SCENE_HEADER (speaker: null) for actual act/scene beginnings (NOT running page headers)',
      '- STAGE_DIRECTION (speaker: null) for action/setting/parenthetical directions',
      '- DIALOGUE (speaker: CHARACTER NAME in UPPERCASE) for natural spoken lines; if line 0 continues the previous speaker, use that speaker',
      '- NARRATION (speaker: null) for cast lists/front matter',
      '- IGNORE (speaker: null) for running page headers/titles (e.g. "31 Act I. Sc. ii. THE LIFE OF", "KING HENRY V."), page numbers, or standalone line-number-only lines',
      "",
      "For EVERY number appearing in any line, ask: is this number actually spoken/part of the content, or is it a verse line number, page number, or footnote marker (whether counting by 2s, 3s, 5s, 10s, etc.)?",
      "List every non-spoken number in `nonSpokenNumbers` as { line: <line_index>, number: \"<exact_number>\" }. Do NOT list numbers that a character is actually saying (e.g. '4 o'clock', '100 men').",
      "Also list obvious OCR glitches in `ocrFixes` as { line: <line_index>, find: \"<bad_substring>\", replace: \"<fixed_substring>\" } (e.g., stray '^' like 'w^ish'->'wish' or 'law^'->'law', '*' used instead of quote \"'\", or garbled words like 'SaHque'->'Salique', 're-umted'->'re-united').",
      "",
      "Lines:",
      numbered,
    ]
      .filter(Boolean)
      .join("\n");

    const t0 = Date.now();
    const url = `${GEMINI_BASE}/${encodeURIComponent(chosenModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey.trim())}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: GEMINI_SPAN_SCHEMA,
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API error (${res.status}): ${errText}`);
    }

    const { content, outputTokens } = await readGeminiSse(res.body, (token) => {
      onEvent?.({
        event: "llm_token",
        chunkIndex: cIdx + 1,
        token,
      });
    });

    const durationMs = Date.now() - t0;
    const tokPerSec =
      outputTokens && durationMs > 0
        ? Math.round((outputTokens / (durationMs / 1000)) * 10) / 10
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
      totalPages: extracted.parsedPages || extracted.numPages,
      durationMs,
      evalCount: outputTokens,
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

async function readGeminiSse(body, onToken) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let outputTokens = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      const data = JSON.parse(raw);
      const token = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
      if (token) {
        content += token;
        onToken?.(token);
      }
      if (data.usageMetadata?.candidatesTokenCount) {
        outputTokens = data.usageMetadata.candidatesTokenCount;
      }
    }
  }

  return { content, outputTokens };
}
