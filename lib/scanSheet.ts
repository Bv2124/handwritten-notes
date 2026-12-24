// Reads a photo or scan of a filled-in template: evens out the light, finds the corner squares,
// undoes the camera angle and cuts out each character. Works on plain arrays so it can be tested in Node.

import { CHARSET, GLYPH_H, GLYPH_W, PX_PER_MM, type Sheet } from "./glyphs.ts";
import { DOT, MARKERS, writingArea } from "./template.ts";

export type Gray = { data: Uint8Array; w: number; h: number };
export type Point = [number, number];

/** Default for how dark a mark must be, against the paper around it, to count as ink (0-1). */
export const INK_LEVEL = 0.62;

/** Divides out shadows and uneven light, so paper is 255 everywhere. */
export function flatten({ data, w, h }: Gray): Gray {
  const size = Math.max(16, Math.round(Math.min(w, h) / 16));
  const cols = Math.ceil(w / size);
  const rows = Math.ceil(h / size);
  const paper = new Float32Array(cols * rows);
  const hist = new Uint32Array(256);
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      hist.fill(0);
      let n = 0;
      for (let y = by * size; y < Math.min(h, (by + 1) * size); y++) {
        for (let x = bx * size; x < Math.min(w, (bx + 1) * size); x++) {
          hist[data[y * w + x]]++;
          n++;
        }
      }
      // The brightness most pixels stay under is the paper's.
      let seen = 0;
      let v = 0;
      while (v < 255 && (seen += hist[v]) < n * 0.9) v++;
      paper[by * cols + bx] = Math.max(40, v);
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(rows - 1, Math.max(0, y / size - 0.5));
    const y0 = Math.floor(gy);
    const y1 = Math.min(rows - 1, y0 + 1);
    for (let x = 0; x < w; x++) {
      const gx = Math.min(cols - 1, Math.max(0, x / size - 0.5));
      const x0 = Math.floor(gx);
      const x1 = Math.min(cols - 1, x0 + 1);
      const top = paper[y0 * cols + x0] + (paper[y0 * cols + x1] - paper[y0 * cols + x0]) * (gx - x0);
      const low = paper[y1 * cols + x0] + (paper[y1 * cols + x1] - paper[y1 * cols + x0]) * (gx - x0);
      const bg = top + (low - top) * (gy - y0);
      out[y * w + x] = Math.min(255, Math.round((data[y * w + x] / bg) * 255));
    }
  }
  return { data: out, w, h };
}

/** Connected ink areas of a 0/1 picture (diagonal neighbours count). */
function blobs(bits: Uint8Array, w: number, h: number) {
  const seen = new Uint8Array(w * h);
  const out: { pixels: number[]; x0: number; y0: number; x1: number; y1: number }[] = [];
  for (let i = 0; i < bits.length; i++) {
    if (!bits[i] || seen[i]) continue;
    seen[i] = 1;
    const b = { pixels: [i], x0: w, y0: h, x1: 0, y1: 0 };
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
          if (bits[j] && !seen[j]) {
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

/** 3x3 matrix taking sheet millimetres to photo pixels, from four matching points. */
export function homography(from: Point[], to: Point[]): number[] {
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i];
    const [u, v] = to[i];
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    [a[c], a[p]] = [a[p], a[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k < 9; k++) a[r][k] -= f * a[c][k];
    }
  }
  return [...a.map((row, i) => row[8] / row[i]), 1];
}

export function project(m: number[], x: number, y: number): Point {
  const d = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / d, (m[3] * x + m[4] * y + m[5]) / d];
}

function sample({ data, w, h }: Gray, x: number, y: number): number {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 255;
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const top = data[y0 * w + x0] + (data[y0 * w + x1] - data[y0 * w + x0]) * (x - x0);
  const low = data[y1 * w + x0] + (data[y1 * w + x1] - data[y1 * w + x0]) * (x - x0);
  return top + (low - top) * (y - y0);
}

/**
 * The centres of the four corner squares, in the order top-left, top-right, bottom-right, bottom-left
 * of the sheet (whichever way the photo is turned). Null if they can't be made out.
 */
export function findMarkers(flat: Gray): Point[] | null {
  const { data, w, h } = flat;
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < dark.length; i++) dark[i] = data[i] < 128 ? 1 : 0;
  const short = Math.min(w, h);
  const squares: Point[] = [];
  for (const b of blobs(dark, w, h)) {
    const bw = b.x1 - b.x0;
    const bh = b.y1 - b.y0;
    if (b.x0 === 0 || b.y0 === 0 || b.x1 === w || b.y1 === h) continue;
    if (bw < short * 0.012 || bw > short * 0.09 || bw / bh < 0.6 || bw / bh > 1.7) continue;
    if (b.pixels.length / (bw * bh) < 0.6) continue;
    let sx = 0;
    let sy = 0;
    for (const p of b.pixels) {
      sx += p % w;
      sy += (p / w) | 0;
    }
    squares.push([sx / b.pixels.length, sy / b.pixels.length]);
  }
  if (squares.length < 4) return null;
  const most = (score: (p: Point) => number) => squares.reduce((a, b) => (score(b) > score(a) ? b : a));
  const corners = [most(([x, y]) => -x - y), most(([x, y]) => x - y), most(([x, y]) => x + y), most(([x, y]) => y - x)];
  if (new Set(corners).size < 4) return null;
  // Turn the list until the orientation square lands on ink.
  let best: Point[] | null = null;
  let darkest = 128;
  for (let turn = 0; turn < 4; turn++) {
    const order = corners.map((_, i) => corners[(i + turn) % 4]);
    const v = sample(flat, ...project(homography(MARKERS, order), DOT.x, DOT.y));
    if (v < darkest) {
      darkest = v;
      best = order;
    }
  }
  return best;
}

/** Cuts every written character out of a flattened photo. Empty cells are left out. */
export function extractGlyphs(flat: Gray, corners: Point[], level = INK_LEVEL): Sheet {
  const m = homography(MARKERS, corners);
  const sheet: Sheet = [];
  CHARSET.forEach((ch, i) => {
    const a = writingArea(i);
    const bits = new Uint8Array(GLYPH_W * GLYPH_H);
    for (let y = 0; y < GLYPH_H; y++) {
      for (let x = 0; x < GLYPH_W; x++) {
        const [u, v] = project(m, a.x + (x + 0.5) / PX_PER_MM, a.y + (y + 0.5) / PX_PER_MM);
        if (sample(flat, u, v) < level * 255) bits[y * GLYPH_W + x] = 1;
      }
    }
    // Specks, and slivers of a neighbour or a shadow hugging the edge, are not part of the letter.
    let kept = 0;
    for (const b of blobs(bits, GLYPH_W, GLYPH_H)) {
      const sliver =
        ((b.x0 === 0 || b.x1 === GLYPH_W) && b.x1 - b.x0 <= 6) || ((b.y0 === 0 || b.y1 === GLYPH_H) && b.y1 - b.y0 <= 6);
      if (b.pixels.length < 8 || sliver) for (const p of b.pixels) bits[p] = 0;
      else kept++;
    }
    if (kept) sheet.push({ ch, bits });
  });
  return sheet;
}
