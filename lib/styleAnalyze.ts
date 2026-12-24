// Measures how someone writes from pictures of their pages: ink, size, spacing, slant, unevenness and
// paper, and cuts out words so their letters can be reused. Pages are read at PAGE_W pixels wide, the same
// as the app draws, so lengths carry straight over. Works on plain arrays so it can be tested in Node.

import { BASELINE, GLYPH_H, GLYPH_W, X_H, type Glyph, type Sheet } from "./glyphs.ts";
import { flatten } from "./scanSheet.ts";

export type Picture = { data: Uint8ClampedArray; w: number; h: number }; // RGBA

type Blob_ = { x0: number; y0: number; x1: number; y1: number; pixels: number[] };

/** One word found on a page. `shapes` are its separate ink pieces, left to right. */
export type Word = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  base: number;
  xh: number;
  shapes: Blob_[];
};

export type PageStats = {
  xh: number; // height of small letters, px
  pitch: number; // line spacing, px (0 if there is only one line)
  wordGap: number; // usual space between words, px
  slant: number; // forward lean: sideways shift per px of height
  wobble: number; // how much words sit above or below their line, relative to xh
  ink: [number, number, number];
  boxed: boolean;
  lines: number;
};

export type Analysis = { stats: PageStats; words: Word[]; w: number; dark: Uint8Array };

const median = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : 0);

/**
 * Where gaps between letters end and gaps between words begin: the split of the page's gaps (on a log
 * scale, as gaps grow in proportion to the writing) that best separates two groups, kept to a sane range.
 */
function wordBreak(gaps: number[], xh: number): number {
  const lo = xh * 0.3;
  const hi = xh * 1.2;
  const v = gaps.filter((g) => g > 0).map((g) => Math.log(g)).sort((a, b) => a - b);
  if (v.length < 8) return xh * 0.6;
  let best = xh * 0.6;
  let score = -1;
  let sum = 0;
  const total = v.reduce((a, b) => a + b, 0);
  for (let i = 0; i < v.length - 1; i++) {
    sum += v[i];
    const t = Math.exp((v[i] + v[i + 1]) / 2);
    if (t < lo || t > hi) continue;
    const n1 = i + 1;
    const n2 = v.length - n1;
    const between = n1 * n2 * (sum / n1 - (total - sum) / n2) ** 2;
    if (between > score) {
      score = between;
      best = t;
    }
  }
  return best;
}

/** Removes ruled and box lines: unbroken straight runs far longer than any letter stroke. */
function dropRules(dark: Uint8Array, w: number, h: number) {
  const gone = new Uint8Array(w * h);
  const sides = [0, 0]; // most ink in one removed upright line near each side edge
  for (let y = 0; y < h; y++) {
    for (let x = 0, start = 0; x <= w; x++) {
      if (x < w && dark[y * w + x]) continue;
      if (x - start >= 70) for (let i = start; i < x; i++) gone[y * w + i] = 1;
      start = x + 1;
    }
  }
  for (let x = 0; x < w; x++) {
    let total = 0;
    for (let y = 0, start = 0; y <= h; y++) {
      if (y < h && dark[y * w + x]) continue;
      if (y - start >= 80) {
        for (let i = start; i < y; i++) gone[i * w + x] = 1;
        total += y - start;
      }
      start = y + 1;
    }
    // A hand-ruled line drifts across a few columns, so count each side as a band.
    const side = x < w * 0.12 ? 0 : x > w * 0.88 ? 1 : -1;
    if (side >= 0) sides[side] += total;
  }
  for (let i = 0; i < gone.length; i++) if (gone[i]) dark[i] = 0;
  return sides[0] > h * 0.5 && sides[1] > h * 0.5;
}

function components(dark: Uint8Array, w: number, h: number): Blob_[] {
  const seen = new Uint8Array(w * h);
  const out: Blob_[] = [];
  for (let i = 0; i < dark.length; i++) {
    if (!dark[i] || seen[i]) continue;
    seen[i] = 1;
    const b: Blob_ = { x0: w, y0: h, x1: 0, y1: 0, pixels: [i] };
    for (let k = 0; k < b.pixels.length; k++) {
      const x = b.pixels[k] % w;
      const y = (b.pixels[k] / w) | 0;
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x + 1);
      b.y1 = Math.max(b.y1, y + 1);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const j = ny * w + nx;
          if (dark[j] && !seen[j]) {
            seen[j] = 1;
            b.pixels.push(j);
          }
        }
      }
    }
    out.push(b);
  }
  return out;
}

