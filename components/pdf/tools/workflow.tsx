"use client";

// Workflows: a list of steps (merge, rotate, number, watermark, compress, OCR, PDF/A, protect…) run in order
// on the PDFs you add. Workflows can be saved by name in this browser; passwords are never saved.

import { useEffect, useState } from "react";
import { downloadBlob } from "@/lib/handwriting";
import {
  PAGE_SIZES,
  addPageNumbers,
  addWatermark,
  compressPdf,
  mergePdfs,
  resizePages,
  tidyPdf,
  type NumberPosition,
  type NumberStyle,
  type PageSizeName,
} from "@/lib/pdfTools";
import { zipBlob } from "@/lib/zip";
import Icon from "../../Icon";
import { askConfirm } from "../../ask";
import { DropZone, Queue, Status, ToolHead, baseName, isPdf, useOnePdf, useRunner } from "../ui";
import { QUALITY } from "./core";
import { WORKFLOWS_KEY } from "@/lib/pdfSaved";

type Step =
  | { kind: "merge" }
  | { kind: "rotate"; turn: 90 | 180 | 270 }
  | { kind: "resize"; size: PageSizeName }
  | { kind: "numbers"; position: NumberPosition; style: NumberStyle }
  | { kind: "watermark"; text: string }
  | { kind: "ocr"; lang: string }
  | { kind: "compress"; quality: keyof typeof QUALITY }
  | { kind: "pdfa" }
  | { kind: "protect"; password: string };
type Kind = Step["kind"];

const STEP_INFO: Record<Kind, { label: string; make: () => Step; done: string }> = {
  merge: { label: "Merge into one PDF", make: () => ({ kind: "merge" }), done: "Merging" },
  rotate: { label: "Rotate pages", make: () => ({ kind: "rotate", turn: 90 }), done: "Rotating" },
  resize: { label: "Resize pages", make: () => ({ kind: "resize", size: "A4" }), done: "Resizing" },
  numbers: { label: "Add page numbers", make: () => ({ kind: "numbers", position: "bottom-center", style: "n" }), done: "Numbering" },
  watermark: { label: "Add a watermark", make: () => ({ kind: "watermark", text: "DRAFT" }), done: "Stamping" },
  ocr: { label: "Make searchable (OCR)", make: () => ({ kind: "ocr", lang: "eng" }), done: "Reading text in" },
  compress: { label: "Compress", make: () => ({ kind: "compress", quality: "medium" }), done: "Compressing" },
  pdfa: { label: "Convert to PDF/A", make: () => ({ kind: "pdfa" }), done: "Converting" },
  protect: { label: "Protect with a password", make: () => ({ kind: "protect", password: "" }), done: "Protecting" },
};

const TEMPLATES: { name: string; steps: Step[] }[] = [
  { name: "Merge, number and compress", steps: [STEP_INFO.merge.make(), STEP_INFO.numbers.make(), STEP_INFO.compress.make()] },
  { name: "Scans to searchable, small PDFs", steps: [STEP_INFO.ocr.make(), { kind: "compress", quality: "light" }] },
  { name: "Draft for review", steps: [STEP_INFO.watermark.make(), { kind: "numbers", position: "bottom-right", style: "n-of" }] },
  { name: "Send securely", steps: [STEP_INFO.merge.make(), { kind: "compress", quality: "medium" }, STEP_INFO.protect.make()] },
];

const OCR_LANGS = { eng: "English", fra: "French", deu: "German", spa: "Spanish", ita: "Italian", por: "Portuguese" } as const;
const STORE = WORKFLOWS_KEY;
type Saved = { name: string; steps: Step[] };

function loadSaved(): Saved[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(v) ? v.filter((w) => w && typeof w.name === "string" && Array.isArray(w.steps)) : [];
  } catch {
    return [];
  }
}
function storeSaved(list: Saved[]) {
  try {
    if (list.length) localStorage.setItem(STORE, JSON.stringify(list));
    else localStorage.removeItem(STORE);
    return true;
  } catch {
    return false;
  }
}
/** Passwords are typed each time, never stored. */
const forSaving = (steps: Step[]): Step[] => steps.map((s) => (s.kind === "protect" ? { ...s, password: "" } : s));

