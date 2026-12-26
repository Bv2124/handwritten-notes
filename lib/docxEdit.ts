// Edits the words of a Word .docx file and writes it back, with no library. Only word/document.xml changes,
// and in it only the paragraphs whose text was changed; every other file in the zip is copied byte for byte,
// so pictures, styles, headers and footers stay exactly as they were. Runs in the browser only.

import { readZip, type ZipEntry } from "./docxImport";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const DOCUMENT = "word/document.xml";

export type DocxParagraph = { kind: "heading" | "text" | "item" | "cell"; text: string };

export type OpenDocx = {
  name: string;
  entries: ZipEntry[];
  /** word/document.xml as read. Never changed: each save works on a copy. */
  doc: Document;
  /** The paragraphs that have text, in document order. */
  paragraphs: DocxParagraph[];
};

const isW = (el: Element, name: string) => el.namespaceURI === W && el.localName === name;

function ancestor(el: Element, name: string): Element | null {
  for (let a = el.parentElement; a; a = a.parentElement) if (isW(a, name)) return a;
  return null;
}

/** Children of a run that hold its text. Page and column breaks are layout, not text, and are left alone. */
function isTextChild(c: Element) {
  if (c.namespaceURI !== W) return false;
  if (c.localName === "br") return !/^(page|column)$/.test(c.getAttributeNS(W, "type") ?? c.getAttribute("w:type") ?? "");
  return ["t", "tab", "cr", "noBreakHyphen", "softHyphen"].includes(c.localName);
}

/** A paragraph's own runs, including those in hyperlinks and tracked insertions, but not in text boxes it anchors. */
const ownRuns = (p: Element) => Array.from(p.getElementsByTagNameNS(W, "r")).filter((r) => ancestor(r, "p") === p);

function runText(r: Element) {
  let s = "";
  for (const c of Array.from(r.children)) {
    if (!isTextChild(c)) continue;
    if (c.localName === "t") s += c.textContent ?? "";
    else if (c.localName === "tab") s += "\t";
    else if (c.localName === "br" || c.localName === "cr") s += "\n";
    else if (c.localName === "noBreakHyphen") s += "-";
  }
  return s;
}

const paragraphText = (p: Element) => ownRuns(p).map(runText).join("");

/** The body paragraphs that have text, in order. Text boxes are skipped: Word keeps two copies of each. */
function textParagraphs(doc: Document): Element[] {
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  if (!body) return [];
  return Array.from(body.getElementsByTagNameNS(W, "p")).filter((p) => !ancestor(p, "txbxContent") && paragraphText(p).trim());
}

function kindOf(p: Element): DocxParagraph["kind"] {
  const pPr = Array.from(p.children).find((c) => isW(c, "pPr"));
  const style = pPr && Array.from(pPr.children).find((c) => isW(c, "pStyle"));
  const name = (style?.getAttributeNS(W, "val") ?? style?.getAttribute("w:val") ?? "").toLowerCase().replace(/\s+/g, "");
  if (name === "title" || /^heading[1-9]$/.test(name)) return "heading";
  if (pPr && Array.from(pPr.children).some((c) => isW(c, "numPr"))) return "item";
  if (ancestor(p, "tc")) return "cell";
  return "text";
}

/**
 * Replaces a paragraph's text. The new text goes into the paragraph's first run, so it takes that run's
 * formatting; the other runs lose their text and go if nothing else (a picture, a field) is left in them.
 */
