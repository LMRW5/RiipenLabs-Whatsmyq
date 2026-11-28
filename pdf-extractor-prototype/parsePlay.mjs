/**
 * Deterministic spatial + typographic play-script parser.
 * Converts PDF.js extracted pages/lines into structured turns:
 *   SCENE_HEADER | STAGE_DIRECTION | DIALOGUE (with speaker)
 */

const SCENE_HEADER_RE = /^(ACT\s+[IVXLC\d]+|SCENE\s+[IVXLC\d]+|PROLOGUE|EPILOGUE|INTERMISSION|END OF ACT|CURTAIN)\b/i;
const STAGE_CUE_RE = /^(Enter|Exit|Exeunt|Re-enter|Lights|Blackout|Curtain|Scene|Sound|Music|Pause|Beat|Silence|A pause|They)\b/;
const INLINE_COLON_SPEAKER_RE = /^([A-Z][A-Za-z0-9 .'-]{0,32}?)(?:\s*\(([^)]{1,30})\))?\s*:\s+(.+)$/;
const SPEAKER_WITH_PAREN_RE = /^([A-Za-z][A-Za-z0-9 .'-]{0,32}?)\s*(\([^)]{1,40}\))$/;
const PAGE_NUM_RE = /^[-–—]?\s*(?:Page\s+)?\d{1,4}\s*[-–—]?$/i;

export function parsePlayScript(extracted) {
  const pages = extracted.pages || [];
  if (pages.length === 0) {
    return { cast: [], marginTiers: [], turns: [] };
  }

  // 1. Collect normalized lines & detect repeating headers/footers
  const rawLines = [];
  const chromeCounts = new Map();

  for (const page of pages) {
    const pw = page.width || 612;
    const ph = page.height || 792;
    for (const line of page.lines || []) {
      const text = (line.text || "").trim();
      if (!text) continue;

      const yNorm = line.y / ph; // 1.0 = top, 0.0 = bottom
      const isEdge = yNorm > 0.91 || yNorm < 0.09;
      if (isEdge) {
        const key = text.replace(/\d+/g, "#");
        chromeCounts.set(key, (chromeCounts.get(key) || 0) + 1);
      }

      const items = line.items || [];
      const minX = items.length ? Math.min(...items.map((i) => i.x)) : line.x0;
      const maxX = items.length ? Math.max(...items.map((i) => i.x + (i.width || 0))) : line.x0;
      const lineWidth = Math.max(0, maxX - minX);
      const x0Norm = minX / pw;
      const xcNorm = (minX + lineWidth / 2) / pw;

      const fontNames = items.map((i) => `${i.fontName || ""} ${i.fontFamily || ""}`.toLowerCase()).join(" ");
      const isBold = /(bold|black|heavy|demi|semibold|medi)/.test(fontNames);
      const isItalic = /(italic|oblique|slant)/.test(fontNames);
      const avgHeight = items.length
        ? items.reduce((sum, i) => sum + (i.height || 12), 0) / items.length
        : 12;

      rawLines.push({
        pageNumber: page.pageNumber,
        text,
        x0Norm,
        xcNorm,
        widthNorm: lineWidth / pw,
        yNorm,
        isEdge,
        isBold,
        isItalic,
        avgHeight,
      });
    }
  }

  const repeatThreshold = Math.max(2, Math.floor(pages.length * 0.35));
  const lines = rawLines.filter((l) => {
    if (l.isEdge && PAGE_NUM_RE.test(l.text)) return false;
    if (l.isEdge) {
      const key = l.text.replace(/\d+/g, "#");
      if ((chromeCounts.get(key) || 0) >= repeatThreshold) return false;
    }
    return true;
  });

  if (lines.length === 0) {
    return { cast: [], marginTiers: [], turns: [] };
  }

  // 2. Discover margin tiers (1D histogram peak detection on x0Norm)
  const marginTiers = discoverMarginTiers(lines.map((l) => l.x0Norm));
  const bodyFontSize = median(lines.map((l) => l.avgHeight));

  // 3. First pass: build candidate cast list across the entire play
  const castCounts = new Map();
  for (const l of lines) {
    const colonMatch = l.text.match(INLINE_COLON_SPEAKER_RE);
    if (colonMatch) {
      const name = normalizeSpeakerName(colonMatch[1]);
      if (isValidSpeakerName(name)) {
        castCounts.set(name, (castCounts.get(name) || 0) + 2);
      }
      continue;
    }

    if (looksLikeStandaloneSpeaker(l, bodyFontSize)) {
      const { name } = splitSpeakerAndModifier(l.text);
      const norm = normalizeSpeakerName(name);
      if (isValidSpeakerName(norm)) {
        const weight = isCentered(l) || isAllCaps(name) || l.isBold ? 2 : 1;
        castCounts.set(norm, (castCounts.get(norm) || 0) + weight);
      }
    }
  }

  const knownCast = new Set(
    [...castCounts.entries()]
      .filter(([, score]) => score >= 2)
      .map(([name]) => name)
  );

  // 4. Second pass: classify each line and group into speaker turns
  const turns = [];
  let currentSpeaker = null;
  let activeTurn = null;

  const flushTurn = () => {
    if (activeTurn) {
      turns.push(activeTurn);
      activeTurn = null;
    }
  };

  for (const l of lines) {
    const tier = nearestTier(l.x0Norm, marginTiers);

    // A. Scene / Act headers
    if (
      SCENE_HEADER_RE.test(l.text) ||
      (l.avgHeight > bodyFontSize * 1.25 && l.text.length <= 60 && !l.text.endsWith("."))
    ) {
      flushTurn();
      currentSpeaker = null;
      turns.push({
        type: "SCENE_HEADER",
        page: l.pageNumber,
        speaker: null,
        text: l.text,
      });
      continue;
    }

    // B. Whole-line stage directions
    if (isStageDirectionLine(l, knownCast)) {
      flushTurn();
      turns.push({
        type: "STAGE_DIRECTION",
        page: l.pageNumber,
        speaker: currentSpeaker,
        text: l.text,
      });
      continue;
    }

    // C. Inline "SPEAKER: dialogue" format
    const colonMatch = l.text.match(INLINE_COLON_SPEAKER_RE);
    if (colonMatch) {
      const name = normalizeSpeakerName(colonMatch[1]);
      const modifier = colonMatch[2] ? `(${colonMatch[2].trim()})` : null;
      const dialogueText = colonMatch[3].trim();

      if (isValidSpeakerName(name) && (knownCast.has(name) || isAllCaps(colonMatch[1]) || l.isBold)) {
        flushTurn();
        currentSpeaker = name;
        activeTurn = {
          type: "DIALOGUE",
          page: l.pageNumber,
          speaker: currentSpeaker,
          modifier,
          text: dialogueText,
          tier,
        };
        continue;
      }
    }

    // D. Standalone speaker cue (e.g. centered/caps/bold name on its own line)
    if (looksLikeStandaloneSpeaker(l, bodyFontSize)) {
      const { name, modifier } = splitSpeakerAndModifier(l.text);
      const norm = normalizeSpeakerName(name);
      const strongCue = isCentered(l) || isAllCaps(name) || l.isBold;
      if (isValidSpeakerName(norm) && (knownCast.has(norm) || strongCue)) {
        flushTurn();
        currentSpeaker = norm;
        activeTurn = {
          type: "DIALOGUE",
          page: l.pageNumber,
          speaker: currentSpeaker,
          modifier,
          text: "",
          tier,
        };
        continue;
      }
    }

    // E. Dialogue continuation (or unattributed narration before first speaker)
    if (activeTurn && activeTurn.type === "DIALOGUE") {
      activeTurn.text = activeTurn.text ? `${activeTurn.text} ${l.text}` : l.text;
    } else if (currentSpeaker) {
      activeTurn = {
        type: "DIALOGUE",
        page: l.pageNumber,
        speaker: currentSpeaker,
        modifier: null,
        text: l.text,
        tier,
      };
    } else {
      turns.push({
        type: "NARRATION",
        page: l.pageNumber,
        speaker: null,
        text: l.text,
      });
    }
  }

  flushTurn();

  // Remove empty dialogue turns (e.g., speaker name followed immediately by another speaker)
  const cleanTurns = turns.filter((t) => t.type !== "DIALOGUE" || t.text.trim().length > 0);

  // Build final cast summary sorted by speaking turns
  const turnCounts = new Map();
  for (const t of cleanTurns) {
    if (t.type === "DIALOGUE" && t.speaker) {
      turnCounts.set(t.speaker, (turnCounts.get(t.speaker) || 0) + 1);
    }
  }
  const cast = [...turnCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, turnsCount]) => ({ name, turns: turnsCount }));

  return {
    cast,
    marginTiers: marginTiers.map((t) => Math.round(t * 1000) / 1000),
    turns: cleanTurns,
  };
}

function isCentered(l) {
  return Math.abs(l.xcNorm - 0.5) < 0.09 && l.widthNorm < 0.55;
}

function isAllCaps(text) {
  const letters = text.replace(/[^A-Za-z]/g, "");
  return letters.length >= 2 && letters === letters.toUpperCase();
}

function splitSpeakerAndModifier(text) {
  const m = text.match(SPEAKER_WITH_PAREN_RE);
  if (m) {
    return { name: m[1].trim(), modifier: m[2].trim() };
  }
  return { name: text.trim(), modifier: null };
}

function normalizeSpeakerName(name) {
  return name.replace(/\s+/g, " ").trim().toUpperCase();
}

function isValidSpeakerName(name) {
  if (!name || name.length < 2 || name.length > 35) return false;
  if (SCENE_HEADER_RE.test(name)) return false;
  if (/^\d+$/.test(name)) return false;
  const words = name.split(/\s+/);
  if (words.length > 4) return false;
  if (/[?!;]$/.test(name)) return false;
  return true;
}

function looksLikeStandaloneSpeaker(l, bodyFontSize) {
  const { name } = splitSpeakerAndModifier(l.text);
  if (!isValidSpeakerName(name)) return false;
  if (l.text.startsWith("(") || l.text.startsWith("[")) return false;
  if (STAGE_CUE_RE.test(l.text)) return false;
  if (l.avgHeight > bodyFontSize * 1.25) return false;
  // Must have at least one formatting/layout signal (centered, caps, bold, or short non-sentence)
  const noSentenceEnd = !/[.,]$/.test(name) || /^(MR|MRS|MS|DR|ST)\./i.test(name);
  return noSentenceEnd && (isCentered(l) || isAllCaps(name) || l.isBold);
}

function isStageDirectionLine(l, knownCast) {
  const t = l.text;
  if ((t.startsWith("(") && t.endsWith(")")) || (t.startsWith("[") && t.endsWith("]"))) {
    return true;
  }
  if (l.isItalic && !knownCast.has(normalizeSpeakerName(t))) {
    return true;
  }
  if (STAGE_CUE_RE.test(t) && !isAllCaps(t)) {
    return true;
  }
  return false;
}

function discoverMarginTiers(x0Values) {
  if (x0Values.length === 0) return [];
  const bins = new Array(50).fill(0);
  for (const x of x0Values) {
    const idx = Math.min(49, Math.max(0, Math.floor(x * 50)));
    bins[idx] += 1;
  }
  // Smooth with [1, 2, 1] kernel
  const smooth = bins.map((_, i) => {
    const prev = bins[i - 1] || 0;
    const next = bins[i + 1] || 0;
    return (prev + 2 * bins[i] + next) / 4;
  });
  const maxVal = Math.max(...smooth);
  const minHeight = Math.max(1, maxVal * 0.04);
  const peaks = [];
  for (let i = 1; i < smooth.length - 1; i++) {
    if (smooth[i] >= minHeight && smooth[i] >= smooth[i - 1] && smooth[i] > smooth[i + 1]) {
      peaks.push((i + 0.5) / 50);
    }
  }
  return peaks.length > 0 ? peaks : [0.1];
}

function nearestTier(x0, tiers) {
  if (!tiers.length) return 0;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < tiers.length; i++) {
    const d = Math.abs(tiers[i] - x0);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function median(arr) {
  if (!arr.length) return 12;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
