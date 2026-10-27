// Turns plain text into handwritten-looking A4 pages drawn on <canvas>.
// Each letter is drawn on its own with a small random tilt, bounce and size change,
// and each line drifts slightly. A seeded random generator keeps results stable
// until the user asks for a new variation.
// Text is parsed into blocks (parse.ts), drawn onto a transparent ink layer per page,
// then composited onto paper and finished with the chosen look.

import { parseText, type Block, type Run, type Sym } from "./parse";
import { pageHand, type PageHand } from "./pageHand";
import type { Identity } from "./prefs";

export const PAGE_W = 1240; // A4 at 150 dpi
export const PAGE_H = 1754;

const MARGIN_L = 140;
const MARGIN_R = PAGE_W - 100;
const MARGIN_T = 150;
const MARGIN_B = PAGE_H - 120;
// Answer-sheet box, traced by hand on each page.
const BOX_L = 60;
const BOX_R = PAGE_W - 60;
const BOX_T = 60;
const BOX_B = PAGE_H - 90;

export type Paper = "plain" | "box";
export type Look = "print" | "photo" | "scan";

export interface RenderOptions {
  text: string;
  family: string; // CSS font-family value
  variants?: string[]; // more font-family values of the same handwriting, picked per letter
  scale: number; // per-font size correction
  size: number; // 16-40
  gap: number; // line-height multiplier
  mess: number; // 0-1
  paper: Paper;
  look: Look;
  ink: string;
  seed: number;
  pageNumbers?: boolean;
  questionPerPage?: boolean; // a bare "5." line starts a new page
  underline?: boolean; // underline headings and question lines
  breaker?: boolean; // double rule between questions
  slips?: boolean; // now and then a false start is struck through and rewritten
  frame?: boolean; // straight, printed border (the typed title page), unlike the hand-ruled box paper
}

