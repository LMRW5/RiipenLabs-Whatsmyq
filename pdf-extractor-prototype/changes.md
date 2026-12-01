# Play Script Extractor Prototype — Architecture, Pipeline & Changelog

## Overview
This prototype extracts text from theatrical play script PDFs and identifies **speakers**, **dialogue**, **stage directions**, and **scene headers** with live streaming diagnostics.

It runs on **Node.js** (`pdfjs-dist` + zero-dependency HTTP server) and supports two AI backends:
- **Gemini API** (`gemini-3.8-flash` default, `gemini-3.8-pro`, `gemini-2.5-flash`) via SSE streaming
- **Local Ollama** (`qwen2.5:3b` or any installed local model) via `http://127.0.0.1:11434`

---

## Current Pipeline Workflow

```mermaid
flowchart TD
    A["PDF Upload (Browser UI -> POST /api/extract?stream=1)"] --> B["Stage 1: PDF.js Extraction & Spatial Filtering (extract.mjs)"]
    B --> B1["Respect Page Limit (5, 10, 25, 50, or All pages)"]
    B1 --> B2["Group items into lines (y-then-x) & drop >14pt margin numbers"]
    B2 --> B3["Strip repeating top/bottom running headers & flag 0-char scanned pages"]
    B3 --> C{"AI Provider Selected"}
    C -->|"Gemini API (400-line batches)"| D1["parsePlayGemini.mjs (SSE stream + JSON schema)"]
    C -->|"Local Ollama (90-line batches)"| D2["parsePlayLLM.mjs (NDJSON stream + JSON schema)"]
    D1 --> E["Stage 3: Deterministic Cleanup (scriptUtils.mjs)"]
    D2 --> E
    E --> E1["applyNonSpokenNumberRemovals (verse/page numbers)"]
    E1 --> E2["applyOcrFixes + cleanOcrArtifacts (^, * -> ', OCR typos)"]
    E2 --> E3["cleanDialoguePrefix (strip Ely., Cant., K. Hen.)"]
    E3 --> F["Stage 4: Live NDJSON Stream -> UI (server.mjs + index.html)"]
    F --> F1["Live Diagnostics (tok/s, raw token stream, event log)"]
    F --> F2["Play Script View (cast filter pills, color-coded turns)"]
    F --> F3["Raw Text & Exports (.txt / -script.json)"]
```

---

## How Each Stage Works

### 1. PDF Extraction & Spatial Pre-Filtering (`extract.mjs`)
- **Page Limiting:** `extractPdfText(pdfBuffer, maxPages)` stops after `maxPages` (if `> 0`) so large scripts can be previewed quickly.
- **Line Grouping (`groupItemsIntoLines` & `finalizeLine`):** Sorts PDF.js text items top-to-bottom (`yTolerance = 3.0`) and left-to-right, inserting spaces when horizontal gaps exceed `2.5pt`.
- **Margin Line-Number Removal:** Standalone 1–4 digit integers at the very start or end of a line separated by a `>14pt` horizontal gap are dropped before AI processing, while inline numbers inside sentences (e.g., `"Is it 4 o'clock?"`) are kept.
- **Running Chrome Removal (`stripRepeatingChrome`):** On multi-page PDFs (`>= 2` pages), lines in the top 10% or bottom 10% of the page whose digit-normalized text repeats across `>= 30%` of pages (minimum 2) are stripped.
- **Scanned Page Detection:** Pages with `0` extracted characters are flagged in `scannedPages` so the UI warns that OCR would be required.

### 2. Context-Driven AI Parsing (`parsePlayGemini.mjs` & `parsePlayLLM.mjs`)
Instead of hardcoded regex speaker rules, the AI classifies numbered lines using context and passes `lastSpeaker` + `knownCast` across batches:
- **Change-Point Span Indexing (`spans`):** Rather than re-typing dialogue, the AI outputs **only the starting line index** where each new block begins (`{ start, type, speaker }`), cutting output tokens by ~90%.
  - Block types: `SCENE_HEADER`, `STAGE_DIRECTION`, `DIALOGUE`, `NARRATION`, and `IGNORE` (for running headers/titles or standalone line-number lines).
- **Contextual Number Judgment (`nonSpokenNumbers`):** The AI inspects numbers in context and lists `{ line, number }` for any verse line number, page number, or footnote marker (regardless of step size—2s, 3s, 5s, 10s, etc.) while leaving spoken numbers intact.
- **Contextual OCR Patching (`ocrFixes`):** The AI lists `{ line, find, replace }` patches for garbled OCR substrings (e.g., `SaHque` → `Salique`, `w^ish` → `wish`).
- **Batching:**
  - `parsePlayGemini.mjs`: `400` lines / `18,000` chars per batch (`streamGenerateContent?alt=sse`).
  - `parsePlayLLM.mjs`: `90` lines / `3,800` chars per batch (`stream: true`).

