// The captured letters a personal font is built from. A glyph is a small black-and-white picture of one
// character, cut from the template sheet or drawn on screen.

/** Printable ASCII, "!" to "~": the characters on the template, in order. */
export const CHARSET: string[] = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i));

export const PX_PER_MM = 10;
/** A glyph picture is the writing area of one template cell. */
export const GLYPH_W = 205; // 20.5 mm
export const GLYPH_H = 160; // 16 mm
export const BASELINE = 115; // row the letters sit on
export const CAP_H = 80; // baseline to the top of a capital
export const X_H = 50; // baseline to the top of a small letter

export type Glyph = {
  ch: string;
  bits: Uint8Array; // GLYPH_W x GLYPH_H, 1 = ink
  dy?: number; // nudge up (+) or down (-), in picture pixels
  k?: number; // size correction, 1 = as written
};

/** One filled-in copy of the alphabet. */
export type Sheet = Glyph[];

export function inkBounds(bits: Uint8Array) {
  let x0 = GLYPH_W;
  let y0 = GLYPH_H;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < GLYPH_H; y++) {
    for (let x = 0; x < GLYPH_W; x++) {
      if (!bits[y * GLYPH_W + x]) continue;
      if (x < x0) x0 = x;
      if (x + 1 > x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y + 1 > y1) y1 = y + 1;
    }
  }
  return x1 ? { x0, y0, x1, y1 } : null;
}

/** 8 pixels per byte, for the backup file. */
export function packBits(bits: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >> 3] |= 1 << (i & 7);
  return out;
}

export function unpackBits(packed: Uint8Array): Uint8Array {
  const out = new Uint8Array(GLYPH_W * GLYPH_H);
  for (let i = 0; i < out.length; i++) out[i] = (packed[i >> 3] >> (i & 7)) & 1;
  return out;
}

/** Adds each copy's missing characters from the others, so no copy falls back to a different font. */
export function fillGaps(sheets: Sheet[]): Sheet[] {
  return sheets.map((sheet) => {
    const have = new Set(sheet.map((g) => g.ch));
    const extra: Glyph[] = [];
    for (const other of sheets) {
      for (const g of other) {
        if (!have.has(g.ch)) {
          have.add(g.ch);
          extra.push(g);
        }
      }
    }
    return [...sheet, ...extra];
  });
}

export function missingChars(sheets: Sheet[]): string[] {
  const have = new Set(sheets.flat().map((g) => g.ch));
  return CHARSET.filter((c) => !have.has(c));
}