/** Why these steps can't run as they are, or "" when they can. */
export function problemWith(steps: Step[], files: number): string {
  if (!steps.length) return "Add at least one step.";
  const p = steps.findIndex((s) => s.kind === "protect");
  if (p >= 0 && p !== steps.length - 1) return "Protect has to be the last step: the steps after it couldn’t open the locked file.";
  if (steps.filter((s) => s.kind === "merge").length > 1) return "Merge only needs to be in the workflow once.";
  const step = steps.find((s) => s.kind === "protect");
  if (step?.kind === "protect" && !step.password) return "Type the password for the Protect step.";
  const mark = steps.find((s) => s.kind === "watermark");
  if (mark?.kind === "watermark" && !mark.text.trim()) return "Type the words for the watermark.";
  if (!files) return "Add the PDFs to run it on.";
  return "";
}

type Doc = { name: string; blob: Blob };
// OCR, PDF/A, encryption and rotation code is fetched only when a workflow uses that step.
const asFile = (d: Doc) => new File([d.blob], `${d.name}.pdf`, { type: "application/pdf" });

async function runStep(step: Step, docs: Doc[], say: (t: string) => void): Promise<Doc[]> {
  if (step.kind === "merge") return docs.length < 2 ? docs : [{ name: "merged", blob: await mergePdfs(docs.map(asFile)) }];
  const out: Doc[] = [];
  for (const [i, d] of docs.entries()) {
    const f = asFile(d);
    const of = docs.length > 1 ? ` (${i + 1} of ${docs.length})` : "";
    say(`${STEP_INFO[step.kind].done} ${d.name}${of}…`);
    let blob: Blob;
    switch (step.kind) {
      case "rotate":
        blob = await (await import("@/lib/pdfEdit")).rotatePdf(f, step.turn);
        break;
      case "resize":
        blob = await resizePages(f, step.size);
        break;
      case "numbers":
        blob = await addPageNumbers(f, { position: step.position, style: step.style, start: 1, size: 11, skipFirst: false });
        break;
      case "watermark": {
        const r = await addWatermark(f, { text: step.text.trim(), scale: 0.65, opacity: 0.25, color: "grey", diagonal: true });
        if (!(r instanceof Blob)) throw new StepError(`The watermark can’t use ${r.cannotDraw.map((c) => `“${c}”`).join(" ")}. Use plain letters, numbers and punctuation.`);
        blob = r;
        break;
      }
      case "ocr":
        blob = await (await import("@/lib/ocr")).ocrPdf(f, [step.lang], (n: number, t: number) => say(`Reading text in ${d.name}${of}: page ${n} of ${t}…`));
        break;
      case "compress": {
        const { dpi, q } = QUALITY[step.quality];
        blob = dpi ? await compressPdf(f, dpi, q) : await tidyPdf(f);
        if (blob.size >= d.blob.size) blob = d.blob; // never make a file bigger
        break;
      }
      case "pdfa":
        blob = await (await import("@/lib/pdfArchive")).toPdfA(f);
        break;
      case "protect":
        blob = await (await import("@/lib/pdfCrypt")).protectPdf(f, { userPassword: step.password, allowPrint: true, allowCopy: true });
        break;
    }
    out.push({ name: d.name, blob });
  }
  return out;
}

class StepError extends Error {}

