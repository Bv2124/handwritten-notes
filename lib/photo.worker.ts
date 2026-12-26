// Runs the heavy part of reading a sheet photo off the page, so typing, scrolling and the busy animation
// keep going while big photos are read and letters are cut.

import { cutLetters, decode, readPixels } from "./photoRead.ts";
import type { Gray, Point } from "./scanSheet.ts";

export type Request =
  | { id: number; op: "read"; file: Blob } // an image file: decode, read, and make a small preview
  | { id: number; op: "pixels"; bmp: ImageBitmap } // an already drawn page (a PDF page): read it
  | { id: number; op: "cut"; flat: Gray; corners: Point[]; level: number };

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

function onWhite(src: ImageBitmap, w: number, h: number) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  g.drawImage(src, 0, 0, w, h);
  return { c, rgba: g.getImageData(0, 0, w, h).data };
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const req = e.data;
  try {
    if (req.op === "cut") {
      post({ id: req.id, sheet: cutLetters(req.flat, req.corners, req.level) });
      return;
    }
    const { bmp, w, h } = req.op === "read" ? await decode(req.file) : { bmp: req.bmp, w: req.bmp.width, h: req.bmp.height };
    const { c, rgba } = onWhite(bmp, w, h);
    bmp.close();
    const { flat, auto } = readPixels(rgba, w, h);
    const preview = req.op === "read" ? await c.convertToBlob({ type: "image/jpeg", quality: 0.8 }) : null;
    // A copy of the grey picture goes back; this worker keeps nothing between requests.
    post({ id: req.id, flat, auto, preview }, [flat.data.buffer]);
  } catch (err) {
    post({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
};
