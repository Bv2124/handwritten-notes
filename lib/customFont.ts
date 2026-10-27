import { CUSTOM_FONT_FAMILY } from "./fonts";

// Up to 3 files of the same handwriting. Variant 0 keeps the original key and family name.
export const MAX_VARIANTS = 3;
const storageKey = (i: number) => (i ? `hw-myfont-${i + 1}` : "hw-myfont");
const familyName = (i: number) => (i ? `${CUSTOM_FONT_FAMILY} ${i + 1}` : CUSTOM_FONT_FAMILY);

/** CSS font-family values for the uploaded variants after the first, for random per-letter picking. */
export function customVariantFamilies(count: number): string[] {
  return Array.from({ length: Math.max(0, count - 1) }, (_, i) => `"${familyName(i + 1)}"`);
}

function bufToB64(buf: ArrayBuffer) {
  const u = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < u.length; i += 32768) {
    s += String.fromCharCode(...u.subarray(i, i + 32768));
  }
  return btoa(s);
}

function b64ToBuf(b: string) {
  const s = atob(b);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}

function dropFaces(from: number) {
  document.fonts.forEach((f) => {
    const fam = f.family.replace(/"/g, "");
    for (let i = from; i < MAX_VARIANTS; i++) if (fam === familyName(i)) document.fonts.delete(f);
  });
}

/** Registers a font file with the browser under the "My handwriting" name (or "My handwriting N" for variant N-1). */
export async function registerCustomFont(buf: ArrayBuffer, variant = 0) {
  const face = new FontFace(familyName(variant), buf);
  await face.load();
  document.fonts.forEach((f) => {
    if (f.family.replace(/"/g, "") === familyName(variant)) document.fonts.delete(f);
  });
  document.fonts.add(face);
}

/** Loads a font file the user picked and keeps a copy in this browser. Returns false if it was too big to keep. */
export async function loadFontFile(file: File): Promise<boolean> {
  return loadFontFiles([file]);
}

/** Loads 1-3 files of the same handwriting as variants, replacing any earlier upload. Returns false if any was too big to keep. */
export async function loadFontFiles(files: File[]): Promise<boolean> {
  const bufs = await Promise.all(files.slice(0, MAX_VARIANTS).map((f) => f.arrayBuffer()));
  for (let i = 0; i < bufs.length; i++) await registerCustomFont(bufs[i].slice(0), i);
  dropFaces(bufs.length);
  let kept = true;
  for (let i = 0; i < MAX_VARIANTS; i++) {
    try {
      if (i < bufs.length) localStorage.setItem(storageKey(i), bufToB64(bufs[i]));
      else localStorage.removeItem(storageKey(i));
    } catch {
      kept = false;
      // Restore stops at the first missing key, so a stale later variant can't come back.
      try {
        localStorage.removeItem(storageKey(i));
      } catch {
        // ignore
      }
    }
  }
  return kept;
}

/** Restores previously uploaded fonts. Returns how many variants were found (0 = none). */
export async function restoreCustomFont(): Promise<number> {
  let n = 0;
  for (let i = 0; i < MAX_VARIANTS; i++) {
    try {
      const b = localStorage.getItem(storageKey(i));
      if (!b) break;
      await registerCustomFont(b64ToBuf(b), i);
      n++;
    } catch {
      break;
    }
  }
  return n;
}

export function forgetCustomFont() {
  for (let i = 0; i < MAX_VARIANTS; i++) {
    try {
      localStorage.removeItem(storageKey(i));
    } catch {
      // ignore
    }
  }
  dropFaces(0);
}
