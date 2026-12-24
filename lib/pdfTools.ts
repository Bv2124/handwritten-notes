// PDF editing done entirely in the browser: files never leave the device.
// pdf-lib edits page structure (merge, remove, resize); pdf.js draws pages (thumbnails, shrinking).

import { openPdf } from "./pdfImport";

// pdf-lib is large, so it is fetched when a tool is first run, not when the app opens.
const pdfLib = async () => (await import("pdf-lib")).PDFDocument;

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

function canvasBlob(c: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("encode failed"))), type, quality));
}

export function formatBytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
}