/** The usual distance between text lines: the first strong repeat of the row-by-row ink profile. */
function linePitch(rows: number[]): number {
  const mean = rows.reduce((a, b) => a + b, 0) / rows.length;
  const d = rows.map((v) => v - mean);
  const score = (lag: number) => d.reduce((s, v, i) => s + v * (d[i + lag] ?? 0), 0);
  const scores: number[] = [];
  for (let lag = 0; lag <= 220; lag++) scores.push(score(lag));
  let best = 0;
  for (let lag = 24; lag < 220; lag++) {
    if (scores[lag] > scores[lag - 1] && scores[lag] >= scores[lag + 1] && scores[lag] > scores[0] * 0.12) {
      best = lag;
      break;
    }
  }
  return best;
}

export function analysePage(pic: Picture): Analysis {
  const { data, w, h } = pic;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
  const flat = flatten({ data: gray, w, h }).data;
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < dark.length; i++) dark[i] = flat[i] < 0.68 * 255 ? 1 : 0;
  const boxed = dropRules(dark, w, h);

  // Ink colour from the solid middles of strokes, with shading divided out.
  const solid: number[] = [];
  for (let i = 0; i < dark.length; i++) if (dark[i] && flat[i] < 0.5 * 255) solid.push(i);
  const step = Math.max(1, Math.floor(solid.length / 4000));
  const rgb: number[][] = [[], [], []];
  for (let k = 0; k < solid.length; k += step) {
    const i = solid[k];
    const lit = flat[i] / Math.max(1, gray[i]);
    for (let c = 0; c < 3; c++) rgb[c].push(Math.min(255, Math.round(data[i * 4 + c] * lit)));
  }
  const ink = rgb.map(median) as [number, number, number];

  // Letters only: specks, pictures and leftovers of lines are no guide to the writing.
  const blobs = components(dark, w, h).filter((b) => b.pixels.length >= 6 && b.y1 - b.y0 < 160 && b.x1 - b.x0 < 420);
  for (let i = 0; i < dark.length; i++) dark[i] = 0;
  for (const b of blobs) for (const p of b.pixels) dark[p] = 1;

  const rows = new Array<number>(h).fill(0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows[y] += dark[y * w + x];
  const pitch = linePitch(rows);
  const reach = pitch || 80;
  const half = Math.max(1, Math.round(reach * 0.035)); // smoothing in step with the writing's size
  const smooth = rows.map((_, y) => {
    let s = 0;
    for (let k = -half; k <= half; k++) s += rows[y + k] ?? 0;
    return s / (2 * half + 1);
  });
  const top = smooth.reduce((a, b) => Math.max(a, b), 0);
  const peaks: number[] = [];
  for (const y of smooth.map((_, i) => i).sort((a, b) => smooth[b] - smooth[a])) {
    if (smooth[y] < top * 0.12) break;
    if (peaks.every((p) => Math.abs(p - y) >= reach * 0.65)) peaks.push(y);
  }
  peaks.sort((a, b) => a - b);

  // The band of small letters in each line: the rows around the peak that are nearly as full.
  const bands = peaks.map((p) => {
    let a = p;
    let b = p;
    while (a > 0 && p - a < reach / 2 && smooth[a - 1] > smooth[p] * 0.45) a--;
    while (b < h - 1 && b - p < reach / 2 && smooth[b + 1] > smooth[p] * 0.45) b++;
    return { xh: b - a + 1, base: b, mid: (a + b) / 2 };
  });
  const xh = median(bands.map((b) => b.xh));

  const perLine: Blob_[][] = bands.map(() => []);
  for (const b of blobs) {
    const mid = (b.y0 + b.y1) / 2;
    let near = -1;
    bands.forEach((l, i) => {
      if (Math.abs(l.mid - mid) < reach * 0.6 && (near < 0 || Math.abs(l.mid - mid) < Math.abs(bands[near].mid - mid))) near = i;
    });
    if (near >= 0) perLine[near].push(b);
  }

  const words: Word[] = [];
  const gaps: number[] = [];
  const lineShapes: Blob_[][] = [];
  const offsets: number[] = [];
  const shears = Array.from({ length: 33 }, (_, i) => -0.8 + i * 0.05);
  const scores = shears.map(() => 0);
  const stems = shears.map(() => 0);
  perLine.forEach((line, li) => {
    if (!line.length) return;
    line.sort((a, b) => a.x0 - b.x0);
    // Pieces stacked over each other (the dot of an i, the bars of =) are one shape.
    const shapes: Blob_[] = [];
    for (const b of line) {
      const last = shapes.at(-1);
      const overlap = last ? Math.min(last.x1, b.x1) - Math.max(last.x0, b.x0) : 0;
      if (last && overlap > 0.5 * Math.min(last.x1 - last.x0, b.x1 - b.x0)) {
        last.x0 = Math.min(last.x0, b.x0);
        last.y0 = Math.min(last.y0, b.y0);
        last.x1 = Math.max(last.x1, b.x1);
        last.y1 = Math.max(last.y1, b.y1);
        last.pixels.push(...b.pixels);
      } else shapes.push({ ...b, pixels: [...b.pixels] });
    }
    lineShapes[li] = shapes;
  });
  // Every gap on the page decides where words split.
  const raw: number[] = [];
  for (const shapes of lineShapes) {
    let right = Infinity;
    for (const s of shapes ?? []) {
      if (s.x0 > right) raw.push(s.x0 - right);
      right = right === Infinity ? s.x1 : Math.max(right, s.x1);
    }
  }
  const split = wordBreak(raw, xh);
  lineShapes.forEach((shapes, li) => {
    if (!shapes) return;
    const groups: Blob_[][] = [];
    let right = -Infinity;
    for (const s of shapes) {
      const gap = s.x0 - right;
      if (gap > split) {
        groups.push([]);
        if (right > -Infinity && gap < xh * 8) gaps.push(gap);
      }
      groups[groups.length - 1].push(s);
      right = Math.max(right, s.x1);
    }
    const bottoms: [number, number][] = [];
    for (const g of groups) {
      // The line a word sits on is the bottom of its dense band: tails below it (g, y, p, and the loops of
      // joined-up writing) are thin, so they drop out. Works the same for printed and joined letters.
      const y0 = Math.min(...g.map((s) => s.y0));
      const y1 = Math.max(...g.map((s) => s.y1));
      const hist = new Array<number>(y1 - y0).fill(0);
      for (const s of g) for (const p of s.pixels) hist[((p / w) | 0) - y0]++;
      const peak = Math.max(...hist);
      let last = hist.length - 1;
      while (last > 0 && hist[last] < peak * 0.35) last--;
      const tall = y1 - y0 > xh * 0.5;
      const base = tall ? y0 + last : bands[li].base;
      const word: Word = {
        x0: Math.min(...g.map((s) => s.x0)),
        y0: Math.min(...g.map((s) => s.y0)),
        x1: Math.max(...g.map((s) => s.x1)),
        y1: Math.max(...g.map((s) => s.y1)),
        base,
        xh: bands[li].xh,
        shapes: g,
      };
      words.push(word);
      if (tall) bottoms.push([(word.x0 + word.x1) / 2, base]);
    }
    if (bottoms.length >= 3) {
      const mx = bottoms.reduce((s, p) => s + p[0], 0) / bottoms.length;
      const my = bottoms.reduce((s, p) => s + p[1], 0) / bottoms.length;
      const sxx = bottoms.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
      const k = sxx ? bottoms.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / sxx : 0;
      for (const [x, y] of bottoms) offsets.push(Math.abs(y - my - k * (x - mx)));
    }
    // Uprights line up into sharp columns when the lean is undone. Only long strokes count where there are
    // any (the stems of b, d, h, l, p, q...): diagonals such as z, x, v and w are at most a small letter tall,
    // and would otherwise pull the answer their way.
    const long = xh * 1.3;
    shears.forEach((k, i) => {
      const cols = new Map<number, number[]>();
      for (const s of shapes) {
        for (const p of s.pixels) {
          const y = (p / w) | 0;
          const x = Math.round((p % w) - k * (bands[li].base - y));
          const col = cols.get(x);
          if (col) col.push(y);
          else cols.set(x, [y]);
        }
      }
      for (const ys of cols.values()) {
        scores[i] += ys.length * ys.length;
        ys.sort((a, b) => a - b);
        let run = 1;
        for (let j = 1; j <= ys.length; j++) {
          if (j < ys.length && ys[j] - ys[j - 1] <= 2) run += ys[j] - ys[j - 1];
          else {
            if (run >= long) stems[i] += run * run;
            run = 1;
          }
        }
      }
    });
  });
  const pick = stems.some((v) => v > 0) ? stems : scores;
  let lean = pick.indexOf(Math.max(...pick));
  if (!words.length) lean = 16;

  return {
    stats: {
      xh,
      pitch,
      wordGap: median(gaps),
      slant: Math.round(shears[lean] * 100) / 100,
      // NaN, not 0, when nothing could be measured, so a failed page doesn't read as perfectly steady.
      wobble: xh && offsets.length ? offsets.reduce((a, b) => a + b, 0) / offsets.length / xh : NaN,
      ink,
      boxed,
      lines: perLine.filter((l) => l.length).length,
    },
    words,
    w,
    dark,
  };
}