### 3. Post-Processing Cleanup (`scriptUtils.mjs`)
- `applyNonSpokenNumberRemovals(chunk, nonSpokenNumbers)`: Removes AI-flagged non-spoken number tokens from their lines.
- `applyOcrFixes(chunk, ocrFixes)`: Applies AI-flagged substring replacements.
- `cleanDialoguePrefix(text, speaker)`: Strips redundant leading speaker cues/abbreviations (`Ely.`, `Cant.`, `K. Hen.`, `Exe.`, `West.`) when the prefix letters form an ordered subsequence starting with the first letter of the identified `speaker` (while leaving non-matching prefixes like `Mr. Smith` intact).
- `cleanOcrArtifacts(text)`: Removes stray `^` characters (`law^` → `law`, `w^ish` → `wish`, preserving `2^3`) and converts `*` paired with a closing `'` or `’` back into `'`.

### 4. Streaming Server & Web UI (`server.mjs` & `public/index.html`)
- **NDJSON Streaming (`POST /api/extract?stream=1`):** Emits `extracted`, `chunk_start`, `llm_token`, `chunk_done` (with `durationMs`, `evalCount`, `tokPerSec`, `activeSpeaker`, `knownCast`, `newTurns`), `done`, and `error`.
- **UI Controls:**
  - **Pages** dropdown (`First 5`, `First 10`, `First 25`, `First 50`, `All pages`)
  - **AI Provider** selector (`Gemini API (Fast)` / `Local Ollama (CPU/GPU)`) + **Gemini API Key** (stored in browser `localStorage`, sent via `x-gemini-api-key` header)
- **Three Views:**
  - **Live Diagnostics:** Metric cards (`Status`, `Elapsed`, `Batch / Pages`, `Model Speed`, `Active Speaker`), progress bar, live raw JSON token stream, and timestamped event log.
  - **Play Script View:** Color-coded speaker badges, clickable cast filter pills, scene headers, and italicized stage directions.
  - **Raw Text:** Full extracted text plus `.txt` and `-script.json` downloads.

---

## Decisions, Problems Encountered & Solutions

| # | Problem / Trigger | Decision & Solution | Files Affected |
| :--- | :--- | :--- | :--- |
| 1 | **Python not installed locally:** Initial design targeted Python, but `python`/`py` were unavailable on the machine while Node.js `v24.18.0` and `pdf.js` were already the Riipen Labs stack. | Built the prototype in **Node.js + `pdfjs-dist`** with a zero-dependency HTTP server and browser UI. | `package.json`, `extract.mjs`, `server.mjs`, `public/index.html` |
| 2 | **Sandbox blocked `npm install`:** `ENOTFOUND registry.npmjs.org` inside the sandbox. | Ran `npm install` outside the sandbox (`BypassSandbox: true`), keeping tests sandboxed. | `package.json` |
| 3 | **False-positive speaker `"Obedience:"`:** Heuristic regex rules in `parsePlay.mjs` misclassified ordinary prose words followed by a colon as character names. | Replaced hardcoded speaker regexes with **context-driven AI classification** (local Ollama, then Gemini API). | `parsePlay.mjs` (superseded), `parsePlayLLM.mjs`, `parsePlayGemini.mjs` |
| 4 | **Too slow (>5 min target):** Having the LLM re-type every line of dialogue in JSON took ~15–35s/page on CPU. | 1) Switched to **change-point span indexing** (`{ start, type, speaker }`, ~90% fewer output tokens).<br>2) Added **NDJSON streaming & Live Diagnostics** (`tok/s`, raw tokens, event log).<br>3) Added a **Pages dropdown** (`5`, `10`, `25`, `50`, `All`).<br>4) Added **Gemini API** (400-line batches + SSE). | `parsePlayLLM.mjs`, `parsePlayGemini.mjs`, `server.mjs`, `public/index.html`, `extract.mjs` |
| 5 | **Gemini `404 NOT_FOUND`:** `gemini-2.5-flash` was rejected as unavailable to new users (`models/gemini-3.8-flash` required). | Updated default Gemini model to **`gemini-3.8-flash`** (with `gemini-3.8-pro` and `gemini-2.5-flash` options). | `parsePlayGemini.mjs`, `public/index.html`, `test.mjs` |
| 6 | **Redundant speaker prefixes (`Ely.`, `Cant.`, `K. Hen.`):** Dialogue still started with abbreviated speaker cues after speaker badges were added; initial lazy regex stopped at `"K."` in `"K. Hen."`. | Added `cleanDialoguePrefix` using multi-token prefix matching + ordered-subsequence check against the identified speaker (preserving non-speaker prefixes like `"Mr. Smith"`). | `scriptUtils.mjs`, `parsePlayGemini.mjs`, `parsePlayLLM.mjs` |
| 7 | **Running headers in dialogue (`31 Act I. Sc. ii. THE LIFE OF`):** Page-break headers interrupted speeches mid-sentence. | Added `stripRepeatingChrome` (top/bottom 10% edge lines repeating across pages) plus an **`IGNORE`** block type in the AI schema/prompt. | `extract.mjs`, `parsePlayGemini.mjs`, `parsePlayLLM.mjs` |
| 8 | **Verse line numbers (`60`, `70`, `80`) vs. spoken numbers (`4 o'clock`):** `>14pt` gap filtering missed inline/close numbers; a multiples-of-5 heuristic was too narrow for plays counting by 2s or 3s. | Removed the multiples-of-5 rule and added AI **`nonSpokenNumbers: [{ line, number }]`** + `applyNonSpokenNumberRemovals` so the AI judges every number in context. | `extract.mjs`, `scriptUtils.mjs`, `parsePlayGemini.mjs`, `parsePlayLLM.mjs` |
| 9 | **PDF OCR noise (`^` in `law^`/`w^ish`, `*` for `'`, `SaHque`):** Old OCR baked into the PDF introduced stray carets, `*` instead of opening `'`, and typos. | Added deterministic `cleanOcrArtifacts` (strips stray `^`, pairs `* ... '` into `'`) plus AI **`ocrFixes: [{ line, find, replace }]`** + `applyOcrFixes`. | `scriptUtils.mjs`, `parsePlayGemini.mjs`, `parsePlayLLM.mjs` |

