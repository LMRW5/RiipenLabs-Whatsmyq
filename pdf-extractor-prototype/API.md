# API & Streaming Reference

All endpoints are served by [server.mjs](file:///c:/Users/kkrya/OneDrive/Documents/Riipen%20Labs/pdf-extractor-prototype/server.mjs) on `http://127.0.0.1:3000` by default.

---

## Endpoints

### `GET /health`
Returns `{ "ok": true }`.

### `GET /api/llm-status`
Checks whether a local Ollama instance is reachable at `OLLAMA_URL` (`/api/tags`).
```json
{
  "available": true,
  "models": ["qwen2.5:3b"]
}
```

### `POST /api/extract`
Accepts a raw PDF binary body (up to **50 MB**, `Content-Type: application/pdf`).

**Query Parameters:**
- `stream`: Set to `1` for newline-delimited JSON (`application/x-ndjson`) streaming; omit for a single JSON response.
- `provider`: `gemini` or `ollama` (default: `ollama`).
- `model`: Model ID (e.g. `gemini-3.8-flash`, `gemini-3.8-pro`, `qwen2.5:3b`).
- `maxPages`: Integer limit (`0` = all pages).

**Headers:**
- `x-gemini-api-key`: Gemini API key when `provider=gemini` (optional if `GEMINI_API_KEY` env var is set).

---

## NDJSON Streaming Events (`?stream=1`)

Each line is a JSON object with an `event` field:

1. **`extracted`** — Emitted once PDF.js finishes reading pages:
   ```json
   {
     "event": "extracted",
     "numPages": 42,
     "parsedPages": 10,
     "totalChars": 18420,
     "scannedPages": [],
     "fullText": "--- Page 1 ---\n..."
   }
   ```
2. **`chunk_start`** — Emitted before each AI batch:
   ```json
   {
     "event": "chunk_start",
     "chunkIndex": 1,
     "totalChunks": 2,
     "lineCount": 380,
     "startPage": 1,
     "endPage": 6,
     "model": "gemini-3.8-flash"
   }
   ```
3. **`llm_token`** — Raw model output token streamed live:
   ```json
   { "event": "llm_token", "chunkIndex": 1, "token": "{\"spans\":[" }
   ```
4. **`chunk_done`** — Batch telemetry and newly parsed turns:
   ```json
   {
     "event": "chunk_done",
     "chunkIndex": 1,
     "totalChunks": 2,
     "currentPage": 6,
     "totalPages": 10,
     "durationMs": 2410,
     "evalCount": 195,
     "tokPerSec": 80.9,
     "spansCount": 24,
     "activeSpeaker": "CANTERBURY",
     "knownCast": ["ELY", "CANTERBURY"],
     "newTurns": []
   }
   ```
5. **`done`** — Final structured script:
   ```json
   {
     "event": "done",
     "totalMs": 4980,
     "script": {
       "model": "gemini-3.8-flash",
       "cast": [{ "name": "CANTERBURY", "turns": 12 }],
       "turns": [
         {
           "type": "DIALOGUE",
           "page": 3,
           "speaker": "CANTERBURY",
           "text": "The king is full of grace and fair regard."
         }
       ]
     }
   }
   ```
6. **`error`** — Emitted if AI parsing fails (`{ "event": "error", "llmError": "..." }`); `fullText` from `extracted` remains available in the UI.
