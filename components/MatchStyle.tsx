"use client";

// "Match my writing": read the user's own handwritten pages, copy their style, and reuse their letters.

import { useEffect, useRef, useState } from "react";
import type { SavedFont } from "@/lib/fontFile";
import type { HandFont } from "@/lib/fonts";
import type { Sheet } from "@/lib/glyphs";
import { PAGE_W, renderPages, type Paper } from "@/lib/handwriting";
import { toHandFont } from "@/lib/fontLibrary";
import { openPdf } from "@/lib/pdfImport";
import { analysePage, combine, matchWord, toGlyph, toSheets, type Analysis, type PageStats, type Word } from "@/lib/styleAnalyze";
import CreateFont from "./CreateFont";

export type MatchedStyle = {
  ink: string;
  size: number;
  gap: number;
  mess: number;
  paper: Paper;
  slant: number;
  wordGap: number;
};

const MAX_PAGES = 12;
const MAX_WORDS = 120;
// Calibration text: varied everyday words, a page long. A short line repeated gives too few different words,
// and measured unevenness depends on the words, so it would bias the match.
const SAMPLE =
  "we went down to the river early in the morning when the air was still cool and the water was calm. my sister brought " +
  "bread and some fruit, and we sat on the old wooden bench to watch the boats go past. later a man with a small dog " +
  "asked us the way to the station, so we walked with him as far as the bridge. by noon the sun was high and hot, and " +
  "we were glad to find shade under the big trees near the school. in the evening we cooked rice with beans, wrote a " +
  "few letters to our friends, and read until the lamp ran out of oil. the next day it rained from dawn to dusk, so we " +
  "stayed inside, mended a torn jacket, sorted old photos and played cards by the window while the storm passed.";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pause = () => new Promise((r) => setTimeout(r, 30));

function read(c: HTMLCanvasElement) {
  const d = c.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height);
  return analysePage({ data: d.data, w: c.width, h: c.height });
}

/** A canvas as wide as an app page, with `draw` painting onto white. */
function pageCanvas(height: number) {
  const c = document.createElement("canvas");
  c.width = PAGE_W;
  c.height = Math.round(height);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  return c;
}

/** Every page of the chosen PDFs and pictures, up to the limit. */
async function* pagesOf(files: File[], failed: string[]) {
  let n = 0;
  for (const file of files) {
    try {
      if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
        const doc = await openPdf(await file.arrayBuffer());
        try {
          for (let p = 1; p <= doc.numPages && n < MAX_PAGES; p++, n++) {
            const page = await doc.getPage(p);
            const viewport = page.getViewport({ scale: PAGE_W / page.getViewport({ scale: 1 }).width });
            const c = pageCanvas(viewport.height);
            await page.render({ canvas: c, canvasContext: c.getContext("2d")!, viewport }).promise;
            page.cleanup();
            yield c;
          }
        } finally {
          await doc.destroy();
        }
      } else if (n < MAX_PAGES) {
        const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
        const c = pageCanvas((bmp.height * PAGE_W) / bmp.width);
        c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close();
        n++;
        yield c;
      }
    } catch {
      failed.push(file.name);
    }
  }
}

/**
 * Turns measurements into app settings. Each font looks different at the same settings, so the chosen font
 * is drawn with known settings, measured the same way as the user's pages, and the settings solved from that.
 * Messiness also makes writing measure taller and paler, so it is found first and the rest calibrated at it.
 */
