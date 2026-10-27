// Pulls the text out of a PDF and reflows it into the editor's plain-text markup (see parse.ts).

/** One visual line of a page. `y` grows upwards (PDF space); `right` is where the line's ink ends. */
export type Line = { text: string; y: number; right: number };

const LIST = /^(\*|\d+\.|[a-z]\)|\((?:[ivx]+|[a-z])\))\s/;

/** Rejoins lines that were only wrapped by the PDF's layout, keeping real line and paragraph breaks. */
export function reflow(lines: Line[]): string {
  const gaps = lines
    .slice(1)
    .map((l, i) => lines[i].y - l.y)
    .filter((g) => g > 0)
    .sort((a, b) => a - b);
  const step = gaps[Math.floor(gaps.length / 2)] ?? 0; // usual line spacing
  const full = Math.max(0, ...lines.map((l) => l.right));
  let out = "";
  lines.forEach((l, i) => {
    const text = l.text.replace(/^[•●▪◦]\s*/, "* ");
    if (i === 0) return void (out = text);
    const prev = lines[i - 1];
    const gap = prev.y - l.y;
    if (gap < 0 || gap > step * 1.5) out += "\n\n" + text; // gap < 0: a new column
    else if (prev.right < full * 0.8 || LIST.test(text)) out += "\n" + text; // short line ended a paragraph
    else out += " " + text;
  });
  return out;
}

/** Opens a PDF with pdf.js for reading or drawing. pdf.js takes over the buffer, so callers pass their own copy. */
export async function openPdf(data: ArrayBuffer) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  return pdfjs.getDocument({ data }).promise;
}

export async function pdfToText(file: File): Promise<string> {
  const doc = await openPdf(await file.arrayBuffer());
  const pages: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const { items } = await (await doc.getPage(p)).getTextContent();
    const lines: (Line & { h: number })[] = [];
    for (const it of items) {
      if (!("str" in it) || !it.str.trim()) continue;
      const x = it.transform[4];
      const y = it.transform[5];
      const h = it.height || 10;
      const last = lines.at(-1);
      // Sub/superscripts sit a little off the baseline but belong to the same line.
      if (last && Math.abs(last.y - y) < Math.max(last.h, h) * 0.6) {
        if (x - last.right > h * 0.15 && !/\s$/.test(last.text) && !/^\s/.test(it.str)) last.text += " ";
        last.text += it.str;
        last.right = Math.max(last.right, x + it.width);
      } else lines.push({ text: it.str, y, h, right: x + it.width });
    }
    const text = reflow(lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, " ").trim() })));
    if (text) pages.push(text);
  }
  await doc.destroy();
  return pages.join("\n\n");
}

/** First page of a PDF drawn onto a canvas about `width` px wide. */
export async function pdfFirstPage(file: File, width: number): Promise<HTMLCanvasElement> {
  const doc = await openPdf(await file.arrayBuffer());
  try {
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const c = document.createElement("canvas");
    c.width = Math.round(viewport.width);
    c.height = Math.round(viewport.height);
    await page.render({ canvas: c, canvasContext: c.getContext("2d")!, viewport }).promise;
    return c;
  } finally {
    await doc.destroy();
  }
}
