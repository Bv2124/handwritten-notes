// Changes drawn onto PDF pages in the browser: annotations burned into the page, signatures, true redaction,
// cropping, form filling and rotation. Files never leave the device.
//
// Everything the person places is kept in "seen" coordinates: PDF points measured from the top-left corner of
// the page as it is shown (after its crop box and /Rotate), y growing downwards, like the screen. They are
// turned into the page's own coordinates only when the PDF is written, so marks land where they were put on
// rotated and cropped pages too.
//
// Libraries are loaded with import() inside the functions, so the pure helpers here also run in Node tests.

import type { PDFDocument, PDFFont, PDFPage, RGB } from "pdf-lib";

const pdfLib = () => import("pdf-lib");
const openWithPdfJs = async (data: ArrayBuffer) => (await import("./pdfImport")).openPdf(data);

// ---------------------------------------------------------------------------------------------------------
// Geometry

export type Box = { x: number; y: number; width: number; height: number };
/** A page's crop box (in its own coordinates) and its /Rotate, all that's needed to map seen points. */
export type PageGeom = { box: Box; rotate: number };
/** A rectangle in seen points: from the top-left of the page as shown, y downwards. */
export type Rect = { x: number; y: number; w: number; h: number };

const norm = (r: number) => (((Math.round(r / 90) * 90) % 360) + 360) % 360;

/** Width and height of the page as it is shown. */
export function seenSize(g: PageGeom) {
  const sideways = norm(g.rotate) % 180 !== 0;
  return { width: sideways ? g.box.height : g.box.width, height: sideways ? g.box.width : g.box.height };
}

/** A seen point (top-left origin, y down) in the page's own coordinates. */
export function seenToPage(g: PageGeom, sx: number, sy: number) {
  const { x: bx, y: by, width: w, height: h } = g.box;
  switch (norm(g.rotate)) {
    case 90:
      return { x: bx + sy, y: by + sx };
    case 180:
      return { x: bx + w - sx, y: by + sy };
    case 270:
      return { x: bx + w - sy, y: by + h - sx };
    default:
      return { x: bx + sx, y: by + h - sy };
  }
}

/** A point in the page's own coordinates as seen: the inverse of seenToPage. */
export function pageToSeen(g: PageGeom, px: number, py: number) {
  const { x: bx, y: by, width: w, height: h } = g.box;
  const x = px - bx;
  const y = py - by;
  switch (norm(g.rotate)) {
    case 90:
      return { x: y, y: x };
    case 180:
      return { x: w - x, y };
    case 270:
      return { x: h - y, y: w - x };
    default:
      return { x, y: h - y };
  }
}

/** A seen rectangle as a rectangle in page coordinates (its corners mapped; rotation by 90° keeps it a box). */
export function seenRectToPage(g: PageGeom, r: Rect): Box {
  const a = seenToPage(g, r.x, r.y);
  const b = seenToPage(g, r.x + r.w, r.y + r.h);
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function pageRectToSeen(g: PageGeom, b: Box): Rect {
  const p = pageToSeen(g, b.x, b.y);
  const q = pageToSeen(g, b.x + b.width, b.y + b.height);
  return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(p.x - q.x), h: Math.abs(p.y - q.y) };
}

export function geomOf(page: PDFPage): PageGeom {
  const c = page.getCropBox();
  return { box: { x: c.x, y: c.y, width: c.width, height: c.height }, rotate: page.getRotation().angle };
}