---

## Changelog (What Changed)
1. **Initial PDF.js Text Extractor:** Built `extract.mjs`, `server.mjs`, and `public/index.html` to extract all PDF text with `(x, y)` line grouping and detect 0-character scanned pages.
2. **Heuristic Speaker Parser (`parsePlay.mjs`, later replaced):** Added rule-based margin/cast classification and Play Script View; replaced after false positives on ordinary prose words followed by colons (e.g., `"Obedience: ..."`).
3. **Local AI Context Parser (`parsePlayLLM.mjs`):** Replaced heuristic speaker rules with local Ollama structured JSON parsing driven by context.
4. **Change-Point Span Indexing:** Switched from full-text JSON echoing to `{ start, type, speaker }` span indices (~90% fewer output tokens) to keep runs fast.
5. **Live Diagnostics & Token Streaming:** Added `stream: true` token streaming, `tok/s` telemetry, raw JSON output viewer, and timestamped event logs.
6. **Page-Limit Dropdown & Gemini API Support (`parsePlayGemini.mjs`):** Added page-limit selector and Gemini API SSE streaming (`gemini-3.8-flash` default) for near-instant parsing on large scripts.
7. **Speaker Prefix Stripping (`cleanDialoguePrefix`):** Removed redundant leading abbreviations like `Ely.`, `Cant.`, and `K. Hen.` from dialogue text.
8. **Contextual Number & OCR Artifact Cleanup:** Replaced fixed multiples-of-5 line-number heuristics with AI `nonSpokenNumbers` + `ocrFixes`, `IGNORE` block filtering for running page headers (`THE LIFE OF`, `Act I. Sc. ii.`), and `cleanOcrArtifacts` (`^` removal and `*` → `'` quote pairing).

---

## Project Files & Commands
- [extract.mjs](extract.mjs) — PDF.js extraction, spatial margin-number filtering, running header removal
- [parsePlayGemini.mjs](parsePlayGemini.mjs) — Gemini API SSE streaming parser
- [parsePlayLLM.mjs](parsePlayLLM.mjs) — Local Ollama streaming parser
- [scriptUtils.mjs](scriptUtils.mjs) — Chunking, span normalization, prefix stripping, number & OCR cleanup
- [server.mjs](server.mjs) — Local HTTP server (`http://127.0.0.1:3000`)
- [public/index.html](public/index.html) — Drag-and-drop UI with Live Diagnostics & Play Script View
- [test.mjs](test.mjs) — Unit tests (`node test.mjs`)
- [parsePlay.mjs](parsePlay.mjs) — Earlier heuristic parser (superseded by AI parsers)

**Run locally:**
```powershell
npm start
```
**Run tests:**
```powershell
node test.mjs
```
