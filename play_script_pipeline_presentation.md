# Play Script Parser: Low-Cost Open-Source Architecture
*A plain-English overview & slide deck for leadership*

---

## Slide 1: Executive Summary
**Goal:** Automatically extract **Speakers**, **Dialogue**, and **Stage Directions** from any theatrical play script PDF—from clean digital files to old scanned books and experimental layouts.

**The Bottom Line:**
- **$0/month in AI & OCR API fees** (100% open-source Python, no OpenAI or paid cloud OCR).
- **Runs on standard, cheap CPU servers** (no expensive graphics cards/GPUs required).
- **Legally safe for commercial use** (avoids restrictive licenses that could block a commercial product).
- **Adapts to any script style** automatically—no brittle, hardcoded formatting rules.

---

## Slide 2: Why the Old Approach Struggled
Previously, the pipeline pulled raw text from PDFs and sent it to regex rules and OpenAI. That broke down on real-world play scripts for three reasons:

1. **It threw away the page layout:** Stripping out where words sit on the page meant losing indentation, centered speaker names, and bold/italic formatting—the exact clues humans use to read a play.
2. **Scanned pages got scrambled:** Basic OCR reads straight across the page, which jumbles two characters speaking side-by-side in two columns.
3. **Expensive & fragile cleanup:** Relying on text-only rules broke on non-standard scripts (like lowercase bolded names or inline stage directions), forcing heavy reliance on paid OpenAI API calls.

---

## Slide 3: Our Core Philosophy — "Geometry First, AI Second"
> **Key Insight:** Play scripts are visual documents. 85–90% of a script can be understood just by measuring *where* text sits on the page and *how* it is styled.

Instead of paying an AI to read every single line of a 100-page play:
- **85–90% of lines** are solved in under a second using fast, free page-geometry math and formatting rules.
- **Only the tricky 10–15%** (unusual layouts, ambiguous lines) are handed to a small, free AI model running on our own server.

---

## Slide 4: How the New Pipeline Works

```mermaid
flowchart TD
    A["PDF Play Script"] --> B{"Page Check:<br/>Digital or Scanned?"}
    B -->|"Digital Page (Fast Path)"| C["Read exact word positions,<br/>bold & italics (< 1 sec)"]
    B -->|"Scanned Page (OCR Path)"| D["Docling / PaddleOCR<br/>(Reads columns & layout)"]
    C --> E["Smart Layout Ruler<br/>(Auto-learns script's margins)"]
    D --> E
    E --> F{"Confident<br/>Label?"}
    F -->|"Yes (85–90% of lines)"| G["Save as Speaker, Dialogue,<br/>or Stage Direction"]
    F -->|"No (10–15% tricky lines)"| H["Small Local AI Backup<br/>(Free, runs on our CPU)"]
    H --> G
    G --> I["Clean, Structured JSON Output"]
```

---

## Slide 5: Step 1 — Smart Triage (Digital vs. Scanned)
Not every page needs heavy processing. Our pipeline checks each page individually:

- **Clean Digital PDFs (Fast Path):** Uses lightweight Python tools (`pdfplumber` / `pypdfium2`) to instantly read exact word coordinates, font sizes, bold, and italics in **under 1 second** for a 100-page script.
- **Scanned Physical Pages (OCR Path):** Only the scanned or broken pages are sent to **Docling** (built by IBM) or **PaddleOCR**—modern open-source readers that understand columns and reading order without scrambling side-by-side text.

---

## Slide 6: Step 2 — An Automatic "Ruler" for Any Script
Every playwright formats differently: some center character names in ALL CAPS, some put them in **bold** on the left, and some put two characters speaking in side-by-side columns.

Instead of guessing margins ahead of time, our system:
1. **Strips out clutter** like repeating page numbers and book headers.
2. **Detects side-by-side columns** so simultaneous dialogue stays separated instead of merging into gibberish.
3. **Finds the script's natural margin "lanes":** By looking at where lines start across the whole play, it automatically discovers the script's unique lanes (e.g., *Lane 1 = Dialogue*, *Lane 2 = Stage Directions*, *Center = Speaker*).
4. **Cross-checks the cast list:** If a name appears in the Speaker lane 20 times across the play, the system becomes even more certain it's a character—not a scene title.

---

## Slide 7: Step 3 — Our $0/Month Local AI Safety Net
When a line is genuinely ambiguous (about 10–15% of the time), we don't send it to OpenAI. Instead, we use a **compact, free open-weights AI model** (like **Qwen2.5-3B** or **Qwen3-4B**) running directly on our CPU server:

- **Works on Day 1:** Needs **zero** pre-labeled training data.
- **Strict output format:** Forced to reply in clean JSON (`SPEAKER`, `DIALOGUE`, `STAGE_DIRECTION`, or `HEADER`) so it never hallucinates extra prose.
- **Context-aware:** We show it the 2 lines before and after the tricky line so it understands the flow of the scene.

---

## Slide 8: Legal & Licensing Safety Check
Many popular PDF tools have hidden commercial restrictions. Here is why we chose our stack:

| Tool | Role | License | Safe for Commercial Use? |
| :--- | :--- | :--- | :--- |
| **`pdfplumber` / `pypdfium2`** | Digital PDF reading | MIT / Apache-2.0 | **Yes** — completely permissive |
| **Docling (IBM)** / **PaddleOCR** | Scanned page OCR | MIT / Apache-2.0 | **Yes** — completely permissive |
| **Qwen2.5 / Qwen3 (3B–4B)** | Local AI cleanup | Apache-2.0 | **Yes** — completely permissive |
| *PyMuPDF (`fitz`)* | *Digital PDF alt.* | *AGPL-3.0* | *Caution — requires paid license for closed SaaS* |
| *Marker / Surya / MinerU* | *Heavy OCR alt.* | *Revenue caps* | *Caution — free only under \$5M–\$20M revenue* |
| *LayoutLMv3* | *Document AI* | *Non-Commercial* | *No — prohibited for business/commercial use* |

> [!TIP]
> By sticking to **MIT** and **Apache-2.0** tools (`pdfplumber` + `Docling` + `Qwen`), we avoid surprise licensing fees as the product grows.

---

## Slide 9: Hardware, Speed & Cost Summary
- **Server Needed:** Standard CPU-only server (4–8 vCPUs, 8–16 GB RAM). **No GPU needed.**
- **Processing Speed:** Designed as a background job—typically **1 to 5 minutes per 100-page script** (under 1.5 minutes for clean digital PDFs; up to ~5 minutes if heavily scanned).
- **Ongoing API Cost:** **\$0/month** (runs 100% in-house).

---

## Slide 10: Two-Phase Rollout Plan
We can launch immediately without waiting to collect training data, and make the system faster over time:

- **Phase 1 (Launch Now):**
  - Deploy the Spatial Ruler + Deterministic Rules + Local Qwen AI fallback.
  - Works out-of-the-box on any play script with **$0 API cost**.
- **Phase 2 (Speed Upgrade After Launch):**
  - As Phase 1 processes scripts, it naturally creates thousands of clean, labeled examples.
  - We use those examples to train a tiny, ultra-fast classifier (`DeBERTa-v3-small`, MIT licensed) that replaces the Qwen AI step—cutting ambiguous-line cleanup from ~60 seconds down to **under 1 second** per script.
