import assert from "node:assert/strict";
import { extractPdfText } from "./extract.mjs";
import { parsePlayWithOllama } from "./parsePlayLLM.mjs";
import { parsePlayWithGemini } from "./parsePlayGemini.mjs";
import { applyNonSpokenNumberRemovals, applyOcrFixes, cleanDialoguePrefix, cleanOcrArtifacts } from "./scriptUtils.mjs";

const samplePdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 165 >>
stream
BT /F1 12 Tf 260 720 Td (HAMLET) Tj -188 -20 Td (To be, or not to be.) Tj 188 -24 Td (OPHELIA) Tj -188 -20 Td (My lord, I have remembrances of yours.) Tj ET
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000241 00000 n 
0000000456 00000 n 
trailer << /Size 6 /Root 1 0 R >>
startxref
524
%%EOF`;

const extracted = await extractPdfText(Buffer.from(samplePdf, "ascii"), 1);
assert.equal(extracted.numPages, 1);
assert.equal(extracted.parsedPages, 1);

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const sUrl = String(url);
  if (sUrl.endsWith("/api/tags")) {
    return new Response(JSON.stringify({ models: [{ name: "qwen2.5:3b" }] }), { status: 200 });
  }
  if (sUrl.endsWith("/api/chat")) {
    const payload = JSON.stringify({
      spans: [
        { start: 0, type: "DIALOGUE", speaker: "HAMLET" },
        { start: 2, type: "DIALOGUE", speaker: "OPHELIA" },
      ],
    });
    const streamBody = [
      JSON.stringify({ message: { content: payload.slice(0, 25) }, done: false }),
      JSON.stringify({ message: { content: payload.slice(25) }, done: false }),
      JSON.stringify({ message: { content: "" }, done: true, eval_count: 42, eval_duration: 1_500_000_000 }),
    ].join("\n") + "\n";
    return new Response(streamBody, { status: 200 });
  }
  if (sUrl.includes("generativelanguage.googleapis.com")) {
    const payload = JSON.stringify({
      spans: [
        { start: 0, type: "DIALOGUE", speaker: "HAMLET" },
        { start: 2, type: "DIALOGUE", speaker: "OPHELIA" },
      ],
    });
    const sseBody = [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: payload.slice(0, 25) }] } }] })}`,
      "",
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: payload.slice(25) }] } }], usageMetadata: { candidatesTokenCount: 35 } })}`,
      "",
    ].join("\n");
    return new Response(sseBody, { status: 200 });
  }
  throw new Error(`Unexpected URL: ${url}`);
};

const events = [];
try {
  const script = await parsePlayWithOllama(extracted, undefined, (e) => events.push(e));
  assert.equal(script.model, "qwen2.5:3b");
  assert.equal(script.cast.length, 2);
  assert.ok(events.some((e) => e.event === "chunk_start"));
  assert.ok(events.some((e) => e.event === "llm_token"));
  const doneEvt = events.find((e) => e.event === "chunk_done");
  assert.ok(doneEvt && doneEvt.tokPerSec === 28);

  const geminiEvents = [];
  const geminiScript = await parsePlayWithGemini(extracted, "test-key", "gemini-3.8-flash", (e) => geminiEvents.push(e));
  assert.equal(geminiScript.model, "gemini-3.8-flash");
  assert.equal(geminiScript.cast.length, 2);
  assert.ok(geminiEvents.some((e) => e.event === "llm_token"));

  assert.equal(cleanDialoguePrefix("Ely. But what prevention?", "ELY"), "But what prevention?");
  assert.equal(cleanDialoguePrefix("Cant. The king is full of grace.", "CANTERBURY"), "The king is full of grace.");
  assert.equal(cleanDialoguePrefix("K. Hen. Where is my gracious Lord?", "KING HENRY"), "Where is my gracious Lord?");
  assert.equal(cleanDialoguePrefix("Mr. Smith is here.", "HAMLET"), "Mr. Smith is here.");

  // Test marginal line number removal vs inline spoken numbers + IGNORE spans
  const marginalPdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 138 >>
stream
BT /F1 12 Tf 72 700 Td (Is it 4 o'clock?) Tj 400 700 Td (30) Tj 72 680 Td (Yes, it is.) Tj ET
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000241 00000 n 
0000000429 00000 n 
trailer << /Size 6 /Root 1 0 R >>
startxref
497
%%EOF`;
  const marginalExtracted = await extractPdfText(Buffer.from(marginalPdf, "ascii"), 1);
  assert.match(marginalExtracted.fullText, /Is it 4 o['’]clock\?/);
  assert.doesNotMatch(marginalExtracted.fullText, /\b30\b/);

  // Test AI-identified non-spoken number removal (works for any step: 2s, 3s, 5s, 10s)
  // while keeping spoken numbers intact
  const mockChunk = [
    { page: 1, text: "Who died within the year of our redemption 62" },
    { page: 1, text: "Is it 4 o'clock? Give me 100 men." },
  ];
  applyNonSpokenNumberRemovals(mockChunk, [{ line: 0, number: "62" }]);
  assert.equal(mockChunk[0].text, "Who died within the year of our redemption");
  assert.equal(mockChunk[1].text, "Is it 4 o'clock? Give me 100 men.");

  // Test OCR cleanup ('^' removal, '*' -> "'" quote pairing, and AI ocrFixes)
  assert.equal(cleanOcrArtifacts("the Salique law^ Was not devised"), "the Salique law Was not devised");
  assert.equal(cleanOcrArtifacts("with an inward w^ish"), "with an inward wish");
  assert.equal(
    cleanOcrArtifacts("from Pharamond, * In terram Salicam mulieres ne succedant ' :"),
    "from Pharamond, ' In terram Salicam mulieres ne succedant ' :"
  );
  const ocrChunk = [{ page: 7, text: "possess the SaHque land" }];
  applyOcrFixes(ocrChunk, [{ line: 0, find: "SaHque", replace: "Salique" }]);
  assert.equal(ocrChunk[0].text, "possess the Salique land");

  console.log("All Ollama + Gemini + prefix + AI number & OCR tests passed!", {
    ollamaTokPerSec: doneEvt.tokPerSec,
    geminiCast: geminiScript.cast,
  });
} finally {
  globalThis.fetch = originalFetch;
}
