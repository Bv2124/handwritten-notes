// Reads Excel (.xlsx) and PowerPoint (.pptx) files and draws them as PDFs, in the browser, with no Office.
// A small XML reader is used instead of DOMParser, so all of this also runs (and is tested) in Node.
// pdf-lib draws with the standard PDF fonts (Helvetica, Times, Courier): other fonts become the closest of
// those, and characters outside Western European text print as "?".

import type { PDFDocument, PDFFont, PDFImage, PDFPage, RGB } from "pdf-lib";
import { readZip } from "./docxImport.ts";

type Lib = typeof import("pdf-lib");

// ---------------------------------------------------------------- XML

export type XEl = { name: string; local: string; attrs: Record<string, string>; kids: XEl[]; text: string };

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.includes("&")
    ? s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
        e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITY[e] ?? m
      )
    : s;

/** Parses XML into elements. Enough for Office files: no DTDs, namespaces kept as written in names. */
export function parseXml(src: string): XEl {
  const root: XEl = { name: "#root", local: "#root", attrs: {}, kids: [], text: "" };
  const stack = [root];
  let i = 0;
  while (i < src.length) {
    const top = stack[stack.length - 1];
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      top.text += decode(src.slice(i));
      break;
    }
    if (lt > i) top.text += decode(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      const e = src.indexOf("-->", lt);
      i = e < 0 ? src.length : e + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const e = src.indexOf("]]>", lt);
      top.text += src.slice(lt + 9, e < 0 ? src.length : e);
      i = e < 0 ? src.length : e + 3;
      continue;
    }
    if (src[lt + 1] === "?" || src[lt + 1] === "!") {
      const e = src.indexOf(">", lt);
      i = e < 0 ? src.length : e + 1;
      continue;
    }
    // The tag ends at the first ">" outside quotes.
    let gt = lt + 1;
    let quote = "";
    for (; gt < src.length; gt++) {
      const ch = src[gt];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
    }
    const tag = src.slice(lt + 1, gt);
    i = gt + 1;
    if (tag[0] === "/") {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const self = tag.endsWith("/");
    const body = self ? tag.slice(0, -1) : tag;
    const name = body.match(/^[^\s/>]+/)?.[0] ?? "";
    const attrs: Record<string, string> = {};
    for (const m of body.slice(name.length).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[m[1]] = decode(m[2] ?? m[3] ?? "");
    const el: XEl = { name, local: name.slice(name.indexOf(":") + 1), attrs, kids: [], text: "" };
    top.kids.push(el);
    if (!self) stack.push(el);
  }
  return root.kids.find((k) => k.name) ?? root;
}

export const kids = (el: XEl | undefined, local: string) => (el ? el.kids.filter((k) => k.local === local) : []);
export const kid = (el: XEl | undefined, local: string) => el?.kids.find((k) => k.local === local);
/** Follows a path of child names, such as kidPath(sp, "spPr", "xfrm", "off"). */
export const kidPath = (el: XEl | undefined, ...path: string[]) => path.reduce<XEl | undefined>((e, p) => kid(e, p), el);
/** The first element with this name anywhere below `el`. */
export function find(el: XEl | undefined, local: string): XEl | undefined {
  if (!el) return undefined;
  for (const k of el.kids) {
    if (k.local === local) return k;
    const f = find(k, local);
    if (f) return f;
  }
  return undefined;
}
export function findAll(el: XEl | undefined, local: string, out: XEl[] = []): XEl[] {
  for (const k of el?.kids ?? []) {
    if (k.local === local) out.push(k);
    findAll(k, local, out);
  }
  return out;
}
/** An attribute by its name without a prefix, such as "val"; a prefixed one (r:id) only when asked as "r:id". */
export const attr = (el: XEl | undefined, name: string) => el?.attrs[name];
/** The relationship id an element points at (r:id, r:embed), whatever prefix the file gave it. */
export function relAttr(el: XEl | undefined, local: string): string | undefined {
  if (!el) return undefined;
  for (const [k, v] of Object.entries(el.attrs)) if (k.endsWith(":" + local)) return v;
  return undefined;
}
/** All the text inside an element. */
export function textOf(el: XEl): string {
  return el.text + el.kids.map(textOf).join("");
}
const num = (v: string | undefined, d = 0) => (v === undefined || v === "" || isNaN(Number(v)) ? d : Number(v));
const flag = (v: string | undefined) => (v === undefined ? undefined : v === "1" || v === "true" || v === "on");

// ---------------------------------------------------------------- zip parts

type Parts = { get: (path: string) => Promise<Uint8Array | null>; xml: (path: string) => Promise<XEl | null>; has: (path: string) => boolean };

function openParts(buf: ArrayBuffer): Parts {
  const entries = new Map(readZip(buf).map((e) => [e.name.replace(/^\//, ""), e]));
  const cache = new Map<string, Promise<XEl | null>>();
  const get = async (path: string) => {
    const e = entries.get(path);
    return e ? e.read() : null;
  };
  return {
    has: (path) => entries.has(path),
    get,
    xml: (path) => {
      if (!cache.has(path))
        cache.set(
          path,
          get(path).then((b) => (b ? parseXml(new TextDecoder().decode(b)) : null))
        );
      return cache.get(path)!;
    },
  };
}

/** A relationship target as a path inside the zip, relative to the part that names it. */
export function resolvePath(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

type Rel = { type: string; target: string; external: boolean };
async function relsOf(parts: Parts, path: string): Promise<Map<string, Rel>> {
  const i = path.lastIndexOf("/");
  const x = await parts.xml(`${path.slice(0, i + 1)}_rels/${path.slice(i + 1)}.rels`);
  const out = new Map<string, Rel>();
  for (const r of kids(x ?? undefined, "Relationship")) {
    const external = attr(r, "TargetMode") === "External";
    out.set(attr(r, "Id") ?? "", { type: (attr(r, "Type") ?? "").split("/").pop() ?? "", target: external ? attr(r, "Target") ?? "" : resolvePath(path, attr(r, "Target") ?? ""), external });
  }
  return out;
}

// ---------------------------------------------------------------- fonts

type Family = "Helvetica" | "Times" | "Courier";

/** The standard PDF font family closest to an Office font name. */
export function familyFor(typeface: string | undefined): Family {
  const t = (typeface ?? "").toLowerCase();
  if (/courier|consol|mono|lucida console|menlo/.test(t)) return "Courier";
  if (/times|georgia|cambria|garamond|book|serif|palatino|baskerville|minion|constantia/.test(t) && !/sans/.test(t)) return "Times";
  return "Helvetica";
}

class Fonts {
  private cache = new Map<string, PDFFont>();
  private charset?: Set<number>;
  private lib: Lib;
  private pdf: PDFDocument;
  constructor(lib: Lib, pdf: PDFDocument) {
    this.lib = lib;
    this.pdf = pdf;
  }
  async get(family: Family, bold: boolean, italic: boolean): Promise<PDFFont> {
    const slant = family === "Times" ? "Italic" : "Oblique";
    const key = `${family === "Times" ? "TimesRoman" : family}${bold ? "Bold" : ""}${italic ? slant : ""}` as keyof Lib["StandardFonts"];
    let f = this.cache.get(key);
    if (!f) {
      f = await this.pdf.embedFont(this.lib.StandardFonts[key]);
      this.cache.set(key, f);
      this.charset ??= new Set(f.getCharacterSet());
    }
    return f;
  }
  /** Text the standard fonts can draw: look-alikes for a few common characters, "?" for the rest. */
  clean(s: string): string {
    let out = "";
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if (this.charset!.has(c)) out += ch;
      else if (ch === "\t") out += "    ";
      else if (/[\u2010-\u2012\u2212]/.test(ch)) out += "-";
      else if (/[\u200b-\u200d\u2060\ufeff\u00ad\r\n]/.test(ch)) continue;
      else if (/[\u2000-\u200a\u202f\u205f\u00a0]/.test(ch)) out += " ";
      else if (/[\u25cf\u25aa\u25a0\uf0b7\uf0a7\uf0d8\uf076\uf0fc]/.test(ch)) out += "•";
      else if (ch === "\u25e6" || ch === "\uf06f") out += "o";
      else out += "?";
    }
    return out;
  }
}

// ---------------------------------------------------------------- Excel

export type XCell = { text: string; bold: boolean; italic: boolean; align: "left" | "center" | "right"; number: boolean; color?: [number, number, number]; fill?: [number, number, number] };
export type XSheet = { name: string; rows: (XCell | null)[][]; widths: number[]; merges: { r0: number; c0: number; r1: number; c1: number }[]; truncated: boolean };

/** "B3" to 0-based row and column. */
export function cellRef(ref: string): { r: number; c: number } {
  const m = ref.match(/^\$?([A-Z]+)\$?(\d+)$/i);
  if (!m) return { r: 0, c: 0 };
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64;
  return { r: Number(m[2]) - 1, c: c - 1 };
}

const BUILTIN_FORMATS: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  14: "dd/mm/yyyy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss",
  22: "dd/mm/yyyy h:mm", 37: "#,##0 ;(#,##0)", 38: "#,##0 ;[Red](#,##0)", 39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)",
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 48: "##0.0E+0", 49: "@",
};

/** True for number formats that show a date or time. */
export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]|_.|\*./g, "");
  return /[dmyhs]/i.test(bare) && !/^general$/i.test(bare.trim());
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A number as Excel would show it with this format code. Covers the common formats, not every one. */
export function formatCellNumber(v: number, code: string, date1904 = false): string {
  if (/^general$/i.test(code) || !code) return generalNumber(v);
  const sections = code.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  let sec = sections[0];
  let neg = v < 0;
  if (v < 0 && sections[1] !== undefined) {
    sec = sections[1];
    neg = false; // the negative section shows the sign itself (often as brackets)
  } else if (v === 0 && sections[2] !== undefined) sec = sections[2];
  if (sec.trim() === "@") return generalNumber(v);
  if (isDateFormat(sec)) return formatDate(v, sec, date1904);
  const literal = (s: string) => s.replace(/\[[^\]]*\]/g, (m) => (m.match(/^\[\$([^-\]]+)/)?.[1] ?? "")).replace(/"([^"]*)"/g, "$1").replace(/\\(.)/g, "$1").replace(/_./g, " ").replace(/\*./g, "");
  const clean = literal(sec);
  const numPart = clean.match(/[#0?,.]+(?:E[+-]0+)?%?/i)?.[0] ?? "";
  if (!numPart) return clean;
  let x = Math.abs(v);
  if (numPart.includes("%")) x *= 100;
  const decimals = (numPart.split(".")[1] ?? "").replace(/[^0?#]/g, "").length;
  let body: string;
  if (/E[+-]/i.test(numPart)) body = x.toExponential(decimals).toUpperCase().replace(/E([+-])(\d)$/, "E$10$2");
  else {
    const fixed = x.toFixed(decimals);
    const [int, frac] = fixed.split(".");
    const grouped = /[#0],[#0]/.test(numPart) ? int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : int;
    body = frac !== undefined ? `${grouped}.${frac}` : grouped;
    if (/^#/.test(numPart.replace(/,/g, "")) && body.startsWith("0.") && !/0\./.test(numPart)) body = body.slice(1);
  }
  return (neg ? "-" : "") + clean.replace(numPart, body + (numPart.includes("%") ? "%" : "")).trim();
}

function generalNumber(v: number): string {
  if (Number.isInteger(v) && Math.abs(v) < 1e11) return String(v);
  const s = Math.abs(v) >= 1e11 || (Math.abs(v) < 1e-9 && v !== 0) ? v.toExponential(5).replace(/\.?0+e/, "E").replace(/e/, "E") : String(Number(v.toPrecision(10)));
  return s;
}

/** An Excel date serial as a date, by the format's day, month, year, hour, minute and second parts. */
export function formatDate(serial: number, code: string, date1904 = false): string {
  const ms = Math.round((serial + (date1904 ? 1462 : 0) - 25569) * 86400000);
  const d = new Date(ms);
  const Y = d.getUTCFullYear(), M = d.getUTCMonth(), D = d.getUTCDate(), h = d.getUTCHours(), mi = d.getUTCMinutes(), s = d.getUTCSeconds();
  const ampm = /AM\/PM|A\/P/i.test(code);
  const tokens = code.replace(/\[[^\]]*\]/g, "").match(/"[^"]*"|\\.|yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|A\/P|\.0+|./gi) ?? [];
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  let out = "";
  tokens.forEach((t, i) => {
    const low = t.toLowerCase();
    // "m" right after an hour or right before seconds is minutes.
    const prev = tokens.slice(0, i).reverse().find((x) => /[a-z]/i.test(x) && !/^"/.test(x))?.toLowerCase() ?? "";
    const next = tokens.slice(i + 1).find((x) => /[a-z]/i.test(x) && !/^"/.test(x))?.toLowerCase() ?? "";
    const minutes = (low === "m" || low === "mm") && (/^h/.test(prev) || /^s/.test(next));
    if (t.startsWith('"')) out += t.slice(1, -1);
    else if (t.startsWith("\\")) out += t.slice(1);
    else if (low === "yyyy") out += Y;
    else if (low === "yy") out += pad(Y % 100);
    else if (minutes) out += low === "mm" ? pad(mi) : mi;
    else if (low === "mmmmm") out += MONTHS[M][0];
    else if (low === "mmmm") out += MONTHS[M];
    else if (low === "mmm") out += MONTHS[M].slice(0, 3);
    else if (low === "mm") out += pad(M + 1);
    else if (low === "m") out += M + 1;
    else if (low === "dddd") out += DAYS[d.getUTCDay()];
    else if (low === "ddd") out += DAYS[d.getUTCDay()].slice(0, 3);
    else if (low === "dd") out += pad(D);
    else if (low === "d") out += D;
    else if (low === "hh" || low === "h") {
      const hv = ampm ? h % 12 || 12 : h;
      out += low === "hh" ? pad(hv) : hv;
    } else if (low === "ss") out += pad(s);
    else if (low === "s") out += s;
    else if (low === "am/pm") out += h < 12 ? "AM" : "PM";
    else if (low === "a/p") out += h < 12 ? "A" : "P";
    else if (/^\.0+$/.test(t)) out += "";
    else out += t;
  });
  return out;
}

const MAX_ROWS = 20000;
const MAX_COLS = 200;

const argb = (v: string | undefined): [number, number, number] | undefined => {
  if (!v || v.length < 6) return undefined;
  const h = v.slice(-6);
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
};

/** The sheets of a workbook with each cell's shown text and basic style. Hidden sheets are skipped. */
export async function readXlsx(buf: ArrayBuffer): Promise<XSheet[]> {
  const parts = openParts(buf);
  const pkg = await parts.xml("_rels/.rels");
  const wbPath = resolvePath("", attr(kids(pkg ?? undefined, "Relationship").find((r) => (attr(r, "Type") ?? "").endsWith("/officeDocument")), "Target") ?? "xl/workbook.xml");
  const wb = await parts.xml(wbPath);
  if (!wb || wb.local !== "workbook") throw new Error("not a workbook");
  const wbRels = await relsOf(parts, wbPath);
  const date1904 = flag(attr(kid(wb, "workbookPr"), "date1904")) ?? false;

  let strings: string[] = [];
  let stylesPath: string | undefined;
  for (const r of wbRels.values()) {
    if (r.type === "sharedStrings") {
      const sst = await parts.xml(r.target);
      // Phonetic guides (rPh) are not part of the text.
      const text = (el: XEl): string => (el.local === "rPh" ? "" : el.local === "t" ? el.text : el.kids.map(text).join(""));
      strings = kids(sst ?? undefined, "si").map(text);
    }
    if (r.type === "styles") stylesPath = r.target;
  }

  const fmts = new Map<number, string>(Object.entries(BUILTIN_FORMATS).map(([k, v]) => [Number(k), v]));
  type Xf = { fmt: string; bold: boolean; italic: boolean; align?: string; color?: [number, number, number]; fill?: [number, number, number] };
  const xfs: Xf[] = [];
  const styles = stylesPath ? await parts.xml(stylesPath) : null;
  if (styles) {
    for (const f of kids(kid(styles, "numFmts"), "numFmt")) fmts.set(num(attr(f, "numFmtId")), attr(f, "formatCode") ?? "General");
    const fonts = kids(kid(styles, "fonts"), "font").map((f) => ({
      bold: !!kid(f, "b") && flag(attr(kid(f, "b"), "val")) !== false,
      italic: !!kid(f, "i") && flag(attr(kid(f, "i"), "val")) !== false,
      color: argb(attr(kid(f, "color"), "rgb")),
    }));
    const fills = kids(kid(styles, "fills"), "fill").map((f) => {
      const p = kid(f, "patternFill");
      return attr(p, "patternType") === "solid" ? argb(attr(kid(p, "fgColor"), "rgb")) : undefined;
    });
    for (const x of kids(kid(styles, "cellXfs"), "xf")) {
      const font = fonts[num(attr(x, "fontId"))];
      const color = font?.color;
      xfs.push({
        fmt: fmts.get(num(attr(x, "numFmtId"))) ?? "General",
        bold: !!font?.bold,
        italic: !!font?.italic,
        align: attr(kid(x, "alignment"), "horizontal"),
        // Black text is the default; only other colours are kept.
        color: color && color.some((c) => c > 0.05) ? color : undefined,
        fill: fills[num(attr(x, "fillId"))],
      });
    }
  }

  const sheets: XSheet[] = [];
  for (const s of kids(kid(wb, "sheets"), "sheet")) {
    if (attr(s, "state") === "hidden" || attr(s, "state") === "veryHidden") continue;
    const rel = wbRels.get(relAttr(s, "id") ?? "");
    if (!rel || rel.type !== "worksheet") continue; // chart sheets and the like
    const ws = await parts.xml(rel.target);
    if (!ws) continue;
    const rows: (XCell | null)[][] = [];
    let truncated = false;
    let rowIndex = -1;
    for (const row of kids(kid(ws, "sheetData"), "row")) {
      rowIndex = attr(row, "r") ? num(attr(row, "r")) - 1 : rowIndex + 1;
      if (rowIndex >= MAX_ROWS) {
        truncated = true;
        break;
      }
      let colIndex = -1;
      for (const c of kids(row, "c")) {
        colIndex = attr(c, "r") ? cellRef(attr(c, "r")!).c : colIndex + 1;
        if (colIndex >= MAX_COLS) {
          truncated = true;
          continue;
        }
        const t = attr(c, "t") ?? "n";
        const v = kid(c, "v")?.text;
        const xf = xfs[num(attr(c, "s"))] ?? { fmt: "General", bold: false, italic: false };
        let text = "";
        let isNum = false;
        if (t === "s") text = strings[num(v)] ?? "";
        else if (t === "inlineStr") text = textOf(kid(c, "is") ?? { name: "", local: "", attrs: {}, kids: [], text: "" });
        else if (t === "str" || t === "e") text = v ?? "";
        else if (t === "b") text = v === "1" ? "TRUE" : "FALSE";
        else if (t === "d") text = v ?? "";
        else if (v !== undefined && v !== "") {
          isNum = true;
          text = formatCellNumber(Number(v), xf.fmt, date1904);
        }
        if (!text && !xf.fill) continue;
        (rows[rowIndex] ??= [])[colIndex] = {
          text,
          bold: xf.bold,
          italic: xf.italic,
          number: isNum,
          align: xf.align === "center" || xf.align === "centerContinuous" ? "center" : xf.align === "right" ? "right" : xf.align === "left" ? "left" : isNum || t === "b" ? "right" : "left",
          color: xf.color,
          fill: xf.fill,
        };
      }
    }
    // Trailing empty rows and columns are left out.
    let lastRow = rows.length - 1;
    while (lastRow >= 0 && !rows[lastRow]?.some((c) => c?.text)) lastRow--;
    rows.length = lastRow + 1;
    for (let r = 0; r < rows.length; r++) rows[r] = Array.from(rows[r] ?? [], (c) => c ?? null);
    const lastCol = Math.max(-1, ...rows.map((r) => r.reduce((m, c, i) => (c?.text || c?.fill ? i : m), -1)));
    for (const r of rows) r.length = Math.max(0, Math.min(r.length, lastCol + 1));

    const defaultWidth = num(attr(kid(ws, "sheetFormatPr"), "defaultColWidth"), 8.43);
    const widths: number[] = Array(lastCol + 1).fill(defaultWidth);
    for (const col of kids(kid(ws, "cols"), "col")) {
      const hidden = flag(attr(col, "hidden"));
      for (let i = num(attr(col, "min")) - 1; i <= num(attr(col, "max")) - 1 && i <= lastCol; i++) widths[i] = hidden ? 0 : num(attr(col, "width"), defaultWidth);
    }
    const merges = kids(kid(ws, "mergeCells"), "mergeCell").map((m) => {
      const [a, b] = (attr(m, "ref") ?? "A1:A1").split(":");
      const s0 = cellRef(a);
      const s1 = cellRef(b ?? a);
      return { r0: s0.r, c0: s0.c, r1: s1.r, c1: s1.c };
    });
    sheets.push({ name: attr(s, "name") ?? `Sheet${sheets.length + 1}`, rows, widths, merges, truncated });
  }
  return sheets;
}

export type SheetPdfOptions = { landscape: boolean; gridlines: boolean; paper: [number, number] };

/** Every sheet as a paginated table. Columns that don't fit across a page go on the pages after. */
export async function xlsxToPdf(buf: ArrayBuffer, opts: SheetPdfOptions): Promise<{ blob: Blob; pages: number; sheets: number; truncated: boolean }> {
  const sheets = await readXlsx(buf);
  const lib = await import("pdf-lib");
  const pdf = await lib.PDFDocument.create();
  const fonts = new Fonts(lib, pdf);
  const [pw, ph] = opts.landscape ? [opts.paper[1], opts.paper[0]] : opts.paper;
  const margin = 36;
  const size = 9;
  const rowH = size * 1.6;
  const pad = 3;
  const grey = lib.rgb(0.75, 0.75, 0.75);
  const usable = pw - margin * 2;

  for (const sheet of sheets) {
    const nonEmpty = sheet.rows.length > 0;
    // Excel's column width counts characters of its default font; about 5.25 pt each at 9 pt text.
    const colW = sheet.widths.map((w) => (w <= 0 ? 0 : w * 5.25 + 4));
    // Columns grouped into bands that each fit across the page.
    const bands: number[][] = [];
    let band: number[] = [];
    let used = 0;
    colW.forEach((w, i) => {
      const width = Math.min(w, usable);
      if (band.length && used + width > usable) {
        bands.push(band);
        band = [];
        used = 0;
      }
      band.push(i);
      used += width;
    });
    if (band.length || !bands.length) bands.push(band);

    // A cell covered by a merge (other than its top-left) is skipped; the top-left one spans the merge.
    const covered = new Set<string>();
    const spans = new Map<string, { cols: number; rows: number }>();
    for (const m of sheet.merges) {
      spans.set(`${m.r0},${m.c0}`, { cols: m.c1 - m.c0 + 1, rows: m.r1 - m.r0 + 1 });
      for (let r = m.r0; r <= m.r1; r++) for (let c = m.c0; c <= m.c1; c++) if (r !== m.r0 || c !== m.c0) covered.add(`${r},${c}`);
    }

    for (const cols of bands) {
      const inBand = new Set(cols);
      const x0 = new Map<number, number>();
      let x = margin;
      for (const c of cols) {
        x0.set(c, x);
        x += Math.min(colW[c], usable);
      }
      const bandRight = x;
      let page: PDFPage | null = null;
      let y = 0;
      const newPage = async () => {
        page = pdf.addPage([pw, ph]);
        const f = await fonts.get("Helvetica", true, false);
        page.drawText(fonts.clean(sheet.name), { x: margin, y: ph - margin + 10, size: 8, font: f, color: lib.rgb(0.45, 0.45, 0.45) });
        y = ph - margin - 6;
      };
      await newPage();
      if (!nonEmpty) {
        const f = await fonts.get("Helvetica", false, true);
        page!.drawText("This sheet is empty.", { x: margin, y: y - rowH, size, font: f, color: lib.rgb(0.45, 0.45, 0.45) });
        continue;
      }
      for (let r = 0; r < sheet.rows.length; r++) {
        if (y - rowH < margin) await newPage();
        const row = sheet.rows[r];
        const top = y;
        y -= rowH;
        if (opts.gridlines) {
          for (const c of cols) {
            if (covered.has(`${r},${c}`)) continue;
            const span = spans.get(`${r},${c}`);
            let w = Math.min(colW[c], usable);
            if (span) for (let k = 1; k < span.cols; k++) if (inBand.has(c + k)) w += Math.min(colW[c + k], usable);
            const h = span ? rowH * span.rows : rowH;
            if (w > 0) page!.drawRectangle({ x: x0.get(c)!, y: top - h, width: w, height: h, borderColor: grey, borderWidth: 0.4 });
          }
        }
        for (const c of cols) {
          const cell = row[c];
          if (!cell || covered.has(`${r},${c}`) || colW[c] <= 0) continue;
          const span = spans.get(`${r},${c}`);
          let w = Math.min(colW[c], usable);
          if (span) for (let k = 1; k < span.cols; k++) if (inBand.has(c + k)) w += Math.min(colW[c + k], usable);
          const h = span ? rowH * span.rows : rowH;
          if (cell.fill) page!.drawRectangle({ x: x0.get(c)! + 0.2, y: top - h + 0.2, width: w - 0.4, height: h - 0.4, color: lib.rgb(...cell.fill) });
          if (!cell.text) continue;
          // Text runs on into empty cells to its right, as in Excel, unless it is a number.
          let room = w;
          if (!span && cell.align === "left" && !cell.number) {
            for (let k = c + 1; inBand.has(k) && !row[k]?.text && !covered.has(`${r},${k}`); k++) room += Math.min(colW[k], usable);
            room = Math.min(room, bandRight - x0.get(c)!);
          }
          const font = await fonts.get("Helvetica", cell.bold, cell.italic);
          let text = fonts.clean(cell.text.replace(/\s*\n\s*/g, " "));
          const max = room - pad * 2;
          if (font.widthOfTextAtSize(text, size) > max) {
            if (cell.number) text = "#".repeat(Math.max(1, Math.floor(max / font.widthOfTextAtSize("#", size))));
            else {
              while (text.length > 1 && font.widthOfTextAtSize(text + "…", size) > max) text = text.slice(0, -1);
              text += "…";
            }
          }
          const tw = font.widthOfTextAtSize(text, size);
          const tx = cell.align === "right" ? x0.get(c)! + w - pad - tw : cell.align === "center" ? x0.get(c)! + (w - tw) / 2 : x0.get(c)! + pad;
          page!.drawText(text, { x: tx, y: top - h / 2 - size * 0.35, size, font, color: cell.color ? lib.rgb(...cell.color) : lib.rgb(0.1, 0.1, 0.1) });
        }
      }
    }
  }
  if (!pdf.getPageCount()) throw new Error("no sheets");
  const bytes = await pdf.save();
  return { blob: new Blob([bytes as BlobPart], { type: "application/pdf" }), pages: pdf.getPageCount(), sheets: sheets.length, truncated: sheets.some((s) => s.truncated) };
}

// ---------------------------------------------------------------- PowerPoint

type Rgb = [number, number, number];
const EMU = 12700; // per point

/** Colour context: the theme's colours, the master's mapping (bg1 → lt1…), and the colour a style gives "phClr". */
type Colors = { scheme: Map<string, Rgb>; map: Map<string, string>; ph?: Rgb | null };

const hex = (h: string): Rgb => [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];

const PRESET: Record<string, string> = { black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", gray: "808080", grey: "808080", darkGray: "A9A9A9", lightGray: "D3D3D3", orange: "FFA500", navy: "000080" };

function toHsl([r, g, b]: Rgb): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function fromHsl([h, s, l]: [number, number, number]): Rgb {
  if (!s) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    t = (t + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

/** The colour an element holds (srgbClr, schemeClr…), with its brightness changes applied. Null for none. */
export function colorOf(holder: XEl | undefined, ctx: Colors): Rgb | null {
  const el = holder?.kids.find((k) => /^(srgbClr|schemeClr|sysClr|prstClr|scrgbClr|hslClr)$/.test(k.local));
  if (!el) return null;
  let c: Rgb | null = null;
  if (el.local === "srgbClr") c = hex(attr(el, "val") ?? "000000");
  else if (el.local === "sysClr") c = hex(attr(el, "lastClr") ?? (attr(el, "val") === "window" ? "FFFFFF" : "000000"));
  else if (el.local === "prstClr") c = hex(PRESET[attr(el, "val") ?? ""] ?? "000000");
  else if (el.local === "scrgbClr") c = [num(attr(el, "r")) / 100000, num(attr(el, "g")) / 100000, num(attr(el, "b")) / 100000];
  else if (el.local === "hslClr") c = fromHsl([num(attr(el, "hue")) / 21600000, num(attr(el, "sat")) / 100000, num(attr(el, "lum")) / 100000]);
  else {
    const v = attr(el, "val") ?? "";
    if (v === "phClr") c = ctx.ph ?? null;
    else c = ctx.scheme.get(ctx.map.get(v) ?? v) ?? null;
  }
  if (!c) return null;
  for (const m of el.kids) {
    const val = num(attr(m, "val")) / 100000;
    if (m.local === "alpha" && val === 0) return null;
    if (m.local === "lumMod" || m.local === "lumOff") {
      const [h, s, l] = toHsl(c);
      c = fromHsl([h, s, Math.min(1, Math.max(0, m.local === "lumMod" ? l * val : l + val))]);
    } else if (m.local === "tint") c = c.map((x) => x * val + (1 - val)) as Rgb;
    else if (m.local === "shade") c = c.map((x) => x * val) as Rgb;
  }
  return c;
}

type Run = { text: string; size: number; bold: boolean; italic: boolean; underline: boolean; color: Rgb; family: Family; br?: boolean };
type Para = { runs: Run[]; align: "l" | "ctr" | "r" | "just"; bullet: string | null; marL: number; indent: number; spaceBefore: number; spaceAfter: number; lineSpacing: number; emptySize: number };
type Box = { x: number; y: number; w: number; h: number };
type TextBody = { paras: Para[]; anchor: "t" | "ctr" | "b"; insets: [number, number, number, number]; scale: number; wrap: boolean };
export type SlideItem =
  | { kind: "shape"; box: Box; geom: string; fill: Rgb | null; line: { color: Rgb; width: number } | null; text: TextBody | null }
  | { kind: "picture"; box: Box; data: Uint8Array; mime: string; crop: [number, number, number, number] }
  | { kind: "table"; box: Box; cols: number[]; rows: { h: number; cells: ({ text: TextBody; fill: Rgb | null; span: number; rowSpan: number } | null)[] }[] };
export type SlideModel = { background: Rgb; backgroundImage?: { data: Uint8Array; mime: string }; items: SlideItem[] };
export type Deck = { width: number; height: number; slides: SlideModel[]; skipped: { charts: number; pictures: number } };

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp", svg: "image/svg+xml", tif: "image/tiff", tiff: "image/tiff", emf: "image/emf", wmf: "image/wmf" };

/** Text properties at one list level, merged from the most specific style source to the least. */
type LevelProps = { sz?: number; b?: boolean; i?: boolean; u?: boolean; color?: Rgb | null; typeface?: string; algn?: string; bullet?: string | null; autoNum?: string; marL?: number; indent?: number; spcBef?: number; spcAft?: number; lnSpc?: number };

function readLevel(pPr: XEl | undefined, ctx: Colors, fonts: { major: string; minor: string }): LevelProps {
  if (!pPr) return {};
  const out: LevelProps = {};
  const r = kid(pPr, "defRPr");
  if (attr(pPr, "algn")) out.algn = attr(pPr, "algn");
  if (attr(pPr, "marL")) out.marL = num(attr(pPr, "marL")) / EMU;
  if (attr(pPr, "indent")) out.indent = num(attr(pPr, "indent")) / EMU;
  if (kid(pPr, "buNone")) out.bullet = null;
  const buChar = kid(pPr, "buChar");
  if (buChar) {
    const face = attr(kid(pPr, "buFont"), "typeface") ?? "";
    const ch = attr(buChar, "char") ?? "•";
    out.bullet = /wingdings|symbol|webdings/i.test(face) || ch.charCodeAt(0) > 0xf000 ? "•" : ch;
  }
  const auto = kid(pPr, "buAutoNum");
  if (auto) {
    out.bullet = "#";
    out.autoNum = attr(auto, "type") ?? "arabicPeriod";
  }
  const pts = (el: XEl | undefined) => (kid(el, "spcPts") ? num(attr(kid(el, "spcPts"), "val")) / 100 : kid(el, "spcPct") ? -num(attr(kid(el, "spcPct"), "val")) / 100000 : undefined);
  const bef = pts(kid(pPr, "spcBef"));
  if (bef !== undefined) out.spcBef = bef;
  const aft = pts(kid(pPr, "spcAft"));
  if (aft !== undefined) out.spcAft = aft;
  const ln = kid(kid(pPr, "lnSpc"), "spcPct");
  if (ln) out.lnSpc = num(attr(ln, "val")) / 100000;
  Object.assign(out, readRun(r, ctx, fonts));
  return out;
}

function readRun(r: XEl | undefined, ctx: Colors, fonts: { major: string; minor: string }): LevelProps {
  if (!r) return {};
  const out: LevelProps = {};
  if (attr(r, "sz")) out.sz = num(attr(r, "sz")) / 100;
  const b = flag(attr(r, "b"));
  if (b !== undefined) out.b = b;
  const i = flag(attr(r, "i"));
  if (i !== undefined) out.i = i;
  if (attr(r, "u")) out.u = attr(r, "u") !== "none";
  const fill = kid(r, "solidFill");
  if (fill) out.color = colorOf(fill, ctx);
  let face = attr(kid(r, "latin"), "typeface");
  if (face === "+mj-lt") face = fonts.major;
  else if (face === "+mn-lt") face = fonts.minor;
  if (face) out.typeface = face;
  return out;
}

/** Merges level properties: earlier sources win. */
function merge(...list: LevelProps[]): LevelProps {
  const out: LevelProps = {};
  for (const p of list.slice().reverse()) for (const [k, v] of Object.entries(p)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

function autoNumber(n: number, type: string): string {
  const roman = (x: number) => {
    const t: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
    let s = "";
    for (const [v, r] of t) while (x >= v) (s += r), (x -= v);
    return s;
  };
  const base = /alphaLc/.test(type) ? String.fromCharCode(96 + ((n - 1) % 26) + 1) : /alphaUc/.test(type) ? String.fromCharCode(64 + ((n - 1) % 26) + 1) : /romanLc/.test(type) ? roman(n) : /romanUc/.test(type) ? roman(n).toUpperCase() : String(n);
  return /ParenBoth/.test(type) ? `(${base})` : /ParenR/.test(type) ? `${base})` : /Plain/.test(type) ? base : `${base}.`;
}

/** `txStyle` is the master's default (title, body or other); a shape style's font colour comes before it. */
type Inherit = { lstStyles: XEl[]; txStyle?: XEl; bodyPr: XEl[] };

/**
 * Reads a shape's text. `inherit` holds the matching placeholders' list styles and body settings from the
 * layout and master, then the master's title/body/other text style, most specific first.
 */
function readText(txBody: XEl | undefined, inherit: Inherit, ctx: Colors, fonts: { major: string; minor: string }, fontRefColor: Rgb | null): TextBody | null {
  if (!txBody) return null;
  const bodyPrs = [kid(txBody, "bodyPr"), ...inherit.bodyPr].filter(Boolean) as XEl[];
  const bp = (name: string) => bodyPrs.map((b) => attr(b, name)).find((v) => v !== undefined);
  const autofit = bodyPrs.map((b) => kid(b, "normAutofit")).find(Boolean);
  const scale = autofit ? num(attr(autofit, "fontScale"), 100000) / 100000 : 1;
  const lnReduce = autofit ? num(attr(autofit, "lnSpcReduction"), 0) / 100000 : 0;
  const lists = [kid(txBody, "lstStyle"), ...inherit.lstStyles];
  const counters: number[] = [];
  const paras: Para[] = [];
  for (const p of kids(txBody, "p")) {
    const pPr = kid(p, "pPr");
    const lvl = num(attr(pPr, "lvl"));
    const levelName = `lvl${lvl + 1}pPr`;
    const base = merge(
      readLevel(pPr, ctx, fonts),
      ...lists.map((l) => readLevel(kid(l, levelName), ctx, fonts)),
      fontRefColor ? { color: fontRefColor } : {},
      readLevel(kid(inherit.txStyle, levelName), ctx, fonts)
    );
    const runs: Run[] = [];
    const runOf = (rPr: XEl | undefined, text: string, br = false): Run => {
      const m = merge(readRun(rPr, ctx, fonts), base);
      return {
        text,
        br,
        size: (m.sz ?? 18) * scale,
        bold: !!m.b,
        italic: !!m.i,
        underline: !!m.u,
        color: m.color ?? [0, 0, 0],
        family: familyFor(m.typeface ?? fonts.minor),
      };
    };
    for (const r of p.kids) {
      if (r.local === "r" || r.local === "fld") runs.push(runOf(kid(r, "rPr"), kid(r, "t")?.text ?? ""));
      else if (r.local === "br") runs.push(runOf(kid(r, "rPr"), "", true));
    }
    const endSize = (merge(readRun(kid(p, "endParaRPr"), ctx, fonts), base).sz ?? 18) * scale;
    const hasText = runs.some((r) => r.text.trim());
    let bullet: string | null = null;
    if (hasText && base.bullet) {
      if (base.bullet === "#") {
        counters[lvl] = (counters[lvl] ?? 0) + 1;
        counters.length = lvl + 1;
        bullet = autoNumber(counters[lvl], base.autoNum ?? "arabicPeriod");
      } else bullet = base.bullet;
    } else if (hasText) counters.length = lvl;
    const firstSize = runs.find((r) => r.text)?.size ?? endSize;
    const spacing = (v: number | undefined) => (v === undefined ? 0 : v < 0 ? -v * firstSize * 1.2 : v);
    paras.push({
      runs,
      align: (base.algn as Para["align"]) ?? "l",
      bullet,
      marL: base.marL ?? 0,
      indent: base.indent ?? 0,
      spaceBefore: spacing(base.spcBef),
      spaceAfter: spacing(base.spcAft),
      lineSpacing: Math.max(0.5, (base.lnSpc ?? 1) - lnReduce),
      emptySize: endSize,
    });
  }
  const ins = (name: string, d: number) => num(bp(name), d) / EMU;
  return {
    paras,
    anchor: (bp("anchor") as TextBody["anchor"]) ?? "t",
    insets: [ins("lIns", 91440), ins("tIns", 45720), ins("rIns", 91440), ins("bIns", 45720)],
    scale,
    wrap: bp("wrap") !== "none",
  };
}

type Ctx = {
  parts: Parts;
  colors: Colors;
  fonts: { major: string; minor: string };
  skipped: { charts: number; pictures: number };
};

type Transform = (b: Box) => Box;
const identity: Transform = (b) => b;

function boxOf(xfrm: XEl | undefined, t: Transform): Box | null {
  const off = kid(xfrm, "off");
  const ext = kid(xfrm, "ext");
  if (!off || !ext) return null;
  return t({ x: num(attr(off, "x")) / EMU, y: num(attr(off, "y")) / EMU, w: num(attr(ext, "cx")) / EMU, h: num(attr(ext, "cy")) / EMU });
}

/** Placeholders of a layout or master, found by idx or by type. */
type PhIndex = { byIdx: Map<string, XEl>; byType: Map<string, XEl> };
function indexPlaceholders(tree: XEl | undefined): PhIndex {
  const byIdx = new Map<string, XEl>();
  const byType = new Map<string, XEl>();
  for (const sp of findAll(tree, "sp")) {
    const ph = kidPath(sp, "nvSpPr", "nvPr", "ph");
    if (!ph) continue;
    if (attr(ph, "idx") !== undefined) byIdx.set(attr(ph, "idx")!, sp);
    const type = attr(ph, "type") ?? "body";
    if (!byType.has(type)) byType.set(type, sp);
  }
  return { byIdx, byType };
}
const phType = (t: string | undefined) => (t === "ctrTitle" ? "title" : t === "subTitle" || t === "obj" || !t ? "body" : t);
function matchPh(ph: XEl, index: PhIndex): XEl | undefined {
  const idx = attr(ph, "idx");
  const type = attr(ph, "type");
  return (idx !== undefined ? index.byIdx.get(idx) : undefined) ?? (type ? index.byType.get(type) ?? index.byType.get(phType(type)) : undefined) ?? (!type && idx !== undefined ? index.byType.get("body") : undefined);
}

type Layer = { path: string; rels: Map<string, Rel>; root: XEl };

/**
 * The items of one shape tree (slide, layout or master). Placeholders take their position and text style from
 * the layout and master; `drawPlaceholders` is off for layouts and masters, whose placeholders only hold styles.
 */
async function readTree(
  tree: XEl | undefined,
  layer: Layer,
  ctx: Ctx,
  inherit: { layout?: PhIndex; master?: PhIndex; txStyles?: XEl },
  drawPlaceholders: boolean,
  t: Transform = identity,
  out: SlideItem[] = []
): Promise<SlideItem[]> {
  for (const el of tree?.kids ?? []) {
    if (el.local === "AlternateContent") {
      const pick = kid(el, "Fallback") ?? kid(el, "Choice");
      await readTree(pick, layer, ctx, inherit, drawPlaceholders, t, out);
      continue;
    }
    if (el.local === "grpSp") {
      const x = kidPath(el, "grpSpPr", "xfrm");
      const off = kid(x, "off"), ext = kid(x, "ext"), chOff = kid(x, "chOff"), chExt = kid(x, "chExt");
      let inner = t;
      if (off && ext && chOff && chExt) {
        const sx = num(attr(ext, "cx")) / Math.max(1, num(attr(chExt, "cx")));
        const sy = num(attr(ext, "cy")) / Math.max(1, num(attr(chExt, "cy")));
        const [ox, oy, cx, cy] = [num(attr(off, "x")) / EMU, num(attr(off, "y")) / EMU, num(attr(chOff, "x")) / EMU, num(attr(chOff, "y")) / EMU];
        inner = (b) => t({ x: ox + (b.x - cx) * sx, y: oy + (b.y - cy) * sy, w: b.w * sx, h: b.h * sy });
      }
      await readTree(el, layer, ctx, inherit, drawPlaceholders, inner, out);
      continue;
    }
    if (el.local === "sp" || el.local === "cxnSp") {
      const ph = kidPath(el, "nvSpPr", "nvPr", "ph");
      if (ph && !drawPlaceholders) continue;
      const fromLayout = ph && inherit.layout ? matchPh(ph, inherit.layout) : undefined;
      const fromMaster = ph && inherit.master ? matchPh(ph, inherit.master) : undefined;
      const spPr = kid(el, "spPr");
      const box = boxOf(kid(spPr, "xfrm"), t) ?? boxOf(kidPath(fromLayout, "spPr", "xfrm"), identity) ?? boxOf(kidPath(fromMaster, "spPr", "xfrm"), identity);
      if (!box) continue;
      const style = kid(el, "style");
      const refColor = (name: string) => {
        const ref = kid(style, name);
        return ref && num(attr(ref, "idx")) > 0 ? colorOf(ref, ctx.colors) : null;
      };
      const fill = kid(spPr, "noFill") ? null : kid(spPr, "solidFill") ? colorOf(kid(spPr, "solidFill"), ctx.colors) : kid(spPr, "gradFill") ? colorOf(find(kid(spPr, "gradFill"), "gs"), ctx.colors) : el.local === "cxnSp" ? null : refColor("fillRef");
      const ln = kid(spPr, "ln");
      const lineColor = ln && kid(ln, "noFill") ? null : ln && kid(ln, "solidFill") ? colorOf(kid(ln, "solidFill"), ctx.colors) : refColor("lnRef");
      const line = lineColor ? { color: lineColor, width: ln && attr(ln, "w") ? num(attr(ln, "w")) / EMU : 0.75 } : null;
      const type = attr(ph, "type");
      const txStyle = !ph ? kid(inherit.txStyles, "otherStyle") : type === "title" || type === "ctrTitle" ? kid(inherit.txStyles, "titleStyle") : type && /^(dt|ftr|sldNum)$/.test(type) ? kid(inherit.txStyles, "otherStyle") : kid(inherit.txStyles, "bodyStyle");
      const text = readText(
        kid(el, "txBody"),
        {
          lstStyles: [kidPath(fromLayout, "txBody", "lstStyle"), kidPath(fromMaster, "txBody", "lstStyle")].filter(Boolean) as XEl[],
          txStyle,
          bodyPr: [kidPath(fromLayout, "txBody", "bodyPr"), kidPath(fromMaster, "txBody", "bodyPr")].filter(Boolean) as XEl[],
        },
        ctx.colors,
        ctx.fonts,
        style ? colorOf(kid(style, "fontRef"), ctx.colors) : null
      );
      const geom = el.local === "cxnSp" ? "line" : attr(kidPath(spPr, "prstGeom"), "prst") ?? (kid(spPr, "custGeom") ? "custom" : "rect");
      out.push({ kind: "shape", box, geom, fill, line, text });
      continue;
    }
    if (el.local === "pic") {
      const ph = kidPath(el, "nvPicPr", "nvPr", "ph");
      const box = boxOf(kidPath(el, "spPr", "xfrm"), t) ?? (ph && inherit.layout ? boxOf(kidPath(matchPh(ph, inherit.layout), "spPr", "xfrm"), identity) : null);
      const blip = kidPath(el, "blipFill", "blip");
      const rel = layer.rels.get(relAttr(blip, "embed") ?? "");
      if (!box || !rel || rel.external) continue;
      const data = await ctx.parts.get(rel.target);
      const mime = MIME[rel.target.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
      if (!data) continue;
      const src = kidPath(el, "blipFill", "srcRect");
      out.push({ kind: "picture", box, data, mime, crop: [num(attr(src, "l")), num(attr(src, "t")), num(attr(src, "r")), num(attr(src, "b"))].map((v) => v / 100000) as [number, number, number, number] });
      continue;
    }
    if (el.local === "graphicFrame") {
      const box = boxOf(kid(el, "xfrm"), t);
      const data = kidPath(el, "graphic", "graphicData");
      const tbl = kid(data, "tbl");
      if (box && tbl) {
        const cols = kids(kid(tbl, "tblGrid"), "gridCol").map((g) => num(attr(g, "w")) / EMU);
        const scaleX = box.w / Math.max(1, cols.reduce((a, b) => a + b, 0));
        const rows = kids(tbl, "tr").map((tr) => ({
          h: (num(attr(tr, "h")) / EMU) * (box.h / Math.max(1, kids(tbl, "tr").reduce((a, r) => a + num(attr(r, "h")) / EMU, 0)) || 1),
          cells: kids(tr, "tc").map((tc) => {
            if (flag(attr(tc, "hMerge")) || flag(attr(tc, "vMerge"))) return null;
            const tcPr = kid(tc, "tcPr");
            const text = readText(kid(tc, "txBody"), { lstStyles: [], txStyle: kid(inherit.txStyles, "otherStyle"), bodyPr: [] }, ctx.colors, ctx.fonts, null)!;
            // A cell's margins are set on the cell, not on its text body.
            text.insets = [num(attr(tcPr, "marL"), 91440) / EMU, num(attr(tcPr, "marT"), 45720) / EMU, num(attr(tcPr, "marR"), 91440) / EMU, num(attr(tcPr, "marB"), 45720) / EMU];
            text.anchor = (attr(tcPr, "anchor") as TextBody["anchor"]) ?? "t";
            return { text, fill: kid(tcPr, "solidFill") ? colorOf(kid(tcPr, "solidFill"), ctx.colors) : null, span: num(attr(tc, "gridSpan"), 1), rowSpan: num(attr(tc, "rowSpan"), 1) };
          }),
        }));
        out.push({ kind: "table", box, cols: cols.map((c) => c * scaleX), rows });
      } else if (data) ctx.skipped.charts++;
      continue;
    }
  }
  return out;
}

async function backgroundOf(cSld: XEl | undefined, layer: Layer, ctx: Ctx, theme: XEl | null): Promise<{ color?: Rgb; image?: { data: Uint8Array; mime: string } } | null> {
  const bg = kid(cSld, "bg");
  if (!bg) return null;
  const bgPr = kid(bg, "bgPr");
  if (bgPr) {
    if (kid(bgPr, "solidFill")) return { color: colorOf(kid(bgPr, "solidFill"), ctx.colors) ?? [1, 1, 1] };
    if (kid(bgPr, "gradFill")) return { color: colorOf(find(kid(bgPr, "gradFill"), "gs"), ctx.colors) ?? [1, 1, 1] };
    const blip = kidPath(bgPr, "blipFill", "blip");
    const rel = layer.rels.get(relAttr(blip, "embed") ?? "");
    if (rel && !rel.external) {
      const data = await ctx.parts.get(rel.target);
      if (data) return { image: { data, mime: MIME[rel.target.split(".").pop()?.toLowerCase() ?? ""] ?? "" } };
    }
    return null;
  }
  const ref = kid(bg, "bgRef");
  if (ref) {
    const ph = colorOf(ref, ctx.colors);
    // idx 1001 and up pick from the theme's background fills, which usually just use the colour given here.
    const fills = kidPath(theme ?? undefined, "themeElements", "fmtScheme", "bgFillStyleLst")?.kids ?? [];
    const pick = fills[num(attr(ref, "idx")) - 1001];
    const color = pick?.local === "solidFill" ? colorOf(pick, { ...ctx.colors, ph }) : pick?.local === "gradFill" ? colorOf(find(pick, "gs"), { ...ctx.colors, ph }) : ph;
    return { color: color ?? ph ?? [1, 1, 1] };
  }
  return null;
}

/** The slides of a .pptx, each as a background and a list of things to draw, in points. */
export async function readPptx(buf: ArrayBuffer): Promise<Deck> {
  const parts = openParts(buf);
  const pkg = await parts.xml("_rels/.rels");
  const presPath = resolvePath("", attr(kids(pkg ?? undefined, "Relationship").find((r) => (attr(r, "Type") ?? "").endsWith("/officeDocument")), "Target") ?? "ppt/presentation.xml");
  const pres = await parts.xml(presPath);
  if (!pres || pres.local !== "presentation") throw new Error("not a presentation");
  const presRels = await relsOf(parts, presPath);
  const sz = kid(pres, "sldSz");
  const width = num(attr(sz, "cx"), 9144000) / EMU;
  const height = num(attr(sz, "cy"), 6858000) / EMU;
  const skipped = { charts: 0, pictures: 0 };
  const slides: SlideModel[] = [];

  const layers = new Map<string, Promise<Layer | null>>();
  const layerOf = (path: string) => {
    if (!layers.has(path))
      layers.set(
        path,
        (async () => {
          const root = await parts.xml(path);
          return root ? { path, root, rels: await relsOf(parts, path) } : null;
        })()
      );
    return layers.get(path)!;
  };

  for (const id of kids(kid(pres, "sldIdLst"), "sldId")) {
    const rel = presRels.get(relAttr(id, "id") ?? "");
    if (!rel) continue;
    const slide = await layerOf(rel.target);
    if (!slide || attr(slide.root, "show") === "0") continue; // hidden slides are left out, as in a slideshow
    const layoutPath = [...slide.rels.values()].find((r) => r.type === "slideLayout")?.target;
    const layout = layoutPath ? await layerOf(layoutPath) : null;
    const masterPath = layout ? [...layout.rels.values()].find((r) => r.type === "slideMaster")?.target : undefined;
    const master = masterPath ? await layerOf(masterPath) : null;
    const themePath = master ? [...master.rels.values()].find((r) => r.type === "theme")?.target : undefined;
    const theme = themePath ? await parts.xml(themePath) : null;

    const scheme = new Map<string, Rgb>();
    for (const c of kidPath(theme ?? undefined, "themeElements", "clrScheme")?.kids ?? []) {
      const v = colorOf(c, { scheme: new Map(), map: new Map() });
      if (v) scheme.set(c.local, v);
    }
    const clrMap = kid(master?.root, "clrMap");
    const override = kidPath(slide.root, "clrMapOvr", "overrideClrMapping");
    const map = new Map<string, string>(Object.entries((override ?? clrMap)?.attrs ?? { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" }));
    const fontScheme = kidPath(theme ?? undefined, "themeElements", "fontScheme");
    const fonts = { major: attr(kidPath(fontScheme, "majorFont", "latin"), "typeface") ?? "Calibri", minor: attr(kidPath(fontScheme, "minorFont", "latin"), "typeface") ?? "Calibri" };
    const ctx: Ctx = { parts, colors: { scheme, map }, fonts, skipped };

    const layoutIdx = indexPlaceholders(kidPath(layout?.root, "cSld", "spTree"));
    const masterIdx = indexPlaceholders(kidPath(master?.root, "cSld", "spTree"));
    const txStyles = kid(master?.root, "txStyles");

    const bg =
      (await backgroundOf(kid(slide.root, "cSld"), slide, ctx, theme)) ??
      (layout ? await backgroundOf(kid(layout.root, "cSld"), layout, ctx, theme) : null) ??
      (master ? await backgroundOf(kid(master.root, "cSld"), master, ctx, theme) : null);

    const items: SlideItem[] = [];
    // The master's and layout's own pictures and shapes (logos, bands) show on the slide unless it hides them.
    const showMaster = attr(slide.root, "showMasterSp") !== "0";
    if (master && showMaster && attr(layout?.root, "showMasterSp") !== "0") await readTree(kidPath(master.root, "cSld", "spTree"), master, ctx, { txStyles }, false, identity, items);
    if (layout && showMaster) await readTree(kidPath(layout.root, "cSld", "spTree"), layout, ctx, { master: masterIdx, txStyles }, false, identity, items);
    await readTree(kidPath(slide.root, "cSld", "spTree"), slide, ctx, { layout: layoutIdx, master: masterIdx, txStyles }, true, identity, items);
    slides.push({ background: bg?.color ?? [1, 1, 1], backgroundImage: bg?.image, items });
  }
  return { width, height, slides, skipped };
}

/** Turns a picture pdf-lib can't embed (GIF, WebP, BMP, SVG…) into a PNG; given by the page, which has a canvas. */
export type ImageConverter = (data: Uint8Array, mime: string) => Promise<Uint8Array | null>;

type Token = { text: string; font: PDFFont; run: Run; width: number; space: boolean };

/** Lays a text body out in a box and draws it, top to bottom. */
async function drawText(page: PDFPage, lib: Lib, fonts: Fonts, body: TextBody, box: Box, pageH: number) {
  const [li, ti, ri, bi] = body.insets;
  const innerW = Math.max(1, box.w - li - ri);
  type LineOut = { tokens: Token[]; width: number; height: number; ascent: number; x: number; para: Para };
  const lines: LineOut[] = [];
  const gaps: number[] = []; // extra space before each line
  for (const para of body.paras) {
    const tokens: (Token | "br")[] = [];
    for (const r of para.runs) {
      if (r.br) {
        tokens.push("br");
        continue;
      }
      const font = await fonts.get(r.family, r.bold, r.italic);
      for (const piece of fonts.clean(r.text).split(/(\s+)/)) {
        if (!piece) continue;
        tokens.push({ text: piece, font, run: r, width: font.widthOfTextAtSize(piece, r.size), space: /^\s+$/.test(piece) });
      }
    }
    const firstRun = para.runs.find((r) => r.text) ?? null;
    const lead = firstRun?.size ?? para.emptySize;
    const startX = para.marL + para.indent;
    let bulletText = "";
    let bulletFont: PDFFont | null = null;
    if (para.bullet && firstRun) {
      bulletFont = await fonts.get("Helvetica", false, false);
      bulletText = fonts.clean(para.bullet);
    }
    let cur: Token[] = [];
    let width = 0;
    let first = true;
    const flush = () => {
      const size = Math.max(lead, ...cur.map((t) => t.run.size));
      const x = first ? startX : para.marL;
      if (first && bulletFont && bulletText) {
        // The bullet sits at the hanging indent; the text starts at the left margin.
        const bw = bulletFont.widthOfTextAtSize(bulletText + " ", size);
        cur.unshift({ text: bulletText, font: bulletFont, run: { ...firstRun!, bold: false, italic: false, underline: false }, width: Math.max(bw, para.marL - startX), space: false });
      }
      while (cur.length && cur[cur.length - 1].space) cur.pop();
      gaps.push(first ? para.spaceBefore : 0);
      lines.push({ tokens: cur, width: cur.reduce((a, t) => a + t.width, 0), height: size * 1.2 * para.lineSpacing, ascent: size * 0.92, x, para });
      cur = [];
      width = 0;
      first = false;
    };
    for (const tk of tokens) {
      if (tk === "br") {
        flush();
        continue;
      }
      const limit = innerW - (first ? startX : para.marL) - (first && bulletText ? 14 : 0);
      if (body.wrap && !tk.space && cur.length && width + tk.width > limit) flush();
      if (tk.space && !cur.length && !first) continue;
      cur.push(tk);
      width += tk.width;
    }
    flush();
    lines[lines.length - 1].height += para.spaceAfter;
  }
  const total = lines.reduce((a, l, i) => a + l.height + gaps[i], 0);
  const innerH = box.h - ti - bi;
  let y = box.y + ti + (body.anchor === "ctr" ? (innerH - total) / 2 : body.anchor === "b" ? innerH - total : 0);
  lines.forEach((l, i) => {
    y += gaps[i];
    const avail = innerW - l.x;
    const textW = l.width;
    let x = box.x + li + l.x + (l.para.align === "ctr" ? (avail - textW) / 2 : l.para.align === "r" ? avail - textW : 0);
    const base = pageH - (y + l.ascent);
    for (const t of l.tokens) {
      if (!t.space && t.text) {
        page.drawText(t.text, { x, y: base, size: t.run.size, font: t.font, color: lib.rgb(...t.run.color) });
        if (t.run.underline) page.drawLine({ start: { x, y: base - t.run.size * 0.12 }, end: { x: x + t.width, y: base - t.run.size * 0.12 }, thickness: Math.max(0.5, t.run.size / 18), color: lib.rgb(...t.run.color) });
      }
      x += t.width;
    }
    y += l.height;
  });
}

const rgbOf = (lib: Lib, c: Rgb): RGB => lib.rgb(Math.min(1, Math.max(0, c[0])), Math.min(1, Math.max(0, c[1])), Math.min(1, Math.max(0, c[2])));

/** Every slide as a PDF page of the deck's size. */
export async function pptxToPdf(buf: ArrayBuffer, convert?: ImageConverter, onSlide?: (done: number, total: number) => void): Promise<{ blob: Blob; pages: number; skipped: Deck["skipped"] }> {
  const deck = await readPptx(buf);
  if (!deck.slides.length) throw new Error("no slides");
  const lib = await import("pdf-lib");
  const pdf = await lib.PDFDocument.create();
  const fonts = new Fonts(lib, pdf);
  await fonts.get("Helvetica", false, false);
  const images = new Map<Uint8Array, PDFImage | null>();
  const embed = async (data: Uint8Array, mime: string): Promise<PDFImage | null> => {
    if (images.has(data)) return images.get(data)!;
    let img: PDFImage | null = null;
    try {
      if (mime === "image/png") img = await pdf.embedPng(data);
      else if (mime === "image/jpeg") img = await pdf.embedJpg(data);
      else if (convert) {
        const png = await convert(data, mime);
        if (png) img = await pdf.embedPng(png);
      }
    } catch {
      img = null;
    }
    if (!img) deck.skipped.pictures++;
    images.set(data, img);
    return img;
  };
  const { width: W, height: H } = deck;

  for (const [n, slide] of deck.slides.entries()) {
    const page = pdf.addPage([W, H]);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgbOf(lib, slide.background) });
    if (slide.backgroundImage) {
      const img = await embed(slide.backgroundImage.data, slide.backgroundImage.mime);
      if (img) page.drawImage(img, { x: 0, y: 0, width: W, height: H });
    }
    for (const item of slide.items) {
      const { x, y, w, h } = item.box;
      const py = H - y - h; // PDF's y runs up from the bottom
      if (item.kind === "picture") {
        const img = await embed(item.data, item.mime);
        if (!img) continue;
        const [l, t, r, b] = item.crop;
        if (l || t || r || b) {
          // A cropped picture: draw it whole, scaled so the kept part fills the box, and clip to the box.
          const fw = w / Math.max(0.01, 1 - l - r);
          const fh = h / Math.max(0.01, 1 - t - b);
          page.pushOperators(lib.pushGraphicsState(), lib.rectangle(x, py, w, h), lib.clip(), lib.endPath());
          page.drawImage(img, { x: x - l * fw, y: py - b * fh, width: fw, height: fh });
          page.pushOperators(lib.popGraphicsState());
        } else page.drawImage(img, { x, y: py, width: w, height: h });
        continue;
      }
      if (item.kind === "table") {
        let ry = y;
        const grey = lib.rgb(0.6, 0.6, 0.6);
        for (const row of item.rows) {
          let cx = x;
          let col = 0;
          for (const cell of row.cells) {
            const cw = cell ? item.cols.slice(col, col + cell.span).reduce((a, b) => a + b, 0) : item.cols[col] ?? 0;
            if (cell) {
              const rh = row.h * cell.rowSpan;
              page.drawRectangle({ x: cx, y: H - ry - rh, width: cw, height: rh, color: cell.fill ? rgbOf(lib, cell.fill) : undefined, borderColor: grey, borderWidth: 0.5 });
              await drawText(page, lib, fonts, cell.text, { x: cx, y: ry, w: cw, h: rh }, H);
            }
            cx += cw;
            col += cell ? cell.span : 1;
          }
          ry += row.h;
        }
        continue;
      }
      const fill = item.fill ? rgbOf(lib, item.fill) : undefined;
      const border = item.line ? { borderColor: rgbOf(lib, item.line.color), borderWidth: item.line.width } : {};
      if (item.geom === "line" || item.geom.startsWith("straightConnector")) {
        if (item.line) page.drawLine({ start: { x, y: H - y }, end: { x: x + w, y: H - y - h }, thickness: item.line.width, color: rgbOf(lib, item.line.color) });
      } else if (fill || item.line) {
        if (item.geom === "ellipse") page.drawEllipse({ x: x + w / 2, y: py + h / 2, xScale: w / 2, yScale: h / 2, color: fill, ...border });
        else if (item.geom === "roundRect") {
          const r = Math.min(w, h) * 0.1667;
          const path = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`;
          page.drawSvgPath(path, { x, y: H - y, color: fill, ...border });
        } else if (item.geom === "triangle") page.drawSvgPath(`M ${w / 2} 0 L ${w} ${h} L 0 ${h} Z`, { x, y: H - y, color: fill, ...border });
        else if (item.geom === "diamond") page.drawSvgPath(`M ${w / 2} 0 L ${w} ${h / 2} L ${w / 2} ${h} L 0 ${h / 2} Z`, { x, y: H - y, color: fill, ...border });
        else page.drawRectangle({ x, y: py, width: w, height: h, color: fill, ...border });
      }
      if (item.text && item.text.paras.some((p) => p.runs.some((r) => r.text.trim()))) await drawText(page, lib, fonts, item.text, item.box, H);
    }
    onSlide?.(n + 1, deck.slides.length);
  }
  const bytes = await pdf.save();
  return { blob: new Blob([bytes as BlobPart], { type: "application/pdf" }), pages: pdf.getPageCount(), skipped: deck.skipped };
}
