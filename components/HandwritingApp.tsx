"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CUSTOM_FONT, CUSTOM_FONT_ID, HAND_FONTS, type HandFont } from "@/lib/fonts";
import {
  MAX_VARIANTS,
  customVariantFamilies,
  forgetCustomFont,
  loadFontFiles,
  restoreCustomFont,
} from "@/lib/customFont";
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
} from "@/lib/handwriting";
import { SAMPLE_TEXT } from "@/lib/sample";
import { EXAM_TEXT } from "@/lib/samples/exam";
import { DIP_TEXT } from "@/lib/samples/dip";
import { pdfFirstPage, pdfToText } from "@/lib/pdfImport";
import { PAPERS, type Prefs } from "@/lib/prefs";
import { TOOLS, type Edit } from "@/lib/format";
import StyleControls from "./StyleControls";
import Loading from "./Loading";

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

const EXAMS = ["Assignment - 1", "Assignment - 2", "CIA - 1", "CIA - 2", "Semester Examinations"];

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
    className: "MCA",
    subject: "",
    subjectCode: "",
    date: "",
    session: "",
  },
};

const SETTINGS_KEY = "hw-notes";

export default function HandwritingApp({ prefs }: { prefs: Prefs }) {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [customCount, setCustomCount] = useState(0); // uploaded variants of "My handwriting"
  const hasCustom = customCount > 0;
  const [pages, setPages] = useState<HTMLCanvasElement[]>([]);
  const [current, setCurrent] = useState(0);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [rendering, setRendering] = useState(false); // pages are being redrawn after a change
  // shortcut: uploaded cover lives in memory only, re-upload after a reload; persist to IndexedDB if that annoys.
  const [cover, setCover] = useState<HTMLCanvasElement | null>(null);

  const viewRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pdfRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const renderId = useRef(0);

  const update = useCallback((patch: Partial<Settings>) => setS((prev) => ({ ...prev, ...patch })), []);

  // Restore saved settings and font after the first client render (avoids hydration mismatch).
  useEffect(() => {
    (async () => {
      let saved: Partial<Settings> = {};
      try {
        saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      } catch {
        // ignore
      }
      const custom = await restoreCustomFont();
      setCustomCount(custom);
      const next = { ...DEFAULTS, ...saved };
      if (next.fontId === CUSTOM_FONT_ID && !custom) next.fontId = DEFAULTS.fontId;
      if (!PAPERS.includes(next.paper)) next.paper = DEFAULTS.paper; // old saves had lined/grid
      setS(next);
      setLoaded(true);
    })();
  }, []);

  // Save settings.
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch {
      // storage full or blocked; nothing to do
    }
  }, [s, loaded]);

  const fonts: HandFont[] = hasCustom ? [CUSTOM_FONT, ...HAND_FONTS] : HAND_FONTS;
  const font = fonts.find((f) => f.id === s.fontId) ?? HAND_FONTS[0];

  // Re-render pages (debounced) whenever settings change.
  useEffect(() => {
    if (!loaded) return;
    const id = ++renderId.current;
    setRendering(true);
    const t = setTimeout(async () => {
      const opts = {
        text: s.text,
        family: font.family,
        variants: font.id === CUSTOM_FONT_ID ? customVariantFamilies(customCount) : [],
        scale: font.scale,
        size: s.size,
        gap: s.gap,
        mess: s.mess,
        paper: s.paper,
        look: s.look,
        ink: s.ink,
        seed: s.seed,
        pageNumbers: s.pageNumbers,
        questionPerPage: s.questionPerPage,
        underline: s.underline,
        breaker: s.breaker,
        slips: s.slips,
      };
      const out = await renderPages(opts);
      if (s.titlePage && s.ownTitle) {
        if (cover) out.unshift(cover);
      } else if (s.titlePage) {
        // Always one page: shrink the writing until the cover fits.
        const text = titlePageText(s.title, prefs, out.length);
        // mess 0 gives a neutral, steady hand, so a serif face reads as printed type; straight frame, no photo/scan finish.
        const typed = s.typedTitle
          ? { family: "'Times New Roman', Times, serif", variants: [], scale: 1, mess: 0, ink: "#111", paper: "plain" as const, look: "print" as const, frame: true }
          : {};
        let title: HTMLCanvasElement[] = [];
        for (let size = s.size; size >= 12; size -= 2) {
          title = await renderPages({ ...opts, ...typed, text, size, pageNumbers: false, questionPerPage: false, breaker: false, slips: false });
          if (title.length === 1) break;
        }
        out.unshift(title[0]);
      }
      if (id !== renderId.current) return;
      setRendering(false);
      setPages(out);
      setCurrent((c) => Math.min(c, out.length - 1));
    }, 250);
    return () => clearTimeout(t);
  }, [s, font.id, font.family, font.scale, customCount, loaded, cover, prefs]);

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
  const titleField = (label: string, key: keyof TitleInfo, type = "text") => (
    <label className="ctl">
      {label}
      <input type={type} value={s.title[key]} onChange={(e) => setTitle({ [key]: e.target.value })} />
    </label>
  );

  async function onFontFile(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []).slice(0, MAX_VARIANTS);
    e.target.value = "";
    if (!files.length) return;
    if (files.some((f) => !/\.(ttf|otf|woff2?)$/i.test(f.name))) {
      setStatus("Choose a .ttf, .otf, .woff or .woff2 font file.");
      return;
    }
    try {
      const kept = await loadFontFiles(files);
      setCustomCount(files.length);
      update({ fontId: CUSTOM_FONT_ID });
      const what = files.length > 1 ? `${files.length} handwriting variants are` : "Your handwriting font is";
      setStatus(
        kept
          ? `${what} ready. Saved in this browser.`
          : `${what} ready, but too large to keep after you close this page.`
      );
    } catch {
      setStatus("That file couldn’t be read as a font. Export it again as .ttf and retry.");
    }
  }

  // Inserts the PDF's text at the cursor, replacing any selection.
  async function onPdfFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setStatus("Reading PDF…");
    try {
      const text = await pdfToText(file);
      if (!text) {
        setStatus("No text found in that PDF. Scanned pages need OCR first.");
        return;
      }
      const ed = editorRef.current;
      const start = ed?.selectionStart ?? s.text.length;
      const end = ed?.selectionEnd ?? s.text.length;
      update({ text: s.text.slice(0, start) + text + s.text.slice(end) });
      setStatus(`Imported ${file.name}. Check headings and tables, the PDF layout is only guessed.`);
    } catch {
      setStatus("That PDF couldn’t be read. It may be encrypted or damaged.");
    } finally {
      setBusy(false);
    }
  }

  async function onCoverFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) setCover(coverPage(await pdfFirstPage(file, PAGE_W * 2)));
      else {
        const url = URL.createObjectURL(file);
        try {
          const im = new Image();
          im.src = url;
          await im.decode();
          setCover(coverPage(im));
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      setStatus(`Using ${file.name} as the title page.`);
    } catch {
      setStatus("That file couldn’t be read as an image or PDF.");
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
      setStatus("That image couldn’t be read. Try copying it again.");
    }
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

  function removeCustomFont() {
    forgetCustomFont();
    setCustomCount(0);
    if (s.fontId === CUSTOM_FONT_ID) update({ fontId: DEFAULTS.fontId });
    setStatus("Your handwriting font was removed.");
  }

  // e.g. Test002_DIP_Assignment 1
  const fileBase = [prefs.regNo, s.title.subject, s.title.exam.replace(/\s*-\s*/g, " ")]
    .map((x) => x.trim())
    .filter(Boolean)
    .join("_");

  function downloadPng() {
    const page = pages[current];
    if (!page) return;
    page.toBlob((b) => b && downloadBlob(b, `${fileBase}_page-${current + 1}.png`), "image/png");
  }

  async function downloadPdf() {
    if (!pages.length) return;
    setBusy(true);
    setStatus("Building PDF…");
    try {
      downloadBlob(await pagesToPdf(pages), `${fileBase}.pdf`);
      setStatus("");
    } catch {
      setStatus("The PDF couldn’t be built. Download pages as PNG instead.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <main className="layout">
        <section className="panel" aria-labelledby="edit-h">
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
              <button className="btn small" onClick={() => update({ text: EXAM_TEXT })}>
                Load exam example
              </button>
              <button className="btn small" onClick={() => update({ text: DIP_TEXT })}>
                Load DIP example
              </button>
              <button className="btn small" onClick={() => pdfRef.current?.click()} disabled={busy}>
                Import PDF
              </button>
              <input ref={pdfRef} type="file" accept="application/pdf,.pdf" hidden onChange={onPdfFile} />
              Saved in this browser
            </span>
          </div>
        </section>

        <section className="panel" aria-labelledby="prev-h">
          <div className="panel-head">
            <h2 id="prev-h">Handwriting</h2>
            <div className="row">
              <button className="btn" onClick={() => update(prefs.preset)} title="Applies your preset (edit it in Settings)">
                {prefs.presetName || "My preset"}
              </button>
              <button className="btn" onClick={() => update({ seed: Math.floor(Math.random() * 1e9) })}>
                Shuffle strokes
              </button>
              <button className="btn primary" onClick={downloadPdf} disabled={busy || !pages.length}>
                Download PDF
              </button>
            </div>
          </div>

          <details className="options">
            <summary>Options</summary>
            <div className="controls">
              <label className="ctl">
                Font
                <select value={font.id} onChange={(e) => update({ fontId: e.target.value })}>
                  {fonts.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="ctl">
                Your handwriting
                <div className="row">
                  <button
                    className="btn small"
                    onClick={() => fileRef.current?.click()}
                    title={`Pick 1–${MAX_VARIANTS} files of the same handwriting; letters are mixed between them`}
                  >
                    Upload font file{customCount > 1 ? `s (${customCount})` : ""}
                  </button>
                  {hasCustom && (
                    <button className="btn small" onClick={removeCustomFont}>
                      Remove
                    </button>
                  )}
                </div>
                <input ref={fileRef} type="file" accept=".ttf,.otf,.woff,.woff2" multiple hidden onChange={onFontFile} />
              </div>

              <StyleControls v={s} set={update} />

              <label className="ctl check">
                <input type="checkbox" checked={s.titlePage} onChange={(e) => update({ titlePage: e.target.checked })} />
                Title page
              </label>

              {s.titlePage && (
                <label className="ctl">
                  Title page source
                  <select
                    value={s.ownTitle ? "own" : s.typedTitle ? "text" : "auto"}
                    onChange={(e) => update({ ownTitle: e.target.value === "own", typedTitle: e.target.value === "text" })}
                  >
                    <option value="auto">Generated - Handwritten</option>
                    <option value="text">Generated - Text</option>
                    <option value="own">My own (image or PDF)</option>
                  </select>
                </label>
              )}

              {s.titlePage && s.ownTitle && (
                <>
                  <button className="btn small" onClick={() => coverRef.current?.click()} disabled={busy}>
                    {cover ? "Replace title page…" : "Upload title page…"}
                  </button>
                  <input ref={coverRef} type="file" accept="image/*,application/pdf,.pdf" hidden onChange={onCoverFile} />
                </>
              )}

              {s.titlePage && !s.ownTitle && (
                <>
                  <label className="ctl">
                    Exam
                    <select value={s.title.exam} onChange={(e) => setTitle({ exam: e.target.value })}>
                      {EXAMS.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                  {titleField("Class", "className")}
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
                      <option>Forenoon</option>
                      <option>Afternoon</option>
                    </select>
                  </label>
                </>
              )}
            </div>
          </details>

          <div className="stage">
            <canvas ref={viewRef} width={PAGE_W} height={PAGE_H} aria-label="Handwritten page preview" />
          </div>
          {/* Redraws while typing are quick, so the veil only appears when one drags on. */}
          <Loading show={busy} />
          <Loading show={rendering && !busy} delay={700} />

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
            <button className="btn" onClick={downloadPng} disabled={!pages.length}>
              Download page as PNG
            </button>
          </div>
          <p className="status" role="status" aria-live="polite">
            {status}
          </p>
        </section>
      </main>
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
