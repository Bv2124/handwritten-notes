"use client";

// The PDF tools page: a catalogue of every tool, filtered by kind, and the chosen tool on its own view.
// Each tool's code is fetched only when it is first opened, so the catalogue stays light.

import { Suspense, lazy, useEffect, useMemo, useState, type ComponentType } from "react";
import Icon, { type IconName } from "./Icon";
import Loading from "./Loading";
import { SharedFiles } from "./pdf/ui";

type Category = "organize" | "optimize" | "convert" | "edit" | "security" | "intelligence" | "workflow";

const CATEGORIES: { id: Category | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "organize", label: "Organize" },
  { id: "convert", label: "Convert" },
  { id: "edit", label: "Edit and sign" },
  { id: "optimize", label: "Optimize" },
  { id: "security", label: "Security" },
  { id: "intelligence", label: "Read and compare" },
  { id: "workflow", label: "Workflows" },
];

// Icon tiles take the colour people already link with a format (Word blue, Excel green…), otherwise their kind's.
const TINT = {
  organize: "#e2553a",
  optimize: "#3a9d5d",
  edit: "#7a55d3",
  security: "#2f64c8",
  intelligence: "#8a4fe0",
  workflow: "#d9487a",
  word: "#2b5bd7",
  excel: "#1f8a4c",
  ppt: "#d4542b",
  image: "#d9a514",
  html: "#d98a14",
  text: "#5a6b80",
} as const;

/** A tool's component, fetched from its module the first time the tool is opened. */
const from = <M extends Record<string, unknown>>(load: () => Promise<M>, name: keyof M & string) =>
  lazy(async () => ({ default: (await load())[name] as ComponentType }));
const core = () => import("./pdf/tools/core");
const word = () => import("./pdf/tools/word");
const office = () => import("./pdf/tools/office");
const security = () => import("./pdf/tools/security");
const edit = () => import("./pdf/tools/edit");
const smart = () => import("./pdf/tools/smart");
const workflow = () => import("./pdf/tools/workflow");

type ToolDef = {
  id: string;
  title: string;
  blurb: string;
  category: Category;
  /** An icon, or a few letters naming a file format. */
  glyph: IconName | { text: string };
  /** A corner mark on the icon, so look-alike format tiles say which way they go: "→PDF" for a file made into a PDF. */
  badge?: string;
  tint: string;
  Component: ComponentType;
  isNew?: boolean;
  /** Kept mounted after it is first opened, so going back to the catalogue doesn't lose unsaved work. */
  keep?: boolean;
};

