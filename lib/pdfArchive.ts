// Archiving and rescuing PDFs: PDF/A copies for long-term keeping, repair of damaged files, and redrawing pages
// as pictures when nothing better is possible. Runs in the browser (pages are drawn on a canvas by pdf.js).

type Lib = typeof import("pdf-lib");
const pdfLib = (): Promise<Lib> => import("pdf-lib");

/** pdf.js, opened with a password when there is one. A wrong or missing password becomes "wrong-password". */
async function openPdfJs(data: Uint8Array, password?: string) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  try {
    // pdf.js takes over the buffer it is given, so it gets a copy.
    return await pdfjs.getDocument({ data: data.slice(), password, stopAtErrors: false }).promise;
  } catch (e) {
    if ((e as { name?: string })?.name === "PasswordException") throw new Error("wrong-password");
    throw e;
  }
}

function canvasJpeg(c: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("encode failed"))), "image/jpeg", quality));
}

/**
 * Every page drawn by pdf.js as a JPEG on a page of the same size, in a new pdf-lib document. Pages that can't
 * be drawn are left out when `skipBroken`, so a damaged file gives back what can be read.
 */
async function redraw(data: Uint8Array, opts: { password?: string; dpi?: number; quality?: number; skipBroken?: boolean; onPage?: (done: number, total: number) => void }) {
  const lib = await pdfLib();
  const doc = await openPdfJs(data, opts.password);
  const out = await lib.PDFDocument.create();
  const dpi = opts.dpi ?? 150;
  let title: string | undefined;
  try {
    const info = (await doc.getMetadata()).info as { Title?: unknown };
    if (typeof info?.Title === "string" && info.Title.trim()) title = info.Title.trim();
  } catch {
    // no readable metadata
  }
  let skipped = 0;
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      try {
        const page = await doc.getPage(i);
        const pt = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: dpi / 72 });
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(vp.width));
        c.height = Math.max(1, Math.round(vp.height));
        const g = c.getContext("2d")!;
        g.fillStyle = "#fff";
        g.fillRect(0, 0, c.width, c.height);
        await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
        const jpg = await out.embedJpg(new Uint8Array(await (await canvasJpeg(c, opts.quality ?? 0.85)).arrayBuffer()));
        c.width = c.height = 0;
        page.cleanup();
        out.addPage([pt.width, pt.height]).drawImage(jpg, { x: 0, y: 0, width: pt.width, height: pt.height });
      } catch (e) {
        if (!opts.skipBroken) throw e;
        skipped++;
      }
      opts.onPage?.(i, doc.numPages);
    }
  } finally {
    await doc.destroy();
  }
  return { out, title, skipped, lib };
}

const pdfBlob = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: "application/pdf" });

/** A locked PDF opened with pdf.js and redrawn without the lock (used for locks pdfCrypt can't undo). */
export async function redrawLocked(data: Uint8Array, password: string): Promise<Blob> {
  const { out } = await redraw(data, { password });
  return pdfBlob(await out.save());
}

// ---------------------------------------------------------------- repair

/** The file up to the end of its last complete object, or null when that is the whole file or there is none. */
function cutToLastObject(bytes: Uint8Array): Uint8Array | null {
  const text = new TextDecoder("latin1").decode(bytes);
  const at = text.lastIndexOf("endobj");
  if (at < 0) return null;
  const end = at + "endobj".length;
  return end >= bytes.length - 1 ? null : bytes.slice(0, end);
}

