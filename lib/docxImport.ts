// Reads the text of a Word .docx file into the editor's plain-text markup (see parse.ts), with no library:
// a .docx is a zip of XML files, the browser inflates them and DOMParser reads them. Runs in the browser only.

/** File-picker filter for documents whose text can be imported. */
export const DOC_ACCEPT =
  "application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.txt,.md,text/plain";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/** One file inside a zip, as stored: enough to read it, or to copy it unchanged into another zip. */
export type ZipEntry = {
  name: string;
  /** 0 = stored, 8 = deflated. */
  method: number;
  /** General-purpose flags from the central directory. */
  flags: number;
  crc: number;
  size: number;
  /** The entry's bytes as stored (compressed when method is 8). */
  raw: () => Uint8Array;
  read: () => Promise<Uint8Array>;
};

/** The files inside a zip, in order. Handles stored and deflated entries (all Word uses). */
export function readZip(buf: ArrayBuffer): ZipEntry[] {
  const v = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let end = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip");
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const names = new TextDecoder();
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error("damaged zip");
    const flags = v.getUint16(at + 8, true);
    const method = v.getUint16(at + 10, true);
    const crc = v.getUint32(at + 16, true);
    const stored = v.getUint32(at + 20, true);
    const size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true);
    const skip = nameLen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const raw = () => {
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      return bytes.slice(start, start + stored);
    };
    const read = async () => {
      const data = raw();
      if (method === 0) return data;
      if (method !== 8) throw new Error("unsupported zip compression");
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    };
    out.push({ name, method, flags, crc, size, raw, read });
    at += 46 + skip;
  }
  return out;
}

/** The files inside a zip, by name, read on demand. */
function zipEntries(buf: ArrayBuffer): Map<string, () => Promise<Uint8Array>> {
  return new Map(readZip(buf).map((e) => [e.name, e.read]));
}

const kids = (el: Element, name: string) => Array.from(el.children).filter((c) => c.namespaceURI === W && c.localName === name);
const kid = (el: Element | undefined, name: string) => (el ? kids(el, name)[0] : undefined);
const val = (el: Element | undefined) => el?.getAttributeNS(W, "val") ?? el?.getAttribute("w:val") ?? undefined;
/** On/off properties such as bold: present means on, unless its value says otherwise. */
const on = (el: Element | undefined) => !!el && !/^(0|false|off|none)$/i.test(val(el) ?? "");

type ListFormats = Map<string, string[]>; // numId -> number format per level ("decimal", "bullet", ...)

function listFormats(numbering: Document | null): ListFormats {
  const out: ListFormats = new Map();
  if (!numbering) return out;
  const abstract = new Map<string, string[]>();
  for (const a of Array.from(numbering.getElementsByTagNameNS(W, "abstractNum"))) {
    const levels: string[] = [];
    for (const lvl of kids(a, "lvl")) levels[Number(lvl.getAttributeNS(W, "ilvl")) || 0] = val(kid(lvl, "numFmt")) ?? "decimal";
    abstract.set(a.getAttributeNS(W, "abstractNumId") ?? "", levels);
  }
  for (const num of Array.from(numbering.getElementsByTagNameNS(W, "num")))
    out.set(num.getAttributeNS(W, "numId") ?? "", abstract.get(val(kid(num, "abstractNumId")) ?? "") ?? []);
  return out;
}

const roman = (n: number) =>
  [["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]].reduce((s, [r, k]) => {
    let out = s;
    while (n >= (k as number)) {
      out += r;
      n -= k as number;
    }
    return out;
  }, "");

/** The editor's label for the n-th item (from 1) of a list level in this format. */
function label(format: string, n: number): string {
  if (format === "decimal" || format === "decimalZero") return `${n}.`;
  if (format === "lowerLetter" || format === "upperLetter") return `${String.fromCharCode(96 + (((n - 1) % 26) + 1))})`;
  if (format === "lowerRoman" || format === "upperRoman") return `(${roman(n)})`;
  return "*";
}

/** True for runs inside a text box, which Word keeps in the paragraph that anchors the box. */
function inTextBox(el: Element) {
  for (let p = el.parentElement; p; p = p.parentElement) if (p.localName === "txbxContent") return true;
  return false;
}

