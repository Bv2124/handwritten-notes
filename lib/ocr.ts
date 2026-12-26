// Makes scanned PDFs searchable. Each page without text is drawn with pdf.js, read with Tesseract (which runs in
// the browser), and given an invisible layer of the words it read, each laid over the spot where it appears, so
// the page looks exactly as before but its words can be found, selected and copied. Nothing is uploaded, and the
// reader, its engine and its language data are all served from this site (/ocr, filled by scripts/ocr-assets.mjs),
// so no other site is contacted. They are fetched the first time OCR runs and then come from the browser's cache.

import type { PDFFont, PDFPage } from "pdf-lib";
import { openPdf } from "./pdfImport";

/** Languages offered. The hidden text uses a standard PDF font, so these are Latin-alphabet languages. */
export const OCR_LANGUAGES = [
  { code: "eng", name: "English" },
  { code: "fra", name: "French" },
  { code: "deu", name: "German" },
  { code: "spa", name: "Spanish" },
  { code: "ita", name: "Italian" },
  { code: "por", name: "Portuguese" },
  { code: "nld", name: "Dutch" },
] as const;

/**
 * Where the reader's files are served on this site, as full addresses: the reader runs in a worker made from a blob,
 * where a path like /ocr would not resolve. corePath is a folder, so the fastest engine the browser can run is picked.
 */
const ocrFiles = () => {
  const at = (path: string) => new URL(path, location.href).href;
  return { workerPath: at("/ocr/worker.min.js"), corePath: at("/ocr/core"), langPath: at("/ocr/lang") };
};

/** Rendering resolution for reading. 300 dpi is what Tesseract reads best. */
const DPI = 300;
/** A page with at least this many letters of real text is left alone. */
const HAS_TEXT = 20;

/** A word read from the page picture: its text, where its baseline starts and ends (picture pixels, y down), and its line's height. */
export type ReadWord = { text: string; a: [number, number]; b: [number, number]; height: number; confidence: number };

type TessBox = { x0: number; y0: number; x1: number; y1: number };
type TessLine = { words: { text: string; bbox: TessBox; confidence: number }[]; bbox: TessBox; baseline?: { x0: number; y0: number; x1: number; y1: number } };
type TessBlock = { paragraphs: { lines: TessLine[] }[] };

/** Tesseract's blocks flattened into words with their baselines. Low-confidence specks are dropped. */
export function wordsFromBlocks(blocks: TessBlock[] | null): ReadWord[] {
  const out: ReadWord[] = [];
  for (const b of blocks ?? [])
    for (const p of b.paragraphs)
      for (const line of p.lines) {
        const lh = line.bbox.y1 - line.bbox.y0;
        const bl = line.baseline;
        // The line's baseline, where Tesseract gives a sensible one; else just above the line's bottom.
        const ok = bl && bl.x1 !== bl.x0 && Math.abs(bl.y0 - line.bbox.y1) < lh && Math.abs(bl.y1 - line.bbox.y1) < lh;
        const baseAt = (x: number) => (ok ? bl!.y0 + ((bl!.y1 - bl!.y0) * (x - bl!.x0)) / (bl!.x1 - bl!.x0) : line.bbox.y1 - lh * 0.2);
        for (const w of line.words) {
          const text = w.text.trim();
          if (!text || w.confidence < 35) continue; // specks and smudges read as stray letters
          out.push({ text, a: [w.bbox.x0, baseAt(w.bbox.x0)], b: [w.bbox.x1, baseAt(w.bbox.x1)], height: lh, confidence: w.confidence });
        }
      }
  return out;
}

/** Text the standard font can draw: accents it lacks are dropped, anything else becomes "?". */
function encodable(font: PDFFont) {
  const cache = new Map<string, string>();
  const ok = (s: string) => {
    try {
      font.encodeText(s);
      return true;
    } catch {
      return false;
    }
  };
  return (text: string) =>
    [...text]
      .map((ch) => {
        let v = cache.get(ch);
        if (v === undefined) {
          const plain = ch.normalize("NFD").replace(/\p{M}/gu, "");
          v = ok(ch) ? ch : plain && ok(plain) ? plain : "?";
          cache.set(ch, v);
        }
        return v;
      })
      .join("");
}

