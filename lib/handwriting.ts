// Turns plain text into handwritten-looking A4 pages drawn on <canvas>.
// Each letter is drawn on its own; tilt, height and size drift slowly along the line (not letter by letter),
// lines slope and bend, and the finished ink is bent a little so no two copies of a letter match.
// Randomness is seeded per line and per page, so editing one line leaves the rest of the document as it was
// until the user asks for a new variation.
// Text is parsed into blocks (parse.ts), drawn onto a transparent ink layer per page,
// then composited onto paper and finished with the chosen look.

import { parseText, type Block, type Run, type Sym } from "./parse.ts";
import { pageHand, sway, wander, type PageHand } from "./pageHand.ts";
import type { Identity } from "./prefs.ts";
import { pairCode } from "./glyphs.ts";

export const PAGE_W = 1240; // A4 at 150 dpi
export const PAGE_H = 1754;

const MARGIN_L = 95;
const MARGIN_R = PAGE_W - 80;
const MARGIN_T = 185;
const MARGIN_B = PAGE_H - 185;
// Answer-sheet box, ruled in pencil on each page.
const BOX_L = 45;
const BOX_R = PAGE_W - 45;
const BOX_T = 150;
const BOX_B = PAGE_H - 140;

export type Paper = "plain" | "box";
export type Look = "print" | "photo" | "scan" | "phone";

export interface RenderOptions {
  text: string;
  family: string; // CSS font-family value
  variants?: string[]; // more font-family values of the same handwriting, picked per letter
  pairs?: string[]; // joined letter pairs the font draws as one shape, at pairCode()
  scale: number; // per-font size correction
  size: number; // 16-40
  gap: number; // line-height multiplier
  mess: number; // 0-1
  slant?: number; // extra forward lean, measured from the user's own pages
  wordGap?: number; // word spacing in spaces of this font, same source; unset = the app's usual hand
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

/** Frees a scratch canvas's pixels now instead of waiting for garbage collection; phones run out of canvas memory. */
function release(c: HTMLCanvasElement) {
  c.width = c.height = 0;
}

/** Lets typing, clicks and animation run before the next heavy step. Unlike a timer it isn't slowed in a background tab. */
function breathe() {
  return new Promise<void>((done) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      done();
    };
    ch.port2.postMessage(null);
  });
}

/** Pages already composed, keyed by their options, place and ink pixels. One per document being rendered. */
export type PageCache = Map<string, HTMLCanvasElement>;

export type RenderControl = {
  cache?: PageCache; // unchanged pages are handed back instead of being composed again
  cancelled?: () => boolean; // a newer render has replaced this one; give up and return no pages
  first?: number; // compose this page before the others
  onFirst?: (page: HTMLCanvasElement) => void;
  limit?: number; // if the text needs more pages than this, return no pages without composing any
};

/** Two 32-bit hashes of a string, enough to tell pictures apart. */
function hashString(s: string) {
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return `${a >>> 0}.${b >>> 0}.${s.length}`;
}

/** Two 32-bit hashes of a canvas's pixels and where they are, read in bands so a page is never copied whole. */
function pixelHash(c: HTMLCanvasElement) {
  const g = c.getContext("2d")!;
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let top = 0; top < c.height; top += 128) {
    const rows = Math.min(128, c.height - top);
    const px = new Uint32Array(g.getImageData(0, top, c.width, rows).data.buffer);
    const at = top * c.width;
    for (let i = 0; i < px.length; i++) {
      const v = px[i];
      if (!v) continue; // an ink layer is mostly empty
      a = Math.imul(Math.imul(a ^ (at + i), 0x01000193) ^ v, 0x01000193);
      b = Math.imul(Math.imul(b ^ v, 0x5bd1e995) ^ (at + i), 0x5bd1e995);
    }
  }
  return `${a >>> 0}.${b >>> 0}`;
}

let readback: boolean | undefined;
/**
 * Some privacy modes blank or scramble what a canvas reads back. Pages can't be told apart by their pixels
 * then, so nothing is cached.
 */
function readbackWorks() {
  if (readback === undefined) {
    const c = document.createElement("canvas");
    c.width = c.height = 2;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    const want = [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30];
    for (let i = 0; i < 4; i++) {
      g.fillStyle = `rgb(${want[i * 3]},${want[i * 3 + 1]},${want[i * 3 + 2]})`;
      g.fillRect(i % 2, i >> 1, 1, 1);
    }
    const got = g.getImageData(0, 0, 2, 2).data;
    readback = want.every((v, i) => got[Math.floor(i / 3) * 4 + (i % 3)] === v) && [3, 7, 11, 15].every((i) => got[i] === 255);
  }
  return readback;
}