async function solve(target: PageStats, font: HandFont, progress: (step: number) => void): Promise<MatchedStyle> {
  let step = 0;
  const sample = async (size: number, mess: number, wordGap: number) => {
    progress(++step);
    await pause();
    const [page] = await renderPages({
      text: SAMPLE,
      family: font.family,
      variants: font.variants,
      scale: font.scale,
      size,
      gap: 2,
      mess,
      wordGap,
      slant: 0,
      paper: "plain",
      look: "print",
      ink: "#111111",
      seed: 7,
    });
    const stats = read(page).stats;
    page.width = page.height = 0;
    return stats;
  };

  // Samples are spaced widely enough that words never run together, or their bobbing would average out.
  const SPACED = 2.5;
  const WIDER = 4.5;
  // 1. Messiness: how far off their line words sit, read off this font's curve (it isn't a straight line).
  const curve: [number, number][] = [];
  for (const m of [0, 0.5, 1]) curve.push([m, (await sample(30, m, SPACED)).wobble]);
  if (!curve.every(([, w]) => Number.isFinite(w))) throw new Error("font");
  let mess = 0;
  if (Number.isFinite(target.wobble)) {
    if (target.wobble >= curve[2][1]) mess = 1;
    else if (target.wobble > curve[0][1]) {
      const i = target.wobble < curve[1][1] ? 0 : 1;
      const [[m0, w0], [m1, w1]] = [curve[i], curve[i + 1]];
      mess = m0 + ((target.wobble - w0) / Math.max(1e-6, w1 - w0)) * (m1 - m0);
    }
  }
  mess = Math.round(clamp(mess, 0, 1) * 20) / 20;

  // 2. Size at that messiness, corrected once more because measured height isn't quite in proportion to size.
  let at = await sample(30, mess, SPACED);
  if (!at.xh) throw new Error("font");
  let size = clamp((30 * target.xh) / at.xh, 16, 40);
  const check = await sample(Math.round(size), mess, SPACED);
  if (check.xh) size = clamp((size * target.xh) / check.xh, 16, 40);
  size = Math.round(size);
  at = await sample(size, mess, SPACED);
  const wide = await sample(size, mess, WIDER);

  // 3. Word spacing in this font's spaces, from how the measured gap moves between the two samples.
  const perSpace = (wide.wordGap - at.wordGap) / (WIDER - SPACED);
  const wordGap =
    target.wordGap && at.wordGap && perSpace > 0 ? clamp(SPACED + (target.wordGap - at.wordGap) / perSpace, 0.5, 5) : 1.5;

  // 4. Ink: the app's own fading lightens it, so the colour is darkened by the amount the sample came out paler.
  const fade = clamp((255 - median3(at.ink)) / (255 - 17), 0.4, 1);
  const ink = target.ink.map((v) => Math.round(clamp(255 - (255 - v) / fade, 0, 255)));

  return {
    ink: `#${ink.map((v) => v.toString(16).padStart(2, "0")).join("")}`,
    size,
    gap: target.pitch ? Math.round(clamp(target.pitch / (size * 1.7), 1.2, 2.4) * 20) / 20 : 1.6,
    mess,
    paper: target.boxed ? "box" : "plain",
    slant: Math.round(clamp(target.slant - at.slant, -0.6, 0.6) * 100) / 100,
    wordGap: Math.round(wordGap * 10) / 10,
  };
}

const SOLVE_STEPS = 7;
const median3 = (v: number[]) => [...v].sort((a, b) => a - b)[1];

function WordRow({ word, image, value, onChange }: { word: Word; image: string; value: string; onChange: (v: string) => void }) {
  const chars = matchWord(word, value);
  return (
    <label className="word">
      <img src={image} alt="A word from your page" />
      <input type="text" value={value} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => onChange(e.target.value)} />
      <span className={value && !chars ? "warn" : "muted"}>
        {!value
          ? `${word.shapes.length} shapes`
          : chars
            ? `✓ ${chars.length} letters`
            : `${word.shapes.length} shapes, ${value.replace(/\s/g, "").length} letters: skipped`}
      </span>
    </label>
  );
}

/** The word as the analyser sees it, black on white. */
function wordImage(word: Word, pageW: number) {
  const pad = 6;
  const c = document.createElement("canvas");
  c.width = word.x1 - word.x0 + pad * 2;
  c.height = word.y1 - word.y0 + pad * 2;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#151a3d";
  for (const s of word.shapes)
    for (const p of s.pixels) g.fillRect((p % pageW) - word.x0 + pad, ((p / pageW) | 0) - word.y0 + pad, 1, 1);
  return c.toDataURL();
}

