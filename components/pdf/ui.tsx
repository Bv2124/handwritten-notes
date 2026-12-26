"use client";

// Pieces every PDF tool shares: drop zones, file lists, page previews, the busy line and the shared files.

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { downloadBlob } from "@/lib/handwriting";
import { PAGE_SIZES, formatBytes, pdfThumbnails, type PageSizeName } from "@/lib/pdfTools";
import Icon from "../Icon";
import Loading from "../Loading";

export const SIZE_NAMES = Object.keys(PAGE_SIZES) as PageSizeName[];
export const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
export const isImage = (f: File) => f.type.startsWith("image/");
export const isDocx = (f: File) => /\.docx$/i.test(f.name);
export const baseName = (f: File) => f.name.replace(/\.[^.]+$/, "");
export const PDF_ACCEPT = "application/pdf,.pdf";

/** Runs a tool action with a busy flag and a friendly status line. */
export type Said = { text: string; error?: boolean };
/** What a tool's job returns: a message, or a failure to show in red. */
export type Outcome = string | void | { error: string };

export function useRunner() {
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

export function Status({ text, busy }: { text: Said; busy?: boolean }) {
  return (
    <>
      <p className="status" role={text.error ? "alert" : "status"} aria-live={text.error ? "assertive" : "polite"} data-tone={text.error ? "error" : undefined}>
        {text.text}
      </p>
      <Loading show={!!busy} />
    </>
  );
}

export function DropZone({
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
export function Queue({ files, setFiles, preview }: { files: File[]; setFiles: (f: File[]) => void; preview?: boolean }) {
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

export function ImagePreview({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url ? <img className="q-thumb" src={url} alt="" /> : <span className="q-thumb" />;
}

export function ToolHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="panel-head">
      <h2>{title}</h2>
      <div className="row">{children}</div>
    </div>
  );
}

// Previews already drawn, so coming back to this tool doesn't draw them again.
export const previews = new WeakMap<File, HTMLCanvasElement[]>();

/** PDFs added in Merge, offered with one click so the same file needn't be chosen again. */
export function Recent({ files, onPick }: { files: File[]; onPick: (f: File) => void }) {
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

/** Previews of every page of `file`, drawn once per file and kept for when the tool is opened again. */
export function usePageThumbs(file: File | null, run: ReturnType<typeof useRunner>["run"]) {
  const [thumbs, setThumbs] = useState<HTMLCanvasElement[]>([]);
  useEffect(() => {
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
  return thumbs;
}

export function PageTile({ canvas, n, removed, onToggle }: { canvas: HTMLCanvasElement; n: number; removed: boolean; onToggle: () => void }) {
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

export type OnePdf = { file: File | null; setFile: (f: File | null) => void; recent: File[] };

/**
 * Files kept above the tools, so moving between tools doesn't lose them: one PDF shared by every single-PDF tool,
 * and the Merge list, whose PDFs the others offer with one click (but never take without asking).
 */
type Shared = { pdf: File | null; setPdf: (f: File | null) => void; merge: File[]; setMerge: (f: File[]) => void };
export const SharedFiles = createContext<Shared>({ pdf: null, setPdf: () => {}, merge: [], setMerge: () => {} });
export function useOnePdf() {
  const s = useContext(SharedFiles);
  return { file: s.pdf, setFile: s.setPdf, recent: s.merge, merge: s.merge, setMerge: s.setMerge };
}

/** The drop zone until a PDF is chosen, then the file's name and size. */
export function PickPdf({ file, setFile, recent, hint }: OnePdf & { hint: string }) {
  if (!file)
    return (
      <>
        <DropZone accept="application/pdf,.pdf" filter={isPdf} title="Drop a PDF here or click to choose" hint={hint} onFiles={([f]) => setFile(f)} />
        <Recent files={recent} onPick={setFile} />
      </>
    );
  return (
    <div className="file-chip">
      <Icon name="file" />
      <span className="q-name">
        {file.name}
        <span className="muted">{formatBytes(file.size)}</span>
      </span>
    </div>
  );
}

export function ChangePdf({ file, setFile, setStatus }: { file: File | null; setFile: (f: File | null) => void; setStatus: (t: string) => void }) {
  if (!file) return null;
  return (
    <button className="btn" onClick={() => (setFile(null), setStatus(""))}>
      Choose another PDF
    </button>
  );
}

/** Saves what a tool made and says how it went. */
export function saveMade(made: { blob: Blob; name: string; count: number }, what: string) {
  if (!downloadBlob(made.blob, made.name)) return "Download cancelled.";
  return made.count > 1 ? `Saved ${made.count} ${what} in one .zip file.` : `Saved ${made.name}.`;
}

