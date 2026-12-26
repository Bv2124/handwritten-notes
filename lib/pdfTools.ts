// PDF editing done entirely in the browser: files never leave the device.
// pdf-lib edits page structure (merge, split, reorder, stamp text); pdf.js draws pages (thumbnails, shrinking, images).

import type { PDFFont, PDFPage, RGB } from "pdf-lib";
import { openPdf } from "./pdfImport";
import { groupLabel } from "./pageRanges";
import { zipBlob, type ZipItem } from "./zip";

// pdf-lib is large, so it is fetched when a tool is first run, not when the app opens.
const pdfLibAll = () => import("pdf-lib");
const pdfLib = async () => (await pdfLibAll()).PDFDocument;

// In points, the same values as pdf-lib's PageSizes.
export const PAGE_SIZES = {
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  A3: [841.89, 1190.55],
  Letter: [612, 792],
  Legal: [612, 1008],
} as const;
export type PageSizeName = keyof typeof PAGE_SIZES;

const toBlob = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: "application/pdf" });
const load = async (f: File) => (await pdfLib()).load(await f.arrayBuffer(), { ignoreEncryption: true });

export async function mergePdfs(files: File[]): Promise<Blob> {
  const out = await (await pdfLib()).create();
  for (const f of files) {
    const src = await load(f);
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
  }
  return toBlob(await out.save());
}

/** New PDF with only the given pages (0-based), in the given order. */
export async function keepPages(file: File, keep: number[]): Promise<Blob> {
  const src = await load(file);
  const out = await (await pdfLib()).create();
  for (const p of await out.copyPages(src, keep)) out.addPage(p);
  return toBlob(await out.save());
}

/** One image per page: on a fixed paper size (fitted, with a margin), or a page the size of the image. */
export async function imagesToPdf(files: File[], size: PageSizeName | "image", margin = 24): Promise<Blob> {
  const out = await (await pdfLib()).create();
  for (const f of files) {
    // Through a canvas so phone photos come out the right way up (EXIF rotation) and any browser format works.
    const bmp = await createImageBitmap(f);
    const c = document.createElement("canvas");
    c.width = bmp.width;
    c.height = bmp.height;
    const g = c.getContext("2d")!;
    const png = f.type === "image/png";
    if (!png) {
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
    }
    g.drawImage(bmp, 0, 0);
    bmp.close();
    const bytes = new Uint8Array(await (await canvasBlob(c, png ? "image/png" : "image/jpeg", 0.92)).arrayBuffer());
    c.width = c.height = 0; // free the pixels before the next photo
    const img = png ? await out.embedPng(bytes) : await out.embedJpg(bytes);

    if (size === "image") {
      const w = img.width * 0.75; // 96 dpi pixels to points
      const h = img.height * 0.75;
      out.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
      continue;
    }
    const [a, b] = PAGE_SIZES[size];
    const [W, H] = img.width > img.height ? [b, a] : [a, b]; // landscape photos get a landscape page
    const k = Math.min((W - margin * 2) / img.width, (H - margin * 2) / img.height);
    const w = img.width * k;
    const h = img.height * k;
    out.addPage([W, H]).drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
  }
  return toBlob(await out.save());
}

/** Scales every page onto a new paper size, keeping each page's orientation and centring it. */
export async function resizePages(file: File, size: PageSizeName): Promise<Blob> {
  const src = await load(file);
  const out = await (await pdfLib()).create();
  // Pages are scaled in place rather than embedded, because embedding fails on blank pages.
  // shortcut: link areas keep their old positions and /Rotate is not considered; handle them if either turns up.
  for (const p of await out.copyPages(src, src.getPageIndices())) {
    const mb = p.getMediaBox();
    const [a, b] = PAGE_SIZES[size];
    const [W, H] = mb.width > mb.height ? [b, a] : [a, b];
    const k = Math.min(W / mb.width, H / mb.height);
    // Applied in call order: move to the origin, scale, then centre.
    p.translateContent(-mb.x, -mb.y);
    p.scaleContent(k, k);
    p.translateContent((W - mb.width * k) / 2, (H - mb.height * k) / 2);
    p.setMediaBox(0, 0, W, H);
    p.setCropBox(0, 0, W, H);
    out.addPage(p);
  }
  return toBlob(await out.save());
}

/**
 * Shrinks a PDF by redrawing each page as a JPEG. Pages keep their size, but text stops being
 * selectable, so this suits scans and handwritten pages best.
 */
