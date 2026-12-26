// The page's side of photo reading: hands the work to a background worker, or does it here when the
// browser can't run one (no module workers or no OffscreenCanvas), so it works everywhere.

import type { Sheet } from "./glyphs.ts";
import { cutLetters, decode, readPixels, type Read } from "./photoRead.ts";
import type { Gray, Point } from "./scanSheet.ts";
import type { Request } from "./photo.worker.ts";

/** A request without its id, kept as one of the request kinds (plain Omit would merge them). */
type NoId<T> = T extends unknown ? Omit<T, "id"> : never;

type Pending = { resolve: (v: never) => void; reject: (e: Error) => void };

let worker: Worker | null | undefined; // undefined: not tried yet; null: not available here
let next = 0;
const pending = new Map<number, Pending>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") throw new Error("no worker");
    worker = new Worker(new URL("./photo.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data as never);
    };
    // A worker that fails to start or dies hands everything back to the page from then on.
    worker.onerror = () => {
      worker?.terminate();
      worker = null;
      for (const p of pending.values()) p.reject(new Error("worker stopped"));
      pending.clear();
    };
  } catch {
    worker = null;
  }
  return worker;
}

function ask<T>(req: NoId<Request>, transfer: Transferable[] = []): Promise<T> {
  const w = getWorker();
  if (!w) return Promise.reject(new Error("no worker"));
  const id = ++next;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: never) => void, reject });
    w.postMessage({ ...req, id }, transfer);
  });
}

/** Runs `inWorker`; if no worker can do it, does the same on the page. */
async function either<T>(inWorker: () => Promise<T>, here: () => Promise<T> | T): Promise<T> {
  if (getWorker()) {
    try {
      return await inWorker();
    } catch (e) {
      // A real reading error comes back the same either way; only a missing or dead worker is retried here.
      if (getWorker()) throw e;
    }
  }
  return here();
}

const asDataUrl = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });

function whiteCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  return { c, g };
}

/** An image file, read: the grey picture, the corners if found, and a small preview to show. */
export function readImage(file: File): Promise<Read & { url: string }> {
  return either(
    async () => {
      const r = await ask<Read & { preview: Blob }>({ op: "read", file });
      return { flat: r.flat, auto: r.auto, url: await asDataUrl(r.preview) };
    },
    async () => {
      const { bmp, w, h } = await decode(file);
      const { c, g } = whiteCanvas(w, h);
      g.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      return { ...readPixels(g.getImageData(0, 0, w, h).data, w, h), url: c.toDataURL("image/jpeg", 0.8) };
    }
  );
}

/** A page already drawn on a canvas (a PDF page), read. The canvas stays as it is. */
export function readCanvas(c: HTMLCanvasElement): Promise<Read & { url: string }> {
  const url = c.toDataURL("image/jpeg", 0.8);
  return either(
    async () => {
      const bmp = await createImageBitmap(c);
      return { ...(await ask<Read>({ op: "pixels", bmp }, [bmp])), url };
    },
    () => ({ ...readPixels(c.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data, c.width, c.height), url })
  );
}

/** Cuts every written character out of a read photo. */
export function cutSheet(flat: Gray, corners: Point[], level: number): Promise<Sheet> {
  return either(
    async () => (await ask<{ sheet: Sheet }>({ op: "cut", flat, corners, level })).sheet,
    () => cutLetters(flat, corners, level)
  );
}

/** For tests: whether the work is going to a worker. */
export const usingWorker = () => !!getWorker();