const T = TINT;
export const TOOLS: ToolDef[] = [
  { id: "merge", title: "Merge PDF", blurb: "Join several PDFs into one file, in the order you choose.", category: "organize", glyph: "merge", tint: T.organize, Component: from(core, "Merge") },
  { id: "split", title: "Split PDF", blurb: "Cut a PDF into separate files, or pull out just the pages you need.", category: "organize", glyph: "split", tint: T.organize, Component: from(core, "Split") },
  { id: "compress", title: "Compress PDF", blurb: "Make a PDF smaller for email and upload forms, at the quality you pick.", category: "optimize", glyph: "compress", tint: T.optimize, Component: from(core, "Compress") },
  { id: "pdf-word", title: "PDF to Word", blurb: "Turn a PDF into an editable Word document with its paragraphs and headings.", category: "convert", glyph: { text: "W" }, tint: T.word, Component: from(office, "PdfToWord") },
  { id: "pdf-ppt", title: "PDF to PowerPoint", blurb: "Make a slide deck with one slide for each page of the PDF.", category: "convert", glyph: { text: "P" }, tint: T.ppt, Component: from(office, "PdfToPowerPoint") },
  { id: "pdf-excel", title: "PDF to Excel", blurb: "Pull tables out of a PDF into a spreadsheet, row by row.", category: "convert", glyph: { text: "X" }, tint: T.excel, Component: from(office, "PdfToExcel") },
  { id: "word-pdf", title: "Word to PDF", blurb: "Turn a Word .docx into a PDF that looks the same everywhere.", category: "convert", glyph: { text: "W" }, badge: "→PDF", tint: T.word, Component: from(word, "WordToPdf") },
  { id: "ppt-pdf", title: "PowerPoint to PDF", blurb: "Turn a .pptx slide deck into a PDF, one page per slide.", category: "convert", glyph: { text: "P" }, badge: "→PDF", tint: T.ppt, Component: from(office, "PowerPointToPdf") },
  { id: "excel-pdf", title: "Excel to PDF", blurb: "Turn the sheets of an .xlsx workbook into tidy PDF tables.", category: "convert", glyph: { text: "X" }, badge: "→PDF", tint: T.excel, Component: from(office, "ExcelToPdf") },
  { id: "edit", title: "Edit PDF", blurb: "Add text, drawings, shapes and pictures on top of any page.", category: "edit", glyph: "pen", tint: T.edit, Component: from(edit, "EditPdf"), keep: true },
  { id: "pdf-jpg", title: "PDF to JPG", blurb: "Save every page as a JPG or PNG picture.", category: "convert", glyph: { text: "JPG" }, tint: T.image, Component: from(core, "ToImages") },
  { id: "jpg-pdf", title: "JPG to PDF", blurb: "Turn photos and scans into one PDF, with the page size you choose.", category: "convert", glyph: "image", badge: "→PDF", tint: T.image, Component: from(core, "Images") },
  { id: "sign", title: "Sign PDF", blurb: "Draw, type or upload your signature and place it on the page.", category: "edit", glyph: "sign", tint: T.edit, Component: from(edit, "SignPdf"), keep: true },
  { id: "watermark", title: "Watermark", blurb: "Stamp words such as DRAFT or CONFIDENTIAL across every page.", category: "edit", glyph: "stamp", tint: T.edit, Component: from(core, "Watermark") },
  { id: "rotate", title: "Rotate PDF", blurb: "Turn all the pages, or the ones you pick, in one go.", category: "organize", glyph: "rotate", tint: T.organize, Component: from(edit, "RotatePdf") },
  { id: "html-pdf", title: "HTML to PDF", blurb: "Turn a web page saved as .html, or pasted HTML, into a PDF.", category: "convert", glyph: { text: "HTML" }, badge: "→PDF", tint: T.html, Component: from(office, "HtmlToPdf") },
  { id: "unlock", title: "Unlock PDF", blurb: "Remove the password from a PDF you are allowed to open.", category: "security", glyph: "unlock", tint: T.security, Component: from(security, "UnlockPdf") },
  { id: "protect", title: "Protect PDF", blurb: "Lock a PDF with a password so only people who know it can open it.", category: "security", glyph: "shield", tint: T.security, Component: from(security, "ProtectPdf") },
  { id: "organize", title: "Organize PDF", blurb: "Drag pages into a new order and turn single pages, with a preview of each.", category: "organize", glyph: "pages", tint: T.organize, Component: from(core, "Organize") },
  { id: "remove", title: "Remove pages", blurb: "Click the pages you don’t want and drop them.", category: "organize", glyph: "trash", tint: T.organize, Component: from(core, "RemovePages") },
  { id: "pdfa", title: "PDF to PDF/A", blurb: "Make an archive copy in the PDF/A format meant for long-term keeping.", category: "convert", glyph: { text: "A" }, tint: T.text, Component: from(security, "PdfToPdfA") },
  { id: "repair", title: "Repair PDF", blurb: "Rescue what can be read from a damaged PDF and save a clean copy.", category: "optimize", glyph: "wrench", tint: T.optimize, Component: from(security, "RepairPdf") },
  { id: "numbers", title: "Page numbers", blurb: "Number the pages, top or bottom, starting from any number.", category: "edit", glyph: "hash", tint: T.edit, Component: from(core, "PageNumbers") },
  { id: "scan", title: "Scan to PDF", blurb: "Photograph paper pages with your camera and get a clean PDF.", category: "convert", glyph: "camera", badge: "→PDF", tint: T.image, Component: from(smart, "ScanToPdf") },
  { id: "ocr", title: "OCR PDF", blurb: "Make a scanned PDF searchable, so its words can be found and copied.", category: "optimize", glyph: "scanText", tint: T.optimize, Component: from(smart, "OcrPdf") },
  { id: "compare", title: "Compare PDF", blurb: "See what changed between two versions of a document, side by side.", category: "intelligence", glyph: "compare", tint: T.intelligence, Component: from(security, "ComparePdf") },
  { id: "redact", title: "Redact PDF", blurb: "Black out private words and areas so they are gone for good.", category: "security", glyph: "redact", tint: T.security, Component: from(edit, "RedactPdf"), keep: true },
  { id: "crop", title: "Crop PDF", blurb: "Trim the margins of every page, or of one page.", category: "edit", glyph: "crop", tint: T.edit, Component: from(edit, "CropPdf") },
  { id: "forms", title: "PDF forms", blurb: "Fill in a PDF form, add your own fields, or flatten it when done.", category: "edit", glyph: "form", tint: T.edit, Component: from(edit, "PdfForms"), isNew: true, keep: true },
  { id: "summarize", title: "Summarize PDF", blurb: "Get the main points of a long PDF in a few lines.", category: "intelligence", glyph: "sparkle", tint: T.intelligence, Component: from(smart, "Summarize"), isNew: true },
  { id: "translate", title: "Translate PDF", blurb: "Translate a PDF’s words into another language, to copy or save as text or Word.", category: "intelligence", glyph: "globe", tint: T.intelligence, Component: from(smart, "TranslatePdf"), isNew: true },
  { id: "pdf-md", title: "PDF to Markdown", blurb: "Turn a PDF into Markdown with its headings and lists, ready for notes and docs.", category: "convert", glyph: { text: "MD" }, tint: T.text, Component: from(office, "PdfToMarkdown"), isNew: true },
  { id: "pdf-text", title: "PDF to text", blurb: "Pull the words out of a PDF into a plain text file.", category: "convert", glyph: "text", tint: T.text, Component: from(core, "ToText") },
  { id: "resize", title: "Resize pages", blurb: "Fit every page onto A4, Letter or another paper size.", category: "edit", glyph: "resize", tint: T.edit, Component: from(core, "Resize") },
  { id: "word-edit", title: "Edit a Word file", blurb: "Change the words in a Word file and save it again.", category: "edit", glyph: { text: "W" }, badge: "✎", tint: T.word, Component: from(word, "EditDocx"), keep: true },
  { id: "workflow", title: "Create a workflow", blurb: "Chain tools together, such as merge, number and compress, and run them in one go.", category: "workflow", glyph: "flow", tint: T.workflow, Component: from(workflow, "Workflow"), keep: true },
];

