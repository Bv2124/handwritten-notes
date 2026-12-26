// Reading a photo of the handwriting sheet: the steps that don't need the page, so they can run in a worker.

import { extractGlyphs, findMarkers, flatten, type Gray, type Point } from "./scanSheet.ts";
import type { Sheet } from "./glyphs.ts";

/** The most the reading uses across; a bigger photo only costs memory and time. */
export const MAX_SIDE = 2400;

/**
 * Pixels to the evened-out grey picture the scanner reads. The darkest of the three colour channels is used,
 * not brightness: light-blue ink and pencil stay dark enough to read (blue ink is dark in red), while the
 * pale grey guide lines stay pale in every channel.
 */
export function toFlat(rgba: Uint8ClampedArray, w: number, h: number): Gray {
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = Math.min(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  return flatten({ data: gray, w, h });
}

export type Read = { flat: Gray; auto: Point[] | null };

export function readPixels(rgba: Uint8ClampedArray, w: number, h: number): Read {
  const flat = toFlat(rgba, w, h);
  return { flat, auto: findMarkers(flat) };
}

export function cutLetters(flat: Gray, corners: Point[], level: number): Sheet {
  return extractGlyphs(flat, corners, level);
}

/** Decodes an image file at working size, onto white. Works on the page and in a worker. */
export async function decode(file: Blob): Promise<{ bmp: ImageBitmap; w: number; h: number }> {
  // A big photo (a 48 MP phone camera) is decoded straight to a working size instead of at full size,
  // which can run a phone out of memory.
  const bmp = await createImageBitmap(
    file,
    file.size > 3_000_000 ? { imageOrientation: "from-image", resizeWidth: MAX_SIDE, resizeQuality: "high" } : { imageOrientation: "from-image" }
  );
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  return { bmp, w: Math.round(bmp.width * k), h: Math.round(bmp.height * k) };
}
