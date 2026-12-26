"use client";

// Tools that read: OCR (searchable scans), summaries and translation with the browser's own on-device AI,
// and scanning paper pages with the camera. Documents never leave the device.

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { downloadBlob } from "@/lib/handwriting";
import { pdfToText } from "@/lib/pdfImport";
import { PAGE_SIZES } from "@/lib/pdfTools";
import { OCR_LANGUAGES, ocrPdfDetailed } from "@/lib/ocr";
import { builtInSummarizer, keySentences, summarizeOnDevice, type SummaryLength, type SummaryStyle } from "@/lib/summarize";
import { LANGUAGES, detectLanguage, fromUnits, hasTranslator, languageName, toUnits, translateUnits, translatorState } from "@/lib/translate";
import { textToDocx } from "@/lib/officeWrite";
import { applyFilter, findPage, warp, warpSize, wholeImage, type Pixels, type Point, type ScanFilter } from "@/lib/scanPhoto";
import Icon from "../../Icon";
import { ChangePdf, DropZone, PickPdf, Status, ToolHead, baseName, isImage, useOnePdf, useRunner, type OnePdf } from "../ui";
import css from "./smart.module.css";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const wordCount = (t: string) => t.split(/\s+/).filter(Boolean).length;
const stopped = (signal: AbortSignal) => signal.aborted;

/** Copy and Save .txt buttons for a result. */
function TextActions({ text, name, setStatus }: { text: string; name: string; setStatus: (t: string, error?: boolean) => void }) {
  return (
    <>
      <button
        className="btn"
        onClick={() =>
          navigator.clipboard.writeText(text).then(
            () => setStatus("Copied to the clipboard."),
            () => setStatus("Copying was blocked by the browser. Select the text and copy it instead.", true)
          )
        }
      >
        Copy
      </button>
      <button className="btn" onClick={() => setStatus(downloadBlob(new Blob([text], { type: "text/plain;charset=utf-8" }), name) ? "Saved the text file." : "Download cancelled.")}>
        Save .txt
      </button>
    </>
  );
}

/** The words of the shared PDF, read whenever it changes. Null until read. */
function useDocText(file: File | null, run: ReturnType<typeof useRunner>["run"]) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    setText(null);
    if (!file) return;
    let stale = false;
    run("Reading text…", async () => {
      const t = await pdfToText(file);
      if (stale) return;
      setText(t);
      if (!t.trim()) return { error: "No text was found. The PDF is probably a scan: run OCR PDF on it first, then come back." };
      return `${wordCount(t).toLocaleString()} words ready.`;
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the file should retrigger
  }, [file]);
  return text;
}

// ---------------------------------------------------------------- OCR