/** Splits text into lines no wider than `width`, breaking at spaces (or inside a word too long for a line). */
export function wrapText(text: string, width: number, measure: (s: string) => number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    const words = para.split(/(\s+)/).filter((w) => w.length);
    let line = "";
    for (const word of words) {
      const next = line + word;
      if (!line.trim() || measure(next.trimEnd()) <= width) line = next;
      else {
        out.push(line.trimEnd());
        line = /^\s+$/.test(word) ? "" : word;
      }
      // A single word wider than the box is cut into pieces that fit.
      while (line.trim() && measure(line.trimEnd()) > width && line.trimEnd().length > 1) {
        let n = line.length - 1;
        while (n > 1 && measure(line.slice(0, n)) > width) n--;
        out.push(line.slice(0, n));
        line = line.slice(n);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Items placed on pages

export type Rgb = [number, number, number];
export type FontName = "helvetica" | "times" | "courier";

type Base = { id: string; page: number } & Rect;
export type TextItem = Base & { kind: "text"; text: string; font: FontName; bold: boolean; italic: boolean; size: number; color: Rgb };
export type ShapeItem = Base & { kind: "rect" | "ellipse"; stroke: Rgb | null; fill: Rgb | null; width: number };
/** A straight line across its box: from top-left to bottom-right, or from bottom-left to top-right when `rising`. */
export type LineItem = Base & { kind: "line" | "arrow"; rising: boolean; reverse: boolean; color: Rgb; width: number };
/** Freehand strokes, as points from 0 to 1 across the box, so resizing the box scales them. */
export type InkItem = Base & { kind: "ink"; strokes: [number, number][][]; color: Rgb; width: number; opacity: number };
export type MarkItem = Base & { kind: "highlight" | "whiteout"; color: Rgb };
/** A picture or signature, as a PNG or JPEG data URL. */
export type ImageItem = Base & { kind: "image"; src: string };
export type Item = TextItem | ShapeItem | LineItem | InkItem | MarkItem | ImageItem;

export const LINE_HEIGHT = 1.2;
/** Where the first baseline sits below the top of a text box, as a share of the font size. */
export const BASELINE = 0.93;

/** The two ends of a line item, in seen points, start first. */
export function lineEnds(it: Pick<LineItem, "x" | "y" | "w" | "h" | "rising" | "reverse">) {
  const a: [number, number] = it.rising ? [it.x, it.y + it.h] : [it.x, it.y];
  const b: [number, number] = it.rising ? [it.x + it.w, it.y] : [it.x + it.w, it.y + it.h];
  return it.reverse ? { from: b, to: a } : { from: a, to: b };
}

/** An arrow head at `to`, pointing away from `from`, as three points. */
export function arrowHead(from: [number, number], to: [number, number], width: number): [number, number][] {
  const len = Math.max(8, width * 4);
  const ang = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const side = (d: number): [number, number] => [to[0] - len * Math.cos(ang + d), to[1] - len * Math.sin(ang + d)];
  return [to, side(0.45), side(-0.45)];
}

/** A smooth SVG path through points (quadratic curves through the midpoints). */
export function smoothPath(pts: [number, number][]): string {
  const f = (n: number) => +n.toFixed(2);
  if (!pts.length) return "";
  if (pts.length === 1) return `M ${f(pts[0][0])} ${f(pts[0][1])} L ${f(pts[0][0] + 0.01)} ${f(pts[0][1])}`;
  let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q ${f(pts[i][0])} ${f(pts[i][1])} ${f(mx)} ${f(my)}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L ${f(last[0])} ${f(last[1])}`;
}

export function ellipsePath(r: Rect): string {
  const k = 0.5523;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const rx = r.w / 2;
  const ry = r.h / 2;
  return [
    `M ${cx - rx} ${cy}`,
    `C ${cx - rx} ${cy - ry * k} ${cx - rx * k} ${cy - ry} ${cx} ${cy - ry}`,
    `C ${cx + rx * k} ${cy - ry} ${cx + rx} ${cy - ry * k} ${cx + rx} ${cy}`,
    `C ${cx + rx} ${cy + ry * k} ${cx + rx * k} ${cy + ry} ${cx} ${cy + ry}`,
    `C ${cx - rx * k} ${cy + ry} ${cx - rx} ${cy + ry * k} ${cx - rx} ${cy}`,
    "Z",
  ].join(" ");
}

const rectPath = (r: Rect) => `M ${r.x} ${r.y} L ${r.x + r.w} ${r.y} L ${r.x + r.w} ${r.y + r.h} L ${r.x} ${r.y + r.h} Z`;

/** Bytes and kind of an image data URL. */
export function dataUrlBytes(src: string): { bytes: Uint8Array; png: boolean } {
  const [head, body] = src.split(",", 2);
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, png: /image\/png/.test(head) };
}

type Lib = Awaited<ReturnType<typeof pdfLib>>;

function fontKey(lib: Lib, f: FontName, bold: boolean, italic: boolean) {
  const S = lib.StandardFonts;
  const table = {
    helvetica: [S.Helvetica, S.HelveticaBold, S.HelveticaOblique, S.HelveticaBoldOblique],
    times: [S.TimesRoman, S.TimesRomanBold, S.TimesRomanItalic, S.TimesRomanBoldItalic],
    courier: [S.Courier, S.CourierBold, S.CourierOblique, S.CourierBoldOblique],
  } as const;
  return table[f][(bold ? 1 : 0) + (italic ? 2 : 0)];
}

/** Text with every character the standard fonts can't draw swapped for "?". */
function drawable(font: PDFFont, text: string): string {
  let out = "";
  for (const ch of text) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += ch.trim() ? "?" : " ";
    }
  }
  return out;
}

/** Draws placed items onto pages of an open pdf-lib document. Items on pages that don't exist are skipped. */
export async function drawItems(doc: PDFDocument, items: Item[]): Promise<{ swapped: boolean }> {
  const lib = await pdfLib();
  const pages = doc.getPages();
  const fonts = new Map<string, PDFFont>();
  const images = new Map<string, Awaited<ReturnType<PDFDocument["embedPng"]>>>();
  const rgb = (c: Rgb): RGB => lib.rgb(c[0], c[1], c[2]);
  let swapped = false;

  for (const it of items) {
    const page = pages[it.page];
    if (!page) continue;
    const g = geomOf(page);
    const rotate = lib.degrees(norm(g.rotate));
    const origin = seenToPage(g, 0, 0);
    // Vector marks are written as SVG paths in seen points; pdf-lib flips y and the rotation keeps them upright.
    const path = (d: string, o: Parameters<PDFPage["drawSvgPath"]>[1]) => page.drawSvgPath(d, { x: origin.x, y: origin.y, rotate, ...o });

    switch (it.kind) {
      case "text": {
        const key = fontKey(lib, it.font, it.bold, it.italic);
        let font = fonts.get(key);
        if (!font) fonts.set(key, (font = await doc.embedFont(key)));
        const text = drawable(font, it.text);
        if (text !== it.text) swapped = true;
        const lines = wrapText(text, Math.max(it.w, it.size), (s) => font!.widthOfTextAtSize(s, it.size));
        lines.forEach((line, i) => {
          if (!line) return;
          const at = seenToPage(g, it.x, it.y + it.size * BASELINE + i * it.size * LINE_HEIGHT);
          page.drawText(line, { x: at.x, y: at.y, size: it.size, font, color: rgb(it.color), rotate });
        });
        break;
      }
      case "rect":
      case "ellipse": {
        const d = it.kind === "rect" ? rectPath(it) : ellipsePath(it);
        path(d, {
          color: it.fill ? rgb(it.fill) : undefined,
          borderColor: it.stroke ? rgb(it.stroke) : undefined,
          borderWidth: it.stroke ? it.width : 0,
        });
        break;
      }
      case "line":
      case "arrow": {
        const { from, to } = lineEnds(it);
        path(`M ${from[0]} ${from[1]} L ${to[0]} ${to[1]}`, { borderColor: rgb(it.color), borderWidth: it.width, borderLineCap: lib.LineCapStyle.Round });
        if (it.kind === "arrow") {
          const [p, q, r] = arrowHead(from, to, it.width);
          path(`M ${p[0]} ${p[1]} L ${q[0]} ${q[1]} L ${r[0]} ${r[1]} Z`, { color: rgb(it.color) });
        }
        break;
      }
      case "ink":
        for (const s of it.strokes) {
          const pts = s.map(([u, v]) => [it.x + u * it.w, it.y + v * it.h] as [number, number]);
          path(smoothPath(pts), { borderColor: rgb(it.color), borderWidth: it.width, borderOpacity: it.opacity, borderLineCap: lib.LineCapStyle.Round });
        }
        break;
      case "highlight":
        path(rectPath(it), { color: rgb(it.color), opacity: 0.4, blendMode: lib.BlendMode.Multiply });
        break;
      case "whiteout":
        path(rectPath(it), { color: rgb(it.color) });
        break;
      case "image": {
        let img = images.get(it.src);
        if (!img) {
          const { bytes, png } = dataUrlBytes(it.src);
          img = png ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
          images.set(it.src, img);
        }
        const at = seenToPage(g, it.x, it.y + it.h);
        page.drawImage(img, { x: at.x, y: at.y, width: it.w, height: it.h, rotate });
        break;
      }
    }
  }
  return { swapped };
}

const bytesOf = async (f: File | Blob) => new Uint8Array(await f.arrayBuffer());
const pdfBlob = (b: Uint8Array) => new Blob([b as BlobPart], { type: "application/pdf" });
const loadDoc = async (f: File | Blob) => (await pdfLib()).PDFDocument.load(await bytesOf(f), { ignoreEncryption: true });

/** The PDF with the items burned into its pages. `swapped` says some characters were printed as "?". */
export async function applyItems(file: File | Blob, items: Item[]): Promise<{ blob: Blob; swapped: boolean }> {
  const doc = await loadDoc(file);
  const { swapped } = await drawItems(doc, items);
  return { blob: pdfBlob(await doc.save()), swapped };
}

/** Seen size and geometry of every page, read with pdf-lib. */
export async function pageGeoms(file: File | Blob): Promise<PageGeom[]> {
  return (await loadDoc(file)).getPages().map(geomOf);
}

// ---------------------------------------------------------------------------------------------------------
// Rotate and crop

/** Turns pages (0-based; all when omitted) clockwise by `turn`, on top of any turn they already had. */
export async function rotatePdf(file: File | Blob, turn: 90 | 180 | 270, pages?: number[]): Promise<Blob> {
  const lib = await pdfLib();
  const doc = await loadDoc(file);
  const all = doc.getPages();
  for (const i of pages ?? all.map((_, j) => j)) {
    const p = all[i];
    if (p) p.setRotation(lib.degrees(norm(p.getRotation().angle + turn)));
  }
  return pdfBlob(await doc.save());
}

export type Margins = { top: number; right: number; bottom: number; left: number };

/** The seen rectangle left after cutting margins (in points) off a page, kept at least `min` points each way. */
export function cropRect(size: { width: number; height: number }, m: Margins, min = 18): Rect {
  const left = Math.max(0, Math.min(m.left, size.width - min));
  const top = Math.max(0, Math.min(m.top, size.height - min));
  const w = Math.max(min, size.width - left - Math.max(0, m.right));
  const h = Math.max(min, size.height - top - Math.max(0, m.bottom));
  return { x: left, y: top, w: Math.min(w, size.width - left), h: Math.min(h, size.height - top) };
}

/**
 * Cuts the margins (seen points: top is the top of the page as shown) off the given pages, or all pages, by
 * setting their crop box. With `trim`, the media box is cut too, so the hidden parts aren't kept as the page.
 */
export async function cropPdf(file: File | Blob, m: Margins, pages?: number[], trim = false): Promise<Blob> {
  const doc = await loadDoc(file);
  const all = doc.getPages();
  for (const i of pages ?? all.map((_, j) => j)) {
    const p = all[i];
    if (!p) continue;
    const g = geomOf(p);
    const b = seenRectToPage(g, cropRect(seenSize(g), m));
    p.setCropBox(b.x, b.y, b.width, b.height);
    if (trim) {
      p.setMediaBox(b.x, b.y, b.width, b.height);
      p.setTrimBox(b.x, b.y, b.width, b.height);
      p.setBleedBox(b.x, b.y, b.width, b.height);
      p.setArtBox(b.x, b.y, b.width, b.height);
    }
  }
  return pdfBlob(await doc.save());
}

// ---------------------------------------------------------------------------------------------------------
// Redaction

export type Mark = { page: number } & Rect;

/** Draws onto a canvas and encodes it; the browser's own by default, swappable for tests in Node. */
export type CanvasKit = {
  create(w: number, h: number): { canvas: unknown; ctx: CanvasRenderingContext2D };
  jpeg(canvas: unknown, quality: number): Promise<Uint8Array>;
  free?(canvas: unknown): void;
};

export const browserCanvas: CanvasKit = {
  create(w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return { canvas: c, ctx: c.getContext("2d")! };
  },
  jpeg: (c, q) =>
    new Promise((ok, fail) =>
      (c as HTMLCanvasElement).toBlob(async (b) => (b ? ok(new Uint8Array(await b.arrayBuffer())) : fail(new Error("encode failed"))), "image/jpeg", q)
    ),
  free: (c) => void ((c as HTMLCanvasElement).width = (c as HTMLCanvasElement).height = 0),
};

/** Seen rectangles grouped by page. */
export function marksByPage(marks: Mark[]): Map<number, Rect[]> {
  const out = new Map<number, Rect[]>();
  for (const m of marks) {
    if (m.w <= 0 || m.h <= 0) continue;
    out.set(m.page, [...(out.get(m.page) ?? []), { x: m.x, y: m.y, w: m.w, h: m.h }]);
  }
  return out;
}

/**
 * Blacks out the marked areas for good. Each page with a mark is redrawn as a picture with black boxes burned
 * in, so the text, pictures and links under them are gone, not just covered. Pages without marks are untouched.
 */
export async function redactPdf(
  file: File | Blob,
  marks: Mark[],
  opts: { dpi?: number; canvas?: CanvasKit; onPage?: (done: number, total: number) => void } = {}
): Promise<Blob> {
  const { dpi = 200, canvas = browserCanvas, onPage } = opts;
  const bytes = await bytesOf(file);
  const lib = await pdfLib();
  const doc = await lib.PDFDocument.load(bytes, { ignoreEncryption: true });
  const reader = await openWithPdfJs(bytes.slice().buffer);
  const groups = [...marksByPage(marks)].sort((a, b) => a[0] - b[0]);
  try {
    let done = 0;
    for (const [index, rects] of groups) {
      if (index < 0 || index >= doc.getPageCount()) continue;
      const page = await reader.getPage(index + 1);
      const seen = page.getViewport({ scale: 1 });
      const k = dpi / 72;
      const vp = page.getViewport({ scale: k });
      const { canvas: c, ctx } = canvas.create(Math.round(vp.width), Math.round(vp.height));
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, vp.width, vp.height);
      await page.render({ canvas: c as HTMLCanvasElement, canvasContext: ctx, viewport: vp }).promise;
      ctx.fillStyle = "#000";
      // A pixel more on every side, so no anti-aliased edge of a letter peeks out.
      for (const r of rects) ctx.fillRect(Math.floor(r.x * k) - 1, Math.floor(r.y * k) - 1, Math.ceil(r.w * k) + 2, Math.ceil(r.h * k) + 2);
      const jpg = await doc.embedJpg(await canvas.jpeg(c, 0.9));
      canvas.free?.(c);
      page.cleanup();
      const fresh = doc.insertPage(index, [seen.width, seen.height]);
      fresh.drawImage(jpg, { x: 0, y: 0, width: seen.width, height: seen.height });
      doc.removePage(index + 1);
      onPage?.(++done, groups.length);
    }
  } finally {
    await reader.destroy();
  }
  return pdfBlob(await doc.save());
}

/** The parts of pdf.js's text content this file reads. */
export type TextRun = { str: string; transform: number[]; width: number; hasEOL?: boolean };

/**
 * Seen rectangles around every match of `query` in a page's text, matching across the pieces pdf.js splits
 * text into. `toSeen` turns a page point into a seen point (pdf.js: viewport.convertToViewportPoint at scale 1).
 * Where a match starts or ends inside a piece, the cut is placed by counting characters.
 */
export function findText(
  runs: TextRun[],
  query: string,
  toSeen: (x: number, y: number) => [number, number],
  opts: { caseSensitive?: boolean; wholeWord?: boolean } = {}
): Rect[] {
  const q = query.trim();
  if (!q) return [];
  let all = "";
  const owner: { run: number; at: number }[] = [];
  runs.forEach((r, i) => {
    for (let j = 0; j < r.str.length; j++) owner.push({ run: i, at: j });
    all += r.str;
    if (r.hasEOL) {
      all += " ";
      owner.push({ run: -1, at: 0 });
    }
  });
  const hay = opts.caseSensitive ? all : all.toLowerCase();
  const needle = (opts.caseSensitive ? q : q.toLowerCase()).replace(/\s+/g, " ");
  const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);
  const out: Rect[] = [];
  for (let from = 0; ; ) {
    const i = hay.indexOf(needle, from);
    if (i < 0) break;
    from = i + 1;
    if (opts.wholeWord && (isWord(hay[i - 1]) || isWord(hay[i + needle.length]))) continue;
    // Each run the match touches gives one rectangle.
    const spans = new Map<number, [number, number]>();
    for (let k = i; k < i + needle.length; k++) {
      const o = owner[k];
      if (!o || o.run < 0) continue;
      const s = spans.get(o.run);
      spans.set(o.run, s ? [s[0], o.at + 1] : [o.at, o.at + 1]);
    }
    for (const [ri, [a, b]] of spans) out.push(runRect(runs[ri], a, b, toSeen));
  }
  return out;
}

function runRect(r: TextRun, a: number, b: number, toSeen: (x: number, y: number) => [number, number]): Rect {
  const [m0, m1, m2, m3, e, f] = r.transform;
  const len = Math.max(1, r.str.length);
  const dl = Math.hypot(m0, m1) || 1;
  const size = Math.hypot(m2, m3) || dl;
  const dir = [m0 / dl, m1 / dl];
  const up = [m2 / size, m3 / size];
  const s0 = (r.width * a) / len;
  const s1 = (r.width * b) / len;
  const pts = [
    [s0, -0.25],
    [s1, -0.25],
    [s1, 0.95],
    [s0, 0.95],
  ].map(([s, u]) => toSeen(e + dir[0] * s + up[0] * u * size, f + dir[1] * s + up[1] * u * size));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

// ---------------------------------------------------------------------------------------------------------
// Forms

export type FieldKind = "text" | "checkbox" | "radio" | "dropdown" | "list" | "button" | "signature";
export type FieldInfo = {
  name: string;
  kind: FieldKind;
  value: string | boolean | string[];
  options: string[];
  multiline: boolean;
  readOnly: boolean;
  /** Where its boxes are, in seen points. */
  widgets: Mark[];
};
export type NewField = { kind: "text" | "checkbox"; name: string } & Mark;

/** The form fields of a PDF, with their current values and where they sit. Empty when it has no form. */
export async function readFields(file: File | Blob): Promise<FieldInfo[]> {
  const lib = await pdfLib();
  const doc = await loadDoc(file);
  const pages = doc.getPages();
  const pageOfRef = new Map<string, number>();
  pages.forEach((p, i) => {
    const annots = p.node.Annots();
    for (let k = 0; k < (annots?.size() ?? 0); k++) pageOfRef.set(String(annots!.get(k)), i);
  });
  const form = doc.getForm();
  return form.getFields().map((f) => {
    let kind: FieldKind = "button";
    let value: FieldInfo["value"] = "";
    let options: string[] = [];
    let multiline = false;
    if (f instanceof lib.PDFTextField) {
      kind = "text";
      value = f.getText() ?? "";
      multiline = f.isMultiline();
    } else if (f instanceof lib.PDFCheckBox) {
      kind = "checkbox";
      value = f.isChecked();
    } else if (f instanceof lib.PDFRadioGroup) {
      kind = "radio";
      options = f.getOptions();
      value = f.getSelected() ?? "";
    } else if (f instanceof lib.PDFDropdown) {
      kind = "dropdown";
      options = f.getOptions();
      value = f.getSelected()[0] ?? "";
    } else if (f instanceof lib.PDFOptionList) {
      kind = "list";
      options = f.getOptions();
      value = f.getSelected();
    } else if (f instanceof lib.PDFSignature) kind = "signature";
    const widgets: Mark[] = [];
    for (const w of f.acroField.getWidgets()) {
      const ref = doc.context.getObjectRef(w.dict);
      let pi = ref ? pageOfRef.get(String(ref)) : undefined;
      if (pi === undefined) {
        const pref = w.P();
        pi = pref ? pages.findIndex((p) => String(p.ref) === String(pref)) : -1;
      }
      if (pi === undefined || pi < 0) continue;
      const r = w.getRectangle();
      widgets.push({ page: pi, ...pageRectToSeen(geomOf(pages[pi]), r) });
    }
    return { name: f.getName(), kind, value, options, multiline, readOnly: f.isReadOnly(), widgets };
  });
}

/**
 * Fills in fields, adds new ones and optionally flattens the form (fields become ordinary page content).
 * Returns the names of fields whose text the standard font couldn't draw, which are left as they were.
 */
export async function fillForm(
  file: File | Blob,
  values: Record<string, string | boolean | string[]>,
  added: NewField[] = [],
  flatten = false
): Promise<{ blob: Blob; skipped: string[] }> {
  const lib = await pdfLib();
  const doc = await loadDoc(file);
  const form = doc.getForm();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const skipped: string[] = [];
  for (const f of form.getFields()) {
    const name = f.getName();
    if (!(name in values) || f.isReadOnly()) continue;
    const v = values[name];
    try {
      if (f instanceof lib.PDFTextField) {
        const text = String(v ?? "");
        if (drawable(font, text) !== text) {
          skipped.push(name);
          continue;
        }
        const max = f.getMaxLength();
        f.setText(max !== undefined ? text.slice(0, max) : text);
      } else if (f instanceof lib.PDFCheckBox) v ? f.check() : f.uncheck();
      else if (f instanceof lib.PDFRadioGroup) {
        if (typeof v === "string" && v) f.select(v);
        else f.clear();
      } else if (f instanceof lib.PDFDropdown) {
        if (typeof v === "string" && v) f.select(v);
        else f.clear();
      } else if (f instanceof lib.PDFOptionList) {
        const list = (Array.isArray(v) ? v : [String(v)]).filter(Boolean);
        if (list.length) f.select(list);
        else f.clear();
      }
    } catch {
      skipped.push(name);
    }
  }
  const pages = doc.getPages();
  const taken = new Set(form.getFields().map((f) => f.getName()));
  for (const n of added) {
    const page = pages[n.page];
    if (!page) continue;
    let name = n.name.trim() || (n.kind === "text" ? "Text" : "Tick");
    for (let i = 2; taken.has(name); i++) name = `${n.name.trim() || (n.kind === "text" ? "Text" : "Tick")} ${i}`;
    taken.add(name);
    const g = geomOf(page);
    const at = seenToPage(g, n.x, n.y + n.h);
    const look = {
      x: at.x,
      y: at.y,
      width: n.w,
      height: n.h,
      rotate: lib.degrees(norm(g.rotate)),
      borderColor: lib.rgb(0.55, 0.6, 0.7),
      borderWidth: 1,
      backgroundColor: lib.rgb(0.93, 0.95, 1),
    };
    if (n.kind === "text") {
      const field = form.createTextField(name);
      if (n.h > 40) field.enableMultiline();
      field.addToPage(page, { ...look, font });
    } else form.createCheckBox(name).addToPage(page, look);
  }
  form.updateFieldAppearances(font);
  if (flatten) form.flatten();
  return { blob: pdfBlob(await doc.save()), skipped };
}