/** A paragraph's text, with bold kept as **…**. Tabs become spaces and line breaks stay. */
function runsText(p: Element, keepBold: boolean): string {
  const parts: { text: string; bold: boolean }[] = [];
  for (const r of Array.from(p.getElementsByTagNameNS(W, "r"))) {
    if (inTextBox(r)) continue;
    let text = "";
    for (const c of Array.from(r.children)) {
      if (c.namespaceURI !== W) continue;
      if (c.localName === "t") text += c.textContent ?? "";
      else if (c.localName === "tab") text += " ";
      else if (c.localName === "br" || c.localName === "cr") text += "\n";
      else if (c.localName === "noBreakHyphen") text += "-";
    }
    if (!text) continue;
    const bold = keepBold && on(kid(kid(r, "rPr"), "b")) && !!text.trim();
    const last = parts.at(-1);
    // Spaces between two bold runs stay inside the bold.
    if (last && (last.bold === bold || (!text.trim() && last.bold))) last.text += text;
    else parts.push({ text, bold });
  }
  return parts
    .map(({ text, bold }) => (bold ? text.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a, core, b) => (core ? `${a}**${core}**${b}` : a + b)) : text))
    .join("")
    .replace(/[ \u00a0]+/g, " ")
    .trim();
}

type Block = { kind: "text" | "heading" | "item" | "table"; text: string };

/** Turns the XML of word/document.xml (and numbering.xml, if any) into editor text. */
export function documentToText(doc: Document, numbering: Document | null): string {
  const formats = listFormats(numbering);
  const counters = new Map<string, number[]>();
  const blocks: Block[] = [];

  const paragraph = (p: Element) => {
    const pPr = kid(p, "pPr");
    const style = (val(kid(pPr, "pStyle")) ?? "").toLowerCase().replace(/\s+/g, "");
    const heading = style === "title" ? 1 : Number(style.match(/^heading([1-9])$/)?.[1] ?? 0);
    const text = runsText(p, !heading);
    if (!text) return;
    if (heading) return void blocks.push({ kind: "heading", text: `${heading === 1 ? "#" : "##"} ${text.replace(/\n/g, " ")}` });
    const numPr = kid(pPr, "numPr");
    const numId = val(kid(numPr, "numId"));
    if (numPr && numId && numId !== "0") {
      const level = Number(val(kid(numPr, "ilvl")) ?? 0);
      const count = counters.get(numId) ?? [];
      count[level] = (count[level] ?? 0) + 1;
      count.length = level + 1; // a deeper level starts again after this item
      counters.set(numId, count);
      return void blocks.push({ kind: "item", text: `${label(formats.get(numId)?.[level] ?? "bullet", count[level])} ${text}` });
    }
    const center = val(kid(pPr, "jc")) === "center";
    blocks.push({ kind: "text", text: text.split("\n").map((l) => (center ? `::center ${l}` : l)).join("\n") });
  };

  const table = (tbl: Element) => {
    const rows = kids(tbl, "tr").map((tr) =>
      kids(tr, "tc").map((tc) =>
        Array.from(tc.getElementsByTagNameNS(W, "p"))
          .map((p) => runsText(p, true))
          .filter(Boolean)
          .join(" ")
          .replace(/\n/g, " ")
          .replace(/\|/g, "/")
      )
    );
    if (!rows.length) return;
    const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
    const width = Math.max(...rows.map((r) => r.length));
    // The first row is read as the header, as in most Word tables.
    blocks.push({ kind: "table", text: [line(rows[0]), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n") });
  };

  const walk = (parent: Element) => {
    for (const el of Array.from(parent.children)) {
      if (el.namespaceURI !== W) continue;
      if (el.localName === "p") paragraph(el);
      else if (el.localName === "tbl") table(el);
      else if (el.localName === "sdt") walk(kid(el, "sdtContent") ?? el);
    }
  };
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  if (body) walk(body);

  // A blank line between paragraphs, before headings and around tables; list items and a heading's first paragraph stay close.
  let out = "";
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    if (prev) {
      const close = (prev.kind === "item" && b.kind === "item") || (prev.kind === "heading" && b.kind !== "heading" && b.kind !== "table");
      out += close ? "\n" : "\n\n";
    }
    out += b.text;
  });
  return out;
}

/** The text of a .docx file, in the editor's markup. Throws if it isn't a readable Word document. */
export async function docxToText(file: File): Promise<string> {
  const entries = zipEntries(await file.arrayBuffer());
  const read = async (name: string) => {
    const get = entries.get(name);
    if (!get) return null;
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(await get()), "application/xml");
    return doc.getElementsByTagName("parsererror").length ? null : doc;
  };
  const doc = await read("word/document.xml");
  if (!doc) throw new Error("not a Word document");
  return documentToText(doc, await read("word/numbering.xml"));
}
