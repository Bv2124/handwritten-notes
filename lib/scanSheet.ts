// Reads a photo or scan of a filled-in template: evens out the light, finds the corner squares,
// undoes the camera angle and cuts out each character. Works on plain arrays so it can be tested in Node.

import { GLYPH_H, GLYPH_W, type Sheet } from "./glyphs.ts";
import { DOT, MARKERS, V1, V2, VERSION_DOT, writingArea, type Layout } from "./template.ts";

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
    if (b.x0 === 0 || b.y0 === 0 || b.x1 === w || b.y1 === h) continue;
    const n = b.pixels.length;
    // A page filling only a third of the photo's short side still has squares above the lower limit.
    const side = Math.sqrt(n);
    if (side < short * 0.008 || side > short * 0.09) continue;
    // Shape from the spread of its pixels, which doesn't change as the photo turns: a filled square spreads
    // equally every way (variance side²/12), and its corners reach about 2.45 spreads from the middle where
    // a round blob's edge reaches 2.0. The old box-filling test failed past a ~21° tilt.
    let sx = 0;
    let sy = 0;
    for (const p of b.pixels) {
      sx += p % w;
      sy += (p / w) | 0;
    }
    const cx = sx / n;
    const cy = sy / n;
    let xx = 0;
    let yy = 0;
    let xy = 0;
    let far = 0;
    for (const p of b.pixels) {
      const dx = (p % w) - cx;
      const dy = ((p / w) | 0) - cy;
      xx += dx * dx;
      yy += dy * dy;
      xy += dx * dy;
      far = Math.max(far, dx * dx + dy * dy);
    }
    xx /= n;
    yy /= n;
    xy /= n;
    const mid = (xx + yy) / 2;
    const spread = Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy);
    const big = mid + spread;
    const small = mid - spread;
    if (small <= 0 || big / small > 1.6) continue; // stretched: a line or a rectangle
    if (Math.abs(n / (12 * Math.sqrt(big * small)) - 1) > 0.25) continue; // hollow or ragged
    const reach = Math.sqrt(far / Math.sqrt(big * small));
    if (reach < 2.2 || reach > 2.8) continue; // round (2.0) or spiky
    squares.push([cx, cy]);
  }
  if (squares.length < 4) return null;
  return orient(flat, clockwise(outermost(squares)));
}

/**
 * The four candidates that span the most: the one furthest from the middle, the one furthest from that,
 * then the furthest on each side of the line between them. Unlike picking the top-left-most and so on,
 * this holds at any turn of the photo, 45° included.
 */
function outermost(pts: Point[]): Point[] {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const d2 = (a: Point, b: Point) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  const a = pts.reduce((best, p) => (d2(p, [cx, cy]) > d2(best, [cx, cy]) ? p : best));
  const c = pts.reduce((best, p) => (d2(p, a) > d2(best, a) ? p : best));
  const side = (p: Point) => (c[0] - a[0]) * (p[1] - a[1]) - (c[1] - a[1]) * (p[0] - a[0]);
  const b = pts.reduce((best, p) => (side(p) > side(best) ? p : best));
  const d = pts.reduce((best, p) => (side(p) < side(best) ? p : best));
  return [a, b, c, d];
}

/** Points sorted clockwise on screen (y grows downwards) round their middle. */
function clockwise(pts: Point[]): Point[] {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return [...pts].sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
}

/** Four corners going clockwise round the photo, turned until the orientation square lands on ink. */
function orient(flat: Gray, corners: Point[]): Point[] | null {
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

/**
 * Corners the user tapped, in whatever order: put clockwise round their centre, then turned to the sheet's
 * top-left, top-right, bottom-right, bottom-left by the orientation square. `sure` is false when that square
 * wasn't found (taps off the squares); the order then starts at the photo's top-left.
 */
export function orderCorners(flat: Gray, taps: Point[]): { corners: Point[]; sure: boolean } {
  const ring = clockwise(taps);
  const found = orient(flat, ring);
  if (found) return { corners: found, sure: true };
  const first = ring.reduce((best, p, i) => (p[0] + p[1] < ring[best][0] + ring[best][1] ? i : best), 0);
  return { corners: ring.map((_, i) => ring[(i + first) % 4]), sure: false };
}

/** Cuts every written character out of a flattened photo. Empty cells are left out. */
/** Which layout a sheet was printed with: version 2 sheets have a second small square at the top. */
export function sheetLayout(flat: Gray, corners: Point[]): Layout {
  const m = homography(MARKERS, corners);
  const d = VERSION_DOT.size / 4;
  const spots: Point[] = [[0, 0], [-d, -d], [d, -d], [d, d], [-d, d]];
  const dark = spots.filter(([dx, dy]) => sample(flat, ...project(m, VERSION_DOT.x + dx, VERSION_DOT.y + dy)) < 128).length;
  return dark >= 4 ? V2 : V1;
}

export function extractGlyphs(flat: Gray, corners: Point[], level = INK_LEVEL, layout = sheetLayout(flat, corners)): Sheet {
  const m = homography(MARKERS, corners);
  const sheet: Sheet = [];
  const k = layout.pxPerMm;
  layout.chars.forEach((ch, i) => {
    const a = writingArea(i, layout);
    const bits = new Uint8Array(GLYPH_W * GLYPH_H);
    for (let y = 0; y < GLYPH_H; y++) {
      for (let x = 0; x < GLYPH_W; x++) {
        const [u, v] = project(m, a.x + (x + 0.5) / k, a.y + (y + 0.5) / k);
        if (sample(flat, u, v) < level * 255) bits[y * GLYPH_W + x] = 1;
      }
    }
    // Specks, and slivers of a neighbour or a shadow hugging the edge, are not part of the letter.
    const parts = blobs(bits, GLYPH_W, GLYPH_H);
    const touchesSide = (b: (typeof parts)[number]) => b.x0 === 0 || b.x1 === GLYPH_W;
    const touchesEnd = (b: (typeof parts)[number]) => b.y0 === 0 || b.y1 === GLYPH_H;
    const biggest = Math.max(0, ...parts.map((b) => b.pixels.length));
    let kept = 0;
    let edge = false;
    for (const b of parts) {
      const sliver =
        (touchesSide(b) && b.x1 - b.x0 <= 6) ||
        // An underscore written low reaches the bottom and is thin, but it is the letter itself.
        (touchesEnd(b) && b.y1 - b.y0 <= 6 && !(ch === "_" && b.pixels.length === biggest));
      // A piece of the next letter (the bar of a t reaching across) touches the edge and is much smaller
      // than the letter. Kept, it would widen the letter's spacing in the font.
      const neighbour = (touchesSide(b) || touchesEnd(b)) && b.pixels.length < biggest * 0.15;
      if (b.pixels.length < 8 || sliver || neighbour) {
        for (const p of b.pixels) bits[p] = 0;
        continue;
      }
      kept++;
      if (touchesSide(b) || touchesEnd(b)) edge = true;
    }
    if (kept) sheet.push(edge ? { ch, bits, edge } : { ch, bits });
  });
  return sheet;
}