/**
 * Adds the invisible words to a page. `toPdf` turns a picture pixel into a point in the page's own coordinates.
 * Each word is stretched to the width it has on the picture, so selecting it highlights the right spot.
 */
async function addTextLayer(page: PDFPage, font: PDFFont, words: ReadWord[], toPdf: (x: number, y: number) => [number, number], scale: number) {
  const lib = await import("pdf-lib");
  const { PDFContentStream, TextRenderingMode } = lib;
  const ctx = page.doc.context;
  const enc = encodable(font);
  // Whatever the page's own drawing leaves behind (a scaled or moved coordinate system) is closed off first.
  page.node.normalize();
  const start = ctx.register(PDFContentStream.of(ctx.obj({}), [lib.pushGraphicsState()]));
  const end = ctx.register(PDFContentStream.of(ctx.obj({}), [lib.popGraphicsState()]));
  page.node.wrapContentStreams(start, end);
  const key = page.node.newFontDictionary("OcrText", font.ref);

  const ops = [lib.beginText(), lib.setTextRenderingMode(TextRenderingMode.Invisible)];
  for (const w of words) {
    const text = enc(w.text);
    const [ax, ay] = toPdf(...w.a);
    const [bx, by] = toPdf(...w.b);
    const len = Math.hypot(bx - ax, by - ay);
    // The line box holds ascenders and descenders: about 0.95 of the font size in Helvetica.
    const size = Math.max(1, w.height / scale / 0.95);
    const natural = font.widthOfTextAtSize(text, size);
    if (!len || !natural) continue;
    const a = Math.atan2(by - ay, bx - ax);
    ops.push(
      lib.setFontAndSize(key, size),
      lib.setCharacterSqueeze(Math.max(1, Math.min(1000, (100 * len) / natural))),
      lib.setTextMatrix(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), ax, ay),
      lib.showText(font.encodeText(text))
    );
  }
  ops.push(lib.endText());
  page.node.addContentStream(ctx.register(PDFContentStream.of(ctx.obj({}), ops)));
}

type Reader = {
  recognize: (img: HTMLCanvasElement, o: object, f: object) => Promise<{ data: { blocks: TessBlock[] | null } }>;
  terminate: () => Promise<unknown>;
};

/** How well a reading went: mean confidence, weighted by word length. */
const quality = (words: ReadWord[]) => {
  let n = 0;
  let sum = 0;
  for (const w of words) (n += w.text.length), (sum += w.confidence * w.text.length);
  return n ? sum / n : 0;
};

/** The canvas turned a quarter clockwise (`turn` 1) or anticlockwise (`turn` 3). */
function turned(c: HTMLCanvasElement, turn: 1 | 3): HTMLCanvasElement {
  const t = canvas(c.height, c.width);
  const g = t.getContext("2d")!;
  g.translate(turn === 1 ? c.height : 0, turn === 1 ? 0 : c.width);
  g.rotate(((turn === 1 ? 90 : -90) * Math.PI) / 180);
  g.drawImage(c, 0, 0);
  return t;
}

/**
 * The words on the picture. Pages shown sideways read as nonsense, so when a reading is poor the picture is
 * also read turned a quarter each way, the best reading is kept, and its words are put back where they sit
 * on the unturned picture.
 */
async function readUpright(worker: Reader, c: HTMLCanvasElement, signal?: AbortSignal): Promise<ReadWord[]> {
  const read = async (img: HTMLCanvasElement) => wordsFromBlocks((await worker.recognize(img, {}, { blocks: true, text: false })).data.blocks);
  let best = await read(c);
  if (quality(best) >= 70 && best.length >= 3) return best;
  const W = c.width;
  const H = c.height;
  for (const turn of [1, 3] as const) {
    signal?.throwIfAborted();
    const t = turned(c, turn);
    const words = await read(t);
    t.width = t.height = 0;
    if (quality(words) * Math.min(1, words.length / 5) <= quality(best) * Math.min(1, best.length / 5) + 5) continue;
    // A point (u, v) on the turned picture, back on the original.
    const back = (u: number, v: number): [number, number] => (turn === 1 ? [v, H - u] : [W - v, u]);
    best = words.map((w) => ({ ...w, a: back(...w.a), b: back(...w.b) }));
  }
  return best;
}

