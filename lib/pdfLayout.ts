// Reads the text of a PDF with where it sits, how big it is and whether it is bold, then rebuilds structure from
// that: paragraphs, headings and lists (for Word and Markdown) or rows and columns (for Excel).
// The structure-finding functions are pure, so they can be tested in Node.

import { openPdf } from "./pdfImport.ts";
import type { DocBlock } from "./officeWrite.ts";

/** One run of text as the PDF draws it. `y` is the baseline, growing upwards (PDF space). */
export type TextBit = { str: string; x: number; y: number; w: number; size: number; bold: boolean };
export type PageText = { width: number; height: number; bits: TextBit[] };

type PdfDoc = Awaited<ReturnType<typeof openPdf>>;

export async function readPdfLayout(file: Blob, onPage?: (done: number, total: number) => void): Promise<PageText[]> {
  const doc = await openPdf(await file.arrayBuffer());
  try {
    return await layoutFromDoc(doc, onPage);
  } finally {
    await doc.destroy();
  }
}

/** The text runs of every page of an open pdf.js document. */
export async function layoutFromDoc(doc: PdfDoc, onPage?: (done: number, total: number) => void): Promise<PageText[]> {
  const pages: PageText[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const { items } = await page.getTextContent();
    // The real font names (which say "Bold") are only known once the page's drawing has been read.
    let fonts: (id: string) => { name?: string; bold?: boolean; black?: boolean } | null = () => null;
    try {
      await page.getOperatorList();
      fonts = (id) => {
        try {
          return page.commonObjs.has(id) ? page.commonObjs.get(id) : null;
        } catch {
          return null;
        }
      };
    } catch {
      // drawing unreadable: no bold detection, text still comes through
    }
    const bits: TextBit[] = [];
    for (const it of items) {
      if (!("str" in it) || !it.str) continue;
      const [a, b, c, d, e, f] = it.transform as number[];
      const size = Math.hypot(c, d) || Math.hypot(a, b) || it.height || 10;
      const font = fonts(it.fontName);
      const bold = !!font && (!!font.bold || !!font.black || /bold|black|heavy|semibold|demi/i.test(font.name ?? ""));
      bits.push({ str: it.str, x: e, y: f, w: it.width, size, bold });
    }
    pages.push({ width: vp.width, height: vp.height, bits });
    page.cleanup();
    onPage?.(p, doc.numPages);
  }
  return pages;
}

// ---------------------------------------------------------------- lines, paragraphs, headings

/** `cells` splits the line at wide gaps, as in a table row; a line of running text has one cell. */
export type Line = { text: string; x: number; right: number; y: number; size: number; bold: boolean; cells: string[] };

/**
 * Runs joined into lines in the order the PDF draws them (which keeps columns apart), a new line starting
 * whenever the baseline moves by more than about half a line.
 */
export function toLines(bits: TextBit[]): Line[] {
  const lines: (Omit<Line, "cells"> & { boldChars: number; chars: number; parts: string[] })[] = [];
  for (const b of bits) {
    if (!b.str.trim() && !lines.length) continue;
    const last = lines.at(-1);
    const n = b.str.trim().length;
    if (last && Math.abs(last.y - b.y) < Math.max(last.size, b.size) * 0.6 && b.x >= last.x - 1) {
      if (!n) {
        // pdf.js fills gaps with space-only runs; they mustn't hide the gap between table cells.
        if (!/\s$/.test(last.text)) last.text += " ";
        continue;
      }
      const gap = b.x - last.right;
      if (gap > b.size * 0.15 && !/\s$/.test(last.text) && !/^\s/.test(b.str)) last.text += " ";
      last.text += b.str;
      if (n && gap > Math.max(b.size * 1.5, 8)) last.parts.push(b.str);
      else last.parts[last.parts.length - 1] += (gap > b.size * 0.15 ? " " : "") + b.str;
      last.right = Math.max(last.right, b.x + b.w);
      if (n) {
        last.size = Math.max(last.size, b.size);
        last.chars += n;
        if (b.bold) last.boldChars += n;
      }
    } else if (n) lines.push({ text: b.str, x: b.x, right: b.x + b.w, y: b.y, size: b.size, bold: b.bold, chars: n, boldChars: b.bold ? n : 0, parts: [b.str] });
  }
  return lines
    .map(({ chars, boldChars, parts, ...l }) => {
      let cells = parts.map((c) => c.replace(/\s+/g, " ").trim()).filter(Boolean);
      // A bullet or number set apart from its text is still one line of text, not two cells.
      if (cells.length > 1 && /^([•●▪◦■□➢►▶✓✔\-–—*·]|\(?(\d{1,3}|[a-z]|[ivx]{1,4})[.)])$/i.test(cells[0])) cells = [`${cells[0]} ${cells[1]}`, ...cells.slice(2)];
      return { ...l, text: l.text.replace(/\s+/g, " ").trim(), bold: boldChars > chars / 2, cells };
    })
    .filter((l) => l.text);
}

