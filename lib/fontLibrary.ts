// The personal fonts kept in this browser (IndexedDB), and their registration with the page.

import type { HandFont } from "./fonts";
import { buildFonts } from "./buildFont";
import { MAX_VARIANTS, fromB64, hasLetters, type SavedFont } from "./fontFile";
import { PAIRS } from "./glyphs";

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

/** False when there is no font database yet. Reading checks first, because opening one creates it. */
async function exists(): Promise<boolean> {
  if (typeof indexedDB.databases !== "function") return true; // can't tell; opening is harmless then
  try {
    return (await indexedDB.databases()).some((d) => d.name === DB);
  } catch {
    return true;
  }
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
    // Every file is built from the sheets with gaps filled, so a pair on any sheet is in every file.
    pairs: hasLetters(f) ? PAIRS.filter((p) => f.sheets!.some((s) => s.some((g) => g.ch === p))) : undefined,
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

/**
 * Saves to this browser: "saved", "failed" if the browser refused (private mode, full disk), or "newer"
 * if this browser already holds a newer version of the font (changed in another tab), which is kept.
 */
export async function saveFont(f: SavedFont): Promise<"saved" | "failed" | "newer"> {
  try {
    const db = await open();
    try {
      const outcome = await new Promise<"saved" | "newer">((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        const store = tx.objectStore(STORE);
        let result: "saved" | "newer" = "saved";
        // Read and write in one transaction, so another tab can't slip a version in between.
        const req = store.get(f.id);
        req.onsuccess = () => {
          const held = req.result as SavedFont | undefined;
          if (held && held.rev >= f.rev) result = "newer";
          else store.put(f);
        };
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
      if (outcome === "saved") keepStorage();
      return outcome;
    } finally {
      db.close();
    }
  } catch {
    return "failed";
  }
}

let askedToKeep = false;
/**
 * Asks the browser not to clear this site's storage on its own (Safari otherwise clears it after 7 days
 * without a visit, and any browser may when the disk is low). Asked once, after the first saved font,
 * since some browsers show the user a question.
 */
function keepStorage() {
  if (askedToKeep) return;
  askedToKeep = true;
  navigator.storage?.persist?.().catch(() => {});
}

/** Removes a font. */
export async function deleteFont(id: string): Promise<void> {
  await removeFont(id);
}

/** Removes a font. False if the browser refused, in which case it comes back on the next visit. */
export async function removeFont(id: string): Promise<boolean> {
  unregister(id);
  try {
    if (!(await exists())) return true;
    await run("readwrite", (s) => s.delete(id));
    return true;
  } catch {
    return false;
  }
}

/**
 * Moves the font the app used to keep in localStorage into the library. Returns it when it works but
 * couldn't be stored, so it can still be used this visit; its old copy is then left where it was.
 */
async function migrate(): Promise<SavedFont | null> {
  const files: SavedFont["files"] = [];
  for (const key of LEGACY_KEYS) {
    const b = localStorage.getItem(key);
    if (!b) break;
    files.push({ ext: "ttf", data: fromB64(b).buffer });
  }
  if (!files.length) return null;
  const font: SavedFont = { id: LEGACY_ID, name: "My handwriting", created: 0, rev: 0, scale: 1, files: files.slice(0, MAX_VARIANTS) };
  // A copy that doesn't load as a font is left alone rather than moved somewhere it can't be seen.
  await register(font);
  // The old copy is only removed once the new one is safely stored.
  if ((await saveFont(font)) !== "failed") {
    for (const key of LEGACY_KEYS) localStorage.removeItem(key);
    return null;
  }
  return font;
}

// Records that aren't fonts share the store under ids starting "__": an unfinished font and the uploaded
// cover page. Keeping them here means "clear all" in Your data removes them with the fonts.
const EXTRA = "__";
const isFont = (r: { id: string }) => !r.id.startsWith(EXTRA);
export type ExtraId = "__draft__" | "__cover__";

/** Keeps a non-font record. False if the browser refused. */
export async function putExtra<T extends object>(id: ExtraId, value: T): Promise<boolean> {
  try {
    await run("readwrite", (s) => s.put({ ...value, id }));
    return true;
  } catch {
    return false;
  }
}

export async function getExtra<T>(id: ExtraId): Promise<(T & { id: string }) | undefined> {
  try {
    if (!(await exists())) return undefined;
    return await run<(T & { id: string }) | undefined>("readonly", (s) => s.get(id));
  } catch {
    return undefined;
  }
}

export async function dropExtra(id: ExtraId) {
  try {
    if (await exists()) await run("readwrite", (s) => s.delete(id));
  } catch {
    // nothing kept
  }
}

export type Library = {
  fonts: SavedFont[]; // registered and ready to draw with, oldest first
  failed: boolean; // the saved fonts couldn't be read at all this time; they may still be there
  skipped: string[]; // names of saved fonts that couldn't be loaded and couldn't be rebuilt
};

/** All saved fonts, registered and ready to draw with. */
export async function loadLibrary(): Promise<Library> {
  let legacy: SavedFont | null = null;
  try {
    legacy = await migrate();
  } catch {
    // unreadable old copy; leave it where it is
  }
  let all: SavedFont[] = [];
  try {
    if (await exists()) all = (await run<SavedFont[]>("readonly", (s) => s.getAll())).filter(isFont);
  } catch {
    return { fonts: legacy ? [legacy] : [], failed: true, skipped: [] };
  }
  if (legacy && !all.some((f) => f.id === legacy.id)) all.push(legacy);
  // All at once, so startup waits for the slowest font rather than the sum of them.
  const loaded = await Promise.all(
    all.map(async (f) => {
      try {
        await register(f);
        return f;
      } catch {
        // A font made here can be rebuilt from its letters; anything else is skipped, not lost.
        if (!hasLetters(f)) return null;
        try {
          const rebuilt = { ...f, files: buildFonts(f.sheets!, f.name).map((data) => ({ data, ext: "otf" })) };
          await register(rebuilt);
          return rebuilt;
        } catch {
          return null;
        }
      }
    })
  );
  return {
    fonts: loaded.filter((f): f is SavedFont => !!f).sort((a, b) => a.created - b.created),
    failed: false,
    skipped: all.filter((_, i) => !loaded[i]).map((f) => f.name),
  };
}

/** The saved fonts as stored, without loading them into the page. For showing what is kept. */
export async function readLibrary(): Promise<SavedFont[]> {
  try {
    if (!(await exists())) return [];
    const all = (await run<SavedFont[]>("readonly", (s) => s.getAll())).filter(isFont);
    return all.sort((a, b) => a.created - b.created);
  } catch {
    return [];
  }
}

/** Removes every saved font and the database that held them. */
export async function clearLibrary() {
  for (const f of await readLibrary()) unregister(f.id);
  try {
    await run("readwrite", (s) => s.clear());
  } catch {
    // nothing was stored
  }
  // Best effort: the store is already empty if another tab holds the database open.
  await new Promise<void>((done) => {
    try {
      const req = indexedDB.deleteDatabase(DB);
      req.onsuccess = req.onerror = req.onblocked = () => done();
    } catch {
      done();
    }
  });
  for (const key of LEGACY_KEYS) localStorage.removeItem(key);
}
