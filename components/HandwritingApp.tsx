"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { HAND_FONTS, type HandFont } from "@/lib/fonts";
import { toBackup, type SavedFont } from "@/lib/fontFile";
import { safeFamily } from "@/lib/buildFont";
import { dropExtra, getExtra, loadLibrary, putExtra, toHandFont } from "@/lib/fontLibrary";
import {
  PAGE_H,
  PAGE_W,
  downloadBlob,
  pagesToPdf,
  renderPages,
  coverPage,
  titlePageText,
  type Look,
  type TitleInfo,
  type Paper,
  type PageCache,
} from "@/lib/handwriting";
import { SAMPLES, SAMPLE_TEXT, isSample } from "@/lib/samples";
import { pdfFirstPage, pdfToText } from "@/lib/pdfImport";
import { DOC_ACCEPT, docxToText } from "@/lib/docxImport";
import { DEFAULT_PRESET, NOTES_KEY, PAPERS, type Identity, type Prefs, type Style } from "@/lib/prefs";
import { TOOLS, type Edit } from "@/lib/format";
import MatchStyle from "./MatchStyle";
import MyFonts from "./MyFonts";
import StyleControls, { OptGroup } from "./StyleControls";
import Loading from "./Loading";
import Icon from "./Icon";
import { askConfirm } from "./ask";
import Toast, { note, type Note, type Tone } from "./Toast";

type Settings = {
  text: string;
  fontId: string;
  size: number;
  gap: number;
  mess: number;
  paper: Paper;
  look: Look;
  ink: string;
  seed: number;
  slant?: number; // these two come from "Match my writing"
  wordGap?: number;
  undoMatch?: MatchSnapshot; // settings from before "Match my writing" was applied, for "Undo match"
  fittedTo?: string; // the font the matched style was worked out for
  pageNumbers: boolean;
  questionPerPage: boolean;
  underline: boolean;
  breaker: boolean;
  slips: boolean;
  titlePage: boolean;
  ownTitle: boolean; // use the uploaded cover instead of the generated one
  typedTitle: boolean; // generated cover in printed type instead of handwriting
  title: TitleInfo;
};

/** What "Match my writing" changes, so it can be put back. */
type MatchSnapshot = Partial<Pick<Settings, "ink" | "size" | "gap" | "mess" | "paper" | "slant" | "wordGap" | "fittedTo">>;
const snapshot = ({ ink, size, gap, mess, paper, slant, wordGap, fittedTo }: Settings): MatchSnapshot => ({
  ink,
  size,
  gap,
  mess,
  paper,
  slant,
  wordGap,
  fittedTo,
});

// Suggestions only: the Exam field takes any text.
const EXAMS = ["Assignment - 1", "Assignment - 2", "CIA - 1", "CIA - 2", "Model Examination", "Semester Examinations"];

const DEFAULTS: Settings = {
  text: SAMPLE_TEXT,
  fontId: "cedarville",
  size: 24,
  gap: 1.6,
  mess: 0.5,
  paper: "plain",
  look: "print",
  ink: "#1c3593",
  seed: 7,
  pageNumbers: false,
  questionPerPage: false,
  underline: false,
  breaker: false,
  slips: false,
  titlePage: false,
  ownTitle: false,
  typedTitle: false,
  title: {
    exam: EXAMS[0],
    className: "",
    subject: "",
    subjectCode: "",
    date: "",
    session: "",
  },
};

const SETTINGS_KEY = NOTES_KEY;

