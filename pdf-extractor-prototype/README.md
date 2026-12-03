# PDF Extractor Prototype (`pdf-extractor-prototype`)

A zero-framework Node.js web app and CLI for extracting play script PDFs with **PDF.js (`pdfjs-dist`)** and identifying speakers, dialogue, stage directions, and scene headers via **Gemini API** or **Local Ollama**.

---

## File Guide

| File | Purpose |
| :--- | :--- |
| [server.mjs](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/server.mjs) | Zero-dependency HTTP server serving `public/index.html`, `/api/llm-status`, and streaming `/api/extract` |
| [extract.mjs](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/extract.mjs) | PDF.js text & `(x, y)` coordinate extractor, `>14pt` margin-number filter, repeating header/footer stripper, and CLI |
| [parsePlayGemini.mjs](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/parsePlayGemini.mjs) | Gemini API SSE streaming parser (400-line batches, JSON schema output) |
| [parsePlayLLM.mjs](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/parsePlayLLM.mjs) | Local Ollama streaming parser (90-line batches, JSON schema output) |
| [scriptUtils.mjs](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/scriptUtils.mjs) | Shared line chunking, span normalization, `cleanDialoguePrefix` (`Ely.`, `Cant.`, `K. Hen.`), `applyNonSpokenNumberRemovals`, `applyOcrFixes`, and `cleanOcrArtifacts` |
| [public/index.html](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/public/index.html) | Browser UI with page-limit selector, provider controls, **Live Diagnostics**, **Play Script View**, and **Raw Text** |
| [test.mjs](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/test.mjs) | Unit tests covering PDF.js extraction, mocked Ollama/Gemini streams, prefix stripping, number removal, and OCR cleanup |
| [parsePlay.mjs](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/parsePlay.mjs) | Earlier deterministic heuristic parser (kept for reference; superseded by AI parsers) |
| [changes.md](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/changes.md) | Full architecture diagram, changelog, and problem/solution log |
| [ARCHITECTURE.md](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/ARCHITECTURE.md) | Decision-by-decision technical deep dive (algorithms, schemas, regexes, trade-offs) |
| [API.md](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/API.md) | REST & NDJSON streaming API reference |

---

## Usage

### Web App
```powershell
npm start
# Open http://127.0.0.1:3000/
```

### CLI (Raw Text Extraction Only)
```powershell
node extract.mjs path/to/script.pdf
```

### Tests
```powershell
node test.mjs
```

---

## Environment Variables (Optional)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | Port for `server.mjs` |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Local Ollama server base URL |
| `GEMINI_API_KEY` | `""` | Optional server-side fallback if `x-gemini-api-key` header is not sent |