export type OcrOptions = {
  onProgress?: (done: number, total: number) => void;
  /** Plain words about what is happening, such as the first-time download. */
  onStatus?: (text: string) => void;
  signal?: AbortSignal;
  /** Also read pages that already have text. They are replaced by a picture of themselves plus the new text. */
  redoText?: boolean;
};
export type OcrResult = { blob: Blob; read: number; skipped: number; words: number };

const canvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

/** The PDF made searchable, with counts of pages read and pages that already had text. */
export async function ocrPdfDetailed(file: File | Blob, langs: string[], opts: OcrOptions = {}): Promise<OcrResult> {
  const { signal } = opts;
  const bytes = await file.arrayBuffer();
  const lib = await import("pdf-lib");
  const out = await lib.PDFDocument.load(bytes.slice(0), { ignoreEncryption: true });
  const font = await out.embedFont(lib.StandardFonts.Helvetica);
  const src = await openPdf(bytes.slice(0));
  const total = src.numPages;
  let worker = null as Reader | null;
  const stop = () => void worker?.terminate().catch(() => {});
  signal?.addEventListener("abort", stop);
  let read = 0;
  let skipped = 0;
  let wordCount = 0;
  try {
    for (let i = 1; i <= total; i++) {
      signal?.throwIfAborted();
      const page = await src.getPage(i);
      const { items } = await page.getTextContent();
      const letters = items.reduce((n, it) => n + ("str" in it ? it.str.replace(/\s/g, "").length : 0), 0);
      if (letters >= HAS_TEXT && !opts.redoText) {
        skipped++;
        page.cleanup();
        opts.onProgress?.(i, total);
        continue;
      }
      if (!worker) {
        opts.onStatus?.("Getting the text reader ready… The first time, this loads it and its language data (a few MB).");
        const { createWorker } = await import("tesseract.js");
        worker = (await createWorker(langs.length ? langs : ["eng"], 1, ocrFiles())) as unknown as Reader;
        signal?.throwIfAborted();
      }
      opts.onStatus?.(`Reading page ${i} of ${total}…`);
      const scale = DPI / 72;
      const vp = page.getViewport({ scale });
      const c = canvas(Math.round(vp.width), Math.round(vp.height));
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
      const words = await readUpright(worker, c, signal);
      wordCount += words.length;

      if (letters >= HAS_TEXT) {
        // Asked to redo a page with text: swap it for a picture of itself, so the old text doesn't double up.
        const jpg = await out.embedJpg(new Uint8Array(await (await new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("encode failed"))), "image/jpeg", 0.85))).arrayBuffer()));
        const w = vp.width / scale;
        const h = vp.height / scale;
        out.removePage(i - 1);
        const fresh = out.insertPage(i - 1, [w, h]);
        fresh.drawImage(jpg, { x: 0, y: 0, width: w, height: h });
        await addTextLayer(fresh, font, words, (x, y) => [x / scale, h - y / scale], scale);
      } else {
        await addTextLayer(out.getPage(i - 1), font, words, (x, y) => vp.convertToPdfPoint(x, y) as [number, number], scale);
      }
      c.width = c.height = 0;
      page.cleanup();
      read++;
      opts.onProgress?.(i, total);
    }
  } finally {
    signal?.removeEventListener("abort", stop);
    await worker?.terminate().catch(() => {});
    await src.destroy();
  }
  const blob = read ? new Blob([(await out.save()) as BlobPart], { type: "application/pdf" }) : new Blob([bytes], { type: "application/pdf" });
  return { blob, read, skipped, words: wordCount };
}

/** The PDF made searchable. Pages that already have text are left as they are. */
export async function ocrPdf(file: File | Blob, langs: string[], onProgress?: (done: number, total: number) => void): Promise<Blob> {
  return (await ocrPdfDetailed(file, langs, { onProgress })).blob;
}