export async function compressPdf(
  file: File,
  dpi: number,
  quality: number,
  onPage?: (done: number, total: number) => void
): Promise<Blob> {
  const create = await pdfLib();
  const doc = await openPdf(await file.arrayBuffer());
  const out = await create.create();
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const pt = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: dpi / 72 });
      const c = document.createElement("canvas");
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
      const jpg = await out.embedJpg(new Uint8Array(await (await canvasBlob(c, "image/jpeg", quality)).arrayBuffer()));
      c.width = c.height = 0;
      page.cleanup();
      out.addPage([pt.width, pt.height]).drawImage(jpg, { x: 0, y: 0, width: pt.width, height: pt.height });
      onPage?.(i, doc.numPages);
    }
  } finally {
    await doc.destroy();
  }
  return toBlob(await out.save());
}

/** Small preview of every page, for picking pages. Stops early once `cancelled` returns true. */
export async function pdfThumbnails(file: File, width = 160, cancelled: () => boolean = () => false): Promise<HTMLCanvasElement[]> {
  const doc = await openPdf(await file.arrayBuffer());
  const out: HTMLCanvasElement[] = [];
  try {
    for (let i = 1; i <= doc.numPages && !cancelled(); i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
      const c = document.createElement("canvas");
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
      out.push(c);
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return out;
}

/** The same PDF repacked (unused objects dropped, objects packed into compressed streams); pages untouched. */
export async function tidyPdf(file: File): Promise<Blob> {
  const src = await load(file);
  const out = await (await pdfLib()).create();
  for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
  const title = src.getTitle();
  if (title) out.setTitle(title);
  return toBlob(await out.save({ useObjectStreams: true }));
}

export async function pageCount(file: File): Promise<number> {
  return (await load(file)).getPageCount();
}

/** What a tool hands back: one file, or a ZIP when it made several. */
export type Made = { blob: Blob; name: string; count: number };

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

/** One PDF per group of pages (0-based). A single group comes back as a PDF, several as a ZIP. */
export async function splitPdf(file: File, groups: number[][], base: string): Promise<Made> {
  const src = await load(file);
  const create = await pdfLib();
  const entries: ZipItem[] = [];
  for (const g of groups) {
    const out = await create.create();
    for (const p of await out.copyPages(src, g)) out.addPage(p);
    entries.push({ name: `${base}-${g.length === 1 ? "page" : "pages"}-${groupLabel(g)}.pdf`, data: await out.save() });
  }
  if (entries.length === 1) return { blob: toBlob(entries[0].data), name: entries[0].name, count: 1 };
  return { blob: zipBlob(entries), name: `${base}-split.zip`, count: entries.length };
}

/** Pages in a new order, each turned by a multiple of 90° (clockwise) on top of any turn it already had. */
export async function organizePages(file: File, pages: { index: number; turn: number }[]): Promise<Blob> {
  const { degrees } = await pdfLibAll();
  const src = await load(file);
  const out = await (await pdfLib()).create();
  const copied = await out.copyPages(src, pages.map((p) => p.index));
  copied.forEach((p, i) => {
    p.setRotation(degrees((((p.getRotation().angle + pages[i].turn) % 360) + 360) % 360));
    out.addPage(p);
  });
  return toBlob(await out.save());
}

/** Every page drawn as a PNG or JPEG at `dpi`. One page comes back as an image, several as a ZIP. */
export async function pdfToImages(
  file: File,
  format: "png" | "jpeg",
  dpi: number,
  base: string,
  onPage?: (done: number, total: number) => void
): Promise<Made> {
  const doc = await openPdf(await file.arrayBuffer());
  const ext = format === "png" ? "png" : "jpg";
  const entries: ZipItem[] = [];
  let single: Blob | null = null;
  try {
    const width = String(doc.numPages).length;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: dpi / 72 });
      const c = document.createElement("canvas");
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
      const blob = await canvasBlob(c, `image/${format}`, 0.9);
      c.width = c.height = 0;
      page.cleanup();
      if (doc.numPages === 1) single = blob;
      else entries.push({ name: `${base}-page-${String(i).padStart(width, "0")}.${ext}`, data: await bytesOf(blob) });
      onPage?.(i, doc.numPages);
    }
  } finally {
    await doc.destroy();
  }
  if (single) return { blob: single, name: `${base}.${ext}`, count: 1 };
  return { blob: zipBlob(entries), name: `${base}-images.zip`, count: entries.length };
}

/**
 * Where to draw on a page, given in the page as it is seen (origin bottom-left of what is shown, after its
 * crop and /Rotate), turned into the page's own coordinates and the extra text rotation that keeps text upright.
 */
function viewOf(page: PDFPage) {
  const box = page.getCropBox();
  const r = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const sideways = r === 90 || r === 270;
  const width = sideways ? box.height : box.width;
  const height = sideways ? box.width : box.height;
  const toPage = (vx: number, vy: number) => {
    const [x, y] =
      r === 90 ? [box.width - vy, vx] : r === 180 ? [box.width - vx, box.height - vy] : r === 270 ? [vy, box.height - vx] : [vx, vy];
    return { x: box.x + x, y: box.y + y };
  };
  return { width, height, turn: r, toPage };
}