export type Block = {
  kind: "heading" | "para" | "item" | "table";
  /** For tables: the cells of each row. */
  rows?: string[][];
  text: string;
  level?: 1 | 2 | 3;
  bold?: boolean;
  /** For list items: numbered rather than bulleted. */
  ordered?: boolean;
  /** The first block of a page after the first. */
  newPage?: boolean;
};

const BULLET = /^([•●▪◦■□➢►▶✓✔\-–—*·])\s+/;
const NUMBERED = /^(\(?(\d{1,3}|[a-z]|[ivx]{1,4})[.)])\s+/i;
const END = /[.!?:;"”’)]$/;

/** The text size that covers the most characters: the body text. */
export function bodySize(lines: Line[]): number {
  const count = new Map<number, number>();
  for (const l of lines) {
    const k = Math.round(l.size * 2) / 2;
    count.set(k, (count.get(k) ?? 0) + l.text.length);
  }
  let best = 0;
  let most = -1;
  for (const [k, n] of count) if (n > most) [best, most] = [k, n];
  return best || 11;
}

/** Headings, list items and paragraphs from the lines of each page. */
export function toBlocks(pages: Line[][]): Block[] {
  const all = pages.flat();
  const body = bodySize(all);
  const mostlyBold = all.filter((l) => l.bold).reduce((n, l) => n + l.text.length, 0) > all.reduce((n, l) => n + l.text.length, 0) / 2;
  const level = (l: Line): 1 | 2 | 3 | 0 => {
    if (l.text.length > 160) return 0;
    const r = l.size / body;
    if (r >= 1.7) return 1;
    if (r >= 1.35) return 2;
    if (r >= 1.12) return 3;
    if (l.bold && !mostlyBold && l.text.length <= 90 && !/[.,;]$/.test(l.text) && /\p{L}/u.test(l.text)) return 3;
    return 0;
  };

  const out: Block[] = [];
  pages.forEach((lines, p) => {
    const gaps = lines
      .slice(1)
      .map((l, i) => lines[i].y - l.y)
      .filter((g) => g > 0)
      .sort((a, b) => a - b);
    const step = gaps[Math.floor(gaps.length / 2)] ?? body * 1.2;
    const full = Math.max(0, ...lines.map((l) => l.right));
    let first = true;
    let prev: Line | null = null;
    let open: Block | null = null; // the paragraph or item lines are being added to
    const push = (b: Block) => {
      if (first && p > 0) b.newPage = true;
      first = false;
      out.push(b);
      return b;
    };
    for (const l of lines) {
      const lv = level(l);
      const gap = prev ? prev.y - l.y : 0;
      const lastBlock = out.at(-1);
      if (l.cells.length > 1 && !lv) {
        // Lines split into several cells are table rows; consecutive ones make one table.
        if (open?.kind === "table" && gap > 0 && gap <= step * 2.2) open.rows!.push(l.cells);
        else open = push({ kind: "table", text: "", rows: [l.cells] });
        open.text = open.rows!.map((r) => r.join("\t")).join("\n");
      } else if (lv) {
        // A heading wrapped over two lines stays one heading.
        if (lastBlock?.kind === "heading" && lastBlock.level === lv && !first && prev && gap > 0 && gap < l.size * 1.8) lastBlock.text += " " + l.text;
        else push({ kind: "heading", level: lv, text: l.text });
        open = null;
      } else {
        const bullet = l.text.match(BULLET);
        const num = bullet ? null : l.text.match(NUMBERED);
        const broke = !prev || gap < 0 || gap > step * 1.5 || prev.right < full * 0.8 || !open || open.kind === "table";
        if (bullet || num) {
          open = push({ kind: "item", ordered: !!num, text: l.text.slice((bullet || num)![0].length), bold: l.bold });
        } else if (broke && !(open?.kind === "item" && gap > 0 && gap <= step * 1.5 && l.x > (prev?.x ?? 0) + 2)) {
          open = push({ kind: "para", text: l.text, bold: l.bold });
        } else {
          // Rejoin a line that was only wrapped, mending a word split by a hyphen at the line end.
          if (/[a-z]-$/.test(open!.text) && /^[a-z]/.test(l.text)) open!.text = open!.text.slice(0, -1) + l.text;
          else open!.text += " " + l.text;
          open!.bold = open!.bold && l.bold;
        }
      }
      prev = l;
    }
  });
  return out;
}

/** Joins a paragraph cut by a page break back together, for formats with no pages (Markdown). */
export function joinAcrossPages(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const last = out.at(-1);
    if (b.newPage && b.kind === "para" && last?.kind === "para" && !END.test(last.text) && /^[a-z]/.test(b.text)) {
      last.text += " " + b.text;
      continue;
    }
    out.push({ ...b, newPage: false });
  }
  return out;
}

