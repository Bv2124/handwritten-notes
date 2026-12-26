// Puts the OCR reader's files in public/ocr, so the app serves them itself and never asks another site for them
// (the production security policy would block that anyway). Runs before `dev` and `build`.
//   worker.min.js and the engines come from node_modules (tesseract.js and tesseract.js-core).
//   Language data isn't on npm in this form, so it is downloaded once from the tesseract.js data packages and kept.
// Files already in place are left alone, so after the first run this is instant and needs no network.

import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "public", "ocr");

/** Keep in step with OCR_LANGUAGES in lib/ocr.ts. */
const LANGS = ["eng", "fra", "deu", "spa", "ita", "por", "nld"];
/** The data tesseract.js uses for its LSTM engine (oem 1). */
const DATA = "4.0.0_best_int";
const ENGINES = ["tesseract-core-relaxedsimd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-lstm.wasm.js"];

const exists = async (f) => !!(await stat(f).catch(() => null));

async function copy(from, to) {
  if (await exists(to)) return;
  await mkdir(path.dirname(to), { recursive: true });
  await copyFile(from, to);
  console.log("ocr-assets: copied", path.relative(root, to));
}

const tessDir = path.dirname(require.resolve("tesseract.js/package.json"));
const coreDir = path.dirname(require.resolve("tesseract.js-core/package.json"));
await copy(path.join(tessDir, "dist", "worker.min.js"), path.join(out, "worker.min.js"));
for (const e of ENGINES) await copy(path.join(coreDir, e), path.join(out, "core", e));

let missing = 0;
for (const lang of LANGS) {
  const to = path.join(out, "lang", `${lang}.traineddata.gz`);
  if (await exists(to)) continue;
  const url = `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${lang}/${DATA}/${lang}.traineddata.gz`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await mkdir(path.dirname(to), { recursive: true });
    await writeFile(to, Buffer.from(await res.arrayBuffer()));
    console.log("ocr-assets: downloaded", path.relative(root, to));
  } catch (e) {
    missing++;
    console.warn(`ocr-assets: couldn't download ${lang} language data (${e.message}). OCR in that language won't work until this runs again with a connection.`);
  }
}
// A missing language is only warned about: it shouldn't stop the app from building.
if (missing) console.warn(`ocr-assets: ${missing} language file(s) missing.`);