/** Text drawn on a page as seen: starting at (vx, vy), at `angle` degrees anticlockwise from horizontal. */
function drawSeen(
  lib: typeof import("pdf-lib"),
  page: PDFPage,
  text: string,
  vx: number,
  vy: number,
  opts: { font: PDFFont; size: number; color: RGB; angle?: number; opacity?: number }
) {
  const v = viewOf(page);
  const at = v.toPage(vx, vy);
  const { angle = 0, ...rest } = opts;
  page.drawText(text, { ...rest, x: at.x, y: at.y, rotate: lib.degrees(angle + v.turn) });
}

/** Characters the built-in PDF fonts can't draw, so the tool can say which ones instead of failing. */
function undrawable(font: PDFFont, text: string): string[] {
  const bad = new Set<string>();
  for (const ch of text) {
    try {
      font.encodeText(ch);
    } catch {
      bad.add(ch);
    }
  }
  return [...bad];
}

export type NumberPosition = "bottom-center" | "bottom-right" | "bottom-left" | "top-center" | "top-right" | "top-left";
export type NumberStyle = "n" | "page-n" | "n-of" | "page-n-of";

export function numberText(style: NumberStyle, n: number, total: number) {
  return style === "n" ? `${n}` : style === "page-n" ? `Page ${n}` : style === "n-of" ? `${n} of ${total}` : `Page ${n} of ${total}`;
}

/** Writes page numbers on every page (or every page but the first), counting from `start`. */
export async function addPageNumbers(
  file: File,
  opts: { position: NumberPosition; style: NumberStyle; start: number; size: number; skipFirst: boolean }
): Promise<Blob> {
  const lib = await pdfLibAll();
  const doc = await load(file);
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const pages = doc.getPages();
  const numbered = opts.skipFirst ? pages.length - 1 : pages.length;
  const last = opts.start + numbered - 1;
  pages.forEach((page, i) => {
    if (opts.skipFirst && i === 0) return;
    const n = opts.start + i - (opts.skipFirst ? 1 : 0);
    const text = numberText(opts.style, n, last);
    const v = viewOf(page);
    const margin = Math.max(18, Math.min(v.width, v.height) * 0.05);
    const w = font.widthOfTextAtSize(text, opts.size);
    const [vert, horiz] = opts.position.split("-");
    const x = horiz === "left" ? margin : horiz === "right" ? v.width - margin - w : (v.width - w) / 2;
    const y = vert === "top" ? v.height - margin - font.heightAtSize(opts.size, { descender: false }) : margin;
    drawSeen(lib, page, text, x, y, { font, size: opts.size, color: lib.rgb(0.2, 0.2, 0.2) });
  });
  return toBlob(await doc.save());
}

export const WATERMARK_COLORS = {
  grey: [0.5, 0.5, 0.5],
  red: [0.8, 0.1, 0.1],
  blue: [0.1, 0.3, 0.8],
} as const;

/**
 * Stamps text across the middle of every page, corner to corner. `scale` is how much of the diagonal the
 * text spans, so it looks the same on every paper size. Returns the characters it can't draw instead, if any.
 */
export async function addWatermark(
  file: File,
  opts: { text: string; scale: number; opacity: number; color: keyof typeof WATERMARK_COLORS; diagonal: boolean }
): Promise<Blob | { cannotDraw: string[] }> {
  const lib = await pdfLibAll();
  const doc = await load(file);
  const font = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const bad = undrawable(font, opts.text);
  if (bad.length) return { cannotDraw: bad };
  const [r, g, b] = WATERMARK_COLORS[opts.color];
  const color = lib.rgb(r, g, b);
  for (const page of doc.getPages()) {
    const v = viewOf(page);
    const angle = opts.diagonal ? (Math.atan2(v.height, v.width) * 180) / Math.PI : 0;
    const span = opts.diagonal ? Math.hypot(v.width, v.height) : v.width;
    const size = Math.min((span * opts.scale) / font.widthOfTextAtSize(opts.text, 1), v.height * 0.4);
    const w = font.widthOfTextAtSize(opts.text, size);
    const h = font.heightAtSize(size, { descender: false });
    // Start so the text's middle lands on the page's middle: back half the width along the text, down half the height across it.
    const a = (angle * Math.PI) / 180;
    const x = v.width / 2 - (w / 2) * Math.cos(a) + (h / 2) * Math.sin(a);
    const y = v.height / 2 - (w / 2) * Math.sin(a) - (h / 2) * Math.cos(a);
    drawSeen(lib, page, opts.text, x, y, { font, size, angle, color, opacity: opts.opacity });
  }
  return toBlob(await doc.save());
}

function canvasBlob(c: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("encode failed"))), type, quality));
}

export function formatBytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
}