/** One profile for several pages: the typical page, weighted towards pages with more writing. */
export function combine(pages: PageStats[]): PageStats {
  const used = pages.filter((p) => p.lines > 0 && p.xh > 0);
  const weighted = used.flatMap((p) => Array<PageStats>(Math.min(p.lines, 40)).fill(p));
  const mid = (f: (p: PageStats) => number) => median(weighted.map(f).filter((v) => Number.isFinite(v)));
  return {
    xh: mid((p) => p.xh),
    pitch: median(weighted.map((p) => p.pitch).filter(Boolean)),
    wordGap: median(weighted.map((p) => p.wordGap).filter(Boolean)),
    slant: mid((p) => p.slant),
    wobble: mid((p) => p.wobble),
    ink: [mid((p) => p.ink[0]), mid((p) => p.ink[1]), mid((p) => p.ink[2])],
    boxed: used.filter((p) => p.boxed).length * 2 > used.length,
    lines: used.reduce((n, p) => n + p.lines, 0),
  };
}

/** A cut-out letter, scaled so its line's small letters match the font's and set on the baseline. */
export function toGlyph(ch: string, shape: Blob_, word: Word, pageW: number): Glyph {
  const k = X_H / word.xh;
  const ink = new Set(shape.pixels);
  const at = (x: number, y: number) => (ink.has(y * pageW + x) ? 1 : 0);
  const left = (GLYPH_W - (shape.x1 - shape.x0) * k) / 2;
  const bits = new Uint8Array(GLYPH_W * GLYPH_H);
  for (let gy = 0; gy < GLYPH_H; gy++) {
    const sy = word.base + 1 + (gy + 0.5 - BASELINE) / k - 0.5;
    const y0 = Math.floor(sy);
    const fy = sy - y0;
    if (sy < shape.y0 - 1 || sy > shape.y1) continue;
    for (let gx = 0; gx < GLYPH_W; gx++) {
      const sx = shape.x0 + (gx + 0.5 - left) / k - 0.5;
      const x0 = Math.floor(sx);
      const fx = sx - x0;
      if (sx < shape.x0 - 1 || sx > shape.x1 || x0 < 0) continue;
      // Blending the four nearest pixels keeps enlarged strokes smooth instead of blocky.
      const v =
        (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) +
        (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
      if (v >= 0.45) bits[gy * GLYPH_W + gx] = 1;
    }
  }
  return { ch, bits };
}

/** The letters of a typed word matched to its shapes, or null if the counts differ (joined or broken letters). */
export function matchWord(word: Word, typed: string): string[] | null {
  const chars = [...typed.replace(/\s/g, "")];
  return chars.length && chars.length === word.shapes.length ? chars : null;
}

/** Sorts labelled letters into up to three copies of the alphabet: the 2nd "e" seen goes in the 2nd copy. */
export function toSheets(letters: Glyph[]): Sheet[] {
  const sheets: Sheet[] = [];
  const seen = new Map<string, number>();
  for (const g of letters) {
    if (g.ch < "!" || g.ch > "~") continue;
    const n = seen.get(g.ch) ?? 0;
    if (n >= 3) continue;
    seen.set(g.ch, n + 1);
    (sheets[n] ??= []).push(g);
  }
  return sheets;
}
