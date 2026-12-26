"use client";

import { memo, useEffect, useRef, useState } from "react";
import { downloadBlob } from "@/lib/handwriting";
import { openDocx, saveDocx, type DocxParagraph, type OpenDocx } from "@/lib/docxEdit";
import { docxToPdf } from "@/lib/docxPdf";
import {
  PAGE_SIZES,
  compressPdf,
  formatBytes,
  imagesToPdf,
  keepPages,
  mergePdfs,
  pdfThumbnails,
  resizePages,
  type PageSizeName,
} from "@/lib/pdfTools";
import Icon from "./Icon";
import Loading from "./Loading";
import { askConfirm } from "./ask";

type Tool = "merge" | "pages" | "images" | "resize" | "docx" | "docxpdf";

const TOOLS: { id: Tool; title: string; blurb: string; icon: Parameters<typeof Icon>[0]["name"] }[] = [
  { id: "merge", title: "Merge PDFs", blurb: "Join several PDFs into one, in the order you choose.", icon: "merge" },
  { id: "pages", title: "Remove pages", blurb: "Pick the pages you don’t want and drop them.", icon: "pages" },
  { id: "images", title: "Images to PDF", blurb: "Turn photos and scans into a single PDF.", icon: "image" },
  { id: "resize", title: "Resize PDF", blurb: "Make the file smaller, or change the paper size.", icon: "resize" },
  { id: "docx", title: "Edit a Word file", blurb: "Change the words in a Word file and save it again.", icon: "pen" },
  { id: "docxpdf", title: "Word to PDF", blurb: "Turn a Word .docx into a PDF.", icon: "file" },
];

const SIZE_NAMES = Object.keys(PAGE_SIZES) as PageSizeName[];
const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const isImage = (f: File) => f.type.startsWith("image/");
const baseName = (f: File) => f.name.replace(/\.[^.]+$/, "");

export default function PdfTools() {
  const [tool, setTool] = useState<Tool>("merge");
  // Held here so switching tools doesn't lose files: one PDF is shared by Remove pages and Resize. PDFs added in
  // Merge are offered there with one click, but never put in without asking.
  const [pdf, setPdf] = useState<File | null>(null);
  const [merge, setMerge] = useState<File[]>([]);
  return (
    <main className="tools">
      <nav className="tool-grid" aria-label="PDF tools">
        {TOOLS.map((t) => (
          <button key={t.id} className="tool-card" aria-pressed={tool === t.id} onClick={() => setTool(t.id)}>
            <span className="tool-icon">
              <Icon name={t.icon} />
            </span>
            <span>
              <strong>{t.title}</strong>
              <span className="muted">{t.blurb}</span>
            </span>
          </button>
        ))}
      </nav>
      <section className="panel tool-panel">
        {tool === "merge" && (
          <Merge
            files={merge}
            setFiles={setMerge}
            onAdd={(added) => setMerge((prev) => [...prev, ...added])}
          />
        )}
        {tool === "pages" && <RemovePages file={pdf} setFile={setPdf} recent={merge} />}
        {tool === "images" && <Images />}
        {tool === "resize" && <Resize file={pdf} setFile={setPdf} recent={merge} />}
        {/* Kept mounted, so switching tools doesn't lose unsaved edits. */}
        <div hidden={tool !== "docx"}>
          <EditDocx />
        </div>
        {tool === "docxpdf" && <WordToPdf />}
      </section>
      <p className="muted privacy">
        <Icon name="lock" /> Everything happens in your browser. Your files are never uploaded.
      </p>
    </main>
  );
}

/** Runs a tool action with a busy flag and a friendly status line. */
type Said = { text: string; error?: boolean };
/** What a tool's job returns: a message, or a failure to show in red. */
type Outcome = string | void | { error: string };

function useRunner() {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>({ text: "" });
  const setStatus = (text: string, error?: boolean) => setSaid({ text, error });
  const run = async (working: string, job: () => Promise<Outcome>) => {
    setBusy(true);
    setStatus(working);
    try {
      const out = await job();
      if (out && typeof out === "object") setStatus(out.error, true);
      else setStatus(out ?? "");
    } catch {
      setStatus("That didn’t work. The file may be encrypted, damaged or not a PDF.", true);
    } finally {
      setBusy(false);
    }
  };
  return { busy, status: said, setStatus, run };
}