/** Markdown with headings, lists and paragraphs. Characters Markdown would read as markup are escaped. */
export function blocksToMarkdown(blocks: Block[]): string {
  const esc = (s: string) => s.replace(/([\\`*_[\]<>])/g, "\\$1");
  const lead = (s: string) => s.replace(/^(#{1,6}\s|>|[-+]\s|\d+[.)]\s)/, "\\$1");
  let n = 0;
  const parts: string[] = [];
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    if (b.kind === "table") {
      const rows = b.rows ?? [];
      const width = Math.max(...rows.map((r) => r.length));
      const cell = (s: string) => esc(s).replace(/\|/g, "\\|");
      const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(r[i] ?? "")).join(" | ")} |`;
      parts.push([line(rows[0]), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n"));
    } else if (b.kind === "item") {
      n = prev?.kind === "item" && prev.ordered === b.ordered ? n + 1 : 1;
      const line = `${b.ordered ? `${n}.` : "-"} ${esc(b.text)}`;
      if (prev?.kind === "item") parts[parts.length - 1] += "\n" + line;
      else parts.push(line);
    } else if (b.kind === "heading") parts.push(`${"#".repeat(b.level ?? 2)} ${esc(b.text)}`);
    else parts.push(lead(b.bold && b.text.length < 120 ? `**${esc(b.text)}**` : esc(b.text)));
  });
  return parts.join("\n\n") + "\n";
}

// ---------------------------------------------------------------- tables

export type TableCell = string | number | null;

/** A number written in a table, such as "1,234.50", "-7", "(12)" or "$9.99", or null if it isn't one. */
export function toNumber(s: string): number | null {
  const t = s.trim().replace(/\s/g, "");
  const m = t.match(/^(\()?([-+−])?[$€£¥]?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\))?$/);
  if (!m || !!m[1] !== !!m[5]) return null;
  // Codes such as 007 or long digit strings (phone and account numbers) stay as written.
  if (/^0\d/.test(m[3]) || m[3].replace(/,/g, "").length > 15) return null;
  const v = Number(m[3].replace(/,/g, "") + (m[4] ?? ""));
  return m[1] || m[2] === "-" || m[2] === "−" ? -v : v;
}

/**
 * Rows and columns from the text runs of one page. Runs on the same baseline make a row; a gap wider than
 * about a letter splits a row into cells. The columns are taken from the rows with the most usual number of
 * cells, and every other cell goes to the column it overlaps most.
 */
export function toTable(bits: TextBit[]): TableCell[][] {
  const live = bits.filter((b) => b.str.trim());
  if (!live.length) return [];
  const sorted = [...live].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: TextBit[][] = [];
  for (const b of sorted) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].y - b.y) < Math.min(row[0].size, b.size) * 0.5) row.push(b);
    else rows.push([b]);
  }

  type Span = { text: string; x0: number; x1: number };
  const spans: Span[][] = rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const out: Span[] = [];
    for (const b of row) {
      const last = out.at(-1);
      const gap = last ? b.x - last.x1 : Infinity;
      if (last && gap < Math.max(b.size * 0.8, 4)) {
        last.text += (gap > b.size * 0.15 && !/\s$/.test(last.text) && !/^\s/.test(b.str) ? " " : "") + b.str;
        last.x1 = Math.max(last.x1, b.x + b.w);
      } else out.push({ text: b.str, x0: b.x, x1: b.x + b.w });
    }
    return out.map((s) => ({ ...s, text: s.text.replace(/\s+/g, " ").trim() })).filter((s) => s.text);
  });

  const counts = new Map<number, number>();
  for (const r of spans) if (r.length > 1) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
  let model = 1;
  let most = 0;
  for (const [k, n] of counts) if (n > most || (n === most && k > model)) [model, most] = [k, n];

  const cols: { x0: number; x1: number }[] = [];
  if (model > 1) {
    for (const r of spans) {
      if (r.length !== model) continue;
      r.forEach((s, i) => {
        if (!cols[i]) cols[i] = { x0: s.x0, x1: s.x1 };
        else cols[i] = { x0: Math.min(cols[i].x0, s.x0), x1: Math.max(cols[i].x1, s.x1) };
      });
    }
  }
  const place = (s: Span) => {
    if (!cols.length) return 0;
    let best = 0;
    let score = -Infinity;
    cols.forEach((c, i) => {
      const overlap = Math.min(c.x1, s.x1) - Math.max(c.x0, s.x0);
      const dist = Math.abs((c.x0 + c.x1) / 2 - (s.x0 + s.x1) / 2);
      const v = overlap > 0 ? overlap : -dist;
      if (v > score) [best, score] = [i, v];
    });
    return best;
  };

  return spans
    .filter((r) => r.length)
    .map((r) => {
      const cells: string[] = Array(Math.max(1, cols.length)).fill("");
      for (const s of r) {
        const i = place(s);
        cells[i] = cells[i] ? `${cells[i]} ${s.text}` : s.text;
      }
      return cells.map((c) => (c === "" ? null : toNumber(c) ?? c));
    });
}

/** Blocks as Word paragraphs and tables. `pages` keeps each PDF page starting on a new Word page. */
export function toDocBlocks(blocks: Block[], pages = true): DocBlock[] {
  return blocks.map((b) => ({
    text: b.text,
    heading: b.kind === "heading" ? b.level : undefined,
    bold: b.kind !== "heading" ? b.bold : undefined,
    item: b.kind === "item" ? (b.ordered ? "number" : "bullet") : undefined,
    table: b.kind === "table" ? b.rows : undefined,
    pageBreak: pages && b.newPage,
  }));
}
