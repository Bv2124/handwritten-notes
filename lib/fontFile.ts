// A saved personal font, and the .write4u.json backup file that carries it between devices.

import { CHARSET, GLYPH_H, GLYPH_W, packBits, unpackBits, type Sheet } from "./glyphs.ts";

export const MAX_VARIANTS = 3;
export const FONT_EXT = /\.(ttf|otf|woff2?)$/i;

export type FontFileData = { data: ArrayBuffer; ext: string };

export type SavedFont = {
  id: string;
  name: string;
  created: number;
  rev: number; // bumped on every change to the letter shapes
  scale: number; // size correction, as for the built-in fonts
  files: FontFileData[]; // 1-3 copies of the same handwriting
  sheets?: Sheet[]; // captured letters, when the font was made here
};

function toB64(u: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
  return btoa(s);
}

export function fromB64(b: string): Uint8Array<ArrayBuffer> {
  const s = atob(b);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

export function toBackup(f: SavedFont): string {
  return JSON.stringify({
    format: "write4u-hand",
    version: 1,
    name: f.name,
    scale: f.scale,
    files: f.files.map((x) => ({ ext: x.ext, data: toB64(new Uint8Array(x.data)) })),
    sheets: f.sheets?.map((sheet) => sheet.map((g) => ({ ch: g.ch, dy: g.dy, k: g.k, bits: toB64(packBits(g.bits)) }))),
  });
}

/** Reads a backup file, keeping only well-formed parts. Throws if there is no usable font in it. */
export function fromBackup(json: string): Pick<SavedFont, "name" | "scale" | "files" | "sheets"> {
  const bad = () => new Error("Not a Write4U handwriting backup.");
  const o = JSON.parse(json);
  if (o?.format !== "write4u-hand" || o.version !== 1 || !Array.isArray(o.files)) throw bad();
  const files: FontFileData[] = o.files.slice(0, MAX_VARIANTS).map((x: { ext?: unknown; data?: unknown }) => {
    if (typeof x?.data !== "string" || typeof x.ext !== "string" || !FONT_EXT.test(`.${x.ext}`)) throw bad();
    return { ext: x.ext.toLowerCase(), data: fromB64(x.data).buffer };
  });
  if (!files.length) throw bad();
  const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && v >= lo && v <= hi ? v : undefined);
  const packedSize = Math.ceil((GLYPH_W * GLYPH_H) / 8);
  const sheets: Sheet[] | undefined = Array.isArray(o.sheets)
    ? o.sheets.slice(0, MAX_VARIANTS).map((sheet: unknown) => {
        if (!Array.isArray(sheet)) throw bad();
        return sheet.slice(0, CHARSET.length).map((g) => {
          if (!CHARSET.includes(g?.ch) || typeof g.bits !== "string") throw bad();
          const packed = fromB64(g.bits);
          if (packed.length !== packedSize) throw bad();
          return { ch: g.ch as string, bits: unpackBits(packed), dy: num(g.dy, -80, 80), k: num(g.k, 0.4, 2.5) };
        });
      })
    : undefined;
  return {
    name: typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 60) : "My handwriting",
    scale: num(o.scale, 0.4, 2) ?? 1,
    files,
    sheets,
  };
}