export default function HandwritingApp({ prefs, setPrefs, onManageData }: { prefs: Prefs; setPrefs: (p: Prefs) => void; onManageData: () => void }) {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [library, setLibrary] = useState<SavedFont[]>([]); // personal fonts
  const [pages, setPages] = useState<HTMLCanvasElement[]>([]);
  const [current, setCurrent] = useState(0);
  // Messages go to a toast at the bottom of the screen, so they are seen wherever the button was.
  const [toast, setToast] = useState<Note | null>(null);
  const setStatus = useCallback((text: string, tone?: Tone, action?: Note["action"]) => setToast(note(text, tone, action)), []);
  const closeToast = useCallback(() => setToast(null), []);
  // Phones show one panel at a time: your text, or the pages.
  const [view, setView] = useState<"text" | "pages">("text");
  const [busy, setBusy] = useState(false);
  const [rendering, setRendering] = useState(false); // pages are being redrawn after a change
  // The uploaded title page. Kept with the fonts (so "clear all" in Your data removes it) and restored on load.
  const [cover, setCover] = useState<HTMLCanvasElement | null>(null);
  const [matching, setMatching] = useState(false);
  const [notStored, setNotStored] = useState<SavedFont | null>(null); // saved font this browser wouldn't keep
  // Open from the start where there is room to see the options and the page together.
  const [optionsOpen, setOptionsOpen] = useState(false);
  useEffect(() => setOptionsOpen(window.matchMedia("(min-width: 901px)").matches), []);

  const viewRef = useRef<HTMLCanvasElement>(null);
  const pdfRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const renderId = useRef(0);
  const pageCache = useRef<PageCache>(new Map());
  const titleCache = useRef<PageCache>(new Map());
  // What downloads use. While a redraw is running they wait for it, so they never save out-of-date pages.
  const drawn = useRef<HTMLCanvasElement[]>([]);
  const redrawing = useRef(false);
  const waiting = useRef<((pages: HTMLCanvasElement[]) => void)[]>([]);
  const currentRef = useRef(current);
  currentRef.current = current;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const settingsRef = useRef(s);
  settingsRef.current = s;
  const unsaved = useRef(false);
  // Another tab wrote newer text or settings. This tab then stops saving, so it can't overwrite them.
  const [otherTab, setOtherTab] = useState(false);
  const otherTabRef = useRef(false);
  // What storage holds, as written. Saving the same again is skipped, so loading writes nothing:
  // after you clear your data, nothing reappears until you change something.
  const stored = useRef<string | null>(null);

  const update = useCallback((patch: Partial<Settings>) => setS((prev) => ({ ...prev, ...patch })), []);

  // Restore saved settings and font after the first client render (avoids hydration mismatch).
  useEffect(() => {
    let off = false; // a newer load has started (development mode runs this twice); only the last one applies
    (async () => {
      let saved: Partial<Settings> = {};
      try {
        saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      } catch {
        // ignore
      }
      const [{ fonts: mine, failed, skipped }, kept] = await Promise.all([loadLibrary(), getExtra<{ image: Blob }>("__cover__")]);
      if (kept?.image) {
        try {
          const bmp = await createImageBitmap(kept.image);
          if (!off) setCover(coverPage(bmp));
          bmp.close();
        } catch {
          // an unreadable copy: the title page is uploaded again
        }
      }
      if (off) return;
      setLibrary(mine);
      const next = { ...DEFAULTS, ...saved, title: { ...DEFAULTS.title, ...saved.title } };
      // When the saved fonts couldn't be read this time, the choice is drawn with the default but not forgotten:
      // the saved setting only changes if the user picks another font.
      if (![...mine, ...HAND_FONTS].some((f) => f.id === next.fontId) && !failed) next.fontId = DEFAULTS.fontId;
      if (failed) setStatus("Your saved fonts couldn’t be opened just now. Reload the page to try again; nothing has been deleted.", "error");
      else if (skipped.length)
        setStatus(`${skipped.map((n) => `“${n}”`).join(", ")} couldn’t be loaded. ${skipped.length === 1 ? "It is" : "They are"} still listed under “Your data”, where you can back up or delete ${skipped.length === 1 ? "it" : "them"}.`, "error");
      if (!PAPERS.includes(next.paper)) next.paper = DEFAULTS.paper; // old saves had lined/grid
      stored.current = JSON.stringify(next);
      setS(next);
      setLoaded(true);
    })();
    return () => {
      off = true;
    };
  }, []);

  // Save settings shortly after typing stops, and at once if the page is being hidden or closed.
  const save = useCallback(() => {
    if (!unsaved.current || otherTabRef.current) return;
    unsaved.current = false;
    const json = JSON.stringify(settingsRef.current);
    if (json === stored.current) return;
    try {
      localStorage.setItem(SETTINGS_KEY, json);
      stored.current = json;
    } catch {
      setStatus("This browser couldn’t save your latest changes. Keep a copy of your text before closing.", "error");
    }
  }, []);

  useEffect(() => {
    if (!loaded) return;
    unsaved.current = true;
    const t = setTimeout(save, 400);
    return () => clearTimeout(t);
  }, [s, loaded, save]);

  // The storage event only fires in the other tabs, never in the one that wrote.
  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key !== SETTINGS_KEY || e.newValue === stored.current) return;
      otherTabRef.current = true;
      setOtherTab(true);
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  useEffect(() => {
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", save);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", save);
    };
  }, [save]);

  const fonts: HandFont[] = [...library.map(toHandFont), ...HAND_FONTS];
  const font = fonts.find((f) => f.id === s.fontId) ?? HAND_FONTS[0];

  // Your details only appear on a generated title page, so editing them redraws nothing otherwise.
  const who = s.titlePage && !s.ownTitle ? JSON.stringify([prefs.name, prefs.regNo, prefs.university, prefs.department]) : "";

  // Re-render pages (debounced) whenever settings change.
  useEffect(() => {
    if (!loaded) return;
    const id = ++renderId.current;
    const cancelled = () => id !== renderId.current;
    redrawing.current = true;
    setRendering(true);
    const finish = (pages: HTMLCanvasElement[]) => {
      redrawing.current = false;
      setRendering(false);
      waiting.current.splice(0).forEach((done) => done(pages));
    };
    const draw = async () => {
      const opts = {
        text: s.text,
        family: font.family,
        variants: font.variants,
        pairs: font.pairs,
        scale: font.scale,
        size: s.size,
        gap: s.gap,
        mess: s.mess,
        paper: s.paper,
        look: s.look,
        ink: s.ink,
        seed: s.seed,
        slant: s.slant,
        wordGap: s.wordGap,
        pageNumbers: s.pageNumbers,
        questionPerPage: s.questionPerPage,
        underline: s.underline,
        breaker: s.breaker,
        slips: s.slips,
      };
      // The page on screen is composed and shown first. The title page, if any, sits before the answer pages.
      const hasTitle = s.titlePage && (!s.ownTitle || !!cover);
      const at = currentRef.current;
      const shown = at - (hasTitle ? 1 : 0);
      const out = await renderPages(opts, {
        cache: pageCache.current,
        cancelled,
        first: shown,
        // Skipped if you've turned to another page meanwhile; the finished render shows that one.
        onFirst: shown < 0 ? undefined : (page) => currentRef.current === at && viewRef.current?.getContext("2d")!.drawImage(page, 0, 0),
      });
      if (cancelled()) return;
      if (s.titlePage && s.ownTitle) {
        if (cover) out.unshift(cover);
      } else if (s.titlePage) {
        // Always one page: shrink the writing until the cover fits.
        const text = titlePageText(s.title, prefsRef.current, out.length);
        // mess 0 gives a neutral, steady hand, so a serif face reads as printed type; straight frame, no photo/scan finish.
        const typed = s.typedTitle
          ? { family: "'Times New Roman', Times, serif", variants: [], pairs: undefined, scale: 1, mess: 0, slant: 0, wordGap: undefined, ink: "#111", paper: "plain" as const, look: "print" as const, frame: true }
          : {};
        let title: HTMLCanvasElement[] = [];
        for (let size = s.size; size >= 12; size -= 2) {
          // A size that needs a second page is skipped without drawing; the smallest is kept whatever it needs.
          title = await renderPages(
            { ...opts, ...typed, text, size, pageNumbers: false, questionPerPage: false, breaker: false, slips: false },
            { cache: titleCache.current, cancelled, limit: size - 2 >= 12 ? 1 : undefined }
          );
          if (cancelled()) return;
          if (title.length === 1) break;
        }
        out.unshift(title[0]);
      }
      drawn.current = out;
      setPages(out);
      setCurrent((c) => Math.min(c, out.length - 1));
      finish(out);
    };
    const t = setTimeout(
      () =>
        draw().catch(() => {
          if (cancelled()) return;
          setStatus("The pages couldn’t be drawn. Undo your last change and try again.", "error");
          finish([]);
        }),
      250
    );
    return () => clearTimeout(t);
    // font.family changes whenever the letters do, so it also covers the variants.
  }, [s, font.family, font.scale, loaded, cover, who]);

  // Draw the selected page into the visible canvas.
  useEffect(() => {
    const view = viewRef.current;
    const page = pages[current];
    if (!view || !page) return;
    const g = view.getContext("2d")!;
    g.clearRect(0, 0, PAGE_W, PAGE_H);
    g.drawImage(page, 0, 0);
  }, [pages, current]);

  const words = s.text.trim() ? s.text.trim().split(/\s+/).length : 0;

  const setTitle = (patch: Partial<TitleInfo>) => update({ title: { ...s.title, ...patch } });
  const titleField = (label: string, key: keyof TitleInfo, type = "text", placeholder?: string) => (
    <label className="ctl">
      {label}
      <input type={type} value={s.title[key]} placeholder={placeholder} onChange={(e) => setTitle({ [key]: e.target.value })} />
    </label>
  );
  const whoField = (label: string, key: keyof Identity) => (
    <label className="ctl">
      {label}
      <input type="text" value={prefs[key]} onChange={(e) => setWho({ [key]: e.target.value })} />
    </label>
  );

  // Inserts the PDF's text at the cursor, replacing any selection.
  /**
   * Puts the text of a PDF, Word (.docx) or plain-text file into the editor at the cursor, replacing any selection.
   * Used by "Import document" under the editor and by the Import button under Options.
   */
  async function importDocument(file: File) {
    const kind = /\.docx$/i.test(file.name)
      ? "docx"
      : /\.pdf$/i.test(file.name) || file.type === "application/pdf"
        ? "pdf"
        : /\.(txt|md|markdown)$/i.test(file.name) || file.type.startsWith("text/")
          ? "text"
          : /\.(doc|rtf|odt|pages)$/i.test(file.name)
            ? "old"
            : "other";
    if (kind === "old")
      return setStatus(`${file.name} can’t be read here. Open it in Word (or Docs) and save it as a .docx or PDF, then import that.`, "error");
    if (kind === "other") return setStatus(`${file.name} isn’t a document. Choose a PDF, a Word .docx or a .txt file.`, "error");
    setBusy(true);
    setStatus(`Reading ${file.name}…`);
    try {
      const text = (kind === "pdf" ? await pdfToText(file) : kind === "docx" ? await docxToText(file) : await file.text()).replace(/\r\n?/g, "\n").trim();
      if (!text) {
        setStatus(
          kind === "pdf"
            ? `No text found in ${file.name}. It looks like a scan: scanned pages need OCR first.`
            : `${file.name} has no text in it.`,
          "error"
        );
        return;
      }
      const ed = editorRef.current;
      setS((prev) => {
        const start = Math.min(ed?.selectionStart ?? prev.text.length, prev.text.length);
        const end = Math.min(ed?.selectionEnd ?? prev.text.length, prev.text.length);
        return { ...prev, text: prev.text.slice(0, start) + text + prev.text.slice(end) };
      });
      const n = text.split(/\s+/).length;
      const hint =
        kind === "pdf"
          ? "Check headings and tables: the PDF layout is only guessed."
          : kind === "docx"
            ? "Headings, lists, bold and tables are kept. Pictures and equations are left out."
            : "";
      setStatus(`Added ${n} ${n === 1 ? "word" : "words"} from ${file.name} to Your text. ${hint}`.trim(), "success");
    } catch {
      setStatus(
        kind === "pdf"
          ? `${file.name} couldn’t be read. It may be password-protected or damaged.`
          : `${file.name} couldn’t be read. It may be damaged; try saving it again from Word.`,
        "error"
      );
    } finally {
      setBusy(false);
    }
  }

  async function onDocFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) await importDocument(file);
  }

  /** Uses a title page and keeps it for next time. */
  function takeCover(c: HTMLCanvasElement) {
    setCover(c);
    c.toBlob((image) => image && void putExtra("__cover__", { image }), "image/jpeg", 0.92);
  }

  async function onCoverFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) takeCover(coverPage(await pdfFirstPage(file, PAGE_W * 2)));
      else {
        const url = URL.createObjectURL(file);
        try {
          const im = new Image();
          im.src = url;
          await im.decode();
          takeCover(coverPage(im));
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      setStatus(`Using ${file.name} as the title page.`, "success");
    } catch {
      setStatus("That file couldn’t be read as an image or PDF.", "error");
    } finally {
      setBusy(false);
    }
  }

  // A pasted picture goes in as an "![image](data:…)" line at the cursor.
  async function onPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
    if (!file) return;
    e.preventDefault();
    const { selectionStart: start, selectionEnd: end } = e.currentTarget;
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 1000 / bmp.width); // page text width; keeps the saved text small
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff"; // transparent areas would turn to ink otherwise
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(bmp, 0, 0, c.width, c.height);
      const line = `\n![image](${c.toDataURL("image/jpeg", 0.9)})\n`;
      setS((prev) => ({ ...prev, text: prev.text.slice(0, start) + line + prev.text.slice(end) }));
      setStatus("Image added. It is drawn in your ink colour on the page.");
    } catch {
      setStatus("That image couldn’t be read. Try copying it again.", "error");
    }
  }

  /** Saves the current size, line gap, messiness, paper, look, ink and extras as the preset. The old preset can be put back from the message. */
  function savePreset() {
    const old = { presetName: prefs.presetName, preset: prefs.preset };
    const cur = settingsRef.current;
    const preset = Object.fromEntries((Object.keys(DEFAULT_PRESET) as (keyof Style)[]).map((k) => [k, cur[k]])) as Style;
    setPrefs({ ...prefsRef.current, presetName: "My preset", preset });
    setStatus("Saved as your preset: size, line gap, messiness, paper, look, ink and extras. “Apply” brings them back.", "success", {
      label: "Undo",
      run: () => {
        setPrefs({ ...prefsRef.current, ...old });
        setStatus("Your previous preset is back.");
      },
    });
  }

  /** Applies the saved preset. The settings it replaced can be put back from the message. */
  function applyPreset() {
    const before = settingsRef.current;
    const keys = Object.keys(prefs.preset) as (keyof Style)[];
    const undo: Partial<Settings> = Object.fromEntries(keys.map((k) => [k, before[k]]));
    Object.assign(undo, { slant: before.slant, wordGap: before.wordGap, undoMatch: before.undoMatch, fittedTo: before.fittedTo });
    update({ ...prefs.preset, slant: undefined, wordGap: undefined, undoMatch: undefined, fittedTo: undefined });
    setStatus(`“${prefs.presetName || "Preset"}” applied: size, line gap, messiness, paper, look, ink and extras. Your text and font are unchanged.`, "success", {
      label: "Undo",
      run: () => {
        update(undo);
        setStatus("Your settings from before the preset are back.");
      },
    });
  }

  const setWho = (patch: Partial<Identity>) => setPrefs({ ...prefs, ...patch });

  /** Puts an example in the editor. Text you wrote yourself is only replaced after you say so. */
  async function loadExample(text: string, name: string) {
    const mine = s.text.trim() && !isSample(s.text);
    if (mine && !(await askConfirm(`Replace your text with the ${name}? What is in the editor now will be lost.`, { ok: "Replace my text", cancel: "Keep my text", danger: true })))
      return;
    update({ text });
  }

  // Runs a toolbar edit on the editor's selection, then puts the selection back.
  function applyEdit(fn: (text: string, start: number, end: number) => Edit) {
    const ed = editorRef.current;
    if (!ed) return;
    const out = fn(s.text, ed.selectionStart, ed.selectionEnd);
    update({ text: out.text });
    requestAnimationFrame(() => {
      ed.focus();
      ed.setSelectionRange(out.start, out.end);
    });
  }

  function onFontSaved(saved: SavedFont, stored: boolean) {
    setLibrary((list) =>
      list.some((f) => f.id === saved.id) ? list.map((f) => (f.id === saved.id ? saved : f)) : [...list, saved]
    );
    update({ fontId: saved.id });
    // The one message that prevents data loss is shown by the font controls, not only in the status line.
    setNotStored((was) => (stored ? (was?.id === saved.id ? null : was) : saved));
  }

  function backupUnstored() {
    if (!notStored) return;
    if (downloadBlob(new Blob([toBackup(notStored)], { type: "application/json" }), `${safeFamily(notStored.name)}.write4u.json`)) {
      setStatus(`Backup of “${notStored.name}” downloaded. Import it here later to get the font back.`);
      setNotStored(null);
    }
  }

  function onFontDeleted(id: string) {
    setLibrary((list) => list.filter((f) => f.id !== id));
    setNotStored((was) => (was?.id === id ? null : was));
    if (s.fontId === id) update({ fontId: DEFAULTS.fontId });
  }

  // e.g. Test002_DIP_Assignment 1
  const fileBase = [prefs.regNo, s.title.subject, s.title.exam.replace(/\s*-\s*/g, " ")]
    .map((x) => x.trim())
    .filter(Boolean)
    .join("_") || "handwriting";

  const latestPages = () =>
    redrawing.current ? new Promise<HTMLCanvasElement[]>((done) => waiting.current.push(done)) : Promise.resolve(drawn.current);

  async function downloadPng() {
    const out = await latestPages();
    const page = out[Math.min(current, out.length - 1)];
    if (!page) return;
    page.toBlob((b) => b && downloadBlob(b, `${fileBase}_page-${current + 1}.png`), "image/png");
  }

  async function downloadPdf() {
    if (!pages.length) return;
    setBusy(true);
    setStatus("Building PDF…");
    try {
      const out = await latestPages();
      if (!out.length) throw new Error("nothing drawn");
      downloadBlob(await pagesToPdf(out), `${fileBase}.pdf`);
      setStatus("");
    } catch {
      setStatus("The PDF couldn’t be built. Download pages as PNG instead.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <main className="layout">
        {/* Phones only: one panel at a time, with the switch kept in view. */}
        <div className="view-switch seg" role="group" aria-label="Show">
          <button type="button" aria-pressed={view === "text"} onClick={() => setView("text")}>
            Your text
          </button>
          <button type="button" aria-pressed={view === "pages"} onClick={() => setView("pages")}>
            Pages{pages.length ? ` (${pages.length})` : ""}
          </button>
        </div>
        <section className="panel" aria-labelledby="edit-h" data-phone-off={view !== "text"}>
          <div className="panel-head">
            <h2 id="edit-h">Your text</h2>
            <span className="muted">{words} {words === 1 ? "word" : "words"}</span>
          </div>
          <div className="toolbar" role="toolbar" aria-label="Formatting">
            {TOOLS.map(([label, title, fn]) => (
              <button key={label} className="btn small" title={title} onMouseDown={(e) => e.preventDefault()} onClick={() => applyEdit(fn)}>
                {label}
              </button>
            ))}
          </div>
          <textarea
            ref={editorRef}
            className="editor"
            value={s.text}
            onChange={(e) => update({ text: e.target.value })}
            onPaste={onPaste}
            aria-label="Text to convert"
            placeholder="Type or paste your notes here…"
          />
          <details className="hint-help">
            <summary>Typing shortcuts</summary>
            <p>
              <code>#</code> heading, <code>##</code> section, <code>::center</code>, <code>1.</code>/<code>a)</code> items,{" "}
              <code>*</code>/<code>=&gt;</code> bullets, <code>| a | b |</code> tables, <code>$x_1 (+) y^2$</code> math,{" "}
              <code>---page</code> new page, <code>**bold**</code>, paste an image.
            </p>
          </details>
          <div className="hint">
            <span className="row">
              <label className="ctl inline">
                Example
                <select
                  value=""
                  onChange={(e) => {
                    const ex = SAMPLES.find((x) => x.id === e.target.value);
                    if (ex) loadExample(ex.text, `example “${ex.label}”`);
                  }}
                >
                  <option value="" disabled>
                    Choose one…
                  </option>
                  {SAMPLES.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.label}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn small" onClick={() => pdfRef.current?.click()} disabled={busy}>
                Import PDF or Word
              </button>
              <input ref={pdfRef} type="file" accept={DOC_ACCEPT} hidden onChange={onDocFile} />
            </span>
            <button type="button" className="local-note" onClick={onManageData} title="See or delete what is saved">
              <Icon name="lock" />
              Saved only in this browser
            </button>
          </div>
        </section>

        <section className="panel" aria-labelledby="prev-h" data-phone-off={view !== "pages"}>
          <div className="panel-head">
            <h2 id="prev-h">Handwriting</h2>
            <div className="row preview-actions">
              <button
                className="btn preset-btn"
                onClick={applyPreset}
                title={`Applies your preset “${prefs.presetName || "Preset"}”: size, line gap, messiness, paper, look, ink and extras.`}
              >
                Apply {prefs.presetName ? `“${prefs.presetName}”` : "preset"}
              </button>
              <button className="btn" onClick={savePreset} title="Keeps the current size, line gap, messiness, paper, look, ink and extras as your one-click preset">
                Save as preset
              </button>
              <button className="btn" onClick={() => update({ seed: Math.floor(Math.random() * 1e9) })} title="Redraws every letter a little differently">
                Shuffle strokes
              </button>
              <span className="downloads">
                <button className="btn" onClick={downloadPng} disabled={!pages.length} title="Only the page on screen">
                  Page as PNG
                </button>
                <button className="btn primary" onClick={downloadPdf} disabled={busy || !pages.length}>
                  Download PDF
                </button>
              </span>
            </div>
          </div>

          <details className="options" open={optionsOpen} onToggle={(e) => setOptionsOpen(e.currentTarget.open)}>
            <summary>Options</summary>
            <div className="opt-groups">
              <OptGroup id="write:font" title="Font" defaultOpen summary={font.label}>
                <div className="font-grid">
                  <label className="ctl">
                    Font
                    <select value={s.fontId} onChange={(e) => update({ fontId: e.target.value })}>
                      {library.length > 0 && (
                        <optgroup label="Your fonts">
                          {library.map(toHandFont).map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {/* A saved font that couldn't be read this time keeps its place, so the choice isn't lost. */}
                      {!fonts.some((f) => f.id === s.fontId) && (
                        <option value={s.fontId} disabled>
                          Your saved font (not loaded)
                        </option>
                      )}
                      <optgroup label="Built-in">
                        {HAND_FONTS.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.label}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </label>

                  <MyFonts
                    current={library.find((f) => f.id === font.id)}
                    names={library.map((f) => f.name)}
                    all={library}
                    onSaved={onFontSaved}
                    onDeleted={onFontDeleted}
                    setStatus={setStatus}
                  >
                    <button
                      type="button"
                      className="btn small"
                      title="Copy your ink, size, spacing and slant from photos of your own pages, and optionally make a font from your letters"
                      onClick={() => setMatching(true)}
                    >
                      Match my writing
                    </button>
                    {(s.undoMatch || s.slant !== undefined || s.wordGap !== undefined) && (
                      <button
                        type="button"
                        className="btn small"
                        title="Puts back the ink, size, line gap, messiness, paper, slant and word gap you had before matching"
                        onClick={() => {
                          // Older saves have no snapshot; then only the two match-only settings are cleared.
                          update({ slant: undefined, wordGap: undefined, fittedTo: undefined, ...s.undoMatch, undoMatch: undefined });
                          setStatus("Your settings from before the match are back.");
                        }}
                      >
                        Undo match
                      </button>
                    )}
                  </MyFonts>
                </div>
                {s.fittedTo && s.fittedTo !== font.id && (s.slant !== undefined || s.wordGap !== undefined) && (
                  <span className="ctl-hint">
                    Your matched style was fitted to “{fonts.find((f) => f.id === s.fittedTo)?.label ?? "another font"}”, so it may look a
                    little off in “{font.label}”. Run “Match my writing” again to fit it to this font.
                  </span>
                )}
                {notStored && (
                  <div className="notice" data-kind="warn" role="alert">
                    <span>
                      “{notStored.name}” works now, but this browser wouldn’t store it (a private window, or storage is blocked or full).
                      It will be gone when you close this page unless you download a backup.
                    </span>
                    <div className="row">
                      <button type="button" className="btn small primary" onClick={backupUnstored}>
                        Download backup
                      </button>
                      <button type="button" className="btn small" onClick={() => setNotStored(null)}>
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}
              </OptGroup>
              {matching && (
                <MatchStyle
                  font={font}
                  takenNames={library.map((f) => f.name)}
                  current={{ ink: s.ink, size: s.size, gap: s.gap, mess: s.mess, paper: s.paper, slant: s.slant, wordGap: s.wordGap }}
                  onApply={(style) => {
                    // The first snapshot is kept, so applying again (say, after a new font) still undoes to before matching.
                    setS((prev) => ({ ...prev, ...style, undoMatch: prev.undoMatch ?? snapshot(prev) }));
                    setStatus("Your handwriting style is applied. Change size, line gap or messiness under Options, or choose “Undo match” to go back.", "success");
                  }}
                  onClose={() => setMatching(false)}
                  onSaved={(saved, stored) => {
                    onFontSaved(saved, stored);
                    if (stored) setStatus(`“${saved.name}” is ready.`, "success");
                    else setStatus("Your font is ready, but this browser wouldn’t store it. Download a backup.", "error");
                  }}
                />
              )}

              <StyleControls v={s} set={update} />

              <OptGroup
                id="write:title"
                title="Title page"
                summary={!s.titlePage ? "Off" : s.ownTitle ? (cover ? "Your own · uploaded" : "Your own · not uploaded yet") : s.typedTitle ? "Printed" : "Handwritten"}
              >
                <div className="row top">
                  <label className="chip">
                    <input type="checkbox" checked={s.titlePage} onChange={(e) => update({ titlePage: e.target.checked })} />
                    Add a title page
                  </label>

                  {s.titlePage && (
                    <label className="ctl">
                      Source
                      <select
                        value={s.ownTitle ? "own" : s.typedTitle ? "text" : "auto"}
                        onChange={(e) => update({ ownTitle: e.target.value === "own", typedTitle: e.target.value === "text" })}
                      >
                        <option value="auto">Generated – handwritten</option>
                        <option value="text">Generated – printed</option>
                        <option value="own">My own (image or PDF)</option>
                      </select>
                    </label>
                  )}

                  {s.titlePage && s.ownTitle && (
                    <>
                      <button className="btn small" onClick={() => coverRef.current?.click()} disabled={busy}>
                        {cover ? "Replace title page…" : "Upload title page…"}
                      </button>
                      {cover && (
                        <button
                          className="btn small"
                          onClick={() => {
                            setCover(null);
                            void dropExtra("__cover__");
                            setStatus("Your title page was removed.");
                          }}
                        >
                          Remove title page
                        </button>
                      )}
                      <input ref={coverRef} type="file" accept="image/*,application/pdf,.pdf" hidden onChange={onCoverFile} />
                    </>
                  )}
                </div>

                {s.titlePage && !s.ownTitle && (
                  <div className="title-grid">
                    {whoField("Your name", "name")}
                    {whoField("Register / roll number", "regNo")}
                    {whoField("University or college", "university")}
                    {whoField("Department (optional)", "department")}
                    <label className="ctl">
                      Exam or assignment
                      <input type="text" list="exam-names" value={s.title.exam} onChange={(e) => setTitle({ exam: e.target.value })} />
                      <datalist id="exam-names">
                        {EXAMS.map((x) => (
                          <option key={x} value={x} />
                        ))}
                      </datalist>
                    </label>
                    {titleField("Class", "className", "text", "e.g. MCA, B.Sc. Physics")}
                    {titleField("Subject", "subject")}
                    {titleField("Subject code (optional)", "subjectCode")}
                    {titleField("Date (optional)", "date", "date")}
                    <label className="ctl">
                      Session (optional)
                      <select
                        value={s.title.date ? s.title.session : ""}
                        disabled={!s.title.date}
                        title={s.title.date ? undefined : "Pick a date first"}
                        onChange={(e) => setTitle({ session: e.target.value })}
                      >
                        <option value="">None</option>
                        <option value="Forenoon">Forenoon (morning)</option>
                        <option value="Afternoon">Afternoon</option>
                      </select>
                    </label>
                  </div>
                )}
              </OptGroup>
            </div>
          </details>

          {otherTab && (
            <div className="notice" data-kind="warn" role="alert">
              <span>
                Your text or settings were changed in another Write4U tab. To avoid overwriting them, this tab has stopped saving.
              </span>
              <div className="row">
                <button type="button" className="btn small primary" onClick={() => location.reload()}>
                  Reload to see the latest
                </button>
              </div>
            </div>
          )}
          <div className="stage">
            <canvas ref={viewRef} width={PAGE_W} height={PAGE_H} aria-label="Handwritten page preview" />
          </div>
          {/* Redraws while typing are quick, so the veil only appears when one drags on. */}
          <Loading show={busy} />
          <Loading show={rendering && !busy} delay={700} passive />

          <div className="foot">
            <div className="row">
              <button className="btn icon" aria-label="Previous page" disabled={current === 0} onClick={() => setCurrent((c) => c - 1)}>
                ‹
              </button>
              <span>
                Page {Math.min(current + 1, Math.max(pages.length, 1))} of {Math.max(pages.length, 1)}
              </span>
              <button
                className="btn icon"
                aria-label="Next page"
                disabled={current >= pages.length - 1}
                onClick={() => setCurrent((c) => c + 1)}
              >
                ›
              </button>
            </div>
            <div className="thumbs" aria-label="Pages">
              {pages.map((p, i) => (
                <Thumb key={i} page={p} index={i} active={i === current} onSelect={() => setCurrent(i)} />
              ))}
            </div>
          </div>
        </section>
      </main>
      <Toast note={toast} onClose={closeToast} />
    </>
  );
}

function Thumb({
  page,
  index,
  active,
  onSelect,
}: {
  page: HTMLCanvasElement;
  index: number;
  active: boolean;
  onSelect: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = ref.current?.getContext("2d");
    if (g) g.drawImage(page, 0, 0, 124, 175);
  }, [page]);
  return (
    <button aria-label={`Page ${index + 1}`} aria-current={active} onClick={onSelect}>
      <canvas ref={ref} width={124} height={175} />
    </button>
  );
}
