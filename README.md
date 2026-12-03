# Riipen Labs — Play Script PDF Extractor

A prototype pipeline for extracting text from theatrical play script PDFs and identifying **speakers**, **dialogue**, **stage directions**, and **scene headers**—built with **Node.js**, **PDF.js (`pdfjs-dist`)**, and context-driven AI parsing (**Gemini API** or **Local Ollama**).

---

## Repository Navigation

| Path | Description |
| :--- | :--- |
| [pdf-extractor-prototype/](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype) | Working Node.js web app, CLI extractor, and test suite |
| [pdf-extractor-prototype/README.md](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/README.md) | App-level guide, file-by-file breakdown, and CLI/env usage |
| [pdf-extractor-prototype/ARCHITECTURE.md](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/ARCHITECTURE.md) | **Technical deep dive** — decision-by-decision breakdown of every algorithm, schema, and fix |
| [pdf-extractor-prototype/API.md](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/API.md) | HTTP endpoints, NDJSON streaming events, and JSON output schema |
| [pdf-extractor-prototype/changes.md](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/changes.md) | Pipeline architecture, engineering decisions, problems encountered, and fixes |
| [play_script_pipeline_presentation.md](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/play_script_pipeline_presentation.md) | Plain-English 10-slide presentation explaining the target low-cost architecture |

---

## Quick Start

**Requirements:** Node.js (v20+ recommended; tested on `v24.18.0`).

```powershell
cd pdf-extractor-prototype
npm install
npm start
```

Open **http://127.0.0.1:3000/** in your browser, then:
1. Choose how many pages to parse (**First 5**, **10**, **25**, **50**, or **All pages**).
2. Pick an **AI Provider**:
   - **Gemini API (Fast):** Paste your Gemini API key (uses `gemini-3.8-flash` by default; stored only in your browser's `localStorage`).
   - **Local Ollama (Free / Offline):** Install [Ollama](https://ollama.com), run `ollama pull qwen2.5:3b` (or `qwen2.5:1.5b` for faster CPU inference), and select it from the dropdown.
3. Drag & drop any play script PDF to watch **Live Diagnostics** (`tok/s`, raw model output, event log) and browse the **Play Script View** or download `.txt` / `-script.json`.

---

## Running Tests

```powershell
cd pdf-extractor-prototype
node test.mjs
```