export async function repairPdf(file: File | Blob): Promise<{ blob: Blob; rebuilt: "resaved" | "redrawn"; pages: number }> {
  const lib = await pdfLib();
  const bytes = new Uint8Array(await file.arrayBuffer());
  // pdf-lib reads objects one by one and rebuilds a broken cross-reference table as it goes. The pages are then
  // copied into a fresh file, which leaves behind whatever was broken and not used. A file cut short (a failed
  // download) is tried again without its unfinished end, as pdf-lib finds the catalogue without a trailer.
  for (const attempt of [bytes, cutToLastObject(bytes)]) {
    if (!attempt) continue;
    try {
      const src = await lib.PDFDocument.load(attempt, { updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: true });
      if (src.isEncrypted) throw new Error("encrypted");
      const pages = src.getPages();
      if (!pages.length) continue;
      const out = await lib.PDFDocument.create({ updateMetadata: false });
      for (const p of await out.copyPages(src, pages.map((_, i) => i))) out.addPage(p);
      const title = src.getTitle();
      if (title) out.setTitle(title);
      const saved = await out.save();
      await lib.PDFDocument.load(saved); // the copy must itself read back cleanly
      return { blob: pdfBlob(saved), rebuilt: "resaved", pages: pages.length };
    } catch (e) {
      if (e instanceof Error && e.message === "encrypted") throw e;
      // try the next way
    }
  }
  // pdf.js has its own recovery for damaged files; whatever pages it can draw are kept, as pictures.
  let result;
  try {
    result = await redraw(bytes, { skipBroken: true });
  } catch (e) {
    if (e instanceof Error && e.message === "wrong-password") throw new Error("encrypted");
    throw new Error("unreadable");
  }
  const n = result.out.getPageCount();
  if (!n) throw new Error("unreadable");
  return { blob: pdfBlob(await result.out.save()), rebuilt: "redrawn", pages: n };
}

// ---------------------------------------------------------------- PDF/A