export function OcrPdf() {
  const { file, setFile, recent } = useOnePdf();
  const [langs, setLangs] = useState<string[]>(["eng"]);
  const [redo, setRedo] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const { busy, status, setStatus, run } = useRunner();

  const toggle = (code: string) => {
    if (langs.includes(code)) return langs.length > 1 && setLangs(langs.filter((l) => l !== code));
    if (langs.length >= 3) return setStatus("Pick up to three languages. More makes reading slower and less accurate.", true);
    setLangs([...langs, code]);
  };

  const go = () => {
    const ac = new AbortController();
    abort.current = ac;
    run("Starting…", async () => {
      try {
        const r = await ocrPdfDetailed(file!, langs, { signal: ac.signal, redoText: redo, onStatus: (t) => setStatus(t) });
        if (!r.read) return "Every page already has text, so there was nothing to read. Tick the box below to read them again anyway.";
        if (!r.words) return { error: "No words could be read. The pages may be blank, very blurry or in another language." };
        if (!downloadBlob(r.blob, `${baseName(file!)}-searchable.pdf`)) return "Download cancelled.";
        return `Read ${plural(r.read, "page")} and found ${r.words.toLocaleString()} words.${r.skipped ? ` ${plural(r.skipped, "page")} already had text and ${r.skipped === 1 ? "was" : "were"} left as ${r.skipped === 1 ? "it was" : "they were"}.` : ""}`;
      } catch (e) {
        if (stopped(ac.signal)) return "Stopped. Nothing was saved.";
        console.error(e);
        return { error: "That didn’t work. The text reader needs the internet the first time, to download; or the PDF may be damaged or locked." };
      } finally {
        abort.current = null;
      }
    });
  };

  return (
    <>
      <ToolHead title="OCR PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        {busy && abort.current ? (
          <button className="btn" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        ) : null}
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Make searchable
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="A scanned PDF, or one made from photos. Its words become searchable and copyable." />
        <div className="ctl">
          Language of the document
          <div className="chips" role="group" aria-label="Language of the document" style={{ justifyContent: "flex-start" }}>
            {OCR_LANGUAGES.map((l) => (
              <button key={l.code} className="chip" aria-pressed={langs.includes(l.code)} onClick={() => toggle(l.code)}>
                {l.name}
              </button>
            ))}
          </div>
        </div>
        <label className="ctl check">
          <input type="checkbox" checked={redo} onChange={(e) => setRedo(e.target.checked)} />
          Also read pages that already have text (they are swapped for a picture of the page with the new text)
        </label>
        <p className="muted">
          The pages look exactly the same; the words are added as hidden text over them. The text reader and its language data (a few MB) download the first time, then come from your browser. Your PDF stays on your device. Accented letters are kept, but the hidden text covers Latin-alphabet languages only.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- Summarize