function setParagraphText(doc: Document, p: Element, text: string) {
  const prefix = doc.documentElement.lookupPrefix(W) ?? "w";
  const make = (name: string) => doc.createElementNS(W, `${prefix}:${name}`);
  const onlyProps = (r: Element) => Array.from(r.children).every((c) => isW(c, "rPr"));

  const runs = ownRuns(p).filter((r) => Array.from(r.children).some(isTextChild));
  const old = runs.flatMap((r) => Array.from(r.children).filter(isTextChild));
  let target: Element | undefined = runs[0];
  if (text && !target) {
    target = make("r");
    const pPr = Array.from(p.children).find((c) => isW(c, "pPr"));
    p.insertBefore(target, pPr ? pPr.nextSibling : p.firstChild);
  }
  // The new text goes where the old text began, so a page break or picture after it stays after it.
  const at = old.find((c) => c.parentElement === target) ?? null;
  for (const part of text.split(/(\t|\n)/)) {
    if (!part) continue;
    if (part === "\t") target!.insertBefore(make("tab"), at);
    else if (part === "\n") target!.insertBefore(make("br"), at);
    else {
      const t = make("t");
      t.setAttributeNS(XML_NS, "xml:space", "preserve");
      t.textContent = part;
      target!.insertBefore(t, at);
    }
  }
  for (const c of old) c.remove();
  for (const r of runs) if (onlyProps(r)) r.remove();
}

/** Opens a .docx for editing. Throws if it isn't a readable Word document. */
export async function openDocx(file: File): Promise<OpenDocx> {
  const entries = readZip(await file.arrayBuffer());
  const entry = entries.find((e) => e.name === DOCUMENT);
  if (!entry) throw new Error("not a Word document");
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(await entry.read()), "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("damaged Word document");
  const paragraphs = textParagraphs(doc).map((p) => ({ kind: kindOf(p), text: paragraphText(p) }));
  return { name: file.name, entries, doc, paragraphs };
}

/** A new .docx with each paragraph's text set to texts[i] (one entry per paragraph of `docx.paragraphs`). */
export async function saveDocx(docx: OpenDocx, texts: string[]): Promise<Blob> {
  const doc = docx.doc.cloneNode(true) as Document;
  const paras = textParagraphs(doc);
  if (paras.length !== docx.paragraphs.length || texts.length !== paras.length) throw new Error("paragraphs out of step");
  paras.forEach((p, i) => {
    if (texts[i] !== docx.paragraphs[i].text) setParagraphText(doc, p, texts[i].replace(/\r\n?/g, "\n"));
  });
  let xml = new XMLSerializer().serializeToString(doc);
  if (!xml.startsWith("<?xml")) xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${xml}`;
  const data = new TextEncoder().encode(xml);

  const files: ZipFile[] = [];
  for (const e of docx.entries) {
    if (e.name !== DOCUMENT) files.push({ name: e.name, method: e.method, flags: e.flags, crc: e.crc, size: e.size, data: e.raw() });
    else files.push({ name: e.name, method: 8, flags: 0x0800, crc: crc32(data), size: data.length, data: await deflate(data) });
  }
  return writeZip(files);
}

type ZipFile = { name: string; method: number; flags: number; crc: number; size: number; data: Uint8Array };

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

let crcTable: Uint32Array | undefined;
export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A zip of these files. Sizes go in the headers, so the "data descriptor" flag is cleared. */
export function writeZip(files: ZipFile[]): Blob {
  const DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01, the earliest a zip can say
  const enc = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const flags = f.flags & 0x0800; // keep only "names are UTF-8"
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, flags, true);
    local.setUint16(8, f.method, true);
    local.setUint16(10, 0, true);
    local.setUint16(12, DATE, true);
    local.setUint32(14, f.crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name as BlobPart, f.data as BlobPart);

    const cd = new DataView(new ArrayBuffer(46 + name.length));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, flags, true);
    cd.setUint16(10, f.method, true);
    cd.setUint16(12, 0, true);
    cd.setUint16(14, DATE, true);
    cd.setUint32(16, f.crc, true);
    cd.setUint32(20, f.data.length, true);
    cd.setUint32(24, f.size, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    const cdBytes = new Uint8Array(cd.buffer);
    cdBytes.set(name, 46);
    central.push(cdBytes);
    offset += 30 + name.length + f.data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...(central as BlobPart[]), end.buffer], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}
