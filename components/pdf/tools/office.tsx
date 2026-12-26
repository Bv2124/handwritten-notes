"use client";

// Office tools: PDF to Word, PowerPoint, Excel and Markdown; PowerPoint, Excel and HTML to PDF.
// Everything runs here in the browser; the Office files are written and read with no library.

import { useEffect, useState } from "react";
import { downloadBlob } from "@/lib/handwriting";
import { openPdf } from "@/lib/pdfImport";
import { PAGE_SIZES, formatBytes, type PageSizeName } from "@/lib/pdfTools";
import { blocksToMarkdown, joinAcrossPages, readPdfLayout, toBlocks, toDocBlocks, toLines, toTable, type PageText, type TableCell } from "@/lib/pdfLayout";
import { DOCX_TYPE, PPTX_TYPE, XLSX_TYPE, docxBytes, pptxBytes, toCsv, xlsxBytes, type Sheet, type SlideImage } from "@/lib/officeWrite";
import { pptxToPdf, xlsxToPdf, type ImageConverter } from "@/lib/officeRead";
import Icon from "../../Icon";
import { ChangePdf, DropZone, PickPdf, SIZE_NAMES, Status, ToolHead, baseName, useOnePdf, useRunner } from "../ui";

const blobOf = (bytes: Uint8Array, type: string) => new Blob([bytes as BlobPart], { type });
const NO_TEXT = "No text was found. The PDF is probably a scan or photo, which holds pictures of words rather than text. Run it through OCR PDF first, then convert it.";
const hasText = (pages: PageText[]) => pages.some((p) => p.bits.some((b) => b.str.trim()));

/** The name and size of a chosen file that isn't a PDF. */
function FileChip({ file }: { file: File }) {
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

function canvasBlob(c: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("encode failed"))), type, quality));
}

// ---------------------------------------------------------------- PDF to Word

export function PdfToWord() {
  const { file, setFile, recent } = useOnePdf();
  const [pages, setPages] = useState(true);
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Reading the PDF…", async () => {
      const layout = await readPdfLayout(file!, (d, t) => setStatus(`Reading page ${d} of ${t}…`));
      if (!hasText(layout)) return { error: NO_TEXT };
      const blocks = toBlocks(layout.map((p) => toLines(p.bits)));
      const doc = docxBytes(toDocBlocks(pages ? blocks : joinAcrossPages(blocks), pages), baseName(file!));
      if (!downloadBlob(blobOf(doc, DOCX_TYPE), `${baseName(file!)}.docx`)) return "Download cancelled.";
      const headings = blocks.filter((b) => b.kind === "heading").length;
      const tables = blocks.filter((b) => b.kind === "table").length;
      return `Made a Word file with ${blocks.length} paragraphs${headings ? `, ${headings} heading${headings === 1 ? "" : "s"}` : ""}${tables ? ` and ${tables} table${tables === 1 ? "" : "s"}` : ""}.`;
    });
  return (
    <>
      <ToolHead title="PDF to Word">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Convert to Word
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Its words become an editable .docx." />
        <label className="ctl check">
          <input type="checkbox" checked={pages} onChange={(e) => setPages(e.target.checked)} />
          Start each PDF page on a new page in Word
        </label>
        <p className="muted">
          You get the words, with headings, lists and simple tables, ready to edit. Pictures, columns and the exact look of the page aren’t kept.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- PDF to PowerPoint

const SLIDE_DPI = {
  standard: { label: "Standard", dpi: 150, note: "Smaller file, fine on screen" },
  high: { label: "Sharp", dpi: 220, note: "Crisp on big screens and projectors" },
} as const;

/** Every page drawn as a JPEG, with its size in points. */
async function pageImages(file: File, dpi: number, onPage: (done: number, total: number) => void) {
  const doc = await openPdf(await file.arrayBuffer());
  const out: { data: Uint8Array; w: number; h: number }[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const pt = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: dpi / 72 });
      const c = document.createElement("canvas");
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
      out.push({ data: new Uint8Array(await (await canvasBlob(c, "image/jpeg", 0.88)).arrayBuffer()), w: pt.width, h: pt.height });
      c.width = c.height = 0;
      page.cleanup();
      onPage(i, doc.numPages);
    }
  } finally {
    await doc.destroy();
  }
  return out;
}