const LENGTHS: SummaryLength[] = ["short", "medium", "long"];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function Summarize() {
  const { file, setFile, recent } = useOnePdf();
  const { busy, status, setStatus, run } = useRunner();
  const text = useDocText(file, run);
  const [style, setStyle] = useState<SummaryStyle>("points");
  const [length, setLength] = useState<SummaryLength>("medium");
  const [ai, setAi] = useState<Awaited<ReturnType<typeof builtInSummarizer>> | null>(null);
  const [engine, setEngine] = useState<"ai" | "local">("local");
  const [result, setResult] = useState<{ text: string; by: "ai" | "local" } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    builtInSummarizer().then((s) => {
      setAi(s);
      if (s === "available" || s === "downloadable" || s === "downloading") setEngine("ai");
    });
  }, []);
  useEffect(() => setResult(null), [file]);

  const aiOk = ai === "available" || ai === "downloadable" || ai === "downloading";
  const has = !!text?.trim();

  const go = () => {
    if (engine === "local") {
      const picked = keySentences(text!, length);
      setResult({ text: style === "points" ? picked.map((s) => `• ${s}`).join("\n") : picked.join(" "), by: "local" });
      setStatus(`Picked ${plural(picked.length, "key sentence")} from ${wordCount(text!).toLocaleString()} words.`);
      return;
    }
    const ac = new AbortController();
    abort.current = ac;
    run("Summarizing…", async () => {
      try {
        const out = await summarizeOnDevice(text!, {
          style,
          length,
          signal: ac.signal,
          onDownload: (f) => setStatus(`Downloading the browser’s summary model, once: ${Math.round(f * 100)}%…`),
          onStep: (d, t) => t > 1 && setStatus(`Long document: summarizing part ${d + 1} of ${t}…`),
        });
        setResult({ text: out, by: "ai" });
        return "Summary ready.";
      } catch (e) {
        if (stopped(ac.signal)) return "Stopped.";
        console.error(e);
        return { error: "The browser’s summariser didn’t work this time. Choose Key sentences instead, or try again." };
      } finally {
        abort.current = null;
      }
    });
  };

  return (
    <>
      <ToolHead title="Summarize PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        {result && <TextActions text={result.text} name={`${baseName(file!)}-summary.txt`} setStatus={setStatus} />}
        {busy && abort.current ? (
          <button className="btn" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        ) : null}
        <button className="btn primary" disabled={busy || !has} onClick={go}>
          Summarize
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="A report, article or paper with real text in it." />
        <div className="row top">
          {aiOk && (
            <div className="ctl">
              Made by
              <div className="seg" role="group" aria-label="Made by">
                <button aria-pressed={engine === "ai"} onClick={() => setEngine("ai")}>
                  Built-in AI
                </button>
                <button aria-pressed={engine === "local"} onClick={() => setEngine("local")}>
                  Key sentences
                </button>
              </div>
            </div>
          )}
          <div className="ctl">
            Style
            <div className="seg" role="group" aria-label="Style">
              <button aria-pressed={style === "points"} onClick={() => setStyle("points")}>
                Key points
              </button>
              <button aria-pressed={style === "paragraph"} onClick={() => setStyle("paragraph")}>
                Short paragraph
              </button>
            </div>
          </div>
          <div className="ctl">
            Length
            <div className="seg" role="group" aria-label="Length">
              {LENGTHS.map((l) => (
                <button key={l} aria-pressed={length === l} onClick={() => setLength(l)}>
                  {cap(l)}
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="muted">
          {ai === null
            ? ""
            : engine === "ai"
              ? `Written by the AI built into this browser, on your device.${ai === "available" ? "" : " The first time, the browser downloads its model."}`
              : aiOk
                ? "Picks the sentences that best stand for the whole document, word for word."
                : "This browser has no built-in summariser (recent Chrome on a computer has one), so you get the key sentences picked from the document, word for word."}
        </p>
        {result && (
          <div className={css.result}>
            <strong>{result.by === "ai" ? "Summary" : "Key sentences"}</strong>
            <textarea className="text-out" readOnly value={result.text} aria-label="Summary" rows={Math.min(16, result.text.split("\n").length + 3)} />
          </div>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- Translate

export function TranslatePdf() {
  const { file, setFile, recent } = useOnePdf();
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => setSupported(hasTranslator()), []);
  if (supported === null) return null;
  if (!supported)
    return (
      <>
        <ToolHead title="Translate PDF" />
        <div className="tool-body">
          <p>
            Translation here uses the translator built into the browser, which runs on your device so your document is never sent anywhere. This browser doesn’t have it yet.
          </p>
          <p className="muted">Open this page in Chrome 138 or newer on a computer (Windows, Mac, Linux or ChromeOS) to translate PDFs.</p>
        </div>
      </>
    );
  return <Translator file={file} setFile={setFile} recent={recent} />;
}

function Translator({ file, setFile, recent }: OnePdf) {
  const { busy, status, setStatus, run } = useRunner();
  const text = useDocText(file, run);
  const [from, setFrom] = useState("en");
  const [to, setTo] = useState(() => {
    const own = typeof navigator !== "undefined" ? navigator.language.split("-")[0] : "en";
    return own === "en" ? "es" : own;
  });
  const [result, setResult] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    setResult(null);
    if (!text?.trim()) return;
    let stale = false;
    detectLanguage(text).then((lang) => {
      if (stale || !lang) return;
      setFrom(lang);
      if (lang === to) setTo(lang === "en" ? "es" : "en");
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new text should guess the language again
  }, [text]);

  const options = [...new Set([...LANGUAGES, from, to])].map((c) => ({ c, name: languageName(c) })).sort((a, b) => a.name.localeCompare(b.name));
  const has = !!text?.trim();

  const go = () => {
    if (from === to) return setStatus("Choose two different languages.", true);
    const ac = new AbortController();
    abort.current = ac;
    run("Getting the translator ready…", async () => {
      try {
        const state = await translatorState(from, to);
        if (state === "unavailable" || state === "absent") return { error: `This browser can’t translate ${languageName(from)} to ${languageName(to)}. Try another pair.` };
        const out = await translateUnits(toUnits(text!), from, to, {
          signal: ac.signal,
          onDownload: (f) => setStatus(`Downloading the ${languageName(from)}–${languageName(to)} language pack, once: ${Math.round(f * 100)}%…`),
          onStep: (d, t) => setStatus(`Translating paragraph ${d} of ${t}…`),
        });
        setResult(fromUnits(out));
        return `Translated into ${languageName(to)}.`;
      } catch (e) {
        if (stopped(ac.signal)) return "Stopped.";
        console.error(e);
        return { error: "The translation didn’t finish. Try again, or try a shorter document." };
      } finally {
        abort.current = null;
      }
    });
  };

  const saveDocx = () => {
    const paras = result!.split("\n").filter((l) => l.trim()).map((l) => ({ text: l.replace(/^\s*[*•\-]\s+/, "• ") }));
    setStatus(downloadBlob(textToDocx(paras), `${baseName(file!)}-${to}.docx`) ? "Saved the Word file." : "Download cancelled.");
  };

  return (
    <>
      <ToolHead title="Translate PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        {result && (
          <>
            <TextActions text={result} name={`${baseName(file!)}-${to}.txt`} setStatus={setStatus} />
            <button className="btn" onClick={saveDocx}>
              Save .docx
            </button>
          </>
        )}
        {busy && abort.current ? (
          <button className="btn" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        ) : null}
        <button className="btn primary" disabled={busy || !has} onClick={go}>
          Translate
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Its text is translated paragraph by paragraph, on your device." />
        <div className="row top">
          <label className="ctl">
            From
            <select value={from} onChange={(e) => setFrom(e.target.value)}>
              {options.map((o) => (
                <option key={o.c} value={o.c}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <button className="btn icon" aria-label="Swap languages" onClick={() => (setFrom(to), setTo(from))}>
            ⇄
          </button>
          <label className="ctl">
            To
            <select value={to} onChange={(e) => setTo(e.target.value)}>
              {options.map((o) => (
                <option key={o.c} value={o.c}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted">You get the translated text, to copy or save as text or Word. The PDF’s layout and pictures aren’t carried over. The first time for each pair of languages, the browser downloads a language pack.</p>
        {result && <textarea className="text-out" readOnly value={result} aria-label="Translation" rows={16} />}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- Scan to PDF

type ScanPage = {
  id: number;
  /** The photo, at most 2400 px across. */
  photo: HTMLCanvasElement;
  /** A small copy of its pixels for quick previews, and how much smaller it is. */
  small: Pixels;
  k: number;
  /** The paper's corners on the photo, and the ones found automatically. */
  corners: Point[];
  auto: Point[] | null;
  filter: ScanFilter;
  preview: HTMLCanvasElement;
};

const FILTERS: { id: ScanFilter; label: string }[] = [
  { id: "original", label: "Original" },
  { id: "boost", label: "Colour boost" },
  { id: "grey", label: "Greyscale" },
  { id: "bw", label: "Black & white" },
];
const SCAN_SIZES = { A4: PAGE_SIZES.A4, Letter: PAGE_SIZES.Letter, fit: null } as const;

let nextId = 1;
const newCanvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};
const pixelsOf = (c: HTMLCanvasElement): Pixels => {
  const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
  return { data: d.data, w: d.width, h: d.height };
};
const scaled = (q: Point[], k: number): Point[] => q.map(([x, y]) => [x * k, y * k]);

/** The page cut out of `src` along `corners`, straightened, filtered, at most `maxSide` px across. */
function renderScan(src: Pixels, corners: Point[], filter: ScanFilter, maxSide: number): HTMLCanvasElement {
  const size = warpSize(corners);
  const s = Math.min(1, maxSide / Math.max(size.w, size.h));
  const w = Math.max(1, Math.round(size.w * s));
  const h = Math.max(1, Math.round(size.h * s));
  const out = applyFilter(warp(src, corners, w, h), filter);
  const c = newCanvas(w, h);
  c.getContext("2d")!.putImageData(new ImageData(out.data as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  return c;
}
const withPreview = (p: Omit<ScanPage, "preview"> & { preview?: HTMLCanvasElement }): ScanPage => ({
  ...p,
  preview: renderScan(p.small, scaled(p.corners, p.k), p.filter, 700),
});

/** A photo (any size, any source) made into a page, with its edges found. */
function makePage(source: CanvasImageSource & { width: number; height: number }, filter: ScanFilter): ScanPage {
  const k0 = Math.min(1, 2400 / Math.max(source.width, source.height));
  const photo = newCanvas(source.width * k0, source.height * k0);
  photo.getContext("2d")!.drawImage(source, 0, 0, photo.width, photo.height);
  const k = Math.min(1, 900 / Math.max(photo.width, photo.height));
  const sc = newCanvas(photo.width * k, photo.height * k);
  sc.getContext("2d")!.drawImage(photo, 0, 0, sc.width, sc.height);
  const small = pixelsOf(sc);
  const kx = sc.width / photo.width;
  const found = findPage(small);
  const auto = found ? scaled(found, 1 / kx) : null;
  return withPreview({ id: nextId++, photo, small, k: kx, corners: auto ?? wholeImage(photo.width, photo.height), auto, filter });
}

/** Shows a canvas made elsewhere. */
function CanvasView({ canvas, className }: { canvas: HTMLCanvasElement; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(canvas);
  }, [canvas]);
  return <div ref={ref} className={className} />;
}

export function ScanToPdf() {
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [filter, setFilter] = useState<ScanFilter>("boost");
  const [size, setSize] = useState<keyof typeof SCAN_SIZES>("A4");
  const [editing, setEditing] = useState<number | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [canStream, setCanStream] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const shoot = useRef<HTMLInputElement>(null);
  const { busy, status, setStatus, run } = useRunner();

  useEffect(() => setCanStream(!!navigator.mediaDevices?.getUserMedia), []);
  useEffect(() => {
    if (video.current) video.current.srcObject = stream;
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, [stream]);

  const addFiles = (files: File[]) =>
    run("Reading photos…", async () => {
      const added: ScanPage[] = [];
      let failed = 0;
      for (const f of files) {
        try {
          const bmp = await createImageBitmap(f);
          added.push(makePage(bmp, filter));
          bmp.close();
        } catch {
          failed++;
        }
        await new Promise((r) => setTimeout(r));
      }
      setPages((p) => [...p, ...added]);
      const missed = added.filter((p) => !p.auto).length;
      return failed
        ? { error: `${plural(failed, "photo")} couldn’t be opened.` }
        : `Added ${plural(added.length, "page")}.${missed ? ` The edges of ${plural(missed, "page")} weren’t clear: use Adjust to set the corners.` : ""}`;
    });

  const openCamera = async () => {
    try {
      setStream(await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false }));
      setStatus("Hold the page flat, fill most of the picture with it, then press Capture.");
    } catch {
      setStatus("The camera couldn’t be opened. Allow camera access, or use Take photo or choose images instead.", true);
    }
  };
  const closeCamera = () => {
    stream?.getTracks().forEach((t) => t.stop());
    setStream(null);
  };
  const capture = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = newCanvas(v.videoWidth, v.videoHeight);
    c.getContext("2d")!.drawImage(v, 0, 0);
    const p = makePage(c, filter);
    setPages((ps) => [...ps, p]);
    setStatus(`Page ${pages.length + 1} captured.${p.auto ? "" : " Its edges weren’t clear: use Adjust to set the corners."}`);
  };

  const update = (id: number, change: Partial<ScanPage>) => setPages((ps) => ps.map((p) => (p.id === id ? withPreview({ ...p, ...change }) : p)));
  const move = (i: number, d: number) => {
    const next = [...pages];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setPages(next);
  };
  const setAll = (f: ScanFilter) => {
    setFilter(f);
    setPages((ps) => ps.map((p) => withPreview({ ...p, filter: f })));
  };

  const build = () =>
    run("Making the PDF…", async () => {
      const { PDFDocument } = await import("pdf-lib");
      const doc = await PDFDocument.create();
      for (const [i, p] of pages.entries()) {
        setStatus(`Preparing page ${i + 1} of ${pages.length}…`);
        await new Promise((r) => setTimeout(r));
        const c = renderScan(pixelsOf(p.photo), p.corners, p.filter, 2200);
        const png = p.filter === "bw"; // two colours compress far better as PNG, and stay crisp
        const blob = await new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("encode failed"))), png ? "image/png" : "image/jpeg", 0.85));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const img = png ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const paper = SCAN_SIZES[size];
        if (!paper) {
          // A page the size of the scan, taking it as 200 dpi.
          const w = (c.width * 72) / 200;
          const h = (c.height * 72) / 200;
          doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
        } else {
          const [a, b] = paper;
          const [W, H] = c.width > c.height ? [b, a] : [a, b];
          const k = Math.min(W / c.width, H / c.height);
          const w = c.width * k;
          const h = c.height * k;
          doc.addPage([W, H]).drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
        }
        c.width = c.height = 0;
      }
      if (!downloadBlob(new Blob([(await doc.save()) as BlobPart], { type: "application/pdf" }), "scan.pdf")) return "Download cancelled.";
      return `Made a ${plural(pages.length, "page")} PDF.`;
    });

  const editPage = pages.find((p) => p.id === editing);

  return (
    <>
      <ToolHead title="Scan to PDF">
        {pages.length > 0 && (
          <button className="btn" disabled={busy} onClick={() => (setPages([]), setEditing(null), setStatus(""))}>
            Clear
          </button>
        )}
        <button className="btn primary" disabled={busy || !pages.length} onClick={build}>
          {pages.length > 1 ? `Make ${pages.length}-page PDF` : "Make PDF"}
        </button>
      </ToolHead>
      <div className="tool-body">
        <div className="row">
          {canStream && !stream && (
            <button className="btn" onClick={openCamera}>
              <Icon name="camera" /> Use camera
            </button>
          )}
          <button className="btn" onClick={() => shoot.current?.click()}>
            <Icon name="camera" /> Take photo
          </button>
          <input
            ref={shoot}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              addFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </div>

        {stream && (
          <div className={css.camera}>
            <video ref={video} autoPlay playsInline muted />
            <div className="row">
              <button className="btn primary" onClick={capture}>
                Capture
              </button>
              <button className="btn" onClick={closeCamera}>
                Close camera
              </button>
            </div>
          </div>
        )}

        {editPage && (
          <CornerEditor
            page={editPage}
            onChange={(corners) => update(editPage.id, { corners })}
            onDone={() => setEditing(null)}
          />
        )}

        {!pages.length && !stream && (
          <DropZone accept="image/*" multiple filter={isImage} title="Or drop photos of pages here" hint="Photos of paper pages. The edges are found and straightened for you." onFiles={addFiles} />
        )}

        {pages.length > 0 && (
          <>
            <div className="row top">
              <div className="ctl">
                Look, for every page
                <div className="seg" role="group" aria-label="Look, for every page">
                  {FILTERS.map((f) => (
                    <button key={f.id} aria-pressed={pages.every((p) => p.filter === f.id)} onClick={() => setAll(f.id)}>
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="ctl">
                Page size
                <div className="seg" role="group" aria-label="Page size">
                  <button aria-pressed={size === "A4"} onClick={() => setSize("A4")}>
                    A4
                  </button>
                  <button aria-pressed={size === "Letter"} onClick={() => setSize("Letter")}>
                    Letter
                  </button>
                  <button aria-pressed={size === "fit"} onClick={() => setSize("fit")}>
                    Same as scan
                  </button>
                </div>
              </div>
            </div>
            <ol className="page-grid org-grid">
              {pages.map((p, i) => (
                <li key={p.id} className="page-tile org-tile" data-editing={editing === p.id || undefined}>
                  <CanvasView canvas={p.preview} className="page-img" />
                  <span className="page-n">{i + 1}</span>
                  <select className={css.tileFilter} aria-label={`Look of page ${i + 1}`} value={p.filter} onChange={(e) => update(p.id, { filter: e.target.value as ScanFilter })}>
                    {FILTERS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <span className="org-actions">
                    <button className="btn icon" aria-label={`Move page ${i + 1} earlier`} disabled={i === 0} onClick={() => move(i, -1)}>
                      ←
                    </button>
                    <button className="btn icon" aria-label={`Adjust the corners of page ${i + 1}`} onClick={() => setEditing(p.id)}>
                      <Icon name="crop" />
                    </button>
                    <button className="btn icon" aria-label={`Remove page ${i + 1}`} onClick={() => (setPages(pages.filter((x) => x.id !== p.id)), editing === p.id && setEditing(null))}>
                      ✕
                    </button>
                    <button className="btn icon" aria-label={`Move page ${i + 1} later`} disabled={i === pages.length - 1} onClick={() => move(i, 1)}>
                      →
                    </button>
                  </span>
                </li>
              ))}
            </ol>
            <DropZone accept="image/*" multiple filter={isImage} title="Add more photos" hint="Drop them here or click to choose." onFiles={addFiles} />
          </>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

const CORNER_NAMES = ["top-left", "top-right", "bottom-right", "bottom-left"];

/** The photo with four corner handles to drag (or move with the arrow keys) onto the paper's corners. */
function CornerEditor({ page, onChange, onDone }: { page: ScanPage; onChange: (c: Point[]) => void; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Point[]>(page.corners);
  const drag = useRef<number | null>(null);
  const W = page.photo.width;
  const H = page.photo.height;
  useEffect(() => setDraft(page.corners), [page.corners]);
  useEffect(() => {
    box.current?.querySelector("[data-photo]")?.replaceChildren(page.photo);
  }, [page.photo]);

  const at = (e: ReactPointerEvent): Point => {
    const r = box.current!.getBoundingClientRect();
    return [Math.max(0, Math.min(W, ((e.clientX - r.left) / r.width) * W)), Math.max(0, Math.min(H, ((e.clientY - r.top) / r.height) * H))];
  };
  const set = (i: number, p: Point) => setDraft((d) => d.map((q, j) => (j === i ? p : q)));
  const nudge = (i: number, dx: number, dy: number) => {
    const next = draft.map((q, j) => (j === i ? ([Math.max(0, Math.min(W, q[0] + dx * W * 0.005)), Math.max(0, Math.min(H, q[1] + dy * H * 0.005))] as Point) : q));
    setDraft(next);
    onChange(next);
  };

  return (
    <div className={css.editor}>
      <p className="muted">Drag each round handle onto a corner of the paper. Arrow keys move a selected handle a little.</p>
      <div ref={box} className={css.photoBox} style={{ aspectRatio: `${W} / ${H}` }}>
        <div data-photo className={css.photo} />
        <svg className={css.outline} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
          <polygon points={draft.map((p) => p.join(",")).join(" ")} vectorEffect="non-scaling-stroke" />
        </svg>
        {draft.map(([x, y], i) => (
          <button
            key={i}
            className={css.handle}
            style={{ left: `${(x / W) * 100}%`, top: `${(y / H) * 100}%` }}
            aria-label={`Move the ${CORNER_NAMES[i]} corner`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = i;
            }}
            onPointerMove={(e) => drag.current === i && set(i, at(e))}
            onPointerUp={() => {
              drag.current = null;
              onChange(draft);
            }}
            onKeyDown={(e) => {
              const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
              if (d) (e.preventDefault(), nudge(i, d[0] * (e.shiftKey ? 5 : 1), d[1] * (e.shiftKey ? 5 : 1)));
            }}
          />
        ))}
      </div>
      <div className="row">
        {page.auto && (
          <button className="btn" onClick={() => onChange(page.auto!)}>
            Edges found automatically
          </button>
        )}
        <button className="btn" onClick={() => onChange(wholeImage(W, H))}>
          Use the whole photo
        </button>
        <button className="btn primary" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