/** Pictures come from pasted data or this site only: a link elsewhere would send a request out and can't be traced. */
export function allowedImage(src: string): boolean {
  if (/^data:image\//i.test(src)) return true;
  if (typeof location === "undefined") return false;
  try {
    const url = new URL(src, location.href);
    return /^https?:$/.test(url.protocol) && url.origin === location.origin;
  } catch {
    return false;
  }
}

/**
 * `forText`: a layer the letters are written on. Browsers draw thousands of turned, slanted letters faster in
 * ordinary memory than on the graphics card, while bending and finishing a page is far faster on the card.
 */
function blankPage(forText = false) {
  const c = document.createElement("canvas");
  c.width = PAGE_W;
  c.height = PAGE_H;
  if (forText) c.getContext("2d", { willReadFrequently: true });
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
  // Date is optional; a session only makes sense alongside a date, so it is dropped without one.
  const dateRows: [string, string][] = [];
  if (t.date) {
    const [y, m, d] = t.date.split("-");
    const day = new Date(+y, +m - 1, +d).toLocaleDateString("en-US", { weekday: "long" });
    dateRows.push(["Date", `${d}.${m}.${y}${t.session ? ` (${t.session})` : ""}`], ["Day", day]);
  }
  const rows: [string, string][] = [
    ["Register No", who.regNo],
    ["Name", who.name],
    ["Class", t.className],
    ["Subject", t.subject],
    ...(t.subjectCode ? [["Subject Code", t.subjectCode] as [string, string]] : []),
    ...dateRows,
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

/** Answer-sheet border ruled in pencil: straight strokes, corners slightly out of square, ends overshooting. */
function traceBox(g: CanvasRenderingContext2D, r: () => number) {
  const j = () => (r() - 0.5) * 8;
  const c = [
    [BOX_L + j(), BOX_T + j()],
    [BOX_R + j(), BOX_T + j()],
    [BOX_R + j(), BOX_B + j()],
    [BOX_L + j(), BOX_B + j()],
  ];
  g.save();
  g.strokeStyle = "#2b2b2b";
  g.lineWidth = 1.6;
  g.globalAlpha = 0.85;
  g.lineCap = "round";
  for (let k = 0; k < 4; k++) {
    const [ax, ay] = c[k];
    const [bx, by] = c[(k + 1) % 4];
    const len = Math.hypot(bx - ax, by - ay);
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    const o1 = r() * 10;
    const o2 = r() * 10;
    g.beginPath();
    g.moveTo(ax - ux * o1, ay - uy * o1);
    g.lineTo(bx + ux * o2, by + uy * o2);
    g.stroke();
  }
  g.restore();
}

function drawPaper(g: CanvasRenderingContext2D, r: () => number) {
  g.fillStyle = "#fdfdfb";
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  g.save();
  g.translate(-r() * 256, -r() * 256); // each sheet gets its own grain, not the same tile in the same place
  g.fillStyle = noisePattern(g);
  g.fillRect(0, 0, PAGE_W + 256, PAGE_H + 256);
  g.restore();
}

/**
 * Bends a page's ink: rows slide sideways and columns up and down along smooth waves, so every copy of a
 * letter comes out a slightly different shape while joined strokes stay joined. Then the pen runs lighter
 * in a few patches. Returns a new canvas.
 */
function warpInk(src: HTMLCanvasElement, r: () => number, m: number) {
  const mid = blankPage();
  const out = blankPage();
  const a = mid.getContext("2d")!;
  const b = out.getContext("2d")!;
  const dx = sway(r, m);
  const dy = sway(r, m);
  for (let y = 0; y < PAGE_H; y++) a.drawImage(src, 0, y, PAGE_W, 1, dx(y), y, PAGE_W, 1);
  for (let x = 0; x < PAGE_W; x++) b.drawImage(mid, x, 0, 1, PAGE_H, x, dy(x), 1, PAGE_H);
  b.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 5; i++) {
    const cx = r() * PAGE_W;
    const cy = r() * PAGE_H;
    const fade = b.createRadialGradient(cx, cy, 0, cx, cy, 150 + r() * 350);
    fade.addColorStop(0, `rgba(0,0,0,${r() * 0.22 * m})`);
    fade.addColorStop(1, "rgba(0,0,0,0)");
    b.fillStyle = fade;
    b.fillRect(0, 0, PAGE_W, PAGE_H);
  }
  release(mid);
  return out;
}

/** Phone photo: the sheet seen slightly from its near edge, so the far (top) edge is narrower and softer, on a desk. Returns a new canvas. */
function photoShot(src: HTMLCanvasElement, r: () => number) {
  const c = blankPage();
  const g = c.getContext("2d")!;
  g.fillStyle = "rgb(58,52,46)"; // desk showing past the far corners
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  const narrow = 0.012 + r() * 0.018;
  const lean = (r() - 0.5) * 0.012;
  for (let y = 0; y < PAGE_H; y++) {
    const far = 1 - y / PAGE_H;
    const w = PAGE_W * (1 - narrow * far);
    g.drawImage(src, 0, y, PAGE_W, 1, (PAGE_W - w) / 2 + lean * far * PAGE_H, y, w, 1);
  }
  if (hasFilter()) {
    const soft = blankPage();
    const s = soft.getContext("2d")!;
    s.filter = "blur(1.4px)";
    s.drawImage(c, 0, 0);
    s.filter = "none";
    s.globalCompositeOperation = "destination-in";
    const fade = s.createLinearGradient(0, 0, 0, PAGE_H * 0.6);
    fade.addColorStop(0, "rgba(0,0,0,1)");
    fade.addColorStop(1, "rgba(0,0,0,0)");
    s.fillStyle = fade;
    s.fillRect(0, 0, PAGE_W, PAGE_H);
    g.drawImage(soft, 0, 0);
    release(soft);
  }
  return c;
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

/** Phone scanner app: white page, boosted colour, a small turn and dark wedges in a corner or two. Returns a new canvas. */
function phoneFinish(src: HTMLCanvasElement, r: () => number) {
  const c = blankPage();
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, PAGE_W, PAGE_H);
  g.save();
  g.translate(PAGE_W / 2, PAGE_H / 2);
  g.rotate(((r() < 0.5 ? -1 : 1) * (0.2 + r() * 0.4) * Math.PI) / 180);
  g.translate(-PAGE_W / 2, -PAGE_H / 2);
  if (hasFilter()) g.filter = "contrast(1.15) saturate(1.2)";
  g.drawImage(src, 0, 0);
  g.restore();
  const first = Math.floor(r() * 4);
  const corners = r() < 0.5 ? [first] : [first, (first + 1 + Math.floor(r() * 3)) % 4];
  for (const k of corners) {
    const sx = k % 2 ? -1 : 1; // 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right
    const sy = k > 1 ? -1 : 1;
    const ox = k % 2 ? PAGE_W : 0;
    const oy = k > 1 ? PAGE_H : 0;
    const a = 20 + r() * 40;
    const b = 8 + r() * 17;
    g.save();
    g.fillStyle = "#111";
    g.shadowColor = "#000";
    g.shadowBlur = 6;
    g.beginPath();
    g.moveTo(ox, oy);
    g.lineTo(ox + sx * a, oy);
    g.lineTo(ox, oy + sy * b);
    g.closePath();
    g.fill();
    g.restore();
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

export async function renderPages(o: RenderOptions, control: RenderControl = {}): Promise<HTMLCanvasElement[]> {
  const { cache, cancelled = () => false } = control;
  const base = o.size * 1.7;
  const px = Math.round(base * o.scale);
  const lh = Math.round(base * o.gap);
  let m = o.mess; // grows on later pages as the hand tires
  // Every line and page gets its own random stream, so editing one line doesn't reshuffle the others.
  const rng = (salt: number, i: number) => seededRandom(o.seed + Math.imul(i + 1, salt));
  let r = rng(0x85ebca6b, 0);
  let lineNo = 0;
  // Tilt, height and size of the letters, drifting along the line.
  let tilt = wander(r);
  let bob = wander(r);
  let grow = wander(r);
  const fams = [o.family, ...(o.variants ?? [])];
  const pairSet = new Set(o.pairs ?? []);
  /** The word as drawn, left to right: a pair the hand joins becomes its one joined shape. */
  const joinUp = (word: string): string[] => {
    if (!pairSet.size) return word.split("");
    const out: string[] = [];
    for (let i = 0; i < word.length; i++) {
      const two = word.slice(i, i + 2);
      if (pairSet.has(two)) {
        out.push(String.fromCharCode(pairCode(two)));
        i++;
      } else out.push(word[i]);
    }
    return out;
  };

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
      if (!allowedImage(b.src)) return void imgs.set(b.src, null);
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
  let lead = lh; // drop to the next line, decided when this line starts
  const hardEnd = o.paper === "box" ? BOX_R - 12 : MARGIN_R + 30; // ink never goes past this
  const firstY = MARGIN_T + lh - lh * 0.14;

  const newPage = () => {
    const c = blankPage(true);
    ctx = c.getContext("2d")!;
    inks.push(c);
    r = rng(0x85ebca6b, inks.length);
    hand = pageHand(r, o.mess, inks.length - 1);
    m = hand.mess;
    y = firstY + hand.top * lh;
    bottom = MARGIN_B - hand.bottom * lh;
    dirty = false;
    pageSlope = (r() - 0.5) * 0.006 * m;
    creep = (r() - 0.3) * 40 * m;
    if (o.frame) {
      ctx.save();
      ctx.lineWidth = 2;
      ctx.strokeStyle = o.ink;
      ctx.strokeRect(BOX_L, BOX_T, BOX_R - BOX_L, BOX_B - BOX_T);
      ctx.restore();
    }
  };
  const startLine = (indent = 0) => {
    r = rng(0x9e3779b9, ++lineNo);
    x = x0 = MARGIN_L + hand.left + indent + (r() - 0.5) * 10 * m + creep * ((y - firstY) / (MARGIN_B - firstY));
    lineEnd = MARGIN_R + (r() - 0.5) * 30 * m;
    slope = pageSlope + (r() - 0.5) * 0.008 * m;
    driftA = r() * 0.08 * m;
    driftPh = r() * Math.PI * 2;
    lead = lh * hand.gap * (1 + (r() - 0.5) * 0.08 * m);
    tilt = wander(r);
    bob = wander(r);
    grow = wander(r);
  };
  let ul = 0; // font size of the block being underlined, 0 = off
  /** Underlines what was written on this line; the stroke starts and stops a little off the text. */
  const underline = () => {
    if (!ul || x <= x0) return;
    const a = x0 + (r() - 0.6) * 14 * m;
    const b = x + (r() - 0.4) * 14 * m;
    inkLine(a, baseY(a) + ul * 0.18, b, baseY(b) + ul * 0.18);
  };
  const nextLine = (indent = 0) => {
    underline();
    y += lead;
    startLine(indent);
  };
  const indent = (d: number) => {
    x0 += d * (1 + (r() - 0.5) * 0.3 * m); // indents are judged by eye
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

  const drawWord = (word: string, p: number, bold: boolean, dy = 0) => {
    ensure();
    setFont(p);
    const track = 1 + (r() - 0.5) * 0.06 * m; // a whole word comes out a little tight or loose
    const alpha = (o.look === "photo" ? 0.9 : 0.97) * hand.ink; // one density per page; warpInk adds the uneven patches
    const hop = (r() - 0.5) * 0.22 * p * m; // the whole word sits a little above or below the line
    const big = 1 + (r() - 0.5) * 0.2 * m; // and is written a little bigger or smaller
    const heavy = r() < 0.2 * m; // some words are pressed harder
    let off = 0;
    let fi = 0;
    const units = joinUp(word);
    for (let i = 0; i < units.length; i++) {
      // Uploaded variants: a doubled letter never gets the same drawing twice.
      const pick = Math.floor(r() * fams.length);
      fi = units[i] === units[i - 1] && pick === fi ? (pick + 1) % fams.length : pick;
      ctx.font = `${p * hand.size}px ${fams[fi]}, cursive`;
      const cx = x + off * track * big + (r() - 0.5) * p * 0.02 * m;
      // Mostly slow drift shared with the neighbouring letters, plus a little shake of its own.
      const cy = baseY(x + off) + dy + hop + (bob() * 0.08 + (r() - 0.5) * 0.02) * p * m;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.transform(1, 0, -(hand.skew + (o.slant ?? 0)), 1, 0, 0); // lean the top of the letter forward
      ctx.rotate((tilt() * 0.05 + (r() - 0.5) * 0.03) * m);
      const s = (1 + (grow() * 0.06 + (r() - 0.5) * 0.02) * m) * big;
      ctx.scale(s, s);
      ctx.globalAlpha = alpha;
      ctx.fillText(units[i], 0, 0);
      if (bold || heavy) {
        ctx.lineWidth = bold ? Math.max(1, p * 0.04) : p * 0.008;
        ctx.strokeText(units[i], 0, 0);
      }
      ctx.restore();
      // Advance by the font this letter was drawn in; a single font keeps its kerning.
      off = fams.length > 1 ? off + ctx.measureText(units[i]).width : ctx.measureText(units.slice(0, i + 1).join("")).width;
    }
    return off * track * big;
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
    return ctx.measureText(joinUp(tk.word).join("")).width;
  };
  const drawTok = (tk: Exclude<Tok, { space: number }>, p: number) => {
    if (tk.sym) return drawMark(tk.sym, p);
    if (tk.v) return drawWord(tk.word, subSize(p), tk.bold, tk.v === "sub" ? p * 0.2 : -p * 0.4);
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
    x += drawWord(part, p, bold);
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
      // Gaps are wide, and now and then much wider; a neat hand (mess 0) keeps the font's own space.
      const spread = m ? r() * r() : 0;
      const loose = o.wordGap ? o.wordGap * (1 + (spread - 0.25) * m) : m ? 1.5 + spread * 2.2 * m : 1;
      const sw = spaceW(p) * pending * hand.space * loose;
      // Only break at spaces, so "k_1," or "**bold**," never splits from its neighbour.
      if (x > x0 && pending && x + sw + w > lineEnd) {
        // The word doesn't fit. Now and then the hand writes it anyway, a little smaller, up to the edge;
        // a word squeezed much smaller is a giveaway, so most go to the next line.
        const q = (hardEnd - x - sw * 0.6) / w;
        if (m && !tk.sym && !tk.v && q >= 0.9 && r() < 0.3) {
          x += sw * 0.6;
          x += drawWord(tk.word, p * Math.min(1, q) * 0.97, tk.bold);
          pending = 0;
          continue;
        }
        nextLine(rest);
      } else x += sw;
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
    underline();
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
          // Centred by eye: a hand lands somewhere between the left of the cell and its middle.
          x = x0 = colX[c] + pad + (widths[c] - pad * 2 - lineW(toks, p)) * (0.5 - 0.5 * m * r()) + (r() - 0.5) * 4 * m;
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
  const drawBlock = (b: Block, bi: number) => {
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
        // Headings are written like the body, as a hand writes "Aim :-": not bold, barely larger.
        ulFlow(tokens(b.runs), Math.round(px * 1.04), 0, !!o.underline);
        return end();
      case "section":
        ulFlow(tokens(b.runs), Math.round(px * 1.04), 0, !!o.underline);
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
        indent(px * 1.2);
        ulFlow([{ word: b.label, bold: false }, { space: 1 }, ...tokens(b.runs)], px, 0,!!o.underline && b.runs.length > 0, !!o.slips);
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
  };
  // Laying out a long document takes a while, so the page gets a chance to respond every few blocks.
  let slice = performance.now();
  for (const [bi, b] of blocks.entries()) {
    drawBlock(b, bi);
    if (performance.now() - slice > 40) {
      await breathe();
      if (cancelled()) {
        inks.forEach(release);
        return [];
      }
      slice = performance.now();
    }
  }
  if (o.breaker && asked) {
    nextLine();
    if (y <= bottom) breaker();
  }

  if (control.limit && inks.length > control.limit) {
    inks.forEach(release);
    return [];
  }

  if (o.pageNumbers) {
    // Written in the same hand, a little off-centre and tilted.
    inks.forEach((ink, i) => {
      r = rng(0x27d4eb2f, i);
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

  const compose = (ink: HTMLCanvasElement, i: number): HTMLCanvasElement => {
    const fr = rng(0xc2b2ae35, i);
    const c = blankPage();
    const g = c.getContext("2d")!;
    if (o.look === "phone") {
      g.fillStyle = "#fff";
      g.fillRect(0, 0, PAGE_W, PAGE_H);
      // The writing on the back of the sheet shows through faintly, mirrored.
      const other = inks[i + 1] ?? inks[i - 1];
      const seen = fr() < 0.4;
      const fade = 0.05 + fr() * 0.04;
      if (seen && other && o.mess > 0) {
        g.save();
        g.globalAlpha = fade;
        if (hasFilter()) g.filter = "blur(1.2px) grayscale(0.6)";
        g.translate(PAGE_W, 0);
        g.scale(-1, 1);
        g.drawImage(other, 0, 0);
        g.restore();
      }
    } else drawPaper(g, fr);
    if (o.look === "scan") scanTint(g, fr);
    g.save();
    g.globalCompositeOperation = "multiply"; // ink soaks into the paper, so the grain shows through it
    // Messiness 0 is the neat, printed hand (the typed title page): no bending, no ink spread.
    // The pen's colour and load also differ a little from sitting to sitting.
    const hue = (fr() - 0.5) * 24 * o.mess;
    const light = 1 + (fr() - 0.5) * 0.16 * o.mess;
    if (o.mess > 0 && hasFilter()) g.filter = `blur(0.3px) hue-rotate(${hue}deg) brightness(${light})`;
    const bent = o.mess > 0 ? warpInk(ink, fr, o.mess) : ink;
    g.drawImage(bent, 0, 0);
    g.restore();
    if (bent !== ink) release(bent);
    if (o.paper === "box") traceBox(g, fr);
    if (o.look === "photo") photoFinish(g, fr);
    const finish = o.look === "scan" ? scanFinish : o.look === "phone" ? phoneFinish : o.look === "photo" ? photoShot : null;
    if (!finish) return c;
    const done = finish(c, fr);
    release(c);
    return done;
  };
  // Everything that decides how page i looks: the options, the page's place, its ink and, for the phone look,
  // the ink showing through from the back of the sheet. Pixels, not text, so a late font or picture is noticed.
  const useCache = !!cache && readbackWorks();
  const hashes: string[] = [];
  const inkHash = (i: number) => (hashes[i] ??= pixelHash(inks[i]));
  const keyOf = (i: number) => {
    const back = o.look === "phone" ? (i + 1 < inks.length ? i + 1 : i - 1) : -1;
    return [o.look, o.paper, o.mess, o.seed, i, inkHash(i), back >= 0 ? inkHash(back) : ""].join("|");
  };
  const keys: string[] = [];
  const pages = new Array<HTMLCanvasElement>(inks.length);
  const order = inks.map((_, i) => i);
  const first = Math.min(Math.max(control.first ?? 0, 0), inks.length - 1);
  order.unshift(...order.splice(first, 1));
  for (const i of order) {
    await breathe();
    if (cancelled()) break;
    const key = useCache ? (keys[i] = keyOf(i)) : "";
    let page = useCache ? cache!.get(key) : undefined;
    if (page) {
      cache!.delete(key); // move it to the newest end, so it is the last to be dropped
      cache!.set(key, page);
    } else {
      page = compose(inks[i], i);
      if (useCache) cache!.set(key, page);
    }
    pages[i] = page;
    if (i === first) control.onFirst?.(page);
  }
  inks.forEach(release);
  if (useCache) {
    // Finished: keep this document's pages only. Cancelled: keep the newest few for the next render.
    const current = new Set(keys);
    for (const k of cache!.keys()) {
      if (cancelled() ? cache!.size > inks.length + 4 : !current.has(k)) cache!.delete(k);
    }
  }
  return cancelled() ? [] : pages;
}

const traced = new Map<string, HTMLCanvasElement>(); // the few pictures traced most recently

/**
 * Redraws a picture as if traced in the pen's ink: dark pixels become ink, pale fills drop out,
 * thin lines get a pen's width, straight lines wobble and ink pressure varies across the picture.
 */
function inkImage(im: HTMLImageElement, w: number, h: number, ink: string, r: () => number, m: number) {
  // Two waves per axis with random phases. Drawn first, so the random stream advances the same way on a cache hit.
  const ph = Array.from({ length: 8 }, () => r() * Math.PI * 2);
  const L1 = 90 + r() * 60;
  const L2 = 28 + r() * 14;
  const key = [hashString(im.src), w, h, ink, m, ...ph, L1, L2].join();
  const hit = traced.get(key);
  if (hit) return hit;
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
  // Slow bends plus a faster tremor.
  const amp = 1.2 + 2.2 * m;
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
  traced.set(key, c);
  if (traced.size > 8) traced.delete(traced.keys().next().value!);
  return c;
}

// Asks for a file name first (prefilled with `filename`); returns false if the user cancels.
export function downloadBlob(blob: Blob, filename: string): boolean {
  const ext = filename.match(/\.\w+$/)?.[0] ?? "";
  const asked = performance.now();
  let typed = window.prompt("Save as", filename);
  // A blocked prompt answers at once; nobody cancels that fast. Then the file is saved under its own
  // name instead of not at all (every download used to do nothing in a browser told to block dialogs).
  if (typed === null && performance.now() - asked < 40) typed = filename;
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
  for (const [i, c] of pages.entries()) {
    await breathe();
    if (i) doc.addPage();
    doc.addImage(c.toDataURL("image/jpeg", 0.9), "JPEG", 0, 0, 210, 297);
  }
  return doc.output("blob");
}
