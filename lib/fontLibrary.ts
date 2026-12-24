// The personal fonts kept in this browser (IndexedDB), and their registration with the page.

import type { HandFont } from "./fonts";
import { MAX_VARIANTS, fromB64, type SavedFont } from "./fontFile";

const DB = "write4u";
const STORE = "fonts";
/** Id given to the single font the app used to keep in localStorage, so saved settings still point to it. */
const LEGACY_ID = "custom";
const LEGACY_KEYS = ["hw-myfont", "hw-myfont-2", "hw-myfont-3"];

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const newId = () => `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const family = (f: SavedFont, i: number) => `w4u-${f.id}-${f.rev}-${i}`;

export function toHandFont(f: SavedFont): HandFont {
  return {
    id: f.id,
    label: f.name,
    family: `"${family(f, 0)}"`,
    variants: f.files.slice(1).map((_, i) => `"${family(f, i + 1)}"`),
    scale: f.scale,
  };
}

export function unregister(id: string) {
  document.fonts.forEach((face) => {
    if (face.family.replace(/"/g, "").startsWith(`w4u-${id}-`)) document.fonts.delete(face);
  });
}

/** Loads the font's files into the page. Throws if any of them is not a readable font. */
export async function register(f: SavedFont) {
  const faces = await Promise.all(f.files.map((x, i) => new FontFace(family(f, i), x.data.slice(0)).load()));
  unregister(f.id);
  for (const face of faces) document.fonts.add(face);
}

/** Saves to this browser. Returns false if the browser refused (private mode, full disk). */
export async function saveFont(f: SavedFont): Promise<boolean> {
  try {
    await run("readwrite", (s) => s.put(f));
    return true;
  } catch {
    return false;
  }
}

export async function deleteFont(id: string) {
  unregister(id);
  try {
    await run("readwrite", (s) => s.delete(id));
  } catch {
    // nothing was stored
  }
}

/** Moves the font the app used to keep in localStorage into the library. */
async function migrate() {
  const files: SavedFont["files"] = [];
  for (const key of LEGACY_KEYS) {
    const b = localStorage.getItem(key);
    if (!b) break;
    files.push({ ext: "ttf", data: fromB64(b).buffer });
  }
  if (!files.length) return;
  const font: SavedFont = { id: LEGACY_ID, name: "My handwriting", created: 0, rev: 0, scale: 1, files: files.slice(0, MAX_VARIANTS) };
  // The old copy is only removed once the new one is safely stored.
  if (await saveFont(font)) for (const key of LEGACY_KEYS) localStorage.removeItem(key);
}

/** All saved fonts, oldest first, registered and ready to draw with. */
export async function loadLibrary(): Promise<SavedFont[]> {
  try {
    await migrate();
  } catch {
    // unreadable old copy; leave it where it is
  }
  let all: SavedFont[] = [];
  try {
    all = await run<SavedFont[]>("readonly", (s) => s.getAll());
  } catch {
    return [];
  }
  const ready: SavedFont[] = [];
  for (const f of all.sort((a, b) => a.created - b.created)) {
    try {
      await register(f);
      ready.push(f);
    } catch {
      // damaged entry; skip it rather than lose the rest
    }
  }
  return ready;
}