export function Workflow() {
  const { merge: recent } = useOnePdf();
  const [files, setFiles] = useState<File[]>([]);
  const [steps, setSteps] = useState<Step[]>(TEMPLATES[0].steps);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [name, setName] = useState("");
  const { busy, status, setStatus, run } = useRunner();
  useEffect(() => setSaved(loadSaved()), []);

  const problem = problemWith(steps, files.length);
  const change = (i: number, s: Step) => setSteps(steps.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: number) => {
    const next = [...steps];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setSteps(next);
  };
  const add = (k: Kind) => {
    const s = STEP_INFO[k].make();
    // A new step goes before Protect, which must stay last.
    const p = steps.findIndex((x) => x.kind === "protect");
    setSteps(k === "merge" ? [s, ...steps] : p >= 0 && k !== "protect" ? [...steps.slice(0, p), s, ...steps.slice(p)] : [...steps, s]);
  };

  const go = () =>
    run("Starting…", async () => {
      let docs: Doc[] = files.map((f) => ({ name: baseName(f), blob: f }));
      try {
        for (const [i, s] of steps.entries()) {
          docs = await runStep(s, docs, (t) => setStatus(`Step ${i + 1} of ${steps.length}: ${t}`));
        }
      } catch (e) {
        if (e instanceof StepError) return { error: e.message };
        throw e;
      }
      const tag = "-done";
      const blob = docs.length === 1 ? docs[0].blob : zipBlob(await Promise.all(docs.map(async (d) => ({ name: `${d.name}${tag}.pdf`, data: new Uint8Array(await d.blob.arrayBuffer()) }))));
      if (!downloadBlob(blob, docs.length === 1 ? `${docs[0].name}${tag}.pdf` : "workflow.zip")) return "Download cancelled.";
      return docs.length === 1 ? `Done: ${steps.length} step${steps.length > 1 ? "s" : ""} run.` : `Done: ${docs.length} PDFs saved together in one .zip file.`;
    });

  const save = async () => {
    const n = name.trim();
    if (!n) return setStatus("Give the workflow a name first.", true);
    const existing = saved.some((w) => w.name.toLowerCase() === n.toLowerCase());
    if (existing && !(await askConfirm(`Replace the saved workflow “${n}”?`, { ok: "Replace", cancel: "Keep the old one" }))) return;
    const next = [...saved.filter((w) => w.name.toLowerCase() !== n.toLowerCase()), { name: n, steps: forSaving(steps) }];
    if (!storeSaved(next)) return setStatus("This browser wouldn’t save it. Storage may be full or turned off.", true);
    setSaved(next);
    setStatus(`Saved “${n}” in this browser.${steps.some((s) => s.kind === "protect") ? " The password isn’t saved; you’ll type it each time." : ""}`);
  };
  const remove = async (w: Saved) => {
    if (!(await askConfirm(`Delete the saved workflow “${w.name}”?`, { ok: "Delete", cancel: "Keep", danger: true }))) return;
    const next = saved.filter((x) => x !== w);
    storeSaved(next);
    setSaved(next);
  };

  return (
    <>
      <ToolHead title="Create a workflow">
        {files.length > 0 && (
          <button className="btn" onClick={() => setFiles([])}>
            Clear files
          </button>
        )}
        <button className="btn primary" disabled={busy || !!problem} onClick={go} title={problem || undefined}>
          Run workflow
        </button>
      </ToolHead>
      <div className="tool-body">
        <div className="wf-start">
          <span className="muted">Start from:</span>
          {TEMPLATES.map((t) => (
            <button key={t.name} className="chip" onClick={() => (setSteps(t.steps.map((s) => ({ ...s }))), setName(""), setStatus(""))}>
              {t.name}
            </button>
          ))}
          {saved.map((w) => (
            <span key={w.name} className="wf-saved">
              <button className="chip" onClick={() => (setSteps(w.steps.map((s) => ({ ...s }))), setName(w.name), setStatus(""))}>
                <Icon name="flow" /> {w.name}
              </button>
              <button className="btn icon" aria-label={`Delete saved workflow ${w.name}`} onClick={() => remove(w)}>
                ✕
              </button>
            </span>
          ))}
        </div>

        <ol className="wf-steps">
          {steps.map((s, i) => (
            <li key={i} className="wf-step">
              <span className="q-num">{i + 1}</span>
              <div className="wf-step-main">
                <strong>{STEP_INFO[s.kind].label}</strong>
                <StepOptions step={s} onChange={(n) => change(i, n)} />
              </div>
              <button className="btn icon" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button className="btn icon" aria-label={`Move step ${i + 1} down`} disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
                ↓
              </button>
              <button className="btn icon" aria-label={`Remove step ${i + 1}`} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>
                ✕
              </button>
            </li>
          ))}
        </ol>
        <label className="ctl inline">
          <Icon name="plus" /> Add a step
          <select value="" onChange={(e) => e.target.value && add(e.target.value as Kind)}>
            <option value="">Choose…</option>
            {(Object.keys(STEP_INFO) as Kind[]).map((k) => (
              <option key={k} value={k} disabled={(k === "merge" || k === "protect") && steps.some((s) => s.kind === k)}>
                {STEP_INFO[k].label}
              </option>
            ))}
          </select>
        </label>
        <div className="row">
          <label className="ctl inline">
            Name
            <input type="text" value={name} placeholder="e.g. Weekly report" maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
          </label>
          <button className="btn" onClick={save}>
            Save workflow
          </button>
        </div>

        <DropZone accept="application/pdf,.pdf" multiple filter={isPdf} title="Drop the PDFs to run it on" hint="Each PDF goes through every step. Merge joins them into one." onFiles={(f) => setFiles((prev) => [...prev, ...f])} />
        {!files.length && recent.length > 0 && (
          <div className="recent">
            <span className="muted">Or use the PDFs you added in Merge:</span>
            <button type="button" className="btn small" onClick={() => setFiles(recent)}>
              <Icon name="file" /> {recent.length} PDF{recent.length > 1 ? "s" : ""}
            </button>
          </div>
        )}
        <Queue files={files} setFiles={setFiles} />
        {problem && files.length > 0 && <p className="warn">{problem}</p>}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

const POSITIONS: Record<NumberPosition, string> = {
  "bottom-center": "Bottom, centre",
  "bottom-right": "Bottom, right",
  "bottom-left": "Bottom, left",
  "top-center": "Top, centre",
  "top-right": "Top, right",
  "top-left": "Top, left",
};
const STYLES: Record<NumberStyle, string> = { n: "1", "page-n": "Page 1", "n-of": "1 of 12", "page-n-of": "Page 1 of 12" };

function StepOptions({ step, onChange }: { step: Step; onChange: (s: Step) => void }) {
  switch (step.kind) {
    case "merge":
      return <span className="muted">Joins all the PDFs, in the order listed below.</span>;
    case "pdfa":
      return <span className="muted">Pages become images in an archive-friendly file.</span>;
    case "rotate":
      return (
        <div className="seg" role="group" aria-label="Turn">
          {([90, 180, 270] as const).map((t) => (
            <button key={t} aria-pressed={step.turn === t} onClick={() => onChange({ ...step, turn: t })}>
              {t === 90 ? "Right" : t === 180 ? "Upside down" : "Left"}
            </button>
          ))}
        </div>
      );
    case "resize":
      return (
        <select aria-label="Paper size" value={step.size} onChange={(e) => onChange({ ...step, size: e.target.value as PageSizeName })}>
          {(Object.keys(PAGE_SIZES) as PageSizeName[]).map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      );
    case "numbers":
      return (
        <span className="row">
          <label className="ctl inline">
            Where
            <select value={step.position} onChange={(e) => onChange({ ...step, position: e.target.value as NumberPosition })}>
              {(Object.keys(POSITIONS) as NumberPosition[]).map((p) => (
                <option key={p} value={p}>
                  {POSITIONS[p]}
                </option>
              ))}
            </select>
          </label>
          <label className="ctl inline">
            Looks like
            <select value={step.style} onChange={(e) => onChange({ ...step, style: e.target.value as NumberStyle })}>
              {(Object.keys(STYLES) as NumberStyle[]).map((s) => (
                <option key={s} value={s}>
                  {STYLES[s]}
                </option>
              ))}
            </select>
          </label>
        </span>
      );
    case "watermark":
      return <input type="text" aria-label="Watermark text" value={step.text} maxLength={60} onChange={(e) => onChange({ ...step, text: e.target.value })} />;
    case "ocr":
      return (
        <select aria-label="Language" value={step.lang} onChange={(e) => onChange({ ...step, lang: e.target.value })}>
          {Object.entries(OCR_LANGS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      );
    case "compress":
      return (
        // A list rather than buttons, so each choice can say what it does: "Keep text" only tidies, the others
        // redraw the pages as pictures at a lower quality.
        <label className="ctl inline">
          How
          <select value={step.quality} onChange={(e) => onChange({ ...step, quality: e.target.value as keyof typeof QUALITY })}>
            {(Object.keys(QUALITY) as (keyof typeof QUALITY)[]).map((k) => (
              <option key={k} value={k}>
                {QUALITY[k].label}: {QUALITY[k].note.toLowerCase()}
              </option>
            ))}
          </select>
        </label>
      );
    case "protect":
      return <input type="password" aria-label="Password" placeholder="Password" autoComplete="new-password" value={step.password} onChange={(e) => onChange({ ...step, password: e.target.value })} />;
  }
}
