// Turning a photo of a paper page into a clean scan: find the page's four corners, straighten it, and even
// out the light. Works on plain pixel arrays, so it can be tested in Node.

import { homography, type Point } from "./scanSheet.ts";

export type { Point };
/** RGBA pixels, four bytes each, row by row. */
export type Pixels = { data: Uint8ClampedArray; w: number; h: number };
export type ScanFilter = "original" | "boost" | "grey" | "bw";

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** The threshold that best splits a histogram into two groups (Otsu's method). */
function otsu(hist: Uint32Array, total: number): number {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let at = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      at = t;
    }
  }
  return at;
}

const quadArea = (q: Point[]) => {
  let a = 0;
  for (let i = 0; i < q.length; i++) {
    const [x1, y1] = q[i];
    const [x2, y2] = q[(i + 1) % q.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
};

/** The whole picture, as corners: top-left, top-right, bottom-right, bottom-left. */
export const wholeImage = (w: number, h: number): Point[] => [
  [0, 0],
  [w, 0],
  [w, h],
  [0, h],
];

/**
 * The corners of the paper in a photo (top-left, top-right, bottom-right, bottom-left), found as the largest
 * bright area that is roughly four-sided. Null when nothing page-like stands out from the background.
 */
export function findPage(px: Pixels): Point[] | null {
  // A small copy is plenty to find the edges, and keeps this quick on big photos.
  const k = Math.min(1, 320 / Math.max(px.w, px.h));
  const w = Math.max(1, Math.round(px.w * k));
  const h = Math.max(1, Math.round(px.h * k));
  const g = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.min(px.w - 1, Math.floor((x + 0.5) / k));
      const sy = Math.min(px.h - 1, Math.floor((y + 0.5) / k));
      const i = (sy * px.w + sx) * 4;
      const v = Math.round(luma(px.data[i], px.data[i + 1], px.data[i + 2]));
      g[y * w + x] = v;
      hist[v]++;
    }
  }
  const t = otsu(hist, w * h);

  // Largest connected bright area.
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let bestArea = 0;
  let bestPts: number[] = [];
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || g[s] <= t) continue;
    let n = 0;
    let top = 0;
    stack[top++] = s;
    seen[s] = 1;
    const pts: number[] = [];
    while (top) {
      const p = stack[--top];
      n++;
      pts.push(p);
      const x = p % w;
      const y = (p / w) | 0;
      const near = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (const q of near) {
        if (q >= 0 && !seen[q] && g[q] > t) {
          seen[q] = 1;
          stack[top++] = q;
        }
      }
    }
    if (n > bestArea) {
      bestArea = n;
      bestPts = pts;
    }
  }
  if (bestArea < w * h * 0.1) return null;

  // Its corners are the points furthest towards each corner of the picture.
  let tl = 0, tr = 0, br = 0, bl = 0;
  let tlV = Infinity, trV = -Infinity, brV = -Infinity, blV = Infinity;
  for (const p of bestPts) {
    const x = p % w;
    const y = (p / w) | 0;
    if (x + y < tlV) (tlV = x + y), (tl = p);
    if (x + y > brV) (brV = x + y), (br = p);
    if (x - y > trV) (trV = x - y), (tr = p);
    if (x - y < blV) (blV = x - y), (bl = p);
  }
  // Pixel centres, pushed out half a pixel to the area's outer edge.
  const at = (p: number, dx: number, dy: number): Point => [((p % w) + 0.5 + dx * 0.5) / k, (((p / w) | 0) + 0.5 + dy * 0.5) / k];
  const quad = [at(tl, -1, -1), at(tr, 1, -1), at(br, 1, 1), at(bl, -1, 1)];
  // A blob that isn't four-sided (a hand, a shadow) fills its corner shape poorly: don't trust it.
  if (quadArea(quad) * k * k < bestArea * 0.75 || bestArea < quadArea(quad) * k * k * 0.75) return null;
  return quad.map(([x, y]) => [Math.max(0, Math.min(px.w, x)), Math.max(0, Math.min(px.h, y))] as Point);
}