const HASH = "#pdf/";
const toolFromHash = () => (typeof location !== "undefined" && location.hash.startsWith(HASH) ? location.hash.slice(HASH.length) : null);

export default function PdfTools() {
  const [tool, setTool] = useState<string | null>(null);
  const [filter, setFilter] = useState<Category | "all">("all");
  const [query, setQuery] = useState("");
  // Tools marked `keep` stay mounted once opened.
  const [kept, setKept] = useState<string[]>([]);
  const [pdf, setPdf] = useState<File | null>(null);
  const [merge, setMerge] = useState<File[]>([]);
  const shared = useMemo(() => ({ pdf, setPdf, merge, setMerge }), [pdf, merge]);

  // The open tool lives in the address (#pdf/merge), so the browser's Back button returns to the catalogue.
  useEffect(() => {
    const sync = () => {
      const id = toolFromHash();
      setTool(id && TOOLS.some((t) => t.id === id) ? id : null);
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  useEffect(() => {
    if (tool && TOOLS.find((t) => t.id === tool)?.keep && !kept.includes(tool)) setKept((k) => [...k, tool]);
  }, [tool, kept]);

  const open = (id: string) => {
    history.pushState({ pdfTool: id }, "", HASH + id);
    setTool(id);
    window.scrollTo({ top: 0 });
  };
  const close = () => {
    if (history.state?.pdfTool) history.back();
    else {
      history.replaceState(null, "", location.pathname + location.search);
      setTool(null);
    }
  };

  const q = query.trim().toLowerCase();
  const shown = TOOLS.filter(
    (t) => (filter === "all" || t.category === filter) && (!q || `${t.title} ${t.blurb}`.toLowerCase().includes(q))
  );
  const current = TOOLS.find((t) => t.id === tool);

  return (
    <SharedFiles.Provider value={shared}>
      <main className="tools">
        {!current && (
          <>
            <header className="tools-hero">
              <h2>Every tool you need for your PDFs</h2>
              <p className="muted">Merge, split, compress, convert, sign, protect and more. Free, and it all happens on your device.</p>
            </header>
            <div className="tool-filters">
              <div className="chips" role="group" aria-label="Kind of tool">
                {CATEGORIES.map((c) => (
                  <button key={c.id} className="chip" aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}>
                    {c.label}
                  </button>
                ))}
              </div>
              <label className="tool-search">
                <Icon name="search" />
                <input type="search" placeholder="Find a tool" aria-label="Find a tool" value={query} onChange={(e) => setQuery(e.target.value)} />
              </label>
            </div>
            {/* "All" with no search shows the tools in sections by kind, so a long list is easy to scan. */}
            <nav className="tool-sections" aria-label="PDF tools">
              {(filter === "all" && !q ? CATEGORIES.filter((c) => c.id !== "all") : [null]).map((c) => {
                const list = c ? shown.filter((t) => t.category === c.id) : shown;
                return (
                  <section key={c?.id ?? "found"} className="tool-section" aria-label={c?.label}>
                    {c && <h3 className="tool-section-title">{c.label}</h3>}
                    <div className="tool-grid">
                      {list.map((t) => (
                        <ToolCard key={t.id} t={t} onOpen={() => open(t.id)} />
                      ))}
                    </div>
                  </section>
                );
              })}
              {!shown.length && <p className="muted">No tool matches “{query}”.</p>}
            </nav>
          </>
        )}

        {current && (
          <div className="tool-view-head">
            <button className="btn" onClick={close}>
              <Icon name="back" /> All tools
            </button>
            <span className="tool-view-title">
              <ToolGlyph t={current} />
              <span className="muted">{current.blurb}</span>
            </span>
          </div>
        )}
        {TOOLS.filter((t) => t.id === tool || kept.includes(t.id)).map((t) => (
          <section key={t.id} className="panel tool-panel" hidden={t.id !== tool}>
            <Suspense fallback={<Loading show />}>
              <t.Component />
            </Suspense>
          </section>
        ))}

        <p className="muted privacy">
          <Icon name="lock" /> Everything happens in your browser. Your files are never uploaded.
        </p>
      </main>
    </SharedFiles.Provider>
  );
}

function ToolCard({ t, onOpen }: { t: ToolDef; onOpen: () => void }) {
  return (
    <button className="tool-card" data-kind={t.category} onClick={onOpen}>
      {t.isNew && <span className="tool-new">New!</span>}
      <ToolGlyph t={t} />
      <strong>{t.title}</strong>
      <span className="muted">{t.blurb}</span>
      {t.category === "workflow" && (
        <span className="tool-cta">
          Create workflow <Icon name="arrow" />
        </span>
      )}
    </button>
  );
}

function ToolGlyph({ t }: { t: ToolDef }) {
  return (
    <span className="tool-icon" style={{ background: t.tint }} aria-hidden>
      {typeof t.glyph === "string" ? <Icon name={t.glyph} /> : <span className="tool-letters">{t.glyph.text}</span>}
      {t.badge && <span className="tool-badge">{t.badge}</span>}
    </span>
  );
}
