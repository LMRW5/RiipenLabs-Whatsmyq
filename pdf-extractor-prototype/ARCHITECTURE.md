# Technical Deep Dive — Decision-by-Decision Architecture

This document explains the exact engineering decisions, algorithms, data structures, and trade-offs behind `pdf-extractor-prototype`.

---

## Decision 1: Node.js + `pdfjs-dist` Instead of Python

- **Context:** The target production architecture was designed around Python (`pdfplumber` / `Docling` / `Qwen`), but the local machine had Node.js `v24.18.0` and no Python runtime installed, and Riipen Labs' existing pipeline already used `pdf.js`.
- **How It Works:**
  - `extract.mjs` imports `pdfjs-dist/legacy/build/pdf.mjs` and calls `pdfjsLib.getDocument({ data: uint8, useSystemFonts: true, verbosity: 0 })`.
  - Unlike a flat `items.map(i => i.str).join(" ")` approach, `extract.mjs` retains `item.transform[4]` (`x`), `item.transform[5]` (`y`), `item.width`, `item.height`, `item.fontName`, and `styles[item.fontName].fontFamily`.
  - **Trade-off:** Instantaneous (`<1s` for digital PDFs) with zero native/C++ dependencies, but `pdf.js` cannot OCR image-only scanned PDFs. `extractPdfText` flags any page with `pageText.trim().length === 0` in `scannedPages` so the UI surfaces an explicit OCR warning.

---

## Decision 2: Bottom-Up Coordinate Sorting & Gap-Based Line Reconstruction

- **Problem:** PDFs do not store "lines" or "paragraphs"—they store positioned glyph runs (`items`) whose internal stream order does not always match visual reading order.
- **How It Works (`groupItemsIntoLines` & `finalizeLine` in `extract.mjs`):**
  1. **PDF Coordinate System:** PDF `y = 0` is at the **bottom** of the page. `groupItemsIntoLines` sorts items by `b.y - a.y` (top-to-bottom) whenever `Math.abs(a.y - b.y) > yTolerance` (`3.0pt`), and left-to-right (`a.x - b.x`) within the same visual line.
  2. **Word Spacing:** When joining items on a line, `finalizeLine` computes `gap = item.x - prevEnd` (`prevEnd = prev.x + prev.width`). If `gap > 2.5pt` and neither side already has whitespace, a space is inserted.
  3. **Margin Line-Number Filtering:** Before joining text, `finalizeLine` checks the first (`idx === 0`) and last (`idx === items.length - 1`) item on multi-item lines. If the item matches `/^\d{1,4}$/` and has `gap > 14pt` from its neighbor, it is dropped as a marginal line number. Inline numbers inside dialogue (`"Is it 4 o'clock?"`) have normal `2.5–8pt` word spacing and are preserved.

---

## Decision 3: Digit-Normalized Running Chrome Removal

- **Problem:** Multi-page plays repeat book titles and act/scene running headers at the top or bottom of every page (e.g., `28 KING HENRY V. Act I. Sc. ii.`, `31 Act I. Sc. ii. THE LIFE OF`). When a speech crosses a page boundary, those headers land right in the middle of a character's monologue.
- **How It Works (`stripRepeatingChrome` in `extract.mjs`):**
  1. Runs only when `pages.length >= 2`.
  2. Inspects lines in the top 10% (`yNorm > 0.90`) and bottom 10% (`yNorm < 0.10`) of page height.
  3. Normalizes digits to `#` (`l.text.replace(/\d+/g, "#").trim()`) so `28 KING HENRY V.` and `30 KING HENRY V.` collapse to the same key.
  4. Any edge key appearing on `>= Math.max(2, Math.floor(pages.length * 0.3))` pages is stripped from `p.lines` before AI processing.

---

## Decision 4: Replacing Regex Speaker Rules with Context-Driven AI

- **Problem:** The earlier heuristic parser (`parsePlay.mjs`) matched `NAME: ...` patterns and margin clusters. On real scripts, ordinary capitalized words followed by a colon inside prose or dialogue (e.g., `"Obedience: ..."`) were misclassified as character names and promoted into the cast list.
- **How It Works:**
  - Speaker identification is delegated to an LLM (`parsePlayGemini.mjs` or `parsePlayLLM.mjs`) with explicit negative guidance: *"Do NOT treat ordinary words with colons inside a sentence (e.g. 'Obedience: ...') as speakers unless context clearly shows a character cue."*
  - **Cross-Batch State:** Each batch receives `lastSpeaker` (the active speaker at the end of the previous batch) and `knownCast` (up to 40 characters for Gemini, 25 for Ollama) so speaker attribution stays consistent across page breaks.

---

## Decision 5: Change-Point Span Indexing (~90% Fewer Output Tokens)

- **Problem:** Asking an LLM to echo back every line of dialogue inside JSON (`{ turns: [{ speaker, text }] }`) took ~15–35 seconds per page on CPU (~25–50+ minutes for a 100-page play) because token generation time scales linearly with output length.
- **How It Works (`buildLineChunks` & `normalizeSpans` in `scriptUtils.mjs`):**
  1. All non-empty lines are numbered `0: ...`, `1: ...`, `2: ...`.
  2. Instead of outputting text, the LLM outputs **only** the `start` line index where each new block begins:
     ```json
     {
       "spans": [
         { "start": 0, "type": "DIALOGUE", "speaker": "ELY" },
         { "start": 3, "type": "DIALOGUE", "speaker": "CANTERBURY" },
         { "start": 18, "type": "STAGE_DIRECTION", "speaker": null }
       ],
       "nonSpokenNumbers": [{ "line": 11, "number": "60" }],
       "ocrFixes": [{ "line": 7, "find": "w^ish", "replace": "wish" }]
     }
     ```
  3. `normalizeSpans` validates integer bounds `[0, chunkLen)`, sorts ascending, deduplicates identical `start` indices, and prepends `start: 0` with `fallbackSpeaker` if the model skipped line `0`.
  4. The server slices `chunk.slice(cur.start, nextStart)` locally to reconstruct full verbatim dialogue without the AI re-typing a single word of the play.
  5. **Block Types:** `SCENE_HEADER`, `STAGE_DIRECTION`, `DIALOGUE`, `NARRATION`, and `IGNORE` (blocks classified as `IGNORE`—such as unstripped running titles—are dropped during reconstruction).