/** A small ICC version 2 display profile for sRGB (D50-adapted primaries, the sRGB tone curve). */
export function srgbIccProfile(): Uint8Array {
  const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
  const s15 = (v: number) => u32(Math.round(v * 65536) >>> 0);
  const xyz = (x: number, y: number, z: number) => [...ascii("XYZ "), 0, 0, 0, 0, ...s15(x), ...s15(y), ...s15(z)];
  const name = "sRGB IEC61966-2.1";
  const desc = [...ascii("desc"), 0, 0, 0, 0, ...u32(name.length + 1), ...ascii(name), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...new Array(67).fill(0)];
  const cprt = [...ascii("text"), 0, 0, 0, 0, ...ascii("No copyright, use freely"), 0];
  const curve: number[] = [];
  for (let i = 0; i < 1024; i++) {
    const v = i / 1023;
    curve.push(...u16(Math.round((v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * 65535)));
  }
  const trc = [...ascii("curv"), 0, 0, 0, 0, ...u32(1024), ...curve];
  const blocks: [string, number[]][] = [
    ["desc", desc],
    ["cprt", cprt],
    ["wtpt", xyz(0.9642, 1, 0.8249)],
    ["rXYZ", xyz(0.4361, 0.2225, 0.0139)],
    ["gXYZ", xyz(0.3851, 0.7169, 0.0971)],
    ["bXYZ", xyz(0.1431, 0.0606, 0.7141)],
    ["rTRC", trc],
  ];
  const tagCount = blocks.length + 2; // gTRC and bTRC share rTRC's data
  let offset = 128 + 4 + tagCount * 12;
  const table: number[] = [];
  const data: number[] = [];
  let trcAt = 0;
  for (const [sig, bytes] of blocks) {
    if (sig === "rTRC") trcAt = offset;
    table.push(...ascii(sig), ...u32(offset), ...u32(bytes.length));
    const padded = [...bytes, ...new Array((4 - (bytes.length % 4)) % 4).fill(0)];
    data.push(...padded);
    offset += padded.length;
  }
  for (const sig of ["gTRC", "bTRC"]) table.push(...ascii(sig), ...u32(trcAt), ...u32(trc.length));
  const size = offset;
  const header = [
    ...u32(size),
    0, 0, 0, 0, // preferred CMM
    0x02, 0x10, 0, 0, // version 2.1
    ...ascii("mntr"),
    ...ascii("RGB "),
    ...ascii("XYZ "),
    ...u16(2024), ...u16(1), ...u16(1), 0, 0, 0, 0, 0, 0, // date
    ...ascii("acsp"),
    ...new Array(4 + 4 + 4 + 4 + 8 + 4).fill(0), // platform, flags, manufacturer, model, attributes, intent
    ...s15(0.9642), ...s15(1), ...s15(0.8249), // PCS illuminant (D50)
    ...new Array(4 + 16 + 28).fill(0), // creator, ID, reserved
  ];
  return new Uint8Array([...header, ...u32(tagCount), ...table, ...data]);
}

const xmlEscape = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
/** The XMP form of a date, to the second, matching the date pdf-lib writes in the info dictionary. */
const xmpDate = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** The XMP metadata packet of a PDF/A-2b file. Every value here must match the info dictionary. */
export function pdfaXmp(m: { title?: string; producer: string; creatorTool: string; date: Date }): string {
  const date = xmpDate(m.date);
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
   <pdfaid:part>2</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
  </rdf:Description>
  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
   <dc:format>application/pdf</dc:format>${
     m.title ? `\n   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(m.title)}</rdf:li></rdf:Alt></dc:title>` : ""
   }
  </rdf:Description>
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <xmp:CreatorTool>${xmlEscape(m.creatorTool)}</xmp:CreatorTool>
   <xmp:CreateDate>${date}</xmp:CreateDate>
   <xmp:ModifyDate>${date}</xmp:ModifyDate>
   <xmp:MetadataDate>${date}</xmp:MetadataDate>
  </rdf:Description>
  <rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
   <pdf:Producer>${xmlEscape(m.producer)}</pdf:Producer>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

/**
 * Makes `doc` (whose pages hold only pictures) a PDF/A-2b candidate: matching info and XMP metadata, an sRGB
 * output intent, and a file ID. Kept apart from the drawing so it can be checked without a browser.
 */
export function markPdfA(lib: Lib, doc: import("pdf-lib").PDFDocument, title?: string, date = new Date()) {
  const when = new Date(Math.floor(date.getTime() / 1000) * 1000);
  const producer = "pdf-lib";
  const creatorTool = "PDF tools (PDF/A)";
  doc.setProducer(producer);
  doc.setCreator(creatorTool);
  doc.setCreationDate(when);
  doc.setModificationDate(when);
  if (title) doc.setTitle(title);
  const ctx = doc.context;
  const xmp = new TextEncoder().encode(pdfaXmp({ title, producer, creatorTool, date: when }));
  const meta = ctx.stream(xmp, { Type: "Metadata", Subtype: "XML", Length: xmp.length });
  doc.catalog.set(lib.PDFName.of("Metadata"), ctx.register(meta));
  const icc = ctx.flateStream(srgbIccProfile(), { N: 3 });
  const intent = ctx.obj({
    Type: "OutputIntent",
    S: "GTS_PDFA1",
    OutputConditionIdentifier: lib.PDFString.of("sRGB IEC61966-2.1"),
    Info: lib.PDFString.of("sRGB IEC61966-2.1"),
    DestOutputProfile: ctx.register(icc),
  });
  doc.catalog.set(lib.PDFName.of("OutputIntents"), ctx.obj([ctx.register(intent)]));
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const ids = lib.PDFArray.withContext(ctx);
  ids.push(lib.PDFHexString.of(id));
  ids.push(lib.PDFHexString.of(id));
  ctx.trailerInfo.ID = ids;
}

/** A PDF/A-2b copy: pages redrawn as pictures (so no fonts or transparency can break the rules), plus PDF/A metadata. */
export async function toPdfA(file: File | Blob, onPage?: (done: number, total: number) => void): Promise<Blob> {
  const { out, title, lib } = await redraw(new Uint8Array(await file.arrayBuffer()), { dpi: 150, quality: 0.85, onPage });
  markPdfA(lib, out, title);
  // Without object streams, and with nothing compressed that PDF/A wants readable (the XMP stays plain).
  return pdfBlob(await out.save({ useObjectStreams: false }));
}
