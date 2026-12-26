// Turns a Word .docx into a PDF in the browser, with no Word and no server. The document is laid out here:
// paragraphs with their bold, italic, underline, size, colour, alignment, spacing and indents (from the
// document's own styles), numbered and bulleted lists, tables with borders and shading, inline pictures (PNG
// and JPEG), page and section breaks, and the document's paper size and margins. pdf-lib draws it with the
// standard PDF fonts (Helvetica, Times, Courier), so other fonts are swapped for the closest of those and
// characters outside Western European text print as "?". Headers, footers, text boxes and footnotes are left out.

import type { PDFDocument, PDFFont, PDFImage, PDFPage } from "pdf-lib";
import { readZip } from "./docxImport";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const isW = (el: Element, name: string) => el.namespaceURI === W && el.localName === name;
const kids = (el: Element | undefined, name: string) => (el ? Array.from(el.children).filter((c) => isW(c, name)) : []);
const kid = (el: Element | undefined, name: string) => kids(el, name)[0];
const attr = (el: Element | undefined, name: string) => el?.getAttributeNS(W, name) ?? el?.getAttribute(`w:${name}`) ?? undefined;
const val = (el: Element | undefined) => attr(el, "val");
const on = (el: Element | undefined) => !!el && !/^(0|false|off|none)$/i.test(val(el) ?? "");
const num = (s: string | undefined) => {
  const n = s == null || s === "" ? NaN : Number(s);
  return Number.isFinite(n) ? n : undefined;
};
const twips = (s: string | undefined) => {
  const n = num(s);
  return n === undefined ? undefined : n / 20;
};

// ---------------------------------------------------------------------------------------------------------
// Properties and styles

type RunProps = { b?: boolean; i?: boolean; u?: boolean; strike?: boolean; caps?: boolean; hidden?: boolean; sz?: number; color?: string; font?: string };
type ParaProps = {
  jc?: string;
  before?: number;
  after?: number;
  line?: number;
  lineRule?: string;
  left?: number;
  right?: number;
  firstLine?: number;
  numId?: string;
  ilvl?: number;
  pageBreakBefore?: boolean;
};

const merge = <T extends object>(...all: (T | undefined)[]): T => Object.assign({}, ...all.filter(Boolean));

function readRPr(rPr: Element | undefined, theme: Theme): RunProps {
  const p: RunProps = {};
  if (!rPr) return p;
  const flag = (name: string, key: "b" | "i" | "strike" | "caps" | "hidden") => {
    const e = kid(rPr, name);
    if (e) p[key] = on(e);
  };
  flag("b", "b");
  flag("i", "i");
  flag("strike", "strike");
  flag("caps", "caps");
  flag("vanish", "hidden");
  const u = kid(rPr, "u");
  if (u) p.u = (val(u) ?? "single") !== "none";
  const sz = num(val(kid(rPr, "sz")));
  if (sz) p.sz = sz;
  const color = val(kid(rPr, "color"));
  if (color && color !== "auto" && /^[0-9a-f]{6}$/i.test(color)) p.color = color;
  const f = kid(rPr, "rFonts");
  const named = attr(f, "ascii") ?? attr(f, "hAnsi");
  const themed = attr(f, "asciiTheme") ?? attr(f, "hAnsiTheme");
  if (named) p.font = named;
  else if (themed) p.font = themed.startsWith("major") ? theme.major : theme.minor;
  return p;
}

