// Turns a black-and-white picture into smooth closed outlines that keep the stroke's real thickness.
// Outer edges run clockwise on screen (y down) and holes the other way, so a nonzero fill keeps holes open.

export type Point = [number, number];

// Directions: right, down, left, up.
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/** Pixel-edge loops around every ink area. */
function loops(bits: Uint8Array, w: number, h: number): Point[][] {
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && bits[y * w + x] === 1;
  const W = w + 1;
  const edges = new Uint8Array(W * (h + 1)); // per corner: a bit for each direction an edge leaves in
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on(x, y)) continue;
      if (!on(x, y - 1)) edges[y * W + x] |= 1;
      if (!on(x + 1, y)) edges[y * W + x + 1] |= 2;
      if (!on(x, y + 1)) edges[(y + 1) * W + x + 1] |= 4;
      if (!on(x - 1, y)) edges[(y + 1) * W + x] |= 8;
    }
  }
  const out: Point[][] = [];
  for (let start = 0; start < edges.length; start++) {
    while (edges[start]) {
      let x = start % W;
      let y = (start / W) | 0;
      let d = 0;
      while (!(edges[start] & (1 << d))) d++;
      const loop: Point[] = [];
      for (;;) {
        edges[y * W + x] &= ~(1 << d);
        loop.push([x, y]);
        x += DX[d];
        y += DY[d];
        const here = edges[y * W + x];
        // Where two diagonal pixels meet, turn right so they stay separate shapes.
        const next = [1, 0, 3, 2].map((t) => (d + t) % 4).find((n) => here & (1 << n));
        if (next === undefined) break;
        d = next;
      }
      out.push(loop);
    }
  }
  return out;
}

function area(p: Point[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i];
    const [x2, y2] = p[(i + 1) % p.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

/** Rounds off the pixel staircase. */
function smooth(p: Point[]): Point[] {
  let pts = p.map(([x, y], i): Point => {
    const [nx, ny] = p[(i + 1) % p.length];
    return [(x + nx) / 2, (y + ny) / 2];
  });
  for (let pass = 0; pass < 2; pass++) {
    pts = pts.map(([x, y], i): Point => {
      const [ax, ay] = pts[(i + pts.length - 1) % pts.length];
      const [bx, by] = pts[(i + 1) % pts.length];
      return [(ax + 2 * x + bx) / 4, (ay + 2 * y + by) / 4];
    });
  }
  return pts;
}

/** Ramer-Douglas-Peucker: drops points that lie within `eps` of the line through their neighbours. */
function thin(p: Point[], eps: number): Point[] {
  if (p.length < 3) return p;
  const [ax, ay] = p[0];
  const [bx, by] = p[p.length - 1];
  const len = Math.hypot(bx - ax, by - ay);
  let far = 0;
  let best = 0;
  for (let i = 1; i < p.length - 1; i++) {
    const [x, y] = p[i];
    const d = len ? Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / len : Math.hypot(x - ax, y - ay);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  if (best <= eps) return [p[0], p[p.length - 1]];
  return [...thin(p.slice(0, far + 1), eps).slice(0, -1), ...thin(p.slice(far), eps)];
}

export function trace(bits: Uint8Array, w: number, h: number, eps = 0.6): Point[][] {
  const out: Point[][] = [];
  for (const loop of loops(bits, w, h)) {
    if (Math.abs(area(loop)) < 4) continue; // a stray pixel or two
    const s = smooth(loop);
    const pts = thin([...s, s[0]], eps).slice(0, -1);
    if (pts.length >= 3) out.push(pts);
  }
  return out;
}