---

## Decision 6: Dual AI Providers, Batch Sizing & Live Streaming

- **Problem:** Local CPU inference via Ollama (`90` lines / `3,800` chars per batch) is free and private but slow on large scripts; users also needed visibility into whether a run was progressing or stalled.
- **How It Works:**
  - **Provider Routing (`server.mjs`):** `POST /api/extract?stream=1&provider=gemini|ollama` routes to either:
    - `parsePlayGemini.mjs`: `400` lines / `18,000` chars per batch via `streamGenerateContent?alt=sse` with `responseMimeType: "application/json"` and `responseSchema` (`GEMINI_SPAN_SCHEMA`), defaulting to `gemini-3.8-flash` (updated after `gemini-2.5-flash` returned `404 NOT_FOUND` for new users).
    - `parsePlayLLM.mjs`: `90` lines / `3,800` chars per batch via Ollama `/api/chat` with `stream: true`, `format: SPAN_SCHEMA`, `temperature: 0`, and `num_ctx: 4096`.
  - **NDJSON Telemetry:** `server.mjs` sets `X-Accel-Buffering: no` and streams `extracted`, `chunk_start`, `llm_token`, `chunk_done` (including `durationMs`, `evalCount`, `tokPerSec`, `activeSpeaker`, `knownCast`, `newTurns`), and `done`.
  - **Browser Stream Reader (`public/index.html`):** Reads `res.body.getReader()` incrementally via `TextDecoder`, updating the **Live Diagnostics** token console, `tok/s` card, progress bar, and **Play Script View** in real time.

---

## Decision 7: Contextual Number Judgment Instead of Fixed Step Heuristics

- **Problem:** Inline verse line numbers (`"of our redemption 60"`, `"sole heir male 70"`) often have `<14pt` gap (or are merged into a single PDF text run by OCR), bypassing `finalizeLine`. A subsequent `val % 5 === 0` sequential check was rejected because plays can number lines by `2`s, `3`s, or other intervals.
- **How It Works (`nonSpokenNumbers` + `applyNonSpokenNumberRemovals`):**
  - The AI is prompted to inspect every number in context and ask whether it is naturally spoken or a verse/page/footnote number, emitting `{ line, number }` entries in `nonSpokenNumbers`.
  - `applyNonSpokenNumberRemovals` runs before span slicing, escaping regex metacharacters and removing only whole-token matches (`(^|\s)<number>(?=\s|$)`) on the specified `line` index.

---

## Decision 8: Ordered-Subsequence Speaker Prefix Stripping

- **Problem:** Classical editions prefix every speech with an abbreviated character cue (`Ely.`, `Cant.`, `K. Hen.`, `Exe.`, `West.`) even when the speaker is already identified (`ELY`, `CANTERBURY`, `KING HENRY`).
- **Why Naive Regex Failed:** A lazy regex (`^([A-Za-z.\s'-]+?)[.:]`) stopped at the first period in `"K. Hen."`, stripping `"K."` and leaving `"Hen. Where is my gracious Lord?"`.
- **How It Works (`cleanDialoguePrefix` in `scriptUtils.mjs`):**
  1. Matches up to 3 space-separated prefix tokens ending in `.` or `:`:
     `/^([A-Za-z][A-Za-z0-9.'-]{0,14}(?:\s+[A-Za-z][A-Za-z0-9.'-]{0,14}){0,2})[.:]\s+(.+)$/s`
  2. Strips non-letters from both the candidate prefix (`candLetters`, e.g. `KHEN`) and the identified `speaker` (`spkLetters`, e.g. `KINGHENRY`).
  3. Strips the prefix **only if** `candLetters[0] === spkLetters[0]` and `isOrderedSubsequence(candLetters, spkLetters)` is true (`K-H-E-N` appears in order in `K-I-N-G-H-E-N-R-Y`).
  4. Non-speaker prefixes like `"Mr. Smith is here."` (when speaker is `HAMLET`) fail the check (`M !== H`) and are left untouched.

---

## Decision 9: Deterministic + AI OCR Artifact Cleanup

- **Problem:** Scanned PDFs with baked-in OCR text layers frequently contain stray carets (`law^`, `w^ish`), asterisks misread for opening single quotes (`* In terram Salicam mulieres ne succedant '`), and garbled words (`SaHque`).
- **How It Works (Two Layers in `scriptUtils.mjs`):**
  1. **AI Substring Patches (`applyOcrFixes`):** The AI emits compact `{ line, find, replace }` patches in `ocrFixes` for contextual OCR typos without re-typing the full text.
  2. **Deterministic Cleanup (`cleanOcrArtifacts`):**
     - Protects numeric exponents (`(\d)\^(\d)` → `$1__CARET__$2`), strips all remaining `^` characters, and restores `__CARET__`.
     - Converts `*` acting as an opening quote when paired with a closing `'` or `’` on the same block (`/(^|[\s(])\*(\s*[^*\n'’]+['’])/g` → `"$1'$2"`).
