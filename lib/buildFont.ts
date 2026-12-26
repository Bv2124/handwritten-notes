// Builds an OpenType (.otf) font from captured letters.

import opentype from "opentype.js";
import { BASELINE, CAP_H, GLYPH_H, GLYPH_W, fillGaps, inkBounds, isPair, pairCode, type Glyph, type Sheet } from "./glyphs.ts";
import { trace, type Point } from "./trace.ts";

const UNITS = 700 / CAP_H; // font units per picture pixel: a capital is 700 of 1000
// Blank space each side of a letter. Small, because a print hand that joins up writes its letters almost
// touching; measured on the owner's pages, the gap between letters is under a twentieth of their height.
const BEARING = 12;
const SPACE = 300;

/** Look-alikes that typed or pasted text often contains, drawn with the plain character. */
const ALIASES: Record<string, number[]> = {
  "'": [0x2018, 0x2019],
  '"': [0x201c, 0x201d],
  "-": [0x2010, 0x2212],
};

/** Long dashes are the hyphen drawn wider. */
const DASHES: [number, number][] = [
  [0x2013, 1.5], // en dash
  [0x2014, 2.3], // em dash
];

function glyphPath(g: Glyph, wide = 1): { path: opentype.Path; width: number } | null {
  const box = inkBounds(g.bits);
  if (!box) return null;
  const k = (g.k ?? 1) * UNITS;
  const dy = g.dy ?? 0;
  const X = (x: number) => BEARING + (x - box.x0) * k * wide;
  const Y = (y: number) => (BASELINE - y) * k + dy * UNITS;
  const path = new opentype.Path();
  for (const pts of trace(g.bits, GLYPH_W, GLYPH_H)) {
    const mid = (i: number): Point => {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      return [(ax + bx) / 2, (ay + by) / 2];
    };
    const [sx, sy] = mid(pts.length - 1);
    path.moveTo(X(sx), Y(sy));
    pts.forEach(([x, y], i) => {
      const [mx, my] = mid(i);
      path.quadraticCurveTo(X(x), Y(y), X(mx), Y(my));
    });
    path.close();
  }
  return { path, width: Math.round((box.x1 - box.x0) * k * wide + 2 * BEARING) };
}

/** Font names allow only plain letters, digits and spaces reliably. */
export function safeFamily(name: string): string {
  return name.replace(/[^A-Za-z0-9 _-]/g, "").trim() || "My handwriting";
}

export function buildFont(sheet: Sheet, family: string): ArrayBuffer {
  const empty = new opentype.Path();
  const glyphs = [
    new opentype.Glyph({ name: ".notdef", unicode: 0, advanceWidth: SPACE, path: empty }),
    new opentype.Glyph({ name: "space", unicode: 32, advanceWidth: SPACE, path: new opentype.Path() }),
  ];
  glyphs[1].unicodes = [32, 0xa0];
  const order = (g: Glyph) => (isPair(g.ch) ? pairCode(g.ch) : g.ch.charCodeAt(0));
  for (const g of [...sheet].sort((a, b) => order(a) - order(b))) {
    const drawn = glyphPath(g);
    if (!drawn) continue;
    // A joined pair sits in the Private Use Area; the renderer swaps it in for its two letters.
    const code = isPair(g.ch) ? pairCode(g.ch) : g.ch.charCodeAt(0);
    const glyph = new opentype.Glyph({
      name: `uni${code.toString(16).toUpperCase().padStart(4, "0")}`,
      unicode: code,
      advanceWidth: drawn.width,
      path: drawn.path,
    });
    glyph.unicodes = [code, ...(ALIASES[g.ch] ?? [])];
    glyphs.push(glyph);
  }
  const hyphen = sheet.find((g) => g.ch === "-");
  for (const [code, wide] of hyphen ? DASHES : []) {
    const drawn = glyphPath(hyphen!, wide);
    if (drawn) glyphs.push(new opentype.Glyph({ name: `uni${code.toString(16).toUpperCase()}`, unicode: code, advanceWidth: drawn.width, path: drawn.path }));
  }
  return new opentype.Font({
    familyName: safeFamily(family),
    styleName: "Regular",
    unitsPerEm: 1000,
    ascender: 1000,
    descender: -400,
    glyphs,
  }).toArrayBuffer();
}

/** One font per filled copy, named "Name", "Name 2", "Name 3". */
export function buildFonts(sheets: Sheet[], family: string): ArrayBuffer[] {
  return fillGaps(sheets).map((sheet, i) => buildFont(sheet, i ? `${safeFamily(family)} ${i + 1}` : family));
}
