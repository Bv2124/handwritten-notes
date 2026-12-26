"use client";

// The page tools: merge, split, remove, rotate and reorder, images in and out, size, numbers, watermark, text.

import { useEffect, useRef, useState } from "react";
import { downloadBlob } from "@/lib/handwriting";
import { pdfToText } from "@/lib/pdfImport";
import { chunkPages, groupLabel, parseRanges } from "@/lib/pageRanges";
import {
  WATERMARK_COLORS,
  addPageNumbers,
  addWatermark,
  compressPdf,
  formatBytes,
  imagesToPdf,
  keepPages,
  mergePdfs,
  numberText,
  organizePages,
  pageCount,
  pdfToImages,
  resizePages,
  splitPdf,
  tidyPdf,
  type NumberPosition,
  type NumberStyle,
  type PageSizeName,
} from "@/lib/pdfTools";
import Icon from "../../Icon";
import { ChangePdf, DropZone, PageTile, PickPdf, Queue, Recent, SIZE_NAMES, Status, ToolHead, baseName, isImage, isPdf, saveMade, useOnePdf, usePageThumbs, useRunner } from "../ui";

export function Merge() {
  const { merge: files, setMerge: setFiles } = useOnePdf();
  const onAdd = (added: File[]) => setFiles([...files, ...added]);
  const { busy, status, run } = useRunner();
  return (
    <>
      <ToolHead title="Merge PDF">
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

export function RemovePages() {
  const { file, setFile, recent } = useOnePdf();
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  const { busy, status, setStatus, run } = useRunner();
  const thumbs = usePageThumbs(file, run);
  useEffect(() => setRemoved(new Set()), [file]);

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

export function Images() {
  const [files, setFiles] = useState<File[]>([]);
  const [size, setSize] = useState<PageSizeName | "image">("A4");
  const { busy, status, run } = useRunner();
  return (
    <>
      <ToolHead title="JPG to PDF">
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

export const QUALITY = {
  light: { label: "Keep text", dpi: 0, q: 0, note: "Tidies the file; text stays selectable" },
  small: { label: "Smallest", dpi: 96, q: 0.55, note: "Fine on screen" },
  medium: { label: "Balanced", dpi: 130, q: 0.7, note: "Good for upload portals" },
  high: { label: "Sharp", dpi: 180, q: 0.82, note: "Prints well" },
} as const;

export function Compress() {
  const { file, setFile, recent } = useOnePdf();
  const [quality, setQuality] = useState<keyof typeof QUALITY>("medium");
  const { busy, status, setStatus, run } = useRunner();

  const go = () =>
    run("Shrinking…", async () => {
      const f = file!;
      const { dpi, q } = QUALITY[quality];
      const out = dpi ? await compressPdf(f, dpi, q, (d, t) => setStatus(`Shrinking page ${d} of ${t}…`)) : await tidyPdf(f);
      if (out.size >= f.size) return `Already compact: ${formatBytes(f.size)}. This setting would make it ${formatBytes(out.size)}, so nothing was downloaded.${dpi ? "" : " Try Balanced or Smallest."}`;
      if (!downloadBlob(out, `${baseName(f)}-small.pdf`)) return "Download cancelled.";
      return `${formatBytes(f.size)} → ${formatBytes(out.size)} (${Math.round((1 - out.size / f.size) * 100)}% smaller).`;
    });

  return (
    <>
      <ToolHead title="Compress PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Compress PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then choose how small to make it." />
        <div className="choice-row" role="group" aria-label="Quality">
          {(Object.keys(QUALITY) as (keyof typeof QUALITY)[]).map((k) => (
            <button key={k} className="choice" aria-pressed={quality === k} onClick={() => setQuality(k)}>
              <strong>{QUALITY[k].label}</strong>
              <span className="muted">{QUALITY[k].note}</span>
            </button>
          ))}
        </div>
        <p className="muted">
          {QUALITY[quality].dpi
            ? "Pages are redrawn as images, so text in the result can’t be selected or searched."
            : "Repacks the file without touching what’s on the pages. Savings are usually modest."}
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

export function Resize() {
  const { file, setFile, recent } = useOnePdf();
  const [size, setSize] = useState<PageSizeName>("A4");
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Resizing pages…", async () => {
      if (!downloadBlob(await resizePages(file!, size), `${baseName(file!)}-${size}.pdf`)) return "Download cancelled.";
      return `All pages fitted to ${size}.`;
    });
  return (
    <>
      <ToolHead title="Resize pages">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Fit to {size}
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then choose the new paper size." />
        <label className="ctl">
          Paper size
          <select value={size} onChange={(e) => setSize(e.target.value as PageSizeName)}>
            {SIZE_NAMES.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <p className="muted">Each page is scaled to fit and centred. Landscape pages stay landscape.</p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

export type SplitMode = "each" | "every" | "pick";

export function Split() {
  const { file, setFile, recent } = useOnePdf();
  const [mode, setMode] = useState<SplitMode>("each");
  const [every, setEvery] = useState(2);
  const [ranges, setRanges] = useState("");
  const [together, setTogether] = useState(false);
  const [total, setTotal] = useState(0);
  const { busy, status, setStatus, run } = useRunner();

  useEffect(() => {
    setTotal(0);
    if (!file) return;
    let stale = false;
    run("Counting pages…", async () => {
      const n = await pageCount(file);
      if (!stale) setTotal(n);
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the file should retrigger
  }, [file]);

  const groups: number[][] | string =
    !total ? [] : mode === "each" ? chunkPages(total, 1) : mode === "every" ? chunkPages(total, Math.max(1, every)) : parseRanges(ranges, total);
  const plan = typeof groups === "string" ? groups : mode === "pick" && together ? [groups.flat()] : groups;
  const problem = typeof plan === "string" ? plan : "";
  const files = typeof plan === "string" ? [] : plan;

  const go = () =>
    run("Splitting…", async () => {
      const base = baseName(file!);
      if (mode === "pick" && together) {
        const keep = files[0];
        if (!downloadBlob(await keepPages(file!, keep), `${base}-pages.pdf`)) return "Download cancelled.";
        return `Saved ${keep.length} page${keep.length === 1 ? "" : "s"} as a new PDF.`;
      }
      return saveMade(await splitPdf(file!, files, base), "PDFs");
    });

  const preview = files.length
    ? files.length <= 6
      ? files.map((g) => (g.length === 1 ? `page ${groupLabel(g)}` : `pages ${groupLabel(g)}`)).join(", ")
      : `${files.slice(0, 4).map(groupLabel).join(", ")} … ${groupLabel(files[files.length - 1])}`
    : "";

  return (
    <>
      <ToolHead title="Split PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file || !files.length || (total < 2 && mode !== "pick")} onClick={go}>
          {files.length > 1 ? `Make ${files.length} PDFs` : "Make PDF"}
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then choose how to cut it up." />
        {file && total > 0 && <p className="muted">{total} page{total === 1 ? "" : "s"}.</p>}

        <div className="ctl">
          How to split
          <div className="seg" role="group" aria-label="How to split">
            <button aria-pressed={mode === "each"} onClick={() => setMode("each")}>
              Every page
            </button>
            <button aria-pressed={mode === "every"} onClick={() => setMode("every")}>
              Every few pages
            </button>
            <button aria-pressed={mode === "pick"} onClick={() => setMode("pick")}>
              Pick pages
            </button>
          </div>
        </div>

        {mode === "every" && (
          <label className="ctl inline">
            Pages in each file
            <input type="number" min={1} max={Math.max(1, total)} value={every} onChange={(e) => setEvery(Math.max(1, Math.floor(Number(e.target.value) || 1)))} />
          </label>
        )}
        {mode === "pick" && (
          <>
            <label className="ctl wide">
              Pages
              <input type="text" placeholder="e.g. 1-3, 5, 8-" value={ranges} onChange={(e) => setRanges(e.target.value)} />
            </label>
            <div className="seg" role="group" aria-label="Output">
              <button aria-pressed={!together} onClick={() => setTogether(false)}>
                A file for each range
              </button>
              <button aria-pressed={together} onClick={() => setTogether(true)}>
                All in one file
              </button>
            </div>
          </>
        )}
        {file && total > 0 && (
          problem && (mode !== "pick" || ranges.trim()) ? (
            <p className="warn">{problem}</p>
          ) : preview ? (
            <p className="muted">
              {files.length === 1 ? "Makes one PDF" : `Makes ${files.length} PDFs, saved together as a .zip`}: {preview}.
            </p>
          ) : null
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

export type Placed = { index: number; turn: number };

export function Organize() {
  const { file, setFile, recent } = useOnePdf();
  const { busy, status, setStatus, run } = useRunner();
  const thumbs = usePageThumbs(file, run);
  const [order, setOrder] = useState<Placed[]>([]);
  const start = () => thumbs.map((_, index) => ({ index, turn: 0 }));
  useEffect(() => setOrder(start()), [thumbs]); // eslint-disable-line react-hooks/exhaustive-deps -- start only reads thumbs

  const changed = order.some((p, i) => p.index !== i || p.turn % 360 !== 0);
  const turn = (i: number, by: number) => setOrder(order.map((p, j) => (j === i ? { ...p, turn: (p.turn + by + 360) % 360 } : p)));
  const move = (i: number, d: number) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setOrder(next);
  };

  return (
    <>
      <ToolHead title="Organize PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        {order.length > 0 && (
          <button className="btn" disabled={!changed} onClick={() => (setOrder(start()), setStatus(""))}>
            Reset
          </button>
        )}
        <button
          className="btn primary"
          disabled={busy || !file || !changed}
          onClick={() =>
            run("Saving…", async () => {
              if (!downloadBlob(await organizePages(file!, order), `${baseName(file!)}-organized.pdf`)) return "Download cancelled.";
              return "Saved the PDF with the new page order and turns.";
            })
          }
        >
          Save PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then turn pages and move them into order." />
        {order.length > 0 && (
          <>
            <div className="row">
              <button className="btn small" onClick={() => setOrder(order.map((p) => ({ ...p, turn: (p.turn + 270) % 360 })))}>
                <Icon name="rotateLeft" /> Turn all left
              </button>
              <button className="btn small" onClick={() => setOrder(order.map((p) => ({ ...p, turn: (p.turn + 90) % 360 })))}>
                <Icon name="rotate" /> Turn all right
              </button>
              <button className="btn small" onClick={() => setOrder([...order].reverse())}>
                Reverse order
              </button>
            </div>
            <ol className="page-grid org-grid">
              {order.map((p, i) => (
                <li key={p.index} className="page-tile org-tile">
                  <TurnedPage canvas={thumbs[p.index]} turn={p.turn} />
                  <span className="page-n">
                    {i + 1}
                    {p.index !== i && <span className="muted"> (was {p.index + 1})</span>}
                  </span>
                  <span className="org-actions">
                    <button className="btn icon" aria-label={`Move page ${i + 1} earlier`} disabled={i === 0} onClick={() => move(i, -1)}>
                      ←
                    </button>
                    <button className="btn icon" aria-label={`Turn page ${i + 1} left`} onClick={() => turn(i, -90)}>
                      <Icon name="rotateLeft" />
                    </button>
                    <button className="btn icon" aria-label={`Turn page ${i + 1} right`} onClick={() => turn(i, 90)}>
                      <Icon name="rotate" />
                    </button>
                    <button className="btn icon" aria-label={`Move page ${i + 1} later`} disabled={i === order.length - 1} onClick={() => move(i, 1)}>
                      →
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

/** A page preview shown turned, shrunk when sideways so it still fits its tile. */
export function TurnedPage({ canvas, turn }: { canvas: HTMLCanvasElement; turn: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(canvas);
  }, [canvas]);
  useEffect(() => {
    const k = turn % 180 ? Math.min(canvas.width / canvas.height, canvas.height / canvas.width) : 1;
    canvas.style.transform = turn ? `rotate(${turn}deg) scale(${k})` : "";
    return () => void (canvas.style.transform = ""); // the same preview is shown untouched by other tools
  }, [canvas, turn]);
  return <div ref={ref} className="page-img" />;
}

export const IMAGE_DPI = {
  screen: { label: "Screen", dpi: 96, note: "Small files" },
  standard: { label: "Standard", dpi: 150, note: "Clear to read" },
  print: { label: "Print", dpi: 300, note: "Large, very sharp" },
} as const;

export function ToImages() {
  const { file, setFile, recent } = useOnePdf();
  const [format, setFormat] = useState<"jpeg" | "png">("jpeg");
  const [dpi, setDpi] = useState<keyof typeof IMAGE_DPI>("standard");
  const { busy, status, setStatus, run } = useRunner();
  return (
    <>
      <ToolHead title="PDF to JPG">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button
          className="btn primary"
          disabled={busy || !file}
          onClick={() =>
            run("Drawing pages…", async () =>
              saveMade(await pdfToImages(file!, format, IMAGE_DPI[dpi].dpi, baseName(file!), (d, t) => setStatus(`Drawing page ${d} of ${t}…`)), "images")
            )
          }
        >
          Save images
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Every page becomes a picture. Several pages are saved together as a .zip." />
        <div className="ctl">
          Format
          <div className="seg" role="group" aria-label="Format">
            <button aria-pressed={format === "jpeg"} onClick={() => setFormat("jpeg")}>
              JPG
            </button>
            <button aria-pressed={format === "png"} onClick={() => setFormat("png")}>
              PNG
            </button>
          </div>
        </div>
        <div className="choice-row" role="group" aria-label="Quality">
          {(Object.keys(IMAGE_DPI) as (keyof typeof IMAGE_DPI)[]).map((k) => (
            <button key={k} className="choice" aria-pressed={dpi === k} onClick={() => setDpi(k)}>
              <strong>{IMAGE_DPI[k].label}</strong>
              <span className="muted">
                {IMAGE_DPI[k].dpi} dpi · {IMAGE_DPI[k].note}
              </span>
            </button>
          ))}
        </div>
        <p className="muted">JPG files are smaller. PNG keeps fine lines and small text crisp.</p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

export const POSITIONS: { id: NumberPosition; label: string }[] = [
  { id: "bottom-center", label: "Bottom, centre" },
  { id: "bottom-right", label: "Bottom, right" },
  { id: "bottom-left", label: "Bottom, left" },
  { id: "top-center", label: "Top, centre" },
  { id: "top-right", label: "Top, right" },
  { id: "top-left", label: "Top, left" },
];
export const NUMBER_STYLES: NumberStyle[] = ["n", "page-n", "n-of", "page-n-of"];
export const NUMBER_SIZES = { Small: 9, Medium: 11, Large: 14 } as const;

export function PageNumbers() {
  const { file, setFile, recent } = useOnePdf();
  const [position, setPosition] = useState<NumberPosition>("bottom-center");
  const [style, setStyle] = useState<NumberStyle>("n");
  const [start, setStart] = useState(1);
  const [size, setSize] = useState<keyof typeof NUMBER_SIZES>("Medium");
  const [skipFirst, setSkipFirst] = useState(false);
  const { busy, status, setStatus, run } = useRunner();
  return (
    <>
      <ToolHead title="Page numbers">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button
          className="btn primary"
          disabled={busy || !file}
          onClick={() =>
            run("Numbering pages…", async () => {
              const out = await addPageNumbers(file!, { position, style, start, size: NUMBER_SIZES[size], skipFirst });
              if (!downloadBlob(out, `${baseName(file!)}-numbered.pdf`)) return "Download cancelled.";
              return "Saved with page numbers.";
            })
          }
        >
          Add numbers
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then choose where the numbers go." />
        <div className="row top">
          <label className="ctl">
            Where
            <select value={position} onChange={(e) => setPosition(e.target.value as NumberPosition)}>
              {POSITIONS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="ctl">
            Style
            <select value={style} onChange={(e) => setStyle(e.target.value as NumberStyle)}>
              {NUMBER_STYLES.map((s) => (
                <option key={s} value={s}>
                  {numberText(s, 1, 12)}
                </option>
              ))}
            </select>
          </label>
          <label className="ctl">
            Start at
            <input type="number" min={0} value={start} onChange={(e) => setStart(Math.max(0, Math.floor(Number(e.target.value) || 0)))} />
          </label>
          <div className="ctl">
            Size
            <div className="seg" role="group" aria-label="Size">
              {(Object.keys(NUMBER_SIZES) as (keyof typeof NUMBER_SIZES)[]).map((k) => (
                <button key={k} aria-pressed={size === k} onClick={() => setSize(k)}>
                  {k}
                </button>
              ))}
            </div>
          </div>
        </div>
        <label className="ctl check">
          <input type="checkbox" checked={skipFirst} onChange={(e) => setSkipFirst(e.target.checked)} />
          Leave the first page (a cover or title page) without a number
        </label>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

export const MARK_SIZES = { Small: 0.45, Medium: 0.65, Large: 0.85 } as const;

export function Watermark() {
  const { file, setFile, recent } = useOnePdf();
  const [text, setText] = useState("DRAFT");
  const [size, setSize] = useState<keyof typeof MARK_SIZES>("Medium");
  const [opacity, setOpacity] = useState(0.25);
  const [color, setColor] = useState<keyof typeof WATERMARK_COLORS>("grey");
  const [diagonal, setDiagonal] = useState(true);
  const { busy, status, setStatus, run } = useRunner();
  const mark = text.trim();
  return (
    <>
      <ToolHead title="Watermark">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button
          className="btn primary"
          disabled={busy || !file || !mark}
          onClick={() =>
            run("Stamping pages…", async () => {
              const out = await addWatermark(file!, { text: mark, scale: MARK_SIZES[size], opacity, color, diagonal });
              if (!(out instanceof Blob))
                return { error: `The watermark can’t use ${out.cannotDraw.map((c) => `“${c}”`).join(" ")}. Use plain letters, numbers and punctuation.` };
              if (!downloadBlob(out, `${baseName(file!)}-watermarked.pdf`)) return "Download cancelled.";
              return "Saved with the watermark on every page.";
            })
          }
        >
          Add watermark
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then type the words to stamp on each page." />
        <div className="row top">
          <label className="ctl">
            Text
            <input type="text" value={text} maxLength={60} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="ctl">
            Size
            <div className="seg" role="group" aria-label="Size">
              {(Object.keys(MARK_SIZES) as (keyof typeof MARK_SIZES)[]).map((k) => (
                <button key={k} aria-pressed={size === k} onClick={() => setSize(k)}>
                  {k}
                </button>
              ))}
            </div>
          </div>
          <div className="ctl">
            Colour
            <div className="seg" role="group" aria-label="Colour">
              {(Object.keys(WATERMARK_COLORS) as (keyof typeof WATERMARK_COLORS)[]).map((k) => (
                <button key={k} aria-pressed={color === k} onClick={() => setColor(k)}>
                  {k[0].toUpperCase() + k.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="ctl">
            Direction
            <div className="seg" role="group" aria-label="Direction">
              <button aria-pressed={diagonal} onClick={() => setDiagonal(true)}>
                Diagonal
              </button>
              <button aria-pressed={!diagonal} onClick={() => setDiagonal(false)}>
                Across
              </button>
            </div>
          </div>
          <label className="ctl">
            <span>
              Strength <output>{Math.round(opacity * 100)}%</output>
            </span>
            <input type="range" min={0.05} max={0.8} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
          </label>
        </div>
        <div className="mark-preview" aria-hidden>
          <span
            style={{
              color: `rgb(${WATERMARK_COLORS[color].map((c) => Math.round(c * 255)).join(",")})`,
              opacity,
              transform: diagonal ? "rotate(-54.7deg)" : undefined,
              fontSize: `${MARK_SIZES[size] * (diagonal ? 2.1 : 1.6) * (12 / Math.max(4, mark.length))}em`,
            }}
          >
            {mark}
          </span>
        </div>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

export function ToText() {
  const { file, setFile, recent } = useOnePdf();
  const [text, setText] = useState<string | null>(null);
  const { busy, status, setStatus, run } = useRunner();

  useEffect(() => {
    setText(null);
    if (!file) return;
    let stale = false;
    run("Reading text…", async () => {
      const t = await pdfToText(file);
      if (stale) return;
      setText(t);
      if (!t.trim()) return { error: "No text was found. The PDF is probably a scan or photo, which holds pictures of words rather than text." };
      return `Found ${t.split(/\s+/).filter(Boolean).length.toLocaleString()} words.`;
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the file should retrigger
  }, [file]);

  const has = !!text?.trim();
  return (
    <>
      <ToolHead title="PDF to text">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        {has && (
          <button
            className="btn"
            onClick={() =>
              navigator.clipboard.writeText(text!).then(
                () => setStatus("Copied to the clipboard."),
                () => setStatus("Copying was blocked by the browser. Select the text and copy it instead.", true)
              )
            }
          >
            Copy text
          </button>
        )}
        <button
          className="btn primary"
          disabled={busy || !has}
          onClick={() => setStatus(downloadBlob(new Blob([text!], { type: "text/plain;charset=utf-8" }), `${baseName(file!)}.txt`) ? "Saved the text file." : "Download cancelled.")}
        >
          Save .txt
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Its words are pulled out so you can copy or save them." />
        {has && <textarea className="text-out" readOnly value={text!} aria-label="Text from the PDF" rows={16} />}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

