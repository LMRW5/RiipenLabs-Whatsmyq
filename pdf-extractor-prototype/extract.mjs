import fs from "node:fs";
import path from "node:path";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * Extract all text from a PDF buffer using PDF.js, preserving line breaks
 * based on Y-coordinate changes and flagging pages with no digital text.
 */
export async function extractPdfText(pdfBuffer, maxPages = 0) {
  const uint8 = new Uint8Array(pdfBuffer);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    useSystemFonts: true,
    verbosity: 0,
  });

  const pdf = await loadingTask.promise;
  const pageLimit = maxPages > 0 ? Math.min(pdf.numPages, maxPages) : pdf.numPages;
  const pages = [];
  let totalChars = 0;

  for (let pageNum = 1; pageNum <= pageLimit; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const textContent = await page.getTextContent();
    const styles = textContent.styles || {};

    const items = textContent.items
      .filter((item) => typeof item.str === "string" && item.str.length > 0)
      .map((item) => {
        const x = item.transform[4];
        const y = item.transform[5];
        const fontStyle = styles[item.fontName] || {};
        return {
          str: item.str,
          x: Math.round(x * 100) / 100,
          y: Math.round(y * 100) / 100,
          width: Math.round((item.width || 0) * 100) / 100,
          height: Math.round((item.height || 0) * 100) / 100,
          fontName: item.fontName || "",
          fontFamily: fontStyle.fontFamily || "",
          hasEOL: Boolean(item.hasEOL),
        };
      });

    // Group items into visual lines by Y-coordinate (top-to-bottom, then left-to-right)
    const lines = groupItemsIntoLines(items);
    const pageText = lines.map((line) => line.text).join("\n");
    totalChars += pageText.trim().length;

    pages.push({
      pageNumber: pageNum,
      width: Math.round(viewport.width),
      height: Math.round(viewport.height),
      isLikelyScanned: pageText.trim().length === 0,
      text: pageText,
      lines,
    });
  }

  // Strip repeating running headers/footers across multi-page PDFs
  if (pages.length >= 2) {
    stripRepeatingChrome(pages);
  }

  return {
    numPages: pdf.numPages,
    parsedPages: pageLimit,
    totalChars,
    scannedPages: pages.filter((p) => p.isLikelyScanned).map((p) => p.pageNumber),
    fullText: pages.map((p) => `--- Page ${p.pageNumber} ---\n${p.text}`).join("\n\n"),
    pages,
  };
}

function stripRepeatingChrome(pages) {
  const counts = new Map();
  for (const p of pages) {
    const ph = p.height || 792;
    for (const l of p.lines) {
      const yNorm = l.y / ph;
      if (yNorm > 0.90 || yNorm < 0.10) {
        const key = l.text.replace(/\d+/g, "#").trim();
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
  }
  const threshold = Math.max(2, Math.floor(pages.length * 0.3));
  for (const p of pages) {
    const ph = p.height || 792;
    p.lines = p.lines.filter((l) => {
      const yNorm = l.y / ph;
      if (yNorm <= 0.90 && yNorm >= 0.10) return true;
      const key = l.text.replace(/\d+/g, "#").trim();
      return (counts.get(key) || 0) < threshold;
    });
    p.text = p.lines.map((l) => l.text).join("\n");
  }
}

function groupItemsIntoLines(items, yTolerance = 3.0) {
  if (items.length === 0) return [];

  // PDF Y=0 is at the bottom, so higher Y = higher on the page
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > yTolerance) return b.y - a.y;
    return a.x - b.x;
  });

  const lines = [];
  let currentLine = [sorted[0]];
  let currentY = sorted[0].y;

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i];
    if (Math.abs(item.y - currentY) <= yTolerance) {
      currentLine.push(item);
    } else {
      lines.push(finalizeLine(currentLine));
      currentLine = [item];
      currentY = item.y;
    }
  }
  if (currentLine.length > 0) {
    lines.push(finalizeLine(currentLine));
  }

  return lines;
}

function finalizeLine(items) {
  items.sort((a, b) => a.x - b.x);

  // Drop isolated marginal line numbers (e.g. "30", "120") separated by a wide gap (>14pt)
  const filtered = items.filter((item, idx) => {
    const trimmed = item.str.trim();
    if (!/^\d{1,4}$/.test(trimmed) || items.length <= 1) return true;
    const isFirst = idx === 0;
    const isLast = idx === items.length - 1;
    if (isLast) {
      const prev = items[idx - 1];
      const gap = item.x - (prev.x + prev.width);
      if (gap > 14) return false;
    }
    if (isFirst) {
      const next = items[idx + 1];
      const gap = next.x - (item.x + item.width);
      if (gap > 14) return false;
    }
    return true;
  });

  const active = filtered.length > 0 ? filtered : items;
  let text = "";
  let prevEnd = null;

  for (const item of active) {
    if (prevEnd !== null) {
      const gap = item.x - prevEnd;
      if (gap > 2.5 && !text.endsWith(" ") && !item.str.startsWith(" ")) {
        text += " ";
      }
    }
    text += item.str;
    prevEnd = item.x + item.width;
  }

  return {
    y: active[0].y,
    x0: active[0].x,
    text: text.trimEnd(),
    items: active,
  };
}

// CLI mode: node extract.mjs <path-to-pdf>
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error("Usage: node extract.mjs <path-to-pdf>");
    process.exit(1);
  }
  const buf = fs.readFileSync(inputPath);
  const result = await extractPdfText(buf);
  console.log(result.fullText);
  if (result.scannedPages.length > 0) {
    console.error(`\n[Warning] Pages with no digital text (likely scanned): ${result.scannedPages.join(", ")}`);
  }
}