export default function MatchStyle({
  font,
  onApply,
  onSaved,
  onClose,
}: {
  font: HandFont; // the font the style will be used with
  onApply: (style: MatchedStyle) => void;
  onSaved: (font: SavedFont, stored: boolean) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ style: MatchedStyle; target: PageStats; pages: number; lines: number } | null>(null);
  const [words, setWords] = useState<{ word: Word; image: string; pageW: number }[]>([]);
  const [typed, setTyped] = useState<string[]>([]);
  const [labelling, setLabelling] = useState(false);
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const stale = useRef(false);

  useEffect(() => {
    stale.current = false;
    if (!sheets && !dialog.current?.open) dialog.current?.showModal();
    return () => {
      stale.current = true;
    };
  }, [sheets]);

  async function onFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setBusy(true);
    setResult(null);
    setLabelling(false);
    setTyped([]);
    const failed: string[] = [];
    const analyses: Analysis[] = [];
    try {
      for await (const page of pagesOf(files, failed)) {
        setStatus(`Reading page ${analyses.length + 1}…`);
        await pause();
        analyses.push(read(page));
        page.width = page.height = 0;
        if (stale.current) return;
      }
      const target = combine(analyses.map((a) => a.stats));
      if (!target.lines) {
        setStatus(failed.length ? `Couldn’t open ${failed.join(", ")}.` : "No handwriting found on those pages.");
        return;
      }
      const style = await solve(target, font, (n) => setStatus(`Matching the style to “${font.label}” (${n} of ${SOLVE_STEPS})…`));
      if (stale.current) return;
      setResult({ style, target, pages: analyses.length, lines: target.lines });
      // Words whose shapes look like separate letters are the ones worth typing in.
      const usable = analyses
        .flatMap((a) => a.words.map((word) => ({ word, pageW: a.w, dark: a.dark })))
        .filter(({ word }) => word.shapes.length >= 2 && word.shapes.length <= 14 && word.shapes.every((s) => s.x1 - s.x0 < word.xh * 2.4))
        .slice(0, MAX_WORDS);
      setWords(usable.map(({ word, pageW }) => ({ word, pageW, image: wordImage(word, pageW) })));
      setStatus(failed.length ? `Couldn’t open ${failed.join(", ")}; the rest were read.` : "");
    } catch {
      setStatus("Those pages couldn’t be analysed. Try a clearer scan.");
    } finally {
      setBusy(false);
    }
  }

  const letters = words.flatMap(({ word, pageW }, i) =>
    (matchWord(word, typed[i] ?? "") ?? []).map((ch, k) => ({ ch, k, word, pageW }))
  );
  const covered = [...new Set(letters.map((l) => l.ch))].sort().join("");

  /**
   * The style was matched against the font that was selected. A new font draws differently (its own size,
   * lean and spacing), so the match is worked out again for it before it is applied.
   */
  async function restyle(saved: SavedFont) {
    if (!result) return onClose();
    const hand = toHandFont(saved);
    setBusy(true);
    try {
      const style = await solve(result.target, hand, (n) => setStatus(`Matching your style to “${hand.label}” (${n} of ${SOLVE_STEPS})…`));
      if (stale.current) return;
      onApply(style);
      onClose();
    } catch {
      setBusy(false);
      setStatus(`“${hand.label}” is saved, but your style couldn’t be matched to it. Choose “Use this style” to apply it as measured.`);
    }
  }

  if (sheets) {
    return (
      <CreateFont
        start={sheets}
        onClose={onClose}
        onSaved={(saved, stored) => {
          onSaved(saved, stored);
          setSheets(null);
          void restyle(saved);
        }}
      />
    );
  }

  const style = result?.style;
  return (
    <dialog
      ref={dialog}
      className="maker-dialog"
      aria-labelledby="match-h"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="panel-head">
        <h2 id="match-h">Match my writing</h2>
        <button type="button" className="btn small" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="tool-body">
        <p className="muted">
          Add PDFs or photos of pages you wrote yourself (up to {MAX_PAGES} pages). Flat, straight scans work best. They stay on this
          device.
        </p>
        <div className="row">
          <label className="btn primary">
            Add my pages
            <input type="file" accept="application/pdf,.pdf,image/*" multiple hidden onChange={onFiles} disabled={busy} />
          </label>
        </div>
        {result && style && (
          <>
            <section>
              <h3>
                Your style, from {result.lines} lines on {result.pages} {result.pages === 1 ? "page" : "pages"}
              </h3>
              <ul className="measured">
                <li>
                  Ink <i className="sw" style={{ background: style.ink }} /> {style.ink}
                </li>
                <li>Letter size {style.size}</li>
                <li>Line gap {style.gap.toFixed(2)}</li>
                <li>Word gap {style.wordGap.toFixed(1)}×</li>
                <li>{Math.abs(result.target.slant) < 0.06 ? "Upright" : result.target.slant > 0 ? "Leans forward" : "Leans back"}</li>
                <li>Messiness {Math.round(style.mess * 100)}%</li>
                <li>{style.paper === "box" ? "Boxed pages" : "No border"}</li>
              </ul>
              <div className="row">
                <button type="button" className="btn primary" onClick={() => (onApply(style), onClose())}>
                  Use this style
                </button>
                <span className="muted">Measured against “{font.label}”.</span>
              </div>
            </section>
            <section>
              <h3>Use your own letter shapes</h3>
              <p className="muted">
                Type what each word says, and its letters are cut out for your font. Words written joined-up are skipped.
              </p>
              {!labelling ? (
                <button type="button" className="btn" onClick={() => setLabelling(true)} disabled={!words.length}>
                  {words.length ? `Label words (${words.length} found)` : "No separate letters found"}
                </button>
              ) : (
                <>
                  <div className="words">
                    {words.map((w, i) => (
                      <WordRow
                        key={i}
                        word={w.word}
                        image={w.image}
                        value={typed[i] ?? ""}
                        onChange={(v) => setTyped((t) => Object.assign([...t], { [i]: v }))}
                      />
                    ))}
                  </div>
                  <p className="muted">
                    {covered.length} different characters so far: <code>{covered || "none"}</code>
                  </p>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!letters.length}
                    onClick={() => {
                      setSheets(toSheets(letters.map((l) => toGlyph(l.ch, l.word.shapes[l.k], l.word, l.pageW))));
                    }}
                  >
                    Check letters and save as a font
                  </button>
                </>
              )}
            </section>
          </>
        )}
      </div>
      <p className="status" role="status" aria-live="polite">
        {status}
      </p>
    </dialog>
  );
}