/** Width and height for the straightened page: its longer opposite sides. */
export function warpSize(q: Point[]): { w: number; h: number } {
  const d = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  return { w: Math.max(1, Math.round(Math.max(d(q[0], q[1]), d(q[3], q[2])))), h: Math.max(1, Math.round(Math.max(d(q[0], q[3]), d(q[1], q[2])))) };
}

/** The four-cornered area `q` of `src`, stretched flat into a `w` × `h` picture. */
export function warp(src: Pixels, q: Point[], w: number, h: number): Pixels {
  const m = homography(wholeImage(w, h), q);
  const out = new Uint8ClampedArray(w * h * 4);
  const { data, w: sw, h: sh } = src;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      const d = m[6] * cx + m[7] * cy + m[8];
      const fx = Math.max(0, Math.min(sw - 1, (m[0] * cx + m[1] * cy + m[2]) / d - 0.5));
      const fy = Math.max(0, Math.min(sh - 1, (m[3] * cx + m[4] * cy + m[5]) / d - 0.5));
      const x0 = fx | 0;
      const y0 = fy | 0;
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const ax = fx - x0;
      const ay = fy - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const top = data[i00 + c] + (data[i10 + c] - data[i00 + c]) * ax;
        const low = data[i01 + c] + (data[i11 + c] - data[i01 + c]) * ax;
        out[o + c] = top + (low - top) * ay;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, w, h };
}

/** Brightness at the darkest 2% and the brightest 2%: ink and paper. */
function levels(px: Pixels): [number, number] {
  const hist = new Uint32Array(256);
  const n = px.w * px.h;
  for (let i = 0; i < n * 4; i += 4) hist[Math.round(luma(px.data[i], px.data[i + 1], px.data[i + 2]))]++;
  let lo = 0;
  let hi = 255;
  for (let acc = 0; lo < 255 && (acc += hist[lo]) < n * 0.02; ) lo++;
  for (let acc = 0; hi > 0 && (acc += hist[hi]) < n * 0.02; ) hi--;
  if (hi - lo < 32) return [0, 255]; // flat picture: leave it alone
  return [lo, hi];
}

/** A scan look, in place: colours brightened so the paper turns white, grey, or black and white. */
export function applyFilter(px: Pixels, filter: ScanFilter): Pixels {
  if (filter === "original") return px;
  const { data, w, h } = px;
  const [lo, hi] = levels(px);
  const k = 255 / (hi - lo);
  if (filter === "boost") {
    for (let i = 0; i < data.length; i += 4) {
      const r = (data[i] - lo) * k;
      const g = (data[i + 1] - lo) * k;
      const b = (data[i + 2] - lo) * k;
      const y = luma(r, g, b);
      // A little more colour, so ink and highlighter survive the brightening.
      data[i] = y + (r - y) * 1.3;
      data[i + 1] = y + (g - y) * 1.3;
      data[i + 2] = y + (b - y) * 1.3;
    }
    return px;
  }
  const grey = new Float32Array(w * h);
  for (let p = 0, i = 0; p < w * h; p++, i += 4) grey[p] = Math.max(0, Math.min(255, (luma(data[i], data[i + 1], data[i + 2]) - lo) * k));
  if (filter === "grey") {
    for (let p = 0, i = 0; p < w * h; p++, i += 4) data[i] = data[i + 1] = data[i + 2] = grey[p];
    return px;
  }
  // Black and white: each pixel against the average of its neighbourhood, so shadows across the page don't turn black.
  const sum = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += grey[y * w + x];
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row;
    }
  }
  const r = Math.max(6, Math.round(Math.min(w, h) / 40));
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const area = (x1 - x0) * (y1 - y0);
      const mean = (sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0]) / area;
      const v = grey[y * w + x] < mean * 0.85 && grey[y * w + x] < 200 ? 0 : 255;
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
    }
  }
  return px;
}