function readPPr(pPr: Element | undefined): ParaProps {
  const p: ParaProps = {};
  if (!pPr) return p;
  const jc = val(kid(pPr, "jc"));
  if (jc) p.jc = jc;
  const sp = kid(pPr, "spacing");
  if (sp) {
    const before = twips(attr(sp, "before"));
    const after = twips(attr(sp, "after"));
    const line = num(attr(sp, "line"));
    if (before !== undefined) p.before = before;
    if (after !== undefined) p.after = after;
    if (line !== undefined) {
      p.lineRule = attr(sp, "lineRule") ?? "auto";
      p.line = p.lineRule === "auto" ? line / 240 : line / 20;
    }
  }
  const ind = kid(pPr, "ind");
  if (ind) {
    const left = twips(attr(ind, "left") ?? attr(ind, "start"));
    const right = twips(attr(ind, "right") ?? attr(ind, "end"));
    const first = twips(attr(ind, "firstLine"));
    const hanging = twips(attr(ind, "hanging"));
    if (left !== undefined) p.left = left;
    if (right !== undefined) p.right = right;
    if (hanging !== undefined) p.firstLine = -hanging;
    else if (first !== undefined) p.firstLine = first;
  }
  const numPr = kid(pPr, "numPr");
  if (numPr) {
    const id = val(kid(numPr, "numId"));
    if (id !== undefined) p.numId = id;
    const lvl = num(val(kid(numPr, "ilvl")));
    if (lvl !== undefined) p.ilvl = lvl;
  }
  const pb = kid(pPr, "pageBreakBefore");
  if (pb) p.pageBreakBefore = on(pb);
  return p;
}

/** Whether a tblBorders element draws any line: undefined when there is none to say. */
function bordersOn(tblPr: Element | undefined): boolean | undefined {
  const b = kid(tblPr, "tblBorders");
  if (!b) return undefined;
  return Array.from(b.children).some((c) => !/^(none|nil)$/.test(val(c) ?? "none"));
}

type Style = { basedOn?: string; p: ParaProps; r: RunProps; borders?: boolean };
type Styles = { byId: Map<string, Style>; defP: ParaProps; defR: RunProps; defaultPara?: string; defaultTable?: string };
type Theme = { major?: string; minor?: string };

function readTheme(doc: Document | null): Theme {
  const face = (name: string) => doc?.getElementsByTagNameNS(A, name)[0]?.getElementsByTagNameNS(A, "latin")[0]?.getAttribute("typeface") || undefined;
  return { major: face("majorFont"), minor: face("minorFont") };
}

function readStyles(doc: Document | null, theme: Theme): Styles {
  const out: Styles = { byId: new Map(), defP: {}, defR: { sz: 20 } };
  if (!doc) return out;
  const defaults = doc.getElementsByTagNameNS(W, "docDefaults")[0];
  out.defR = merge(out.defR, readRPr(kid(kid(defaults, "rPrDefault"), "rPr"), theme));
  out.defP = readPPr(kid(kid(defaults, "pPrDefault"), "pPr"));
  for (const s of Array.from(doc.getElementsByTagNameNS(W, "style"))) {
    const id = attr(s, "styleId");
    if (!id) continue;
    const type = attr(s, "type");
    if (attr(s, "default") === "1" || attr(s, "default") === "true") {
      if (type === "paragraph") out.defaultPara = id;
      if (type === "table") out.defaultTable = id;
    }
    out.byId.set(id, {
      basedOn: val(kid(s, "basedOn")),
      p: readPPr(kid(s, "pPr")),
      r: readRPr(kid(s, "rPr"), theme),
      borders: bordersOn(kid(s, "tblPr")),
    });
  }
  return out;
}

/** A style and the ones it is based on, base first. */
function chain(styles: Styles, id: string | undefined): Style[] {
  const out: Style[] = [];
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const s = styles.byId.get(id);
    if (!s) break;
    out.unshift(s);
    id = s.basedOn;
  }
  return out;
}

type Level = { fmt: string; text: string; start: number; p: ParaProps };

function readNumbering(doc: Document | null): Map<string, Level[]> {
  const out = new Map<string, Level[]>();
  if (!doc) return out;
  const abstract = new Map<string, Level[]>();
  for (const a of Array.from(doc.getElementsByTagNameNS(W, "abstractNum"))) {
    const levels: Level[] = [];
    for (const lvl of kids(a, "lvl"))
      levels[num(attr(lvl, "ilvl")) ?? 0] = {
        fmt: val(kid(lvl, "numFmt")) ?? "decimal",
        text: val(kid(lvl, "lvlText")) ?? "",
        start: num(val(kid(lvl, "start"))) ?? 1,
        p: readPPr(kid(lvl, "pPr")),
      };
    abstract.set(attr(a, "abstractNumId") ?? "", levels);
  }
  for (const n of Array.from(doc.getElementsByTagNameNS(W, "num"))) out.set(attr(n, "numId") ?? "", abstract.get(val(kid(n, "abstractNumId")) ?? "") ?? []);
  return out;
}