export function seededRandom(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function blankPage() {
  const c = document.createElement("canvas");
  c.width = PAGE_W;
  c.height = PAGE_H;
  return c;
}

export type TitleInfo = {
  exam: string;
  className: string;
  subject: string;
  subjectCode: string;
  date: string; // yyyy-mm-dd from <input type="date">
  session: string;
};

// Cover sheet as markup, so renderPages writes it in the same hand; totalPages counts the answer pages only.
export function titlePageText(t: TitleInfo, who: Identity, totalPages: number): string {
  const [y, m, d] = t.date.split("-");
  const day = t.date ? new Date(+y, +m - 1, +d).toLocaleDateString("en-US", { weekday: "long" }) : "";
  const rows: [string, string][] = [
    ["Register No", who.regNo],
    ["Name", who.name],
    ["Class", t.className],
    ["Subject", t.subject],
    ...(t.subjectCode ? [["Subject Code", t.subjectCode] as [string, string]] : []),
    ["Date", t.date ? `${d}.${m}.${y} (${t.session})` : ""],
    ["Day", day],
    ["Total No. of Pages", String(totalPages)],
  ];
  const up = (s: string) => s.toUpperCase();
  return [
    `::center **${up(who.university)}**`,
    ...(who.department ? [`::center **${up(who.department)}**`] : []),
    `::center **${up(t.exam)}**`,
    "",
    ...rows.flatMap(([label, value]) => [`**${up(label)}** : ${value}`, ""]),
  ].join("\n");
}

/** Fits a picture of the user's own cover sheet onto a white A4 page. */
export function coverPage(src: CanvasImageSource & { width: number; height: number }): HTMLCanvasElement {
  const c = blankPage();
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  const k = Math.min(PAGE_W / src.width, PAGE_H / src.height);
  const w = src.width * k;
  const h = src.height * k;
  g.drawImage(src, (PAGE_W - w) / 2, (PAGE_H - h) / 2, w, h);
  return c;
}

let noiseTile: HTMLCanvasElement | null = null;
function noisePattern(ctx: CanvasRenderingContext2D) {
  if (!noiseTile) {
    noiseTile = document.createElement("canvas");
    noiseTile.width = noiseTile.height = 256;
    const g = noiseTile.getContext("2d")!;
    const r = seededRandom(42);
    const img = g.createImageData(256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 120 + r() * 100;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = r() * 14;
    }
    g.putImageData(img, 0, 0);
  }
  return ctx.createPattern(noiseTile, "repeat")!;
}

// Sparse dust and toner specks for the scan look, generated once and tiled.
let speckTile: HTMLCanvasElement | null = null;
function speckPattern(ctx: CanvasRenderingContext2D) {
  if (!speckTile) {
    speckTile = document.createElement("canvas");
    speckTile.width = speckTile.height = 512;
    const g = speckTile.getContext("2d")!;
    const r = seededRandom(99);
    g.fillStyle = g.strokeStyle = "#222";
    for (let i = 0; i < 220; i++) {
      g.globalAlpha = 0.12 + r() * 0.45;
      g.beginPath();
      g.arc(r() * 512, r() * 512, 0.4 + r() * r() * 1.8, 0, Math.PI * 2);
      g.fill();
    }
    g.lineWidth = 0.8;
    for (let i = 0; i < 3; i++) {
      const sx = r() * 512;
      const sy = r() * 512;
      g.globalAlpha = 0.12 + r() * 0.12;
      g.beginPath();
      g.moveTo(sx, sy);
      g.quadraticCurveTo(sx + r() * 20, sy + r() * 20, sx + (r() - 0.5) * 30, sy + r() * 25);
      g.stroke();
    }
  }
  return ctx.createPattern(speckTile, "repeat")!;
}

function drawPaper(g: CanvasRenderingContext2D) {
  g.fillStyle = "#fdfdfb";
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  g.fillStyle = noisePattern(g);
  g.fillRect(0, 0, PAGE_W, PAGE_H);
}

function photoFinish(g: CanvasRenderingContext2D, r: () => number) {
  g.save();
  g.globalCompositeOperation = "multiply";
  g.fillStyle = "rgb(240,224,192)";
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  const lx = PAGE_W * (0.25 + r() * 0.5);
  const glow = g.createRadialGradient(lx, PAGE_H * 0.35, PAGE_H * 0.15, PAGE_W / 2, PAGE_H / 2, PAGE_H * 0.85);
  glow.addColorStop(0, "rgb(255,255,255)");
  glow.addColorStop(1, "rgb(115,105,90)");
  g.fillStyle = glow;
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  const shade = g.createLinearGradient(0, 0, PAGE_W, PAGE_H);
  shade.addColorStop(0, "rgb(255,255,255)");
  shade.addColorStop(1, "rgb(215,210,200)");
  g.fillStyle = shade;
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  g.restore();
  g.fillStyle = noisePattern(g);
  for (let i = 0; i < 3; i++) g.fillRect(0, 0, PAGE_W, PAGE_H);
}

const hasFilter = () => typeof CanvasRenderingContext2D !== "undefined" && "filter" in CanvasRenderingContext2D.prototype;

/** Uneven off-white tint, done on the paper before ink goes on. */
function scanTint(g: CanvasRenderingContext2D, r: () => number) {
  g.save();
  g.globalCompositeOperation = "multiply";
  g.fillStyle = "rgb(242,241,237)";
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  for (let i = 0; i < 3; i++) {
    const cx = r() * PAGE_W;
    const cy = r() * PAGE_H;
    const blot = g.createRadialGradient(cx, cy, 0, cx, cy, PAGE_H * (0.3 + r() * 0.4));
    blot.addColorStop(0, `rgba(205,203,198,${0.25 + r() * 0.25})`);
    blot.addColorStop(1, "rgba(205,203,198,0)");
    g.fillStyle = blot;
    g.fillRect(0, 0, PAGE_W, PAGE_H);
  }
  g.restore();
}

/** Dust, grayscale + mild contrast, a small skew and an optional edge shadow. Returns a new canvas. */
function scanFinish(src: HTMLCanvasElement, r: () => number) {
  const s = src.getContext("2d")!;
  s.save();
  s.globalAlpha = 0.6;
  s.fillStyle = speckPattern(s);
  s.translate(r() * 512, r() * 512);
  s.fillRect(-512, -512, PAGE_W + 512, PAGE_H + 512);
  s.rotate(Math.PI / 2); // second, turned layer hides the tile repeat
  s.fillRect(-PAGE_H, -PAGE_W - 512, PAGE_H * 2, PAGE_W * 2);
  s.restore();

  const c = blankPage();
  const g = c.getContext("2d")!;
  g.fillStyle = "rgb(236,236,234)"; // scanner lid showing in the corners
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  g.save();
  g.translate(PAGE_W / 2, PAGE_H / 2);
  g.rotate(((r() < 0.5 ? -1 : 1) * (0.2 + r() * 0.3) * Math.PI) / 180);
  g.translate(-PAGE_W / 2, -PAGE_H / 2);
  if (hasFilter()) g.filter = "grayscale(1) contrast(1.1) brightness(0.98)";
  g.drawImage(src, 0, 0);
  g.restore();
  if (!hasFilter()) {
    // Older Safari: no canvas filters, so drop the color with a blend mode instead.
    g.globalCompositeOperation = "saturation";
    g.fillStyle = "#808080";
    g.fillRect(0, 0, PAGE_W, PAGE_H);
    g.globalCompositeOperation = "source-over";
  }
  if (r() < 0.6) {
    const left = r() < 0.5;
    const w = 25 + r() * 50;
    const band = g.createLinearGradient(left ? 0 : PAGE_W, 0, left ? w : PAGE_W - w, 0);
    band.addColorStop(0, `rgba(0,0,0,${0.12 + r() * 0.1})`);
    band.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = band;
    g.fillRect(left ? 0 : PAGE_W - w, 0, w, PAGE_H);
  }
  return c;
}

type Mark = Sym | "star";
type Tok = { space: number } | { word: string; bold: boolean; v?: "sub" | "sup"; sym?: Sym };

function tokens(runs: Run[], bold = false): Tok[] {
  const out: Tok[] = [];
  for (const run of runs) {
    if (run.sym) {
      out.push({ word: run.text, bold: bold || run.bold, sym: run.sym });
      continue;
    }
    for (const t of run.text.split(/(\s+)/)) {
      if (t) out.push(/^\s+$/.test(t) ? { space: t.length } : { word: t, bold: bold || run.bold, v: run.v });
    }
  }
  return out;
}

export async function renderPages(o: RenderOptions): Promise<HTMLCanvasElement[]> {
  const base = o.size * 1.7;
  const px = Math.round(base * o.scale);
  const lh = Math.round(base * o.gap);
  let m = o.mess; // grows on later pages as the hand tires
  const r = seededRandom(o.seed);
  const fams = [o.family, ...(o.variants ?? [])];

  try {
    await Promise.all(fams.map((f) => document.fonts.load(`${px}px ${f}`)));
  } catch {
    // fall back to whatever the browser has
  }

  const blocks = parseText(o.text);
  const imgs = new Map<string, HTMLImageElement | null>(); // null = couldn't decode, skipped
  await Promise.all(
    blocks.map(async (b) => {
      if (b.type !== "image" || imgs.has(b.src)) return;
      const im = new Image();
      im.src = b.src;
      imgs.set(b.src, im);
      try {
        await im.decode();
      } catch {
        imgs.set(b.src, null);
      }
    })
  );

  // Ink is drawn on transparent per-page layers; paper and looks are applied at the end.
  const inks: HTMLCanvasElement[] = [];
  let ctx!: CanvasRenderingContext2D;
  let y = 0;
  let x = 0;
  let x0 = 0;
  let slope = 0;
  let driftA = 0; // slow baseline wave along a line
  let driftPh = 0;
  let pageSlope = 0; // a writer's lines lean the same way across one page
  let creep = 0; // left margin drifts in or out down the page
  let dirty = false; // anything drawn on the current page yet
  let hand!: PageHand; // this page's sitting: size, slant, spacing, ink, margins
  let bottom = MARGIN_B; // where this page's writing stops
  let lineEnd = MARGIN_R; // where this line wraps; real lines end unevenly
  const firstY = MARGIN_T + lh - lh * 0.14;

  const newPage = () => {
    const c = blankPage();
    ctx = c.getContext("2d")!;
    inks.push(c);
    hand = pageHand(r, o.mess, inks.length - 1);
    m = hand.mess;
    y = firstY + hand.top * lh;
    bottom = MARGIN_B - hand.bottom * lh;
    dirty = false;
    pageSlope = (r() - 0.5) * 0.008 * m;
    creep = (r() - 0.3) * 40 * m;
    if (o.paper === "box") traceBox();
    if (o.frame) {
      ctx.save();
      ctx.lineWidth = 2;
      ctx.strokeStyle = o.ink;
      ctx.strokeRect(BOX_L, BOX_T, BOX_R - BOX_L, BOX_B - BOX_T);
      ctx.restore();
    }
  };
  const startLine = (indent = 0) => {
    x = x0 = MARGIN_L + hand.left + indent + (r() - 0.5) * 10 * m + creep * ((y - firstY) / (MARGIN_B - firstY));
    lineEnd = MARGIN_R + r() * Math.min(30, px * 0.5) * m;
    slope = pageSlope + (r() - 0.5) * 0.01 * m;
    driftA = r() * 0.05 * m;
    driftPh = r() * Math.PI * 2;
  };
  let ul = 0; // font size of the block being underlined, 0 = off
  const nextLine = (indent = 0) => {
    if (ul && x > x0) inkLine(x0, baseY(x0) + ul * 0.18, x, baseY(x) + ul * 0.18);
    y += lh * hand.gap * (1 + (r() - 0.5) * 0.08 * m);
    startLine(indent);
  };
  const indent = (d: number) => {
    x0 += d;
    x = x0;
  };
  // Pages are made lazily so a trailing line break never leaves an empty page.
  const ensure = () => {
    if (y > bottom) newPage();
    dirty = true;
  };
  const baseY = (xx: number) => y + slope * (xx - x0) + driftA * px * Math.sin(xx / (px * 5) + driftPh);
  const setFont = (p: number) => {
    ctx.font = `${p * hand.size}px ${o.family}, cursive`;
    ctx.fillStyle = ctx.strokeStyle = o.ink;
  };
  const subSize = (p: number) => Math.round(p * 0.62);
  const spaceW = (p: number) => {
    setFont(p);
    return ctx.measureText(" ").width;
  };
  const markW = (s: Mark, p: number) => p * (s === "arrow" ? 0.95 : s === "xor" ? 0.75 : 0.5);

  const drawWord = (word: string, p: number, bold: boolean, dy = 0, blobs = true) => {
    ensure();
    setFont(p);
    const pressure = 1 - r() * 0.12 * m; // uneven ink density per word
    if (blobs && r() < 0.4 * m) {
      // Ballpoint pen-down blob at the start of a word.
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.ellipse(x + p * 0.04, baseY(x) + dy - p * (0.05 + r() * 0.3), Math.max(1.2, p * 0.03), Math.max(1, p * 0.022), r() * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    for (let i = 0; i < word.length; i++) {
      const off = ctx.measureText(word.slice(0, i)).width;
      const cx = x + off + (r() - 0.5) * p * 0.04 * m;
      const cy = baseY(x + off) + dy + (r() - 0.5) * p * 0.08 * m;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.transform(1, 0, -hand.skew, 1, 0, 0); // lean the top of the letter forward
      ctx.rotate((r() - 0.5) * 0.14 * m);
      const s = 1 + (r() - 0.5) * 0.09 * m;
      ctx.scale(s, s);
      ctx.globalAlpha = ((o.look === "photo" ? 0.86 : 0.93) + r() * 0.07) * pressure * hand.ink;
      if (fams.length > 1) ctx.font = `${p * hand.size}px ${fams[Math.floor(r() * fams.length)]}, cursive`;
      ctx.fillText(word[i], 0, 0);
      if (bold) {
        ctx.lineWidth = Math.max(1, p * 0.04);
        ctx.strokeText(word[i], 0, 0);
      }
      ctx.restore();
    }
    return ctx.measureText(word).width;
  };

  const pen = (x1: number, y1: number, x2: number, y2: number) => {
    const bend = (r() - 0.5) * 3 * (0.4 + m);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo((x1 + x2) / 2 + bend * 0.3, (y1 + y2) / 2 + bend, x2, y2);
    ctx.stroke();
  };

  /** Freehand ruled line: a gentle wander every ~120px instead of a single bend, like a pen dragged without a ruler. */
  const inkLine = (x1: number, y1: number, x2: number, y2: number) => {
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const n = Math.max(2, Math.round(len / 120));
    const nx = -(y2 - y1) / len;
    const ny = (x2 - x1) / len;
    const pts: [number, number][] = [];
    let off = 0;
    for (let i = 0; i <= n; i++) {
      off = i === 0 || i === n ? (r() - 0.5) * 2 : off * 0.6 + (r() - 0.5) * 4 * (0.4 + m);
      pts.push([x1 + ((x2 - x1) * i) / n + nx * off, y1 + ((y2 - y1) * i) / n + ny * off]);
    }
    ctx.save();
    ctx.strokeStyle = o.ink;
    ctx.lineWidth = Math.max(1.5, px * 0.045);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalAlpha = (0.88 + r() * 0.07) * hand.ink;
    ctx.beginPath();
    ctx.moveTo(...pts[0]);
    for (let i = 1; i < n; i++) ctx.quadraticCurveTo(...pts[i], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    ctx.lineTo(...pts[n]);
    ctx.stroke();
    ctx.restore();
  };

  /** Answer-sheet border, one stroke per side; corners jitter and strokes overshoot like a hand-ruled box. */
  function traceBox() {
    const j = () => (r() - 0.5) * 6;
    const c = [
      [BOX_L + j(), BOX_T + j()],
      [BOX_R + j(), BOX_T + j()],
      [BOX_R + j(), BOX_B + j()],
      [BOX_L + j(), BOX_B + j()],
    ];
    for (let k = 0; k < 4; k++) {
      const [ax, ay] = c[k];
      const [bx, by] = c[(k + 1) % 4];
      const len = Math.hypot(bx - ax, by - ay);
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      const o1 = r() * 6;
      const o2 = r() * 8;
      inkLine(ax - ux * o1, ay - uy * o1, bx + ux * o2, by + uy * o2);
    }
  }

  /** Question breaker: a double rule across the current line, joining the box sides when there is a box. */
  const breaker = () => {
    ensure();
    const by = y - px * 0.3;
    const [l, rr] = o.paper === "box" ? [BOX_L, BOX_R] : [MARGIN_L, MARGIN_R];
    for (const d of [-5, 5]) inkLine(l + (r() - 0.5) * 4, by + d + (r() - 0.5) * 3, rr + (r() - 0.5) * 4, by + d + (r() - 0.5) * 3);
  };

  /** Hand-drawn symbol at x; returns its advance width. */
  const drawMark = (s: Mark, p: number) => {
    ensure();
    const w = markW(s, p);
    const j = () => (r() - 0.5) * p * 0.04 * (0.5 + m);
    const cx = x + w / 2;
    const cy = baseY(cx) - p * 0.2;
    ctx.save();
    ctx.strokeStyle = o.ink;
    ctx.lineWidth = Math.max(1.5, p * 0.045);
    ctx.lineCap = "round";
    ctx.globalAlpha = 0.92;
    if (s === "xor") {
      const rad = p * 0.22;
      ctx.beginPath();
      ctx.ellipse(cx + j(), cy + j(), rad + j(), rad + j(), r(), 0, Math.PI * 2);
      ctx.stroke();
      pen(cx - rad + j(), cy + j(), cx + rad + j(), cy + j());
      pen(cx + j(), cy - rad + j(), cx + j(), cy + rad + j());
    } else if (s === "arrow") {
      const x1 = x + p * 0.1;
      const x2 = x + w - p * 0.1;
      const ay = cy + j();
      pen(x1, cy + j(), x2, ay);
      pen(x2, ay, x2 - p * 0.18 + j(), ay - p * 0.12 + j());
      pen(x2, ay, x2 - p * 0.18 + j(), ay + p * 0.12 + j());
    } else {
      const rad = p * 0.15;
      for (let k = 0; k < 3; k++) {
        const a = (k * Math.PI) / 3 + Math.PI / 2 + j() * 0.05;
        pen(cx + Math.cos(a) * rad + j(), cy + Math.sin(a) * rad, cx - Math.cos(a) * rad, cy - Math.sin(a) * rad + j());
      }
    }
    ctx.restore();
    return w;
  };

  const tokW = (tk: Exclude<Tok, { space: number }>, p: number) => {
    if (tk.sym) return markW(tk.sym, p);
    setFont(tk.v ? subSize(p) : p);
    return ctx.measureText(tk.word).width;
  };
  const drawTok = (tk: Exclude<Tok, { space: number }>, p: number) => {
    if (tk.sym) return drawMark(tk.sym, p);
    if (tk.v) return drawWord(tk.word, subSize(p), tk.bold, tk.v === "sub" ? p * 0.2 : -p * 0.4, false);
    return drawWord(tk.word, p, tk.bold);
  };
  const lineW = (toks: Tok[], p: number) =>
    toks.reduce((w, tk) => w + ("space" in tk ? spaceW(p) * tk.space : tokW(tk, p)), 0);

  /** A false start before `word`: its first letters, struck through, if they fit on this line. */
  const slip = (word: string, p: number, bold: boolean, w: number) => {
    const part = word.slice(0, 2 + Math.floor(r() * 2));
    setFont(p);
    const gap = spaceW(p);
    if (x + ctx.measureText(part).width + gap + w > lineEnd) return;
    const x1 = x;
    x += drawWord(part, p, bold, 0, false);
    const mid = (xx: number) => baseY(xx) - p * 0.28;
    inkLine(x1 - 3, mid(x1) + (r() - 0.5) * 4, x + 3, mid(x) + (r() - 0.5) * 4);
    if (r() < 0.4) inkLine(x1 - 2, mid(x1) + 5 + (r() - 0.5) * 4, x + 4, mid(x) - 3 + (r() - 0.5) * 4);
    x += gap;
  };

  /** Lays words out from the current x, wrapping to MARGIN_L + rest. */
  const flow = (toks: Tok[], p: number, rest: number, slips = !!o.slips) => {
    let pending = 0;
    for (const tk of toks) {
      if ("space" in tk) {
        pending += tk.space;
        continue;
      }
      const w = tokW(tk, p);
      const sw = spaceW(p) * pending * hand.space * (1 + (r() - 0.5) * 0.6 * m);
      // Only break at spaces, so "k_1," or "**bold**," never splits from its neighbour.
      if (x > x0 && pending && x + sw + w > lineEnd) nextLine(rest);
      else x += sw;
      // About one slip a page at default messiness.
      if (slips && !tk.sym && !tk.v && /^[a-z]{4,}/i.test(tk.word) && r() < 0.008 * m) slip(tk.word, p, tk.bold, w);

      if (!tk.sym && !tk.v && w > MARGIN_R - MARGIN_L - rest) {
        // A single word wider than the line: break it across lines.
        let chunk = "";
        for (const ch of tk.word) {
          setFont(p);
          if (chunk && x + ctx.measureText(chunk + ch).width > MARGIN_R) {
            drawWord(chunk, p, tk.bold);
            nextLine(rest);
            chunk = "";
          }
          chunk += ch;
        }
        x += drawWord(chunk, p, tk.bold);
      } else {
        x += drawTok(tk, p) * (1 + (r() - 0.5) * 0.04 * m);
      }
      pending = 0;
    }
  };

  /** flow, underlining each wrapped line when `on`. */
  const ulFlow = (toks: Tok[], p: number, rest: number, on: boolean, slips = false) => {
    ul = on ? p : 0;
    flow(toks, p, rest, slips && !on); // headings and underlined questions are copied carefully
    if (ul && x > x0) inkLine(x0, baseY(x0) + ul * 0.18, x, baseY(x) + ul * 0.18);
    ul = 0;
  };

  /** Greedy wrap without drawing, for table cells. */
  const wrap = (toks: Tok[], p: number, maxW: number) => {
    const lines: Tok[][] = [[]];
    let w = 0;
    let pending = 0;
    for (const tk of toks) {
      if ("space" in tk) {
        pending += tk.space;
        continue;
      }
      const tw = tokW(tk, p);
      const sw = w ? spaceW(p) * pending : 0;
      const cur = lines[lines.length - 1];
      if (sw && w + sw + tw > maxW) {
        lines.push([tk]);
        w = tw;
      } else {
        if (sw) cur.push({ space: pending });
        cur.push(tk);
        w += sw + tw;
      }
      pending = 0;
    }
    return lines;
  };

  const drawTable = (b: Extract<Block, { type: "table" }>) => {
    const p = Math.round(px * 0.9);
    const cols = Math.max(...b.rows.map((row) => row.length));
    const pad = p * 0.35;
    const left = MARGIN_L + px * 0.2;
    const W = MARGIN_R - left - px * 0.2;
    const nat = new Array<number>(cols).fill(p * 2);
    b.rows.forEach((row) => row.forEach((cell, c) => (nat[c] = Math.max(nat[c], lineW(tokens(cell), p) + pad * 2))));
    const sum = nat.reduce((a, n) => a + n, 0);
    const widths = nat.map((n) => (n / sum) * W);
    const colX = widths.reduce((xs, w) => [...xs, xs[xs.length - 1] + w], [left]);
    const lineH = p * 1.2;
    const over = () => 2 + r() * 5; // ruled lines overshoot their corners

    const rule = (top: number, rowEdges: number[], headerAt: number) => {
      ctx.save();
      ctx.strokeStyle = o.ink;
      ctx.lineWidth = Math.max(1.5, p * 0.04);
      ctx.lineCap = "round";
      ctx.globalAlpha = 0.9;
      for (const ey of rowEdges) pen(left - over(), ey + (r() - 0.5) * 3, colX[cols] + over(), ey + (r() - 0.5) * 3);
      if (headerAt >= 0) pen(left - over(), headerAt + 4, colX[cols] + over(), headerAt + 4 + (r() - 0.5) * 3);
      const bottom = rowEdges[rowEdges.length - 1];
      for (const cx of colX) pen(cx + (r() - 0.5) * 3, top - over(), cx + (r() - 0.5) * 4, bottom + over());
      ctx.restore();
    };

    ensure();
    let top = y - lh * 0.7;
    let edges = [top];
    let headerAt = -1;
    b.rows.forEach((row, ri) => {
      const cells = Array.from({ length: cols }, (_, c) => wrap(tokens(row[c] ?? [], b.header && ri === 0), p, widths[c] - pad * 2));
      const rowH = Math.max(...cells.map((ls) => ls.length)) * lineH + pad * 2;
      if (top + rowH > bottom + lh * 0.14 && edges.length > 1) {
        rule(edges[0], edges, headerAt);
        newPage();
        dirty = true;
        top = y - lh * 0.7;
        edges = [top];
        headerAt = -1;
      }
      cells.forEach((ls, c) => {
        ls.forEach((toks, li) => {
          y = top + pad + p * 0.85 + li * lineH;
          x = x0 = colX[c] + (widths[c] - lineW(toks, p)) / 2 + (r() - 0.5) * 4 * m;
          slope = (r() - 0.5) * 0.006 * m;
          driftA = 0;
          let pending = 0;
          for (const tk of toks) {
            if ("space" in tk) pending += tk.space;
            else {
              x += spaceW(p) * pending; // move before drawing, or the word lands where the space should be
              x += drawTok(tk, p);
              pending = 0;
            }
          }
        });
      });
      top += rowH;
      edges.push(top);
      if (b.header && ri === 0) headerAt = top;
    });
    rule(edges[0], edges, headerAt);
    y = top + lh * 1.05;
    startLine();
  };

  newPage();
  startLine();

  const sepSpace = lh * 0.35;
  let seenQuestion = false;
  let asked = false; // an answer is open, so the breaker is still owed
  // The breaker closes an answer: drawn before the next question, a section line, a page break or the end.
  const closeAnswer = () => {
    if (o.breaker && asked && dirty && y <= bottom) {
      breaker();
      nextLine();
    }
    asked = false;
  };
  const isQuestionStart = (b: Block) => (b.type === "numbered" && !b.runs.length) || b.type === "center" || b.type === "pagebreak";
  const afterSection = (i: number) => {
    while (--i >= 0 && blocks[i].type === "blank");
    return i >= 0 && blocks[i].type === "center";
  };
  /** Index of the bare question number right after a section line, or -1. */
  const questionAfter = (i: number) => {
    while (++i < blocks.length && blocks[i].type === "blank");
    const b = blocks[i];
    return b && b.type === "numbered" && !b.runs.length ? i : -1;
  };
  /** Rough written-line count of the answer after a bare question number; titles don't count. */
  const answerLines = (from: number) => {
    let n = 0;
    for (let j = from + 1; j < blocks.length && !isQuestionStart(blocks[j]); j++) {
      const b = blocks[j];
      if (b.type === "table" || b.type === "image") n += 5;
      else if ("runs" in b && b.type !== "heading" && b.type !== "section")
        n += Math.max(1, Math.ceil(lineW(tokens(b.runs), px) / (MARGIN_R - MARGIN_L)));
    }
    return n;
  };
  blocks.forEach((b, bi) => {
    const end = () => {
      if (bi < blocks.length - 1) nextLine();
    };
    switch (b.type) {
      case "blank":
        return end();
      case "pagebreak":
        closeAnswer();
        if (dirty) newPage();
        return startLine();
      case "table":
        return drawTable(b);
      case "image": {
        const im = imgs.get(b.src);
        if (!im) return end();
        // Fill the writing width (small pastes are scaled up), but never taller than a page.
        const k = Math.min((MARGIN_R - MARGIN_L) / im.naturalWidth, (MARGIN_B - firstY) / im.naturalHeight);
        const w = Math.round(im.naturalWidth * k);
        const h = Math.round(im.naturalHeight * k);
        if (y > bottom || (dirty && y - lh * 0.7 + h > bottom)) newPage();
        dirty = true;
        const top = y - lh * 0.7;
        ctx.drawImage(inkImage(im, w, h, o.ink, r, m), (MARGIN_L + MARGIN_R - w) / 2 + (r() - 0.5) * 10 * m, top);
        y = top + h + lh * 1.05;
        return startLine();
      }
      case "heading":
        ulFlow(tokens(b.runs, true), Math.round(px * 1.1), 0, !!o.underline);
        return end();
      case "section":
        ulFlow(tokens(b.runs), Math.round(px * 1.05), 0, !!o.underline);
        return end();
      case "paragraph":
        indent(px * 2.4);
        flow(tokens(b.runs), px, 0);
        return end();
      case "numbered":
        closeAnswer();
        // Short answers (4 lines or fewer) share a page; longer ones start a fresh page,
        // unless a section line sits just above, which stays with its first question.
        if (!b.runs.length && o.questionPerPage && seenQuestion && dirty && answerLines(bi) > 4 && !afterSection(bi)) {
          newPage();
          startLine();
        }
        if (!b.runs.length) seenQuestion = true;
        asked = true;
        ulFlow([{ word: b.label, bold: false }, { space: 1 }, ...tokens(b.runs)], px, px * 0.9, !!o.underline && b.runs.length > 0, !!o.slips);
        return end();
      case "subitem":
        indent(px * 2.2);
        flow([{ word: b.label, bold: false }, { space: 1 }, ...tokens(b.runs)], px, px * 1.0);
        return end();
      case "bullet":
      case "arrowbullet":
        indent(px * 0.15);
        x += drawMark(b.type === "bullet" ? "star" : "arrow", px) + px * 0.25;
        flow(tokens(b.runs), px, x - MARGIN_L);
        return end();
      case "center":
      case "formula": {
        if (b.type === "center") {
          closeAnswer();
          // A section opening on a long question moves to the new page with it.
          const q = questionAfter(bi);
          if (o.questionPerPage && seenQuestion && dirty && q >= 0 && answerLines(q) > 4) {
            newPage();
            startLine();
          }
        }
        const toks = tokens(b.runs);
        const w = lineW(toks, px);
        if (b.type === "center" && dirty) y += sepSpace;
        if (w < MARGIN_R - MARGIN_L) x = x0 = (MARGIN_L + MARGIN_R - w) / 2 + (r() - 0.5) * 20 * m;
        flow(toks, px, 0, false);
        if (b.type === "center") y += sepSpace;
        return end();
      }
      default:
        flow(tokens(b.runs), px, 0);
        return end();
    }
  });
  if (o.breaker && asked) {
    nextLine();
    if (y <= bottom) breaker();
  }

  if (o.pageNumbers) {
    // Written in the same hand, a little off-centre and tilted.
    inks.forEach((ink, i) => {
      const g = ink.getContext("2d")!;
      g.save();
      g.font = `${Math.round(px * 0.85)}px ${o.family}, cursive`;
      g.fillStyle = o.ink;
      g.textAlign = "center";
      g.globalAlpha = 0.92;
      g.translate(PAGE_W / 2 + (r() - 0.5) * 40 * m, PAGE_H - 42 + (r() - 0.5) * 10 * m);
      g.rotate((r() - 0.5) * 0.15 * m);
      g.fillText(String(i + 1), 0, 0);
      g.restore();
    });
  }

  return inks.map((ink) => {
    const c = blankPage();
    const g = c.getContext("2d")!;
    drawPaper(g);
    if (o.look === "scan") scanTint(g, r);
    g.drawImage(ink, 0, 0);
    if (o.look === "photo") photoFinish(g, r);
    return o.look === "scan" ? scanFinish(c, r) : c;
  });
}

/**
 * Redraws a picture as if traced in the pen's ink: dark pixels become ink, pale fills drop out,
 * thin lines get a pen's width, straight lines wobble and ink pressure varies across the picture.
 */
function inkImage(im: HTMLImageElement, w: number, h: number, ink: string, r: () => number, m: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.drawImage(im, 0, 0, w, h);
  const src = g.getImageData(0, 0, w, h).data;
  const ink0 = new Float32Array(w * h);
  for (let i = 0; i < ink0.length; i++) {
    const dark = 255 - (src[i * 4] * 0.3 + src[i * 4 + 1] * 0.59 + src[i * 4 + 2] * 0.11);
    ink0[i] = Math.max(0, Math.min(1, ((dark - 60) / 120) * (src[i * 4 + 3] / 255)));
  }
  // Two waves per axis with random phases: slow bends plus a faster tremor.
  const amp = 1.2 + 2.2 * m;
  const ph = Array.from({ length: 8 }, () => r() * Math.PI * 2);
  const L1 = 90 + r() * 60;
  const L2 = 28 + r() * 14;
  const dx = (x: number, y: number) => amp * (Math.sin(y / L1 + ph[0]) + 0.35 * Math.sin(y / L2 + x / 170 + ph[1]));
  const dy = (x: number, y: number) => amp * (Math.sin(x / L1 + ph[2]) + 0.35 * Math.sin(x / L2 + y / 170 + ph[3]));
  const pressure = (x: number, y: number) => 0.82 + 0.18 * Math.sin(x / 140 + ph[4]) * Math.sin(y / 110 + ph[5]);
  const at = (x: number, y: number) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    return xi < 0 || yi < 0 || xi >= w || yi >= h ? 0 : ink0[yi * w + xi];
  };
  const out = g.createImageData(w, h);
  const p = out.data;
  const [R, G, B] = [1, 3, 5].map((i) => parseInt(ink.slice(i, i + 2), 16));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = x + dx(x, y);
      const sy = y + dy(x, y);
      // Max over a small cross thickens hairlines to a ballpoint stroke.
      const v = Math.max(at(sx, sy), at(sx + 1, sy), at(sx, sy + 1), at(sx - 1, sy) * 0.6, at(sx, sy - 1) * 0.6);
      const i = (y * w + x) * 4;
      p[i] = R;
      p[i + 1] = G;
      p[i + 2] = B;
      p[i + 3] = v * pressure(x, y) * 240;
    }
  }
  g.putImageData(out, 0, 0);
  return c;
}

// Asks for a file name first (prefilled with `filename`); returns false if the user cancels.
export function downloadBlob(blob: Blob, filename: string): boolean {
  const ext = filename.match(/\.\w+$/)?.[0] ?? "";
  const typed = window.prompt("Save as", filename);
  if (typed === null) return false;
  let name = typed.trim() || filename;
  if (ext && !name.toLowerCase().endsWith(ext.toLowerCase())) name += ext;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export async function pagesToPdf(pages: HTMLCanvasElement[]): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  pages.forEach((c, i) => {
    if (i) doc.addPage();
    doc.addImage(c.toDataURL("image/jpeg", 0.9), "JPEG", 0, 0, 210, 297);
  });
  return doc.output("blob");
}
