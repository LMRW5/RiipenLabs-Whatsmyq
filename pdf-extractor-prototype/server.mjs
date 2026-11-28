import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { extractPdfText } from "./extract.mjs";
import { getOllamaStatus, parsePlayWithOllama } from "./parsePlayLLM.mjs";
import { parsePlayWithGemini } from "./parsePlayGemini.mjs";

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(import.meta.dirname, "public");

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
      const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "GET" && req.url === "/api/llm-status") {
      const status = await getOllamaStatus();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "POST" && req.url.startsWith("/api/extract")) {
      const urlObj = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const requestedModel = urlObj.searchParams.get("model") || undefined;
      const provider = urlObj.searchParams.get("provider") || "ollama";
      const maxPages = Number(urlObj.searchParams.get("maxPages") || "0");
      const streamMode = urlObj.searchParams.get("stream") === "1";
      const geminiApiKey = req.headers["x-gemini-api-key"] || process.env.GEMINI_API_KEY || "";
      const chunks = [];
      let size = 0;
      const MAX_BYTES = 50 * 1024 * 1024; // 50 MB limit

      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BYTES) {
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "PDF exceeds 50 MB limit." }));
          return;
        }
        chunks.push(chunk);
      }

      const pdfBuffer = Buffer.concat(chunks);
      if (pdfBuffer.length === 0) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Empty request body." }));
        return;
      }

      const result = await extractPdfText(pdfBuffer, maxPages);
      const runParser = (onEvent) =>
        provider === "gemini"
          ? parsePlayWithGemini(result, String(geminiApiKey), requestedModel, onEvent)
          : parsePlayWithOllama(result, requestedModel, onEvent);

      if (streamMode) {
        res.writeHead(200, {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-cache",
          "X-Accel-Buffering": "no",
        });
        res.flushHeaders?.();
        const tExtractStart = Date.now();
        res.write(
          JSON.stringify({
            event: "extracted",
            numPages: result.numPages,
            parsedPages: result.parsedPages,
            totalChars: result.totalChars,
            scannedPages: result.scannedPages,
            fullText: result.fullText,
          }) + "\n"
        );
        try {
          const script = await runParser((evt) => {
            res.write(JSON.stringify(evt) + "\n");
          });
          res.write(
            JSON.stringify({
              event: "done",
              totalMs: Date.now() - tExtractStart,
              script,
            }) + "\n"
          );
        } catch (err) {
          res.write(JSON.stringify({ event: "error", llmError: err.message }) + "\n");
        }
        res.end();
        return;
      }

      let script = null;
      let llmError = null;
      try {
        script = await runParser();
      } catch (err) {
        llmError = err.message;
      }
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ...result, script, llmError }));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  } catch (err) {
    console.error("Server error:", err);
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: err.message || "Failed to parse PDF" }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`PDF Extractor Prototype running at http://127.0.0.1:${PORT}`);
});