const roman = (n: number) =>
  (
    [["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]] as const
  ).reduce((s, [r, k]) => {
    let out = s;
    while (n >= k) {
      out += r;
      n -= k;
    }
    return out;
  }, "");

function formatNumber(fmt: string, n: number) {
  if (fmt === "lowerLetter") return String.fromCharCode(96 + (((n - 1) % 26) + 1));
  if (fmt === "upperLetter") return String.fromCharCode(64 + (((n - 1) % 26) + 1));
  if (fmt === "lowerRoman") return roman(n);
  if (fmt === "upperRoman") return roman(n).toUpperCase();
  if (fmt === "decimalZero") return String(n).padStart(2, "0");
  if (fmt === "none") return "";
  return String(n);
}

function readRels(doc: Document | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!doc) return out;
  for (const r of Array.from(doc.getElementsByTagName("Relationship"))) {
    if (r.getAttribute("TargetMode") === "External") continue;
    const target = r.getAttribute("Target") ?? "";
    // Targets are relative to word/, or absolute from the package root.
    const path = target.startsWith("/") ? target.slice(1) : `word/${target}`.replace(/[^/]+\/\.\.\//g, "");
    out.set(r.getAttribute("Id") ?? "", path);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Layout

type TextStyle = { font: PDFFont; size: number; color: [number, number, number]; u: boolean; strike: boolean };
type Tok =
  | { kind: "text"; text: string; space: boolean; w: number; st: TextStyle }
  | { kind: "image"; img: PDFImage; w: number; h: number }
  | { kind: "tab"; st: TextStyle }
  | { kind: "br" }
  | { kind: "page" };

type Para = { kind: "para"; toks: Tok[]; p: ParaProps; markSize: number; breakAfter: boolean };
type Cell = { paras: Para[]; span: number; fill?: [number, number, number] };
type Table = { kind: "table"; grid: number[]; rows: Cell[][]; borders: boolean };
type Block = Para | Table;

type Placed = { tok: Tok; x: number; w: number; h?: number };
type Line = { items: Placed[]; h: number; base: number; page?: boolean };

const TAB = 36; // Word's default tab stops: every half inch
const PAD = 5.4; // Word's default left and right cell margin

/** Breaks a paragraph into lines `width` wide. x positions are from the left edge of that width. */
function layoutPara(para: Para, width: number): Line[] {
  const { p } = para;
  const left = p.left ?? 0;
  const end = Math.max(left + 20, width - (p.right ?? 0));
  const lines: Line[] = [];
  let items: Placed[] = [];
  let start = left + (p.firstLine ?? 0);
  let x = start;

  const finish = (last: boolean) => {
    while (items.length && items.at(-1)!.tok.kind === "text" && (items.at(-1)!.tok as { space: boolean }).space) items.pop();
    let asc = 0;
    let desc = 0;
    let image = false;
    for (const it of items) {
      if (it.tok.kind === "image") {
        asc = Math.max(asc, it.h!);
        image = true;
      } else if (it.tok.kind === "text" || it.tok.kind === "tab") {
        asc = Math.max(asc, it.tok.st.size * 0.92);
        desc = Math.max(desc, it.tok.st.size * 0.25);
      }
    }
    if (!asc) {
      asc = para.markSize * 0.92;
      desc = para.markSize * 0.25;
    }
    let h = asc + desc;
    let base = asc;
    if (p.lineRule === "exact" && p.line) {
      base += p.line - h;
      h = p.line;
    } else if (p.lineRule === "atLeast" && p.line) h = Math.max(h, p.line);
    else if (p.line && !image) h *= p.line;

    // Alignment: shift the line, or for justified text spread the spare room over its spaces.
    const used = items.length ? items.at(-1)!.x + items.at(-1)!.w : start;
    const free = end - used;
    if (free > 0 && items.length) {
      if (p.jc === "center") items.forEach((it) => (it.x += free / 2));
      else if (p.jc === "right" || p.jc === "end") items.forEach((it) => (it.x += free));
      else if ((p.jc === "both" || p.jc === "distribute") && !last) {
        const spaces = items.filter((it, i) => i > 0 && it.tok.kind === "text" && it.tok.space).length;
        if (spaces) {
          const each = free / spaces;
          let shift = 0;
          items.forEach((it, i) => {
            if (i > 0 && it.tok.kind === "text" && it.tok.space) {
              it.w += each;
              shift += each;
              it.x += shift - each;
            } else it.x += shift;
          });
        }
      }
    }
    lines.push({ items, h, base });
    items = [];
    start = left;
    x = start;
  };

  for (const tok of para.toks) {
    if (tok.kind === "br") finish(true);
    else if (tok.kind === "page") {
      if (items.length) finish(true);
      lines.push({ items: [], h: 0, base: 0, page: true });
    } else if (tok.kind === "tab") {
      const to = x < left - 0.01 ? left : (Math.floor(x / TAB + 0.001) + 1) * TAB;
      if (to > end && items.length) {
        finish(false);
        continue;
      }
      items.push({ tok, x, w: Math.min(to, end) - x });
      x = Math.min(to, end);
    } else if (tok.kind === "image") {
      const room = end - start;
      const k = tok.w > room ? room / tok.w : 1;
      const w = tok.w * k;
      if (x + w > end + 0.01 && items.length) finish(false);
      items.push({ tok, x, w, h: tok.h * k });
      x += w;
    } else if (tok.space) {
      if (!items.length && lines.length && !lines.at(-1)!.page) continue; // no spaces at the start of a wrapped line
      items.push({ tok, x, w: tok.w });
      x += tok.w;
    } else {
      if (x + tok.w > end + 0.01 && items.some((it) => !(it.tok.kind === "text" && it.tok.space))) finish(false);
      if (tok.w > end - x + 0.01) {
        // A word longer than the line: break it wherever it runs out of room.
        let rest = tok.text;
        while (rest) {
          let n = rest.length;
          while (n > 1 && tok.st.font.widthOfTextAtSize(rest.slice(0, n), tok.st.size) > end - x) n--;
          const part = rest.slice(0, n);
          const w = tok.st.font.widthOfTextAtSize(part, tok.st.size);
          items.push({ tok: { ...tok, text: part, w }, x, w });
          x += w;
          rest = rest.slice(n);
          if (rest) finish(false);
        }
      } else {
        items.push({ tok, x, w: tok.w });
        x += tok.w;
      }
    }
  }
  if (items.length || !lines.length || para.toks.at(-1)?.kind === "br") finish(true);
  return lines;
}

// ---------------------------------------------------------------------------------------------------------
// The converter

type Lib = typeof import("pdf-lib");

class Converter {
  private fonts = new Map<string, PDFFont>();
  private images = new Map<string, PDFImage | null>();
  private charset?: Set<number>;
  private counters = new Map<string, number[]>();
  page!: PDFPage;
  y = 0; // distance from the top of the page
  pageW = 595.28;
  pageH = 841.89;
  margin = { top: 72, right: 72, bottom: 72, left: 72 };

  constructor(
    private lib: Lib,
    private pdf: PDFDocument,
    private files: Map<string, () => Promise<Uint8Array>>,
    private styles: Styles,
    private numbering: Map<string, Level[]>,
    private rels: Map<string, string>,
    private theme: Theme,
  ) {}

  get contentW() {
    return this.pageW - this.margin.left - this.margin.right;
  }

  private async font(r: RunProps): Promise<PDFFont> {
    const name = (r.font ?? "").toLowerCase();
    const family = /courier|consolas|mono|lucida console/.test(name)
      ? "Courier"
      : /times|georgia|cambria|garamond|book antiqua|palatino|serif|minion|baskerville|constantia/.test(name) && !/sans/.test(name)
        ? "TimesRoman"
        : "Helvetica";
    const italic = family === "TimesRoman" ? "Italic" : "Oblique";
    const key = `${family}${r.b ? "Bold" : ""}${r.i ? italic : ""}` as keyof Lib["StandardFonts"];
    let f = this.fonts.get(key);
    if (!f) {
      f = await this.pdf.embedFont(this.lib.StandardFonts[key]);
      this.fonts.set(key, f);
      this.charset ??= new Set(f.getCharacterSet());
    }
    return f;
  }

  /** Text the standard fonts can draw: look-alikes for a few common characters, "?" for the rest. */
  private clean(s: string): string {
    let out = "";
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if (this.charset!.has(c)) out += ch;
      else if (/[\u2010-\u2012\u2212]/.test(ch)) out += "-";
      else if (/[\u200b-\u200d\u2060\ufeff\u00ad]/.test(ch)) continue;
      else if (/[\u2000-\u200a\u202f\u205f]/.test(ch)) out += " ";
      else if (/[\u25cf\u25aa\u25a0\uf0b7\uf0a7]/.test(ch)) out += "•";
      else if (ch === "\u25e6" || ch === "\uf06f") out += "o";
      else out += "?";
    }
    return out;
  }

  private async image(id: string): Promise<PDFImage | null> {
    if (this.images.has(id)) return this.images.get(id)!;
    let img: PDFImage | null = null;
    const get = this.files.get(this.rels.get(id) ?? "");
    if (get) {
      try {
        const bytes = await get();
        if (bytes[0] === 0x89 && bytes[1] === 0x50) img = await this.pdf.embedPng(bytes);
        else if (bytes[0] === 0xff && bytes[1] === 0xd8) img = await this.pdf.embedJpg(bytes);
      } catch {
        img = null; // a picture pdf-lib can't read is left out
      }
    }
    this.images.set(id, img);
    return img;
  }

  private async style(r: RunProps): Promise<TextStyle> {
    const c = r.color ?? "000000";
    return {
      font: await this.font(r),
      size: (r.sz ?? 20) / 2,
      color: [parseInt(c.slice(0, 2), 16) / 255, parseInt(c.slice(2, 4), 16) / 255, parseInt(c.slice(4, 6), 16) / 255],
      u: !!r.u,
      strike: !!r.strike,
    };
  }

  private async text(toks: Tok[], s: string, r: RunProps) {
    if (!s) return;
    const st = await this.style(r);
    for (const part of this.clean(r.caps ? s.toUpperCase() : s).split(/(\s+)/)) {
      if (!part) continue;
      const space = /^\s+$/.test(part);
      const text = space ? part.replace(/\s/g, " ") : part;
      toks.push({ kind: "text", text, space, w: st.font.widthOfTextAtSize(text, st.size), st });
    }
  }

  async para(p: Element): Promise<Para> {
    const pPr = kid(p, "pPr");
    const own = readPPr(pPr);
    const styled = chain(this.styles, val(kid(pPr, "pStyle")) ?? this.styles.defaultPara);
    let props = merge<ParaProps>(this.styles.defP, ...styled.map((s) => s.p), own);
    const runBase = merge<RunProps>(this.styles.defR, ...styled.map((s) => s.r));
    const mark = merge<RunProps>(runBase, readRPr(kid(pPr, "rPr"), this.theme));
    const toks: Tok[] = [];

    // List number or bullet, then a tab to where the text starts.
    const level = props.numId && props.numId !== "0" ? this.numbering.get(props.numId)?.[props.ilvl ?? 0] : undefined;
    if (level) {
      props = merge<ParaProps>(this.styles.defP, ...styled.map((s) => s.p), level.p, own);
      const lvl = props.ilvl ?? 0;
      const count = this.counters.get(props.numId!) ?? [];
      const levels = this.numbering.get(props.numId!)!;
      count[lvl] = (count[lvl] ?? (levels[lvl]?.start ?? 1) - 1) + 1;
      count.length = lvl + 1;
      this.counters.set(props.numId!, count);
      const label =
        level.fmt === "bullet"
          ? ["•", "o", "-"][lvl % 3]
          : level.text.replace(/%(\d)/g, (_, d) => {
              const i = Number(d) - 1;
              return formatNumber(levels[i]?.fmt ?? "decimal", count[i] ?? levels[i]?.start ?? 1);
            });
      if (label) {
        await this.text(toks, label, { ...mark, u: false });
        toks.push({ kind: "tab", st: await this.style(mark) });
      }
    }

    const walk = async (el: Element) => {
      for (const c of Array.from(el.children)) {
        if (c.namespaceURI !== W) continue;
        const name = c.localName;
        if (name === "r") await this.run(c, runBase, toks);
        else if (["hyperlink", "ins", "smartTag", "customXml", "fldSimple", "sdtContent", "moveTo", "dir", "bdo"].includes(name)) await walk(c);
        else if (name === "sdt") await walk(kid(c, "sdtContent") ?? c);
      }
    };
    await walk(p);

    const sect = kid(pPr, "sectPr");
    const breakAfter = !!sect && val(kid(sect, "type")) !== "continuous";
    return { kind: "para", toks, p: props, markSize: (mark.sz ?? 20) / 2, breakAfter };
  }

  private async run(r: Element, base: RunProps, toks: Tok[]) {
    const rPr = kid(r, "rPr");
    const props = merge<RunProps>(base, ...chain(this.styles, val(kid(rPr, "rStyle"))).map((s) => s.r), readRPr(rPr, this.theme));
    if (props.hidden) return;
    for (const c of Array.from(r.children)) {
      const name = c.localName;
      if (c.namespaceURI === W && name === "t") await this.text(toks, c.textContent ?? "", props);
      else if (c.namespaceURI === W && name === "tab") toks.push({ kind: "tab", st: await this.style(props) });
      else if (c.namespaceURI === W && (name === "br" || name === "cr")) {
        const type = attr(c, "type");
        toks.push(type === "page" ? { kind: "page" } : { kind: "br" });
      } else if (c.namespaceURI === W && name === "noBreakHyphen") await this.text(toks, "-", props);
      else if (name === "drawing" || name === "AlternateContent") {
        const blip = c.getElementsByTagNameNS(A, "blip")[0];
        const id = blip?.getAttributeNS(R, "embed") ?? blip?.getAttribute("r:embed");
        const extent = c.getElementsByTagNameNS("*", "extent")[0];
        if (!id || !extent) continue;
        const img = await this.image(id);
        const w = Number(extent.getAttribute("cx")) / 12700;
        const h = Number(extent.getAttribute("cy")) / 12700;
        if (img && w > 0 && h > 0) toks.push({ kind: "image", img, w, h });
      }
    }
  }

  async table(tbl: Element): Promise<Table> {
    const tblPr = kid(tbl, "tblPr");
    const styleId = val(kid(tblPr, "tblStyle")) ?? this.styles.defaultTable;
    let borders = bordersOn(tblPr);
    if (borders === undefined) for (const s of chain(this.styles, styleId)) if (s.borders !== undefined) borders = s.borders;
    const grid = kids(kid(tbl, "tblGrid"), "gridCol").map((g) => twips(attr(g, "w")) ?? 0);
    const rows: Cell[][] = [];
    for (const tr of kids(tbl, "tr")) {
      const cells: Cell[] = [];
      for (const tc of kids(tr, "tc")) {
        const tcPr = kid(tc, "tcPr");
        const fill = attr(kid(tcPr, "shd"), "fill");
        const paras: Para[] = [];
        // A table inside a cell is flattened into its paragraphs.
        for (const p of Array.from(tc.getElementsByTagNameNS(W, "p")))
          if (!Array.from(p.getElementsByTagNameNS(W, "p")).length && !inTextBox(p)) paras.push(await this.para(p));
        cells.push({
          paras,
          span: num(val(kid(tcPr, "gridSpan"))) ?? 1,
          fill: fill && /^[0-9a-f]{6}$/i.test(fill) ? [parseInt(fill.slice(0, 2), 16) / 255, parseInt(fill.slice(2, 4), 16) / 255, parseInt(fill.slice(4, 6), 16) / 255] : undefined,
        });
      }
      rows.push(cells);
    }
    return { kind: "table", grid, rows, borders: borders ?? false };
  }

  // --- drawing

  newPage() {
    this.page = this.pdf.addPage([this.pageW, this.pageH]);
    this.y = this.margin.top;
  }

  private get atTop() {
    return this.y <= this.margin.top + 0.01;
  }

  private drawLine(line: Line, left: number, top: number) {
    const { rgb } = this.lib;
    const baseY = this.pageH - (top + line.base);
    let run: { text: string; x: number; st: TextStyle; end: number } | null = null;
    const flush = () => {
      if (!run) return;
      const { text, x, st } = run;
      if (text.trim()) this.page.drawText(text, { x: left + x, y: baseY, size: st.size, font: st.font, color: rgb(...st.color) });
      run = null;
    };
    for (const it of line.items) {
      const t = it.tok;
      if (t.kind === "image") {
        flush();
        this.page.drawImage(t.img, { x: left + it.x, y: baseY, width: it.w, height: it.h! });
        continue;
      }
      if (t.kind !== "text" && t.kind !== "tab") continue;
      if (t.kind === "text") {
        if (run && run.st === t.st && Math.abs(run.end - it.x) < 0.01 && it.w === t.w) {
          run.text += t.text;
          run.end = it.x + it.w;
        } else {
          flush();
          run = { text: t.text, x: it.x, st: t.st, end: it.x + it.w };
        }
      } else flush();
      const { st } = t;
      const color = rgb(...st.color);
      if (st.u) this.page.drawLine({ start: { x: left + it.x, y: baseY - st.size * 0.12 }, end: { x: left + it.x + it.w, y: baseY - st.size * 0.12 }, thickness: st.size * 0.05, color });
      if (st.strike && t.kind === "text")
        this.page.drawLine({ start: { x: left + it.x, y: baseY + st.size * 0.3 }, end: { x: left + it.x + it.w, y: baseY + st.size * 0.3 }, thickness: st.size * 0.05, color });
    }
    flush();
  }

  drawPara(para: Para) {
    const limit = this.pageH - this.margin.bottom;
    if (para.p.pageBreakBefore && !this.atTop) this.newPage();
    if (!this.atTop) this.y += para.p.before ?? 0;
    for (const line of layoutPara(para, this.contentW)) {
      if (line.page) {
        this.newPage();
        continue;
      }
      if (this.y + line.h > limit && !this.atTop) this.newPage();
      this.drawLine(line, this.margin.left, this.y);
      this.y += line.h;
    }
    this.y += para.p.after ?? 0;
    if (para.breakAfter) this.newPage();
  }

  drawTable(t: Table) {
    const { rgb } = this.lib;
    const cols = Math.max(t.grid.length, ...t.rows.map((r) => r.reduce((n, c) => n + c.span, 0)));
    let grid = t.grid.length >= cols && t.grid.every((w) => w > 0) ? t.grid.slice(0, cols) : Array(cols).fill(this.contentW / cols);
    const total = grid.reduce((a, b) => a + b, 0);
    if (total > this.contentW) grid = grid.map((w) => (w * this.contentW) / total);
    const limit = this.pageH - this.margin.bottom;

    for (const row of t.rows) {
      let col = 0;
      const laid = row.map((cell) => {
        const x = grid.slice(0, col).reduce((a, b) => a + b, 0);
        const w = grid.slice(col, col + cell.span).reduce((a, b) => a + b, 0);
        col += cell.span;
        const parts = cell.paras.map((p, i) => ({ p, lines: layoutPara(p, w - 2 * PAD).filter((l) => !l.page), first: i === 0 }));
        const h = parts.reduce((n, { p, lines, first }) => n + (first ? 0 : (p.p.before ?? 0)) + lines.reduce((m, l) => m + l.h, 0) + (p.p.after ?? 0), 0);
        return { cell, x, w, parts, h };
      });
      const rowH = Math.max(14, ...laid.map((c) => c.h + 2));
      if (this.y + rowH > limit && !this.atTop) this.newPage();
      const top = this.y;
      for (const c of laid) {
        const x = this.margin.left + c.x;
        if (c.cell.fill) this.page.drawRectangle({ x, y: this.pageH - top - rowH, width: c.w, height: rowH, color: rgb(...c.cell.fill) });
        let y = top + 1;
        for (const { p, lines, first } of c.parts) {
          if (!first) y += p.p.before ?? 0;
          for (const l of lines) {
            this.drawLine(l, x + PAD, y);
            y += l.h;
          }
          y += p.p.after ?? 0;
        }
        if (t.borders) this.page.drawRectangle({ x, y: this.pageH - top - rowH, width: c.w, height: rowH, borderColor: rgb(0, 0, 0), borderWidth: 0.5 });
      }
      this.y = top + rowH;
    }
    this.y += 6;
  }
}

function inTextBox(el: Element) {
  for (let p = el.parentElement; p; p = p.parentElement) if (p.localName === "txbxContent") return true;
  return false;
}

/** A PDF of a .docx file, and its number of pages. Throws if it isn't a readable Word document. */
export async function docxToPdf(file: Blob): Promise<{ blob: Blob; pages: number }> {
  const files = new Map(readZip(await file.arrayBuffer()).map((e) => [e.name, e.read]));
  const xml = async (name: string) => {
    const get = files.get(name);
    if (!get) return null;
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(await get()), "application/xml");
    return doc.getElementsByTagName("parsererror").length ? null : doc;
  };
  const doc = await xml("word/document.xml");
  const body = doc?.getElementsByTagNameNS(W, "body")[0];
  if (!body) throw new Error("not a Word document");

  const lib = await import("pdf-lib");
  const pdf = await lib.PDFDocument.create();
  const theme = readTheme(await xml("word/theme/theme1.xml"));
  const c = new Converter(lib, pdf, files, readStyles(await xml("word/styles.xml"), theme), readNumbering(await xml("word/numbering.xml")), readRels(await xml("word/_rels/document.xml.rels")), theme);

  // Paper size and margins from the document's last section.
  const sect = kid(body, "sectPr");
  const size = kid(sect, "pgSz");
  const mar = kid(sect, "pgMar");
  c.pageW = twips(attr(size, "w")) ?? c.pageW;
  c.pageH = twips(attr(size, "h")) ?? c.pageH;
  c.margin = {
    top: Math.abs(twips(attr(mar, "top")) ?? 72),
    right: twips(attr(mar, "right")) ?? 72,
    bottom: Math.abs(twips(attr(mar, "bottom")) ?? 72),
    left: twips(attr(mar, "left")) ?? 72,
  };
  if (c.contentW < 72) c.margin.left = c.margin.right = 36;

  const blocks: Block[] = [];
  const walk = async (parent: Element) => {
    for (const el of Array.from(parent.children)) {
      if (el.namespaceURI !== W) continue;
      if (el.localName === "p") blocks.push(await c.para(el));
      else if (el.localName === "tbl") blocks.push(await c.table(el));
      else if (el.localName === "sdt") await walk(kid(el, "sdtContent") ?? el);
    }
  };
  await walk(body);

  c.newPage();
  blocks.forEach((b, i) => {
    // A section break on the last paragraph doesn't add an empty page.
    if (b.kind === "para") c.drawPara(i === blocks.length - 1 ? { ...b, breakAfter: false } : b);
    else c.drawTable(b);
  });
  const bytes = await pdf.save();
  return { blob: new Blob([bytes as BlobPart], { type: "application/pdf" }), pages: pdf.getPageCount() };
}
