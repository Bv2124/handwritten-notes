"use client";

// Security and rescue tools: lock with a password, unlock, compare two versions, PDF/A archive copies, repair.

import { useEffect, useRef, useState } from "react";
import { downloadBlob } from "@/lib/handwriting";
import { openPdf } from "@/lib/pdfImport";
import { formatBytes } from "@/lib/pdfTools";
import { lockInfo, passwordStrength, protectPdf, unlockPdfDetailed, type LockInfo } from "@/lib/pdfCrypt";
import { repairPdf, toPdfA } from "@/lib/pdfArchive";
import { compareTokens, tokenize, type Token } from "@/lib/textDiff";
import Icon from "../../Icon";
import { ChangePdf, DropZone, PDF_ACCEPT, PickPdf, Status, ToolHead, baseName, isPdf, useOnePdf, useRunner } from "../ui";
import styles from "./security.module.css";

const LOCKED_FIRST = { error: "This PDF is locked with a password. Unlock it first, then try again." };

// ---------------------------------------------------------------- Protect

export function ProtectPdf() {
  const { file, setFile, recent } = useOnePdf();
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [show, setShow] = useState(false);
  const [owner, setOwner] = useState("");
  const [allowPrint, setAllowPrint] = useState(true);
  const [allowCopy, setAllowCopy] = useState(true);
  const [allowEdit, setAllowEdit] = useState(false);
  const { busy, status, setStatus, run } = useRunner();
  const strength = passwordStrength(pw);
  const mismatch = again.length > 0 && again !== pw;

  const go = () =>
    run("Locking…", async () => {
      try {
        const out = await protectPdf(file!, { userPassword: pw, ownerPassword: owner || undefined, allowPrint, allowCopy, allowEdit });
        if (!downloadBlob(out, `${baseName(file!)}-protected.pdf`)) return "Download cancelled.";
        return "Saved. The copy asks for the password when it is opened. Keep the password safe: it can’t be recovered.";
      } catch (e) {
        if (e instanceof Error && e.message === "already-protected") return { error: "This PDF already has a password. Unlock it first, then lock it with a new one." };
        throw e;
      }
    });

  const type = show ? "text" : "password";
  return (
    <>
      <ToolHead title="Protect PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file || !pw || pw !== again} onClick={go}>
          Protect PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then choose the password needed to open it." />
        <div className="row top">
          <label className="ctl">
            Password
            <input type={type} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </label>
          <label className="ctl">
            Type it again
            <input type={type} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} aria-invalid={mismatch} />
          </label>
          <label className="ctl check">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
            Show
          </label>
        </div>
        {pw && (
          <div className={styles.strength} data-score={strength.score}>
            <span className={styles.meter} aria-hidden>
              <span />
            </span>
            <span>{strength.label}</span>
          </div>
        )}
        {mismatch && <p className="warn">The two passwords don’t match yet.</p>}

        <details className={styles.more}>
          <summary>What people can do once it’s open</summary>
          <div className={styles.moreBody}>
            <label className="ctl check">
              <input type="checkbox" checked={allowPrint} onChange={(e) => setAllowPrint(e.target.checked)} />
              Print it
            </label>
            <label className="ctl check">
              <input type="checkbox" checked={allowCopy} onChange={(e) => setAllowCopy(e.target.checked)} />
              Copy its text and pictures
            </label>
            <label className="ctl check">
              <input type="checkbox" checked={allowEdit} onChange={(e) => setAllowEdit(e.target.checked)} />
              Change it, fill in forms and add comments
            </label>
            <label className="ctl">
              Separate password for changing these limits (optional)
              <input type={type} autoComplete="new-password" value={owner} onChange={(e) => setOwner(e.target.value)} />
            </label>
            <p className="muted">Most PDF apps respect these limits, but not every app does. The open password is the real protection.</p>
          </div>
        </details>
        <p className="muted with-icon">
          <Icon name="lock" /> Locked with AES-256, the strongest encryption PDFs support. Text stays text, so the copy can still be searched once opened.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- Unlock

export function UnlockPdf() {
  const { file, setFile, recent } = useOnePdf();
  const [info, setInfo] = useState<LockInfo | null>(null);
  const [pw, setPw] = useState("");
  const [made, setMade] = useState<File | null>(null);
  const { busy, status, setStatus, run } = useRunner();

  useEffect(() => {
    setInfo(null);
    setPw("");
    setMade(null);
    if (!file) return;
    let stale = false;
    run("Checking the lock…", async () => {
      const i = await lockInfo(file);
      if (stale) return;
      setInfo(i);
      if (!i.locked) return "This PDF isn’t locked, so there is nothing to remove.";
      if (!i.supported) return `It uses ${i.method}, which can’t be removed directly. With its password, the pages can still be redrawn as pictures without the lock.`;
      if (!i.needsPassword) return `It opens without a password but has limits on printing, copying or changes (${i.method}). Unlock removes them.`;
      return `Locked with ${i.method}. Type its password to remove the lock.`;
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the file should retrigger
  }, [file]);

  const needsPw = !!info && info.locked && info.needsPassword;
  const go = () =>
    run("Unlocking…", async () => {
      try {
        const out = await unlockPdfDetailed(file!, pw);
        const name = `${baseName(file!)}-unlocked.pdf`;
        setMade(new File([out.blob], name, { type: "application/pdf" }));
        if (!downloadBlob(out.blob, name)) return "Download cancelled.";
        return out.redrawn
          ? "Unlocked. The pages were redrawn as pictures, so their text can’t be selected."
          : "Unlocked. The copy opens without a password, with everything else as it was.";
      } catch (e) {
        if (e instanceof Error && e.message === "wrong-password") return { error: "That password isn’t right. Passwords are case-sensitive, so check Caps Lock." };
        if (e instanceof Error && e.message === "not-locked") return "This PDF isn’t locked, so there is nothing to remove.";
        throw e;
      }
    });

  return (
    <>
      <ToolHead title="Unlock PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        {made && (
          <button className="btn" onClick={() => (setFile(made), setStatus(""))} title="Other tools will work on the unlocked copy">
            Use the unlocked copy
          </button>
        )}
        <button className="btn primary" disabled={busy || !file || !info?.locked || (needsPw && !pw)} onClick={go}>
          Unlock PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Remove the password from a PDF you know the password for." />
        {needsPw && (
          <label className="ctl">
            Password
            <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === "Enter" && pw && !busy && go()} />
          </label>
        )}
        <p className="muted">Either of its passwords works: the one for opening it, or the one for changing its limits. Only unlock files you have the right to open.</p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- Compare

/** The text of every page, with a line break wherever pdf.js says a line ends. */
async function pageTexts(file: File): Promise<string[]> {
  const doc = await openPdf(await file.arrayBuffer());
  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      let text = "";
      for (const it of (await page.getTextContent()).items) {
        if (!("str" in it)) continue;
        text += it.str + (it.hasEOL ? "\n" : " ");
      }
      pages.push(text);
      page.cleanup();
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}

async function drawPage(file: File, n: number, width: number): Promise<HTMLCanvasElement> {
  const doc = await openPdf(await file.arrayBuffer());
  try {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const c = document.createElement("canvas");
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
    return c;
  } finally {
    await doc.destroy();
  }
}

/** Both pages on one picture: the newer page faded, ink only in the first red, ink only in the second green. */
function overlay(a: HTMLCanvasElement, b: HTMLCanvasElement): { canvas: HTMLCanvasElement; changed: number } {
  const w = Math.max(a.width, b.width);
  const h = Math.max(a.height, b.height);
  const read = (c: HTMLCanvasElement) => {
    const t = document.createElement("canvas");
    t.width = w;
    t.height = h;
    const g = t.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
    g.drawImage(c, 0, 0);
    return g.getImageData(0, 0, w, h).data;
  };
  const pa = read(a), pb = read(b);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const g = out.getContext("2d")!;
  const img = g.createImageData(w, h);
  let changed = 0;
  for (let i = 0; i < pa.length; i += 4) {
    const la = (pa[i] + pa[i + 1] + pa[i + 2]) / 3;
    const lb = (pb[i] + pb[i + 1] + pb[i + 2]) / 3;
    const faded = 255 - (255 - lb) * 0.3;
    let r = faded, gr = faded, bl = faded;
    if (la - lb > 60) (r = 40), (gr = 170), (bl = 80), changed++; // darker in the second: added
    else if (lb - la > 60) (r = 220), (gr = 50), (bl = 50), changed++; // darker in the first: removed
    img.data[i] = r;
    img.data[i + 1] = gr;
    img.data[i + 2] = bl;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return { canvas: out, changed };
}

function FileSlot({ label, file, setFile }: { label: string; file: File | null; setFile: (f: File | null) => void }) {
  if (!file) return <DropZone accept={PDF_ACCEPT} filter={isPdf} title={label} hint="Drop a PDF here or click to choose" onFiles={([f]) => setFile(f)} />;
  return (
    <div className="file-chip">
      <Icon name="file" />
      <span className="q-name">
        {file.name}
        <span className="muted">
          {label} · {formatBytes(file.size)}
        </span>
      </span>
      <button className="btn small" onClick={() => setFile(null)}>
        Change
      </button>
    </div>
  );
}

type Result = { a: Token[]; b: Token[]; removed: Set<number>; added: Set<number>; pagesA: number; pagesB: number };

export function ComparePdf() {
  const { file: shared } = useOnePdf();
  const [first, setFirst] = useState<File | null>(shared);
  const [second, setSecond] = useState<File | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [mode, setMode] = useState<"text" | "overlay">("text");
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [page, setPage] = useState(1);
  const [picture, setPicture] = useState<HTMLCanvasElement | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  const { busy, status, setStatus, run } = useRunner();

  useEffect(() => {
    setResult(null);
    setPicture(null);
    setStatus("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset whenever either file changes
  }, [first, second]);
  useEffect(() => {
    if (holder.current) holder.current.replaceChildren(...(picture ? [picture] : []));
  }, [picture, mode]);

  const locked = (e: unknown) => (e as { name?: string })?.name === "PasswordException";

  const compareText = () =>
    run("Reading both PDFs…", async () => {
      try {
        const [ta, tb] = await Promise.all([pageTexts(first!), pageTexts(second!)]);
        const a = tokenize(ta), b = tokenize(tb);
        if (!a.length && !b.length) return { error: "Neither PDF has text to compare. They may be scans: try Overlay to compare how a page looks." };
        setStatus("Comparing…");
        await new Promise((r) => setTimeout(r)); // let the status show before the work
        const { removed, added } = compareTokens(a, b);
        setResult({ a, b, removed, added, pagesA: ta.length, pagesB: tb.length });
        if (!removed.size && !added.size) return "The text is the same in both. Layout and pictures aren’t compared: try Overlay for that.";
        const n = (k: number) => `${k.toLocaleString()} word${k === 1 ? "" : "s"}`;
        return `${n(removed.size)} removed and ${n(added.size)} added.`;
      } catch (e) {
        if (locked(e)) return LOCKED_FIRST;
        throw e;
      }
    });

  const compareLook = () =>
    run(`Drawing page ${page} of both…`, async () => {
      try {
        const [ca, cb] = await Promise.all([drawPage(first!, page, 900), drawPage(second!, page, 900)]);
        const { canvas, changed } = overlay(ca, cb);
        canvas.className = styles.overlay;
        setPicture(canvas);
        return changed < 20 ? `No visible differences on page ${page}.` : `Page ${page}: red is only in the first PDF, green only in the second.`;
      } catch (e) {
        if (locked(e)) return LOCKED_FIRST;
        if (e instanceof Error && /Invalid page/i.test(e.message)) return { error: `One of the PDFs has no page ${page}.` };
        throw e;
      }
    });

  return (
    <>
      <ToolHead title="Compare PDF">
        <button className="btn primary" disabled={busy || !first || !second} onClick={mode === "text" ? compareText : compareLook}>
          {mode === "text" ? "Compare text" : `Compare page ${page}`}
        </button>
      </ToolHead>
      <div className="tool-body">
        <div className={styles.slots}>
          <FileSlot label="First version" file={first} setFile={setFirst} />
          <FileSlot label="Second version" file={second} setFile={setSecond} />
        </div>
        <div className="row top">
          <div className="ctl">
            Compare
            <div className="seg" role="group" aria-label="Compare">
              <button aria-pressed={mode === "text"} onClick={() => setMode("text")}>
                Words
              </button>
              <button aria-pressed={mode === "overlay"} onClick={() => setMode("overlay")}>
                Overlay a page
              </button>
            </div>
          </div>
          {mode === "overlay" && (
            <label className="ctl">
              Page
              <input type="number" min={1} value={page} onChange={(e) => setPage(Math.max(1, Math.floor(Number(e.target.value) || 1)))} />
            </label>
          )}
          {mode === "text" && result && (
            <label className="ctl check">
              <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} />
              Only pages with changes
            </label>
          )}
        </div>
        {mode === "text" ? (
          result ? (
            <div className={styles.cols}>
              <TextColumn title={first!.name} tokens={result.a} marked={result.removed} kind="del" pages={result.pagesA} onlyChanged={onlyChanged} />
              <TextColumn title={second!.name} tokens={result.b} marked={result.added} kind="ins" pages={result.pagesB} onlyChanged={onlyChanged} />
            </div>
          ) : (
            <p className="muted">Finds words that were removed (red, on the left) or added (green, on the right). Only the words are compared, not layout or pictures.</p>
          )
        ) : picture ? (
          <div ref={holder} className={styles.overlayBox} />
        ) : (
          <p className="muted">Lays one page of each PDF on top of the other, so moved pictures, signatures and layout changes stand out, even in scans.</p>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

function TextColumn({ title, tokens, marked, kind, pages, onlyChanged }: { title: string; tokens: Token[]; marked: Set<number>; kind: "del" | "ins"; pages: number; onlyChanged: boolean }) {
  // Tokens grouped by page, then by line.
  const byPage: { index: number; token: Token }[][] = Array.from({ length: pages }, () => []);
  tokens.forEach((token, index) => byPage[token.page]?.push({ index, token }));
  const Mark = kind === "del" ? "del" : "ins";
  const shown = byPage.map((list, p) => ({ list, p })).filter(({ list }) => !onlyChanged || list.some((t) => marked.has(t.index)));
  return (
    <section className={styles.col}>
      <h3 title={title}>{title}</h3>
      {!shown.length && <p className="muted">{onlyChanged ? "No changes here." : "No text."}</p>}
      {shown.map(({ list, p }) => (
        <div key={p} className={styles.page}>
          <span className={styles.pageNo}>Page {p + 1}</span>
          <p>
            {list.map(({ index, token }, i) => {
              const br = i > 0 && list[i - 1].token.line !== token.line;
              const word = marked.has(index) ? <Mark className={styles[kind]}>{token.text}</Mark> : token.text;
              return (
                <span key={index}>
                  {br ? <br /> : i > 0 ? " " : null}
                  {word}
                </span>
              );
            })}
          </p>
        </div>
      ))}
    </section>
  );
}

// ---------------------------------------------------------------- PDF/A

export function PdfToPdfA() {
  const { file, setFile, recent } = useOnePdf();
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Making the archive copy…", async () => {
      try {
        const out = await toPdfA(file!, (d, t) => setStatus(`Drawing page ${d} of ${t}…`));
        if (!downloadBlob(out, `${baseName(file!)}-pdfa.pdf`)) return "Download cancelled.";
        return "Saved a PDF/A-2b copy for long-term keeping.";
      } catch (e) {
        if (e instanceof Error && e.message === "wrong-password") return LOCKED_FIRST;
        throw e;
      }
    });
  return (
    <>
      <ToolHead title="PDF to PDF/A">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Make PDF/A
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Get a copy in PDF/A, the format archives and courts ask for." />
        <p className="muted">
          Each page is redrawn as a picture, with the colour profile and details PDF/A asks for, aiming at PDF/A-2b. Text in the copy can’t be selected or searched. If an archive must certify the file, check it with their validator.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------- Repair

export function RepairPdf() {
  const { file, setFile, recent } = useOnePdf();
  const { busy, status, setStatus, run } = useRunner();
  const go = () =>
    run("Repairing…", async () => {
      try {
        const r = await repairPdf(file!);
        if (!downloadBlob(r.blob, `${baseName(file!)}-repaired.pdf`)) return "Download cancelled.";
        const pages = `${r.pages} page${r.pages === 1 ? "" : "s"}`;
        return r.rebuilt === "resaved"
          ? `Repaired and saved ${pages}, with text that can still be selected.`
          : `Saved the ${pages} that could be read, redrawn as pictures, so their text can’t be selected.`;
      } catch (e) {
        if (e instanceof Error && e.message === "encrypted") return LOCKED_FIRST;
        if (e instanceof Error && e.message === "unreadable") return { error: "Nothing could be rescued. The file may not be a PDF, or too much of it is missing." };
        throw e;
      }
    });
  return (
    <>
      <ToolHead title="Repair PDF">
        <ChangePdf file={file} setFile={setFile} setStatus={setStatus} />
        <button className="btn primary" disabled={busy || !file} onClick={go}>
          Repair PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="For a PDF that won’t open, shows errors, or came from a broken download." />
        <p className="muted">Whatever can be read is saved as a clean new file. Parts that are missing from the file can’t be brought back and may show as blank.</p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}