export function PdfToPowerPoint() {
  const { file, setFile, recent } = useOnePdf();
  const [quality, setQuality] = useState<keyof typeof SLIDE_DPI>("standard");
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Drawing pages…", async () => {
      const pages = await pageImages(file!, SLIDE_DPI[quality].dpi, (d, t) => setStatus(`Drawing page ${d} of ${t}…`));
      const slides: SlideImage[] = pages.map((p) => ({ data: p.data, type: "jpeg", width: Math.round(p.w * 12700), height: Math.round(p.h * 12700) }));
      if (!downloadBlob(blobOf(pptxBytes(slides, baseName(file!)), PPTX_TYPE), `${baseName(file!)}.pptx`)) return "Download cancelled.";
      return `Made a deck of ${slides.length} slide${slides.length === 1 ? "" : "s"}.`;
    });
  return (
    <>
      <ToolHead title="PDF to PowerPoint">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Convert to PowerPoint
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Each page becomes a slide." />
        <div className="choice-row" role="group" aria-label="Quality">
          {(Object.keys(SLIDE_DPI) as (keyof typeof SLIDE_DPI)[]).map((k) => (
            <button key={k} className="choice" aria-pressed={quality === k} onClick={() => setQuality(k)}>
              <strong>{SLIDE_DPI[k].label}</strong>
              <span className="muted">{SLIDE_DPI[k].note}</span>
            </button>
          ))}
        </div>
        <p className="muted">Each slide holds a picture of its page, so it looks exactly like the PDF. Add your own text boxes on top to change it.</p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- PDF to Excel

/** A header row (all words) over rows holding numbers is shown in bold. */
function headerRows(rows: TableCell[][]): number[] {
  return rows.length > 1 && rows[0].every((c) => typeof c !== "number") && rows.slice(1).some((r) => r.some((c) => typeof c === "number")) ? [0] : [];
}

export function PdfToExcel() {
  const { file, setFile, recent } = useOnePdf();
  const [perPage, setPerPage] = useState(true);
  const [format, setFormat] = useState<"xlsx" | "csv">("xlsx");
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Reading the PDF…", async () => {
      const layout = await readPdfLayout(file!, (d, t) => setStatus(`Reading page ${d} of ${t}…`));
      if (!hasText(layout)) return { error: NO_TEXT };
      const tables = layout.map((p) => toTable(p.bits));
      const base = baseName(file!);
      const rowCount = tables.reduce((n, t) => n + t.length, 0);
      if (format === "csv" || !perPage) {
        // One table: the pages one after another, a blank row between them.
        const rows = tables.flatMap((t, i) => (i && t.length ? [[], ...t] : t));
        if (format === "csv") {
          if (!downloadBlob(new Blob(["\ufeff" + toCsv(rows)], { type: "text/csv;charset=utf-8" }), `${base}.csv`)) return "Download cancelled.";
        } else if (!downloadBlob(blobOf(xlsxBytes([{ name: base, rows, boldRows: headerRows(tables[0] ?? []) }]), XLSX_TYPE), `${base}.xlsx`)) return "Download cancelled.";
        return `Saved ${rowCount} rows.`;
      }
      const sheets: Sheet[] = tables.map((rows, i) => ({ name: `Page ${i + 1}`, rows, boldRows: headerRows(rows) }));
      if (!downloadBlob(blobOf(xlsxBytes(sheets), XLSX_TYPE), `${base}.xlsx`)) return "Download cancelled.";
      return `Saved ${rowCount} rows on ${sheets.length} sheet${sheets.length === 1 ? "" : "s"}.`;
    });
  return (
    <>
      <ToolHead title="PDF to Excel">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Convert to {format === "csv" ? "CSV" : "Excel"}
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Its tables become rows and columns in a spreadsheet." />
        <div className="row top">
          <div className="ctl">
            Format
            <div className="seg" role="group" aria-label="Format">
              <button aria-pressed={format === "xlsx"} onClick={() => setFormat("xlsx")}>
                Excel (.xlsx)
              </button>
              <button aria-pressed={format === "csv"} onClick={() => setFormat("csv")}>
                CSV
              </button>
            </div>
          </div>
          {format === "xlsx" && (
            <div className="ctl">
              Sheets
              <div className="seg" role="group" aria-label="Sheets">
                <button aria-pressed={perPage} onClick={() => setPerPage(true)}>
                  One per page
                </button>
                <button aria-pressed={!perPage} onClick={() => setPerPage(false)}>
                  All in one
                </button>
              </div>
            </div>
          )}
        </div>
        <p className="muted">Columns are worked out from where the words sit on the page, and numbers become real numbers you can add up. Check the result: unusual layouts can shift a column.</p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- PowerPoint to PDF

const PPTX_ACCEPT = ".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation";
const isPptx = (f: File) => /\.pptx$/i.test(f.name);

/** Pictures pdf-lib can't take (GIF, WebP, BMP, SVG…) redrawn as PNG through a canvas, where the browser can read them. */
const toPng: ImageConverter = async (data, mime) => {
  if (/emf|wmf|tiff/.test(mime)) return null; // browsers can't draw these
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth || 300;
    c.height = img.naturalHeight || 150;
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const out = new Uint8Array(await (await canvasBlob(c, "image/png")).arrayBuffer());
    c.width = c.height = 0;
    return out;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
};

export function PowerPointToPdf() {
  const [file, setFile] = useState<File | null>(null);
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Making the PDF…", async () => {
      try {
        const out = await pptxToPdf(await file!.arrayBuffer(), toPng, (d, t) => setStatus(`Drawing slide ${d} of ${t}…`));
        if (!downloadBlob(out.blob, `${baseName(file!)}.pdf`)) return "Download cancelled.";
        const left = [
          out.skipped.charts && `${out.skipped.charts} chart${out.skipped.charts === 1 ? "" : "s"} or diagram${out.skipped.charts === 1 ? "" : "s"}`,
          out.skipped.pictures && `${out.skipped.pictures} picture${out.skipped.pictures === 1 ? "" : "s"} in a format browsers can’t draw`,
        ].filter(Boolean);
        return `Made a ${out.pages}-page PDF.${left.length ? ` Left out: ${left.join(" and ")}.` : ""}`;
      } catch {
        return { error: `${file!.name} can’t be converted. Choose a PowerPoint .pptx file. For an old .ppt, open it in PowerPoint and save it as .pptx first.` };
      }
    });
  return (
    <>
      <ToolHead title="PowerPoint to PDF">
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
          <DropZone accept={PPTX_ACCEPT} filter={isPptx} title="Drop a PowerPoint .pptx here or click to choose" hint="Each slide becomes a page." onFiles={([f]) => (setFile(f), setStatus(""))} />
        ) : (
          <FileChip file={file} />
        )}
        <p className="muted">
          Text, bullets, pictures, tables, backgrounds and simple shapes come across. Charts, SmartArt, animations and turned shapes are left out, and fonts become Helvetica, Times or Courier.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- Excel to PDF