function Status({ text, busy }: { text: Said; busy?: boolean }) {
  return (
    <>
      <p className="status" role={text.error ? "alert" : "status"} aria-live={text.error ? "assertive" : "polite"} data-tone={text.error ? "error" : undefined}>
        {text.text}
      </p>
      <Loading show={!!busy} />
    </>
  );
}

function DropZone({
  accept,
  multiple,
  filter,
  title,
  hint,
  onFiles,
}: {
  accept: string;
  multiple?: boolean;
  filter: (f: File) => boolean;
  title: string;
  hint: string;
  onFiles: (files: File[]) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [skipped, setSkipped] = useState<string[]>([]); // files of the wrong kind, named so the drop isn't silently ignored
  const take = (list: FileList | null) => {
    const all = Array.from(list ?? []);
    const files = all.filter(filter);
    setSkipped(all.filter((f) => !filter(f)).map((f) => f.name));
    if (files.length) onFiles(multiple ? files : files.slice(0, 1));
  };
  return (
    <div
      className="drop"
      data-over={over}
      role="button"
      tabIndex={0}
      onClick={() => ref.current?.click()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), ref.current?.click())}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        take(e.dataTransfer.files);
      }}
    >
      <Icon name="upload" />
      <strong>{title}</strong>
      <span className="muted">{hint}</span>
      {skipped.length > 0 && (
        <span className="warn" role="alert">
          {skipped.join(", ")} {skipped.length === 1 ? "isn’t" : "aren’t"} the right kind of file, so {skipped.length === 1 ? "it was" : "they were"} left out.
        </span>
      )}
      <input
        ref={ref}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        onChange={(e) => {
          take(e.target.files);
          e.target.value = "";
        }}
      />
    </div>
  );
}

