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
import { useModal } from "./useModal";
import { askConfirm } from "./ask";

export type MatchedStyle = {
  ink: string;
  size: number;
  gap: number;
  mess: number;
  paper: Paper;
  slant: number;
  wordGap: number;
  fittedTo: string; // id of the font these numbers were worked out for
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
async function* pagesOf(files: File[], failed: string[], max = MAX_PAGES) {
  let n = 0;
  for (const file of files) {
    try {
      if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
        const doc = await openPdf(await file.arrayBuffer());
        try {
          for (let p = 1; p <= doc.numPages && n < max; p++, n++) {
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
      } else if (n < max) {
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
      pairs: font.pairs,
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
    fittedTo: font.id,
    ink: `#${ink.map((v) => v.toString(16).padStart(2, "0")).join("")}`,
    size,
    gap: target.pitch ? Math.round(clamp(target.pitch / (size * 1.7), 1.2, 3) * 20) / 20 : 1.6,
    mess,
    paper: target.boxed ? "box" : "plain",
    slant: Math.round(clamp(target.slant - at.slant, -0.6, 0.6) * 100) / 100,
    wordGap: Math.round(wordGap * 10) / 10,
  };
}

const SOLVE_STEPS = 7;

type Measured = "ink" | "size" | "gap" | "wordGap" | "slant" | "mess" | "paper";

/** Messiness in words: it is the roughest of the readings, so a precise percent would overstate it. */
const messWords = (m: number) => `${m < 0.25 ? "Tidy" : m < 0.6 ? "Natural" : "Loose"} (about ${Math.round(m * 100)}%)`;

/** Each measured value, with the current setting it would replace. */
function measuredRows(style: MatchedStyle, now: Partial<MatchedStyle>, slant: string) {
  const rows: { key: Measured; label: string; from?: string; toText: string; to: React.ReactNode }[] = [
    { key: "ink", label: "Ink colour", from: now.ink, toText: style.ink, to: <><i className="sw" style={{ background: style.ink }} /> {style.ink}</> },
    { key: "size", label: "Size", from: now.size?.toString(), toText: String(style.size), to: String(style.size) },
    { key: "gap", label: "Line gap", from: now.gap?.toFixed(2), toText: style.gap.toFixed(2), to: style.gap.toFixed(2) },
    {
      key: "wordGap",
      label: "Word gap",
      from: now.wordGap === undefined ? "usual" : `${now.wordGap.toFixed(1)} spaces`,
      toText: `${style.wordGap.toFixed(1)} spaces`,
      to: `${style.wordGap.toFixed(1)} spaces`,
    },
    { key: "slant", label: "Slant", toText: slant, to: slant },
    {
      key: "mess",
      label: "Messiness (a rough estimate)",
      from: now.mess === undefined ? undefined : messWords(now.mess),
      toText: messWords(style.mess),
      to: messWords(style.mess),
    },
    {
      key: "paper",
      label: "Paper",
      from: now.paper === undefined ? undefined : now.paper === "box" ? "Box border" : "Plain",
      toText: style.paper === "box" ? "Box border" : "Plain",
      to: style.paper === "box" ? "Box border" : "Plain",
    },
  ];
  return rows;
}

/** A small picture of a page with the words that were found outlined, so the user can see what was read. */
function detectedPreview(page: HTMLCanvasElement, a: Analysis): string {
  const k = 240 / page.width;
  const c = document.createElement("canvas");
  c.width = 240;
  c.height = Math.round(page.height * k);
  const g = c.getContext("2d")!;
  g.drawImage(page, 0, 0, c.width, c.height);
  g.strokeStyle = "#1d35b8";
  g.lineWidth = 1;
  for (const w of a.words) g.strokeRect(w.x0 * k - 0.5, w.y0 * k - 0.5, (w.x1 - w.x0) * k + 1, (w.y1 - w.y0) * k + 1);
  return c.toDataURL("image/jpeg", 0.8);
}
const median3 = (v: number[]) => [...v].sort((a, b) => a - b)[1];

function WordRow({ word, image, value, onChange }: { word: Word; image: string; value: string; onChange: (v: string) => void }) {
  const chars = matchWord(word, value);
  return (
    <label className="word">
      <img src={image} alt="A word from your page" />
      <input type="text" value={value} placeholder="What does it say?" aria-label="What this word says" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => onChange(e.target.value)} />
      <span className="muted">
        {!value
          ? "Type the word you see, or leave it blank."
          : chars
            ? `✓ ${chars.length} letters used`
            : "Some letters touch here, so this word can’t be used. That’s fine: leave it blank."}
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

// Letters most worth having in a personal font; shown as "still missing" while labelling.
const COMMON = "abcdefghijklmnopqrstuvwxyz";

type Step = "todo" | "open" | "active" | "done"; // open: available now, but not the step in progress

/** One numbered step of the tool, with its state shown as a number, a tick, or highlighted. */
function StepCard({ n, state, title, summary, optional, children }: {
  n: number;
  state: Step;
  title: string;
  summary: string;
  optional?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <section className="step" data-state={state} aria-current={state === "active" ? "step" : undefined}>
      <span className="step-mark" aria-hidden="true">
        {state === "done" ? "✓" : n}
      </span>
      <div className="step-main">
        <h3>
          {title}
          {optional && <span className="tag">Optional</span>}
          <span className="sr-only">{state === "done" ? " (done)" : state === "active" ? " (current step)" : ""}</span>
        </h3>
        <p className="muted">{summary}</p>
        {children}
      </div>
    </section>
  );
}

export default function MatchStyle({
  font,
  current = {},
  takenNames,
  onApply,
  onSaved,
  onClose,
}: {
  font: HandFont; // the font the style will be used with
  current?: Partial<MatchedStyle>; // the settings in use now, shown next to the measured ones
  takenNames: string[]; // names of the saved fonts, so a new one gets its own
  onApply: (style: Partial<MatchedStyle>) => void; // only the values the user chose to apply
  onSaved: (font: SavedFont, stored: boolean) => void;
  onClose: () => void;
}) {
  const dialog = useModal(onClose);
  const pageInput = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null); // null = can't tell how long
  const [failedFiles, setFailedFiles] = useState<string[]>([]);
  // fittedTo: the font the style was worked out for.
  const [result, setResult] = useState<{ style: MatchedStyle; target: PageStats; pages: number; lines: number; fittedTo: string } | null>(null);
  const [applied, setApplied] = useState(false); // the measured style is on the pages behind this window
  // Which measured values to apply: a reading that looks wrong can be left out.
  const [pick, setPick] = useState<Record<Measured, boolean>>(() => ({ ink: true, size: true, gap: true, wordGap: true, slant: true, mess: true, paper: true }));
  const kept = useRef<Analysis[]>([]); // pages read so far, so more can be added
  const adding = useRef(false); // the file picker was opened to add pages rather than replace them
  const [previews, setPreviews] = useState<{ name: string; url: string }[]>([]);
  const [words, setWords] = useState<{ word: Word; image: string; pageW: number }[]>([]);
  const [typed, setTyped] = useState<string[]>([]);
  const [labelling, setLabelling] = useState(false);
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const stale = useRef(false);

  useEffect(() => {
    stale.current = false;
    return () => {
      stale.current = true;
    };
  }, []);

  async function onFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    const add = adding.current && kept.current.length > 0;
    setBusy(true);
    setResult(null);
    setApplied(false);
    setLabelling(false);
    setTyped([]);
    setWords([]);
    setFailedFiles([]);
    setProgress(null);
    const failed: string[] = [];
    const analyses: Analysis[] = add ? [...kept.current] : [];
    const shown = add ? [...previews] : [];
    if (!add) setPreviews([]);
    try {
      for await (const page of pagesOf(files, failed, MAX_PAGES - analyses.length)) {
        setStatus(`Reading page ${analyses.length + 1}…`);
        await pause();
        const a = read(page);
        analyses.push(a);
        shown.push({ name: `Page ${analyses.length}`, url: detectedPreview(page, a) });
        page.width = page.height = 0;
        if (stale.current) return;
      }
      kept.current = analyses;
      setPreviews(shown);
      setFailedFiles(failed);
      const target = combine(analyses.map((a) => a.stats));
      if (!target.lines) {
        setStatus(
          failed.length
            ? `Couldn’t open ${failed.join(", ")}. Try a PDF, JPG or PNG.`
            : "No handwriting was found on those pages. Try a brighter, sharper photo of a page with several lines of writing."
        );
        return;
      }
      const style = await solve(target, font, (n) => {
        setProgress({ done: n, total: SOLVE_STEPS });
        setStatus(`Comparing your writing with “${font.label}”…`);
      });
      if (stale.current) return;
      setResult({ style, target, pages: analyses.length, lines: target.lines, fittedTo: font.label });
      // Words whose shapes look like separate letters are the ones worth typing in.
      const usable = analyses
        .flatMap((a) => a.words.map((word) => ({ word, pageW: a.w, dark: a.dark })))
        .filter(({ word }) => word.shapes.length >= 2 && word.shapes.length <= 14 && word.shapes.every((s) => s.x1 - s.x0 < word.xh * 2.4))
        .slice(0, MAX_WORDS);
      setWords(usable.map(({ word, pageW }) => ({ word, pageW, image: wordImage(word, pageW) })));
      setStatus(`Measured ${target.lines} lines of your writing. Step 2 is ready.`);
    } catch {
      setStatus("Those pages couldn’t be analysed. Try a flatter, sharper scan.");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const letters = words.flatMap(({ word, pageW }, i) =>
    (matchWord(word, typed[i] ?? "") ?? []).map((ch, k) => ({ ch, k, word, pageW }))
  );
  const covered = [...new Set(letters.map((l) => l.ch))].sort().join("");
  const missing = [...COMMON].filter((c) => !covered.toLowerCase().includes(c));
  const labelled = words.filter((_, i) => (typed[i] ?? "").trim()).length;

  /**
   * The style was matched against the font that was selected. A new font draws differently (its own size,
   * lean and spacing), so the match is worked out again for it and shown in step 2 for the user to apply.
   */
  async function restyle(saved: SavedFont) {
    if (!result) return;
    const hand = toHandFont(saved);
    setBusy(true);
    try {
      const style = await solve(result.target, hand, (n) => {
        setProgress({ done: n, total: SOLVE_STEPS });
        setStatus(`“${hand.label}” is saved. Fitting your style to it…`);
      });
      if (stale.current) return;
      setResult({ ...result, style, fittedTo: hand.label });
      setApplied(false);
      setStatus(`“${hand.label}” is saved and selected. Step 2 now shows your style fitted to it: choose “Use this style” to apply it.`);
    } catch {
      setStatus(`“${hand.label}” is saved, but your style couldn’t be fitted to it. “Use this style” applies it as first measured.`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  // Typed labels exist only in this window, so leaving the page asks first.
  useEffect(() => {
    if (!labelled && !sheets) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [labelled, sheets]);

  /** Typed labels are real work, so closing asks first once there are any. */
  async function requestClose() {
    const what = `${labelled} ${labelled === 1 ? "word" : "words"}`;
    if (labelled > 0 && !(await askConfirm(`Close? The ${what} you labelled will be lost.`, { ok: "Close", cancel: "Keep labelling", danger: true })))
      return;
    onClose();
  }

  function applyStyle(style: MatchedStyle) {
    const chosen = Object.fromEntries(Object.entries(style).filter(([k]) => k === "fittedTo" || pick[k as Measured]));
    onApply(chosen as Partial<MatchedStyle>);
    setApplied(true);
    setStatus(
      words.length
        ? "Applied: your pages behind this window now use your style. You can close this, or make a font from your letters in step 3."
        : "Applied: your pages behind this window now use your style. You can close this window."
    );
  }

  const style = result?.style;
  const slant = result ? (Math.abs(result.target.slant) < 0.06 ? "Upright" : result.target.slant > 0 ? "Leans forward" : "Leans back") : "";
  const pagesWord = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;
  const fileInput = <input ref={pageInput} type="file" accept="application/pdf,.pdf,image/*" multiple hidden onChange={onFiles} />;

  return (
    <>
    <dialog
      ref={dialog}
      className="maker-dialog"
      aria-labelledby="match-h"
      aria-describedby="match-intro"
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
    >
      <div className="panel-head">
        <h2 id="match-h">Match my writing</h2>
        <button type="button" className="btn small" onClick={requestClose}>
          Close
        </button>
      </div>
      <div className="tool-body">
        <p id="match-intro" className="lead">
          Make your pages look like <em>your</em> handwriting. Show us a few pages you wrote by hand: we measure your ink, size,
          spacing, slant and messiness, and, if you write in print style, can also turn your letters into a font. Your text is never changed.
        </p>

        {/* Always present, so screen readers announce every change; the visible notice comes and goes. */}
        <p className="sr-only" role="status" aria-live="polite">
          {status}
        </p>
        {(busy || status) && (
          <div className="notice" data-kind={busy ? "busy" : "info"} aria-hidden="true">
            <span>{status || "Working…"}</span>
            {busy && (progress ? <progress value={progress.done} max={progress.total} /> : <progress />)}
          </div>
        )}

        <ol className="steps">
          <li>
            <StepCard
              n={1}
              state={result ? "done" : "active"}
              title="Add pages you wrote by hand"
              summary={
                result
                  ? `Read ${result.lines} lines on ${pagesWord(result.pages)}.` +
                    (failedFiles.length ? ` Skipped ${failedFiles.join(", ")}: couldn’t open it.` : "")
                  : `PDFs or photos, up to ${MAX_PAGES} pages. Nothing is uploaded: your pages stay on this device.`
              }
            >
              {result && previews.length > 0 && (
                <figure className="detected">
                  <div className="detected-pages">
                    {previews.map((p) => (
                      <img key={p.name} src={p.url} alt={`${p.name}, with the words that were found outlined`} />
                    ))}
                  </div>
                  <figcaption className="muted">
                    What we read: each box is a word we found. If boxes sit on ruled lines, pictures or page headers, try a
                    cleaner scan or crop them out.
                  </figcaption>
                </figure>
              )}
              {!result && (
                <ul className="tips">
                  <li>Lay the page flat and photograph it straight on, in good light.</li>
                  <li>Several full lines of writing give the best match.</li>
                  <li>Print-style (unjoined) letters also let you make your own font in step 3.</li>
                </ul>
              )}
              <div className="row">
                {/* A real button, so it can be reached and pressed from the keyboard; the file input stays hidden. */}
                <button
                  type="button"
                  className={`btn ${result ? "" : "primary"}`}
                  disabled={busy}
                  onClick={() => {
                    adding.current = false;
                    pageInput.current?.click();
                  }}
                >
                  {result ? "Replace pages" : busy ? "Reading…" : "Choose pages"}
                </button>
                {result && result.pages < MAX_PAGES && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    title="Read more of your pages together with these, for a steadier match"
                    onClick={() => {
                      adding.current = true;
                      pageInput.current?.click();
                    }}
                  >
                    Add more pages
                  </button>
                )}
                {fileInput}
              </div>
            </StepCard>
          </li>

          <li>
            <StepCard
              n={2}
              state={applied ? "done" : result ? "active" : "todo"}
              title="Use your style"
              summary={
                result
                  ? `Applies these settings to your pages. Afterwards you can change size, line gap, messiness, paper and ink under Options, or choose “Undo match” to go back.`
                  : "After step 1 you’ll see your measured style here, ready to apply in one click."
              }
            >
              {result && style && (
                <>
                  <p className="muted">Untick anything that looks wrong; it keeps your current setting.</p>
                  <dl className="measured">
                    {measuredRows(style, current, slant).map((row) => (
                      <div key={row.key} data-off={!pick[row.key] || undefined}>
                        <dt>
                          <label>
                            <input
                              type="checkbox"
                              checked={pick[row.key]}
                              disabled={applied}
                              onChange={(e) => setPick({ ...pick, [row.key]: e.target.checked })}
                            />{" "}
                            {row.label}
                          </label>
                        </dt>
                        <dd>
                          {row.from !== undefined && row.from !== row.toText && <span className="muted">{row.from} → </span>}
                          {row.to}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <div className="row">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || applied || !Object.values(pick).some(Boolean)}
                      onClick={() => applyStyle(style)}
                    >
                      {applied ? "Applied ✓" : "Use this style"}
                    </button>
                    <span className="muted">
                      Fitted to the font “{result.fittedTo}”. If you switch fonts later, run this again.
                    </span>
                  </div>
                </>
              )}
            </StepCard>
          </li>

          <li>
            <StepCard
              n={3}
              state={labelling ? "active" : result && words.length > 0 ? "open" : "todo"}
              optional
              title="Make a font from your letters"
              summary={
                !result
                  ? "Type what a few of your words say, and we cut out your letters to make a personal font."
                  : words.length
                    ? `We found ${words.length} words with separate letters. Type what each one says; the more different letters, the better the font. It’s saved as a new font in the Font list, on this device.`
                    : "We couldn’t find separate letters: your pages look joined-up. Pages written in print style work for this."
              }
            >
              {result && words.length > 0 && !labelling && (
                <button type="button" className="btn" disabled={busy} onClick={() => setLabelling(true)}>
                  Start labelling words
                </button>
              )}
              {result && labelling && (
                <>
                  <p className="count">
                    <strong>
                      {labelled} of {words.length}
                    </strong>{" "}
                    words labelled · <strong>{covered.length}</strong> different letters
                    {covered && (
                      <>
                        : <code>{covered}</code>
                      </>
                    )}
                  </p>
                  <p className="muted">
                    About 15 to 20 words with different letters is usually enough. Stop once the missing list is short: you can
                    draw the rest on the next screen.
                  </p>
                  {missing.length > 0 && labelled > 0 && (
                    <p className="muted">
                      Still missing: <code>{missing.join(" ")}</code>. On the next screen you can draw them in; any you skip show in a different font.
                    </p>
                  )}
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
                  <div className="row">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!letters.length || busy}
                      onClick={() => {
                        setSheets(toSheets(letters.map((l) => toGlyph(l.ch, l.word.shapes[l.k], l.word, l.pageW))));
                      }}
                    >
                      Next: check letters and save font
                    </button>
                    {!letters.length && <span className="muted">Label at least one word to continue.</span>}
                  </div>
                </>
              )}
            </StepCard>
          </li>
        </ol>
      </div>
    </dialog>
    {sheets && (
      // Opens on top; closing it comes back here with the labels and the measured style kept.
      <CreateFont
        start={sheets}
        returnTo="your words"
        takenNames={takenNames}
        onClose={() => setSheets(null)}
        onSaved={(saved, stored) => {
          onSaved(saved, stored);
          setSheets(null);
          void restyle(saved);
        }}
      />
    )}
    </>
  );
}
