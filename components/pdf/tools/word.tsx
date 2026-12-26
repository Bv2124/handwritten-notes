"use client";

// Word tools: edit the words of a .docx, and turn a .docx into a PDF.

import { memo, useEffect, useState } from "react";
import { downloadBlob } from "@/lib/handwriting";
import { openDocx, saveDocx, type DocxParagraph, type OpenDocx } from "@/lib/docxEdit";
import { docxToPdf } from "@/lib/docxPdf";
import { formatBytes } from "@/lib/pdfTools";
import Icon from "../../Icon";
import { askConfirm } from "../../ask";
import { DropZone, Status, ToolHead, isDocx, useRunner } from "../ui";

export const KIND_LABEL: Record<DocxParagraph["kind"], string> = { heading: "Heading", text: "", item: "List", cell: "Table" };

export function EditDocx() {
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

export const DocxRow = memo(function DocxRow({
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

export function WordToPdf() {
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