const XLSX_ACCEPT = ".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const isXlsx = (f: File) => /\.xls[xm]$/i.test(f.name);

export function ExcelToPdf() {
  const [file, setFile] = useState<File | null>(null);
  const [paper, setPaper] = useState<PageSizeName>("A4");
  const [landscape, setLandscape] = useState(false);
  const [gridlines, setGridlines] = useState(true);
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Making the PDF…", async () => {
      try {
        const [w, h] = PAGE_SIZES[paper];
        const out = await xlsxToPdf(await file!.arrayBuffer(), { landscape, gridlines, paper: [w, h] });
        if (!downloadBlob(out.blob, `${baseName(file!)}.pdf`)) return "Download cancelled.";
        return `Made a ${out.pages}-page PDF from ${out.sheets} sheet${out.sheets === 1 ? "" : "s"}.${out.truncated ? " Very large sheets were cut short at 20,000 rows and 200 columns." : ""}`;
      } catch {
        return { error: `${file!.name} can’t be converted. Choose an Excel .xlsx file. For an old .xls, open it in Excel and save it as .xlsx first.` };
      }
    });
  return (
    <>
      <ToolHead title="Excel to PDF">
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
          <DropZone accept={XLSX_ACCEPT} filter={isXlsx} title="Drop an Excel .xlsx here or click to choose" hint="Every visible sheet becomes a table in the PDF." onFiles={([f]) => (setFile(f), setStatus(""))} />
        ) : (
          <FileChip file={file} />
        )}
        <div className="row top">
          <label className="ctl">
            Paper size
            <select value={paper} onChange={(e) => setPaper(e.target.value as PageSizeName)}>
              {SIZE_NAMES.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <div className="ctl">
            Orientation
            <div className="seg" role="group" aria-label="Orientation">
              <button aria-pressed={!landscape} onClick={() => setLandscape(false)}>
                Portrait
              </button>
              <button aria-pressed={landscape} onClick={() => setLandscape(true)}>
                Landscape
              </button>
            </div>
          </div>
        </div>
        <label className="ctl check">
          <input type="checkbox" checked={gridlines} onChange={(e) => setGridlines(e.target.checked)} />
          Show gridlines
        </label>
        <p className="muted">
          Values are shown as Excel last saved them, with bold, colours, column widths and merged cells. Columns that don’t fit across a page carry on onto the next pages. Charts and pictures are left out.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- HTML to PDF

const HTML_ACCEPT = ".html,.htm,text/html";
const isHtml = (f: File) => /\.html?$/i.test(f.name) || f.type === "text/html";
const HTML_PAPERS: PageSizeName[] = ["A4", "Letter", "Legal", "A3", "A5"];
const VIEW_WIDTH = 900; // the width, in CSS pixels, the page is laid out at

/** Draws HTML in a hidden frame with scripts off and captures it as one tall picture. */
async function renderHtml(html: string): Promise<HTMLCanvasElement> {
  const frame = document.createElement("iframe");
  // No allow-scripts: the page's own scripts never run. Same origin only so the capture can read it.
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${VIEW_WIDTH}px;height:1200px;border:0;visibility:hidden`;
  document.body.appendChild(frame);
  try {
    await new Promise<void>((ok) => {
      frame.onload = () => ok();
      frame.srcdoc = html;
    });
    const doc = frame.contentDocument!;
    // Pictures and web fonts get a few seconds to arrive.
    await Promise.race([
      Promise.all([
        ...Array.from(doc.images).map((img) => (img.complete ? null : new Promise((ok) => ((img.onload = ok), (img.onerror = ok))))),
        doc.fonts?.ready,
      ]),
      new Promise((ok) => setTimeout(ok, 5000)),
    ]);
    const height = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0, 100);
    frame.style.height = `${height}px`;
    const scale = Math.min(2, 30000 / height); // browsers refuse canvases much taller than 32,000 pixels
    const html2canvas = (await import("html2canvas")).default;
    return await html2canvas(doc.documentElement, { scale, backgroundColor: "#ffffff", width: VIEW_WIDTH, height, windowWidth: VIEW_WIDTH, windowHeight: height, useCORS: true, logging: false });
  } finally {
    frame.remove();
  }
}

/** Where to cut a page: the blankest row a little above the full height, so lines of text aren't sliced. */
function cutAt(c: HTMLCanvasElement, from: number, full: number): number {
  const end = Math.min(c.height, from + full);
  if (end >= c.height) return c.height;
  const look = Math.round(full * 0.15);
  const g = c.getContext("2d")!;
  const strip = g.getImageData(0, end - look, c.width, look).data;
  for (let row = look - 1; row >= 0; row--) {
    let blank = true;
    const start = row * c.width * 4;
    for (let x = 0; x < c.width * 4; x += 16) {
      if (strip[start + x] < 245 || strip[start + x + 1] < 245 || strip[start + x + 2] < 245) {
        blank = false;
        break;
      }
    }
    if (blank) return end - look + row + 1;
  }
  return end;
}

async function htmlToPdf(html: string, paper: PageSizeName): Promise<{ blob: Blob; pages: number }> {
  const shot = await renderHtml(html);
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const [W, H] = PAGE_SIZES[paper];
  const margin = 28;
  const pxPerPt = shot.width / (W - margin * 2);
  const pagePx = Math.floor((H - margin * 2) * pxPerPt);
  for (let top = 0; top < shot.height; ) {
    const bottom = cutAt(shot, top, pagePx);
    const slice = document.createElement("canvas");
    slice.width = shot.width;
    slice.height = Math.max(1, bottom - top);
    slice.getContext("2d")!.drawImage(shot, 0, top, shot.width, slice.height, 0, 0, shot.width, slice.height);
    const jpg = await pdf.embedJpg(new Uint8Array(await (await canvasBlob(slice, "image/jpeg", 0.9)).arrayBuffer()));
    const h = slice.height / pxPerPt;
    pdf.addPage([W, H]).drawImage(jpg, { x: margin, y: H - margin - h, width: W - margin * 2, height: h });
    slice.width = slice.height = 0;
    top = bottom;
  }
  shot.width = shot.height = 0;
  const bytes = await pdf.save();
  return { blob: new Blob([bytes as BlobPart], { type: "application/pdf" }), pages: pdf.getPageCount() };
}

export function HtmlToPdf() {
  const [mode, setMode] = useState<"file" | "paste">("file");
  const [file, setFile] = useState<File | null>(null);
  const [pasted, setPasted] = useState("");
  const [paper, setPaper] = useState<PageSizeName>("A4");
  const { busy, status, setStatus, run } = useRunner();
  const ready = mode === "file" ? !!file : !!pasted.trim();
  const go = () =>
    run("Laying out the page…", async () => {
      const html = mode === "file" ? await file!.text() : pasted;
      if (/^\s*https?:\/\/\S+\s*$/i.test(html))
        return { error: "That’s a web address. Browsers don’t let one site read another, so open the page, save it as .html (Ctrl+S or ⌘S), and drop that file here." };
      try {
        const out = await htmlToPdf(html, paper);
        if (!downloadBlob(out.blob, `${file ? baseName(file) : "page"}.pdf`)) return "Download cancelled.";
        return `Made a ${out.pages}-page PDF.`;
      } catch {
        return { error: "That page couldn’t be drawn. Try saving it again as “Web page, complete”, or paste its HTML instead." };
      }
    });
  return (
    <>
      <ToolHead title="HTML to PDF">
        {mode === "file" && file && (
          <button className="btn" onClick={() => (setFile(null), setStatus(""))}>
            Choose another file
          </button>
        )}
        <button className="btn primary" disabled={busy || !ready} onClick={go}>
          Convert to PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <div className="row top">
          <div className="ctl">
            Source
            <div className="seg" role="group" aria-label="Source">
              <button aria-pressed={mode === "file"} onClick={() => setMode("file")}>
                HTML file
              </button>
              <button aria-pressed={mode === "paste"} onClick={() => setMode("paste")}>
                Paste HTML
              </button>
            </div>
          </div>
          <label className="ctl">
            Paper size
            <select value={paper} onChange={(e) => setPaper(e.target.value as PageSizeName)}>
              {HTML_PAPERS.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        </div>
        {mode === "file" ? (
          !file ? (
            <DropZone accept={HTML_ACCEPT} filter={isHtml} title="Drop an .html file here or click to choose" hint="A web page you saved, or an HTML file you made." onFiles={([f]) => (setFile(f), setStatus(""))} />
          ) : (
            <FileChip file={file} />
          )
        ) : (
          <textarea className="text-out" rows={12} placeholder="<h1>Hello</h1><p>Paste HTML here…</p>" aria-label="HTML to convert" value={pasted} onChange={(e) => setPasted(e.target.value)} />
        )}
        <p className="muted">
          A web address can’t be fetched from here, because sites block other pages from reading them: save the page as .html first. The page’s scripts don’t run, and its pages are pictures, so text in the PDF can’t be selected.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- PDF to Markdown

export function PdfToMarkdown() {
  const { file, setFile, recent } = useOnePdf();
  const [md, setMd] = useState<string | null>(null);
  const { busy, status, setStatus, run } = useRunner();

  useEffect(() => {
    setMd(null);
    if (!file) return;
    let stale = false;
    run("Reading the PDF…", async () => {
      const layout = await readPdfLayout(file, (d, t) => !stale && setStatus(`Reading page ${d} of ${t}…`));
      if (stale) return;
      if (!hasText(layout)) return { error: NO_TEXT };
      const blocks = joinAcrossPages(toBlocks(layout.map((p) => toLines(p.bits))));
      setMd(blocksToMarkdown(blocks));
      const headings = blocks.filter((b) => b.kind === "heading").length;
      return `Ready: ${blocks.length} blocks${headings ? `, ${headings} heading${headings === 1 ? "" : "s"}` : ""}.`;
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the file should retrigger
  }, [file]);

  return (
    <>
      <ToolHead title="PDF to Markdown">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        {md && (
          <button
            className="btn"
            onClick={() =>
              navigator.clipboard.writeText(md).then(
                () => setStatus("Copied to the clipboard."),
                () => setStatus("Copying was blocked by the browser. Select the text and copy it instead.", true)
              )
            }
          >
            Copy Markdown
          </button>
        )}
        <button
          className="btn primary"
          disabled={busy || !md}
          onClick={() => setStatus(downloadBlob(new Blob([md!], { type: "text/markdown;charset=utf-8" }), `${baseName(file!)}.md`) ? "Saved the Markdown file." : "Download cancelled.")}
        >
          Save .md
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Headings, lists, tables and paragraphs become Markdown." />
        {md && <textarea className="text-out" readOnly value={md} aria-label="Markdown from the PDF" rows={18} />}
        <p className="muted">Headings are judged by text size, so check them. Pictures and links aren’t carried over.</p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}
