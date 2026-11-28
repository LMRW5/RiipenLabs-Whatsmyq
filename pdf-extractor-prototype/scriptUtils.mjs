/**
 * Shared helpers for chunking lines, normalizing LLM span indices,
 * and stripping redundant speaker/abbreviation prefixes from dialogue text.
 */

export function buildLineChunks(lines, maxLines, maxChars) {
  const chunks = [];
  let buf = [];
  let chars = 0;

  for (const line of lines) {
    if ((buf.length >= maxLines || chars + line.text.length > maxChars) && buf.length > 0) {
      chunks.push(buf);
      buf = [line];
      chars = line.text.length;
    } else {
      buf.push(line);
      chars += line.text.length + 6;
    }
  }
  if (buf.length > 0) chunks.push(buf);
  return chunks;
}

export function normalizeSpans(rawSpans, chunkLen, fallbackSpeaker) {
  const valid = rawSpans
    .filter((s) => Number.isInteger(s.start) && s.start >= 0 && s.start < chunkLen)
    .sort((a, b) => a.start - b.start);

  const deduped = [];
  for (const s of valid) {
    if (deduped.length === 0 || deduped[deduped.length - 1].start !== s.start) {
      deduped.push(s);
    }
  }

  if (deduped.length === 0) {
    return [{ start: 0, type: fallbackSpeaker ? "DIALOGUE" : "NARRATION", speaker: fallbackSpeaker }];
  }
  if (deduped[0].start > 0) {
    deduped.unshift({
      start: 0,
      type: fallbackSpeaker ? "DIALOGUE" : "NARRATION",
      speaker: fallbackSpeaker,
    });
  }
  return deduped;
}

/**
 * Strip redundant leading speaker cues/abbreviations like "Ely.", "Cant.", "K. Hen."
 * from dialogue text when the prefix matches or abbreviates the identified speaker.
 */
export function cleanDialoguePrefix(text, speaker) {
  if (!text || !speaker) return text;
  const match = text.match(/^([A-Za-z][A-Za-z0-9.'-]{0,14}(?:\s+[A-Za-z][A-Za-z0-9.'-]{0,14}){0,2})[.:]\s+(.+)$/s);
  if (!match) return text;

  const candLetters = match[1].replace(/[^A-Za-z]/g, "").toUpperCase();
  const spkLetters = speaker.replace(/[^A-Za-z]/g, "").toUpperCase();
  if (candLetters.length < 2 || spkLetters.length < 2) return text;

  if (candLetters[0] === spkLetters[0] && isOrderedSubsequence(candLetters, spkLetters)) {
    return match[2].trim();
  }
  return text;
}

export function isOrderedSubsequence(needle, haystack) {
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i++) {
    if (haystack[i] === needle[j]) j++;
  }
  return j === needle.length;
}

/**
 * Remove specific non-spoken numbers (verse line numbers, page numbers, footnotes)
 * identified by the AI on specific line indices, without touching spoken numbers.
 */
export function applyNonSpokenNumberRemovals(chunk, nonSpokenNumbers) {
  if (!Array.isArray(nonSpokenNumbers) || nonSpokenNumbers.length === 0) return;
  for (const entry of nonSpokenNumbers) {
    if (!entry || !Number.isInteger(entry.line) || !entry.number) continue;
    const item = chunk[entry.line];
    if (!item) continue;
    const escaped = String(entry.number).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!escaped) continue;
    item.text = item.text
      .replace(new RegExp(`(^|\\s)${escaped}(?=\\s|$)`, "g"), " ")
      .replace(/\s+/g, " ")
      .trim();
  }
}

/**
 * Apply targeted AI-detected OCR fixes (e.g. "w^ish" -> "wish", "*" -> "'", "SaHque" -> "Salique").
 */
export function applyOcrFixes(chunk, ocrFixes) {
  if (!Array.isArray(ocrFixes) || ocrFixes.length === 0) return;
  for (const fix of ocrFixes) {
    if (!fix || !Number.isInteger(fix.line) || !fix.find || typeof fix.replace !== "string") continue;
    const item = chunk[fix.line];
    if (!item) continue;
    item.text = item.text.split(fix.find).join(fix.replace);
  }
}

/**
 * Clean common OCR artifacts:
 * - Remove stray '^' characters (preserving math like 2^3)
 * - Convert '*' mis-OCR'd before a closing single quote (e.g. "* In terram ... '") into "'"
 */
export function cleanOcrArtifacts(text) {
  if (!text) return text;
  let out = text
    .replace(/(\d)\^(\d)/g, "$1__CARET__$2")
    .replace(/\^+/g, "")
    .replace(/__CARET__/g, "^");

  // Replace '*' acting as an opening single quote when paired with a closing "'" or "’"
  out = out.replace(/(^|[\s(])\*(\s*[^*\n'’]+['’])/g, "$1'$2");
  return out.replace(/\s{2,}/g, " ").trim();
}