/** Ordered file list with move up/down and remove. */
function Queue({ files, setFiles, preview }: { files: File[]; setFiles: (f: File[]) => void; preview?: boolean }) {
  const move = (i: number, d: number) => {
    const next = [...files];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setFiles(next);
  };
  return (
    <ol className="queue">
      {files.map((f, i) => (
        <li key={`${f.name}-${f.size}-${f.lastModified}-${i}`}>
          <span className="q-num">{i + 1}</span>
          {preview ? <ImagePreview file={f} /> : <span className="q-icon"><Icon name="file" /></span>}
          <span className="q-name" title={f.name}>
            {f.name}
            <span className="muted">{formatBytes(f.size)}</span>
          </span>
          <button className="btn icon" aria-label={`Move ${f.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
            ↑
          </button>
          <button className="btn icon" aria-label={`Move ${f.name} down`} disabled={i === files.length - 1} onClick={() => move(i, 1)}>
            ↓
          </button>
          <button className="btn icon" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
            ✕
          </button>
        </li>
      ))}
    </ol>
  );
}

function ImagePreview({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url ? <img className="q-thumb" src={url} alt="" /> : <span className="q-thumb" />;
}

function ToolHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="panel-head">
      <h2>{title}</h2>
      <div className="row">{children}</div>
    </div>
  );
}

function Merge({ files, setFiles, onAdd }: { files: File[]; setFiles: (f: File[]) => void; onAdd: (f: File[]) => void }) {
  const { busy, status, run } = useRunner();
  return (
    <>
      <ToolHead title="Merge PDFs">
        {files.length > 0 && (
          <button className="btn" onClick={() => setFiles([])}>
            Clear
          </button>
        )}
        <button
          className="btn primary"
          disabled={busy || files.length < 2}
          onClick={() =>
            run("Merging…", async () => {
              if (!downloadBlob(await mergePdfs(files), "merged.pdf")) return "Download cancelled.";
              return `Merged ${files.length} PDFs.`;
            })
          }
        >
          {files.length > 1 ? `Merge ${files.length} PDFs` : "Merge PDFs"}
        </button>
      </ToolHead>
      <div className="tool-body">
        <DropZone
          accept="application/pdf,.pdf"
          multiple
          filter={isPdf}
          title="Drop PDFs here or click to choose"
          hint="Add two or more. Use the arrows to set the order."
          onFiles={onAdd}
        />
        <Queue files={files} setFiles={setFiles} />
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// Previews already drawn, so coming back to this tool doesn't draw them again.
const previews = new WeakMap<File, HTMLCanvasElement[]>();

/** PDFs added in Merge, offered with one click so the same file needn't be chosen again. */
function Recent({ files, onPick }: { files: File[]; onPick: (f: File) => void }) {
  if (!files.length) return null;
  return (
    <div className="recent">
      <span className="muted">Or use a PDF you added in Merge:</span>
      {files.map((f, i) => (
        <button key={`${f.name}-${i}`} type="button" className="btn small" onClick={() => onPick(f)}>
          <Icon name="file" />
          {f.name}
        </button>
      ))}
    </div>
  );
}

function RemovePages({ file, setFile, recent }: { file: File | null; setFile: (f: File | null) => void; recent: File[] }) {
  const [thumbs, setThumbs] = useState<HTMLCanvasElement[]>([]);
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  const { busy, status, setStatus, run } = useRunner();

  // Reads the pages whenever the shared PDF changes (including when it arrives from another tool).
  useEffect(() => {
    setRemoved(new Set());
    setThumbs([]);
    if (!file) return;
    const done = previews.get(file);
    if (done) return setThumbs(done);
    let stale = false;
    run("Reading pages…", async () => {
      const t = await pdfThumbnails(file, undefined, () => stale);
      if (stale) return;
      previews.set(file, t);
      setThumbs(t);
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run is recreated every render; only the file should retrigger
  }, [file]);

  const toggle = (i: number) => {
    const next = new Set(removed);
    if (next.has(i)) next.delete(i);
    else if (next.size < thumbs.length - 1) next.add(i);
    else return setStatus("A PDF needs at least one page.", true);
    setRemoved(next);
    setStatus("");
  };

  return (
    <>
      <ToolHead title="Remove pages">
        {file && (
          <button className="btn" onClick={() => (setFile(null), setStatus(""))}>
            Choose another PDF
          </button>
        )}
        <button
          className="btn primary"
          disabled={busy || !file || !removed.size}
          onClick={() =>
            run("Removing pages…", async () => {
              const keep = thumbs.map((_, i) => i).filter((i) => !removed.has(i));
              if (!downloadBlob(await keepPages(file!, keep), `${baseName(file!)}-edited.pdf`)) return "Download cancelled.";
              return `Removed ${removed.size} page${removed.size > 1 ? "s" : ""}. ${keep.length} left.`;
            })
          }
        >
          {removed.size ? `Remove ${removed.size} page${removed.size === 1 ? "" : "s"}` : "Remove pages"}
        </button>
      </ToolHead>
      <div className="tool-body">
        {!file ? (
          <>
            <DropZone accept="application/pdf,.pdf" filter={isPdf} title="Drop a PDF here or click to choose" hint="Then click the pages you want to remove." onFiles={([f]) => setFile(f)} />
            <Recent files={recent} onPick={setFile} />
          </>
        ) : (
          <>
            <p className="muted">
              {file.name}
              {thumbs.length > 0 && ` · ${thumbs.length} pages. Click a page to mark it for removal.`}
            </p>
            <div className="page-grid">
              {thumbs.map((c, i) => (
                <PageTile key={i} canvas={c} n={i + 1} removed={removed.has(i)} onToggle={() => toggle(i)} />
              ))}
            </div>
          </>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

function PageTile({ canvas, n, removed, onToggle }: { canvas: HTMLCanvasElement; n: number; removed: boolean; onToggle: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(canvas);
  }, [canvas]);
  return (
    <button className="page-tile" aria-pressed={removed} aria-label={`Page ${n}${removed ? ", will be removed" : ""}`} onClick={onToggle}>
      <div ref={ref} className="page-img" />
      <span className="page-n">{n}</span>
      {removed && (
        <span className="page-x" aria-hidden>
          <Icon name="trash" />
        </span>
      )}
    </button>
  );
}

function Images() {
  const [files, setFiles] = useState<File[]>([]);
  const [size, setSize] = useState<PageSizeName | "image">("A4");
  const { busy, status, run } = useRunner();
  return (
    <>
      <ToolHead title="Images to PDF">
        <label className="ctl inline">
          Page size
          <select value={size} onChange={(e) => setSize(e.target.value as PageSizeName | "image")}>
            {SIZE_NAMES.map((n) => (
              <option key={n}>{n}</option>
            ))}
            <option value="image">Same as image</option>
          </select>
        </label>
        <button
          className="btn primary"
          disabled={busy || !files.length}
          onClick={() =>
            run("Building PDF…", async () => {
              if (!downloadBlob(await imagesToPdf(files, size), files.length === 1 ? `${baseName(files[0])}.pdf` : "images.pdf")) return "Download cancelled.";
              return `Made a ${files.length}-page PDF.`;
            })
          }
        >
          Make PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <DropZone
          accept="image/*"
          multiple
          filter={isImage}
          title="Drop images here or click to choose"
          hint="JPG, PNG, WebP and more. One image per page."
          onFiles={(f) => setFiles((prev) => [...prev, ...f])}
        />
        <Queue files={files} setFiles={setFiles} preview />
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

const QUALITY = {
  small: { label: "Smallest", dpi: 96, q: 0.55, note: "Fine on screen" },
  medium: { label: "Balanced", dpi: 130, q: 0.7, note: "Good for upload portals" },
  high: { label: "Sharp", dpi: 180, q: 0.82, note: "Prints well" },
} as const;

function Resize({ file, setFile, recent }: { file: File | null; setFile: (f: File | null) => void; recent: File[] }) {
  const [mode, setMode] = useState<"shrink" | "paper">("shrink");
  const [quality, setQuality] = useState<keyof typeof QUALITY>("medium");
  const [size, setSize] = useState<PageSizeName>("A4");
  const { busy, status, setStatus, run } = useRunner();

  const go = () =>
    run(mode === "shrink" ? "Shrinking…" : "Resizing pages…", async () => {
      const f = file!;
      if (mode === "paper") {
        if (!downloadBlob(await resizePages(f, size), `${baseName(f)}-${size}.pdf`)) return "Download cancelled.";
        return `All pages fitted to ${size}.`;
      }
      const { dpi, q } = QUALITY[quality];
      const out = await compressPdf(f, dpi, q, (d, t) => setStatus(`Shrinking page ${d} of ${t}…`));
      if (out.size >= f.size) return `Already compact: ${formatBytes(f.size)}. Shrinking would make it ${formatBytes(out.size)}, so nothing was downloaded.`;
      if (!downloadBlob(out, `${baseName(f)}-small.pdf`)) return "Download cancelled.";
      return `${formatBytes(f.size)} → ${formatBytes(out.size)} (${Math.round((1 - out.size / f.size) * 100)}% smaller).`;
    });

  return (
    <>
      <ToolHead title="Resize PDF">
        {file && (
          <button className="btn" onClick={() => (setFile(null), setStatus(""))}>
            Choose another PDF
          </button>
        )}
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          {mode === "shrink" ? "Shrink PDF" : `Fit to ${size}`}
        </button>
      </ToolHead>
      <div className="tool-body">
        {!file ? (
          <>
            <DropZone accept="application/pdf,.pdf" filter={isPdf} title="Drop a PDF here or click to choose" hint="Shrink the file size or change its paper size." onFiles={([f]) => setFile(f)} />
            <Recent files={recent} onPick={setFile} />
          </>
        ) : (
          <div className="file-chip">
            <Icon name="file" />
            <span className="q-name">
              {file.name}
              <span className="muted">{formatBytes(file.size)}</span>
            </span>
          </div>
        )}

        <div className="ctl">
          What to change
          <div className="seg" role="group" aria-label="What to change">
            <button aria-pressed={mode === "shrink"} onClick={() => setMode("shrink")}>
              File size
            </button>
            <button aria-pressed={mode === "paper"} onClick={() => setMode("paper")}>
              Paper size
            </button>
          </div>
        </div>

        {mode === "shrink" ? (
          <>
            <div className="choice-row" role="group" aria-label="Quality">
              {(Object.keys(QUALITY) as (keyof typeof QUALITY)[]).map((k) => (
                <button key={k} className="choice" aria-pressed={quality === k} onClick={() => setQuality(k)}>
                  <strong>{QUALITY[k].label}</strong>
                  <span className="muted">{QUALITY[k].note}</span>
                </button>
              ))}
            </div>
            <p className="muted">Pages are redrawn as images, so text in the result can’t be selected or searched.</p>
          </>
        ) : (
          <>
            <label className="ctl">
              Paper size
              <select value={size} onChange={(e) => setSize(e.target.value as PageSizeName)}>
                {SIZE_NAMES.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <p className="muted">Each page is scaled to fit and centred. Landscape pages stay landscape.</p>
          </>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

const isDocx = (f: File) => /\.docx$/i.test(f.name);
const KIND_LABEL: Record<DocxParagraph["kind"], string> = { heading: "Heading", text: "", item: "List", cell: "Table" };

function EditDocx() {
  const [docx, setDocx] = useState<OpenDocx | null>(null);
  const [texts, setTexts] = useState<string[]>([]);
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const { busy, status, setStatus, run } = useRunner();
  const changed = docx ? texts.filter((t, i) => t !== docx.paragraphs[i].text).length : 0;

  // Closing or reloading the browser tab with unsaved edits asks first, as closing the file here does.
  useEffect(() => {
    if (!changed) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [changed]);

  const open = (f: File) =>
    run("Opening…", async () => {
      try {
        const d = await openDocx(f);
        if (!d.paragraphs.length) return { error: `${f.name} has no text to edit.` };
        setDocx(d);
        setTexts(d.paragraphs.map((p) => p.text));
        return `${d.paragraphs.length} paragraph${d.paragraphs.length > 1 ? "s" : ""}. Change any of them, then save.`;
      } catch {
        return { error: `${f.name} can’t be opened. Choose a Word .docx file. For an old .doc, open it in Word and save it as .docx first.` };
      }
    });

  const close = async () => {
    if (changed && !(await askConfirm(`Close ${docx!.name}? Your ${changed} unsaved change${changed > 1 ? "s" : ""} will be lost.`, { ok: "Close without saving", cancel: "Keep editing", danger: true })))
      return;
    setDocx(null);
    setTexts([]);
    setStatus("");
  };

  const replaceAll = () => {
    if (!find) return;
    let n = 0;
    setTexts(texts.map((t) => {
      const parts = t.split(find);
      n += parts.length - 1;
      return parts.join(replace);
    }));
    setStatus(n ? `Replaced ${n} time${n > 1 ? "s" : ""}.` : `“${find}” isn’t in the document.`);
  };

  const save = () =>
    run("Saving…", async () => {
      try {
        const blob = await saveDocx(docx!, texts);
        if (!downloadBlob(blob, `${docx!.name.replace(/\.docx$/i, "")}-edited.docx`)) return "Download cancelled.";
        return `Saved with ${changed} changed paragraph${changed > 1 ? "s" : ""}.`;
      } catch {
        return { error: "That didn’t save. The document may be damaged." };
      }
    });

  const savePdf = () =>
    run("Making the PDF…", async () => {
      try {
        const { blob, pages } = await docxToPdf(await saveDocx(docx!, texts));
        if (!downloadBlob(blob, `${docx!.name.replace(/\.docx$/i, "")}${changed ? "-edited" : ""}.pdf`)) return "Download cancelled.";
        return `Made a ${pages}-page PDF${changed ? " with your changes" : ""}.`;
      } catch {
        return { error: "That didn’t convert. The document may be damaged." };
      }
    });

  return (
    <>
      <ToolHead title="Edit a Word file">
        {docx && (
          <>
            <button className="btn" disabled={busy} onClick={close}>
              Choose another file
            </button>
            <button className="btn" disabled={busy || !changed} onClick={() => (setTexts(docx.paragraphs.map((p) => p.text)), setStatus("Changes undone."))}>
              Undo changes
            </button>
          </>
        )}
        {docx && (
          <button className="btn" disabled={busy} onClick={savePdf}>
            Save as PDF
          </button>
        )}
        <button className="btn primary" disabled={busy || !docx || !changed} onClick={save}>
          Save .docx
        </button>
      </ToolHead>
      <div className="tool-body">
        {!docx ? (
          <DropZone
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            filter={isDocx}
            title="Drop a Word .docx here or click to choose"
            hint="Edit its text here, then save a new copy. Pictures, tables and layout are kept."
            onFiles={([f]) => open(f)}
          />
        ) : (
          <>
            <div className="file-chip">
              <Icon name="file" />
              <span className="q-name">
                {docx.name}
                <span className="muted">
                  {docx.paragraphs.length} paragraphs{changed ? ` · ${changed} changed` : ""}
                </span>
              </span>
            </div>
            <div className="row docx-find">
              <label className="ctl">
                Find
                <input type="text" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Enter" && replaceAll()} />
              </label>
              <label className="ctl">
                Replace with
                <input type="text" value={replace} onChange={(e) => setReplace(e.target.value)} onKeyDown={(e) => e.key === "Enter" && replaceAll()} />
              </label>
              <button className="btn" disabled={!find} onClick={replaceAll}>
                Replace all
              </button>
            </div>
            <p className="muted">A paragraph you change takes the formatting of its first word. Paragraphs you leave alone keep theirs exactly.</p>
            <ol className="docx-paras">
              {docx.paragraphs.map((p, i) => (
                <DocxRow
                  key={i}
                  i={i}
                  kind={p.kind}
                  text={texts[i]}
                  changed={texts[i] !== p.text}
                  onChange={(i, t) => setTexts((prev) => prev.map((x, j) => (j === i ? t : x)))}
                />
              ))}
            </ol>
          </>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

const DocxRow = memo(function DocxRow({
  i,
  kind,
  text,
  changed,
  onChange,
}: {
  i: number;
  kind: DocxParagraph["kind"];
  text: string;
  changed: boolean;
  onChange: (i: number, text: string) => void;
}) {
  const rows = Math.min(12, text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 90)), 0));
  return (
    <li className="docx-para" data-kind={kind} data-changed={changed}>
      <span className="docx-tag">{KIND_LABEL[kind] || i + 1}</span>
      <textarea aria-label={`Paragraph ${i + 1}`} rows={rows} value={text} onChange={(e) => onChange(i, e.target.value)} />
    </li>
  );
}, (a, b) => a.text === b.text && a.changed === b.changed && a.kind === b.kind && a.i === b.i);

function WordToPdf() {
  const [file, setFile] = useState<File | null>(null);
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Making the PDF…", async () => {
      try {
        const { blob, pages } = await docxToPdf(file!);
        if (!downloadBlob(blob, `${file!.name.replace(/\.docx$/i, "")}.pdf`)) return "Download cancelled.";
        return `Made a ${pages}-page PDF.`;
      } catch {
        return { error: `${file!.name} can’t be converted. Choose a Word .docx file. For an old .doc, open it in Word and save it as .docx first.` };
      }
    });
  return (
    <>
      <ToolHead title="Word to PDF">
        {file && (
          <button className="btn" onClick={() => (setFile(null), setStatus(""))}>
            Choose another file
          </button>
        )}
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Convert to PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        {!file ? (
          <DropZone
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            filter={isDocx}
            title="Drop a Word .docx here or click to choose"
            hint="Text, headings, lists, tables and pictures come across."
            onFiles={([f]) => (setFile(f), setStatus(""))}
          />
        ) : (
          <div className="file-chip">
            <Icon name="file" />
            <span className="q-name">
              {file.name}
              <span className="muted">{formatBytes(file.size)}</span>
            </span>
          </div>
        )}
        <p className="muted">
          The PDF is laid out here, not by Word, so it can differ a little from the original. Fonts become Helvetica, Times or Courier, and headers, footers and text boxes are left out.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}
