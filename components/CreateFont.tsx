"use client";

// Making a personal font: print the sheet, photograph it, check the letters, save.

import { useEffect, useRef, useState } from "react";
import { buildFonts } from "@/lib/buildFont";
import { MAX_VARIANTS, type SavedFont } from "@/lib/fontFile";
import { newId, register, saveFont, unregister } from "@/lib/fontLibrary";
import { BASELINE, CAP_H, CHARSET, GLYPH_H, GLYPH_W, X_H, missingChars, type Glyph, type Sheet } from "@/lib/glyphs";
import { downloadBlob } from "@/lib/handwriting";
import { INK_LEVEL, extractGlyphs, findMarkers, flatten, type Gray, type Point } from "@/lib/scanSheet";
import { templatePdf } from "@/lib/template";

type Photo = { name: string; flat: Gray; url: string; corners: Point[] | null; taps: Point[] };

const CORNER_NAMES = ["top-left (the one with the small square beside it)", "top-right", "bottom-right", "bottom-left"];
const PREVIEW = "The quick brown fox jumps over the lazy dog. PACK MY BOX! 0123456789 (a+b) = \"ok\"?";
const PREVIEW_ID = "preview";

async function readPhoto(file: File): Promise<Photo> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const rgba = g.getImageData(0, 0, c.width, c.height).data;
  const gray = new Uint8Array(c.width * c.height);
  for (let i = 0; i < gray.length; i++) gray[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000;
  const flat = flatten({ data: gray, w: c.width, h: c.height });
  return { name: file.name, flat, url: c.toDataURL("image/jpeg", 0.8), corners: findMarkers(flat), taps: [] };
}

function drawGlyph(c: HTMLCanvasElement, g: Glyph | undefined, guides: boolean) {
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, GLYPH_W, GLYPH_H);
  if (guides) {
    ctx.fillStyle = "#b9c4e4";
    ctx.fillRect(0, BASELINE, GLYPH_W, 1);
    for (let x = 0; x < GLYPH_W; x += 8) {
      ctx.fillRect(x, BASELINE - CAP_H, 4, 1);
      ctx.fillRect(x, BASELINE - X_H, 4, 1);
    }
  }
  if (!g) return;
  const ink = document.createElement("canvas");
  ink.width = GLYPH_W;
  ink.height = GLYPH_H;
  const ictx = ink.getContext("2d")!;
  const img = ictx.createImageData(GLYPH_W, GLYPH_H);
  for (let i = 0; i < g.bits.length; i++) if (g.bits[i]) img.data.set([21, 26, 61, 255], i * 4);
  ictx.putImageData(img, 0, 0);
  // Show the nudge and size correction the way the font will apply them.
  const k = g.k ?? 1;
  ctx.drawImage(ink, (GLYPH_W * (1 - k)) / 2, BASELINE * (1 - k) - (g.dy ?? 0), GLYPH_W * k, GLYPH_H * k);
}

function Cell({ g, ch, active, onSelect }: { g?: Glyph; ch: string; active: boolean; onSelect: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) drawGlyph(ref.current, g, false);
  }, [g]);
  return (
    <button type="button" className="cell" data-empty={!g} aria-pressed={active} aria-label={`Letter ${ch}${g ? "" : ", not written"}`} onClick={onSelect}>
      <canvas ref={ref} width={GLYPH_W} height={GLYPH_H} />
      <span>{ch}</span>
    </button>
  );
}

/** One letter, large: draw on it, or move and resize it. */
function Editor({ ch, g, onChange }: { ch: string; g?: Glyph; onChange: (g: Glyph | undefined) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const last = useRef<Point | null>(null);
  const work = useRef<Uint8Array | null>(null);
  useEffect(() => {
    if (ref.current) drawGlyph(ref.current, g, true);
  }, [g, ch]);

  const at = (e: React.PointerEvent): Point => {
    const r = ref.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * GLYPH_W, ((e.clientY - r.top) / r.height) * GLYPH_H];
  };
  const dot = (x: number, y: number) => {
    const bits = work.current!;
    for (let py = Math.floor(y - 3); py <= y + 3; py++) {
      for (let px = Math.floor(x - 3); px <= x + 3; px++) {
        if (px >= 0 && py >= 0 && px < GLYPH_W && py < GLYPH_H && Math.hypot(px - x, py - y) <= 2.8) bits[py * GLYPH_W + px] = 1;
      }
    }
  };
  const stroke = (to: Point) => {
    const [ax, ay] = last.current!;
    const n = Math.max(1, Math.ceil(Math.hypot(to[0] - ax, to[1] - ay)));
    for (let i = 0; i <= n; i++) dot(ax + ((to[0] - ax) * i) / n, ay + ((to[1] - ay) * i) / n);
    last.current = to;
    drawGlyph(ref.current!, { ch, bits: work.current! }, true);
  };
  const end = () => {
    if (!work.current) return;
    onChange({ ch, bits: work.current });
    work.current = null;
  };
  const tweak = (patch: Partial<Glyph>) => g && onChange({ ...g, ...patch });

  return (
    <div className="glyph-editor">
      <canvas
        ref={ref}
        width={GLYPH_W}
        height={GLYPH_H}
        aria-label={`Drawing pad for ${ch}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          // Drawing on a moved or resized letter would not line up, so it is drawn over as it was captured.
          work.current = g ? g.bits.slice() : new Uint8Array(GLYPH_W * GLYPH_H);
          last.current = at(e);
          stroke(last.current);
        }}
        onPointerMove={(e) => work.current && stroke(at(e))}
        onPointerUp={end}
        onPointerCancel={end}
      />
      <div className="row">
        <strong className="glyph-name">{ch}</strong>
        <button type="button" className="btn small" disabled={!g} onClick={() => onChange(undefined)}>
          Clear
        </button>
        <button type="button" className="btn small" disabled={!g} onClick={() => tweak({ dy: Math.min(80, (g?.dy ?? 0) + 3) })}>
          Move up
        </button>
        <button type="button" className="btn small" disabled={!g} onClick={() => tweak({ dy: Math.max(-80, (g?.dy ?? 0) - 3) })}>
          Move down
        </button>
        <button type="button" className="btn small" disabled={!g} onClick={() => tweak({ k: Math.min(2.5, (g?.k ?? 1) + 0.05) })}>
          Bigger
        </button>
        <button type="button" className="btn small" disabled={!g} onClick={() => tweak({ k: Math.max(0.4, (g?.k ?? 1) - 0.05) })}>
          Smaller
        </button>
      </div>
      <p className="muted">Draw on the pad to add ink. Clear first to write the letter again.</p>
    </div>
  );
}

export default function CreateFont({
  edit,
  start,
  onSaved,
  onClose,
}: {
  edit?: SavedFont; // reopen a font's letters
  start?: Sheet[]; // begin with letters cut from the user's own pages
  onSaved: (font: SavedFont, stored: boolean) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sheets, setSheets] = useState<Sheet[] | null>(edit?.sheets ?? start ?? null); // null = still on the sheet step
  const [name, setName] = useState(edit?.name ?? "My handwriting");
  const [copies, setCopies] = useState(1);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [level, setLevel] = useState(INK_LEVEL);
  const [copy, setCopy] = useState(0);
  const [ch, setCh] = useState("a");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState("");
  const [dirty, setDirty] = useState(!!start);

  useEffect(() => dialog.current?.showModal(), []);

  // Rebuild the sample line a moment after the letters change.
  useEffect(() => {
    if (!sheets?.some((s) => s.length)) {
      setPreview("");
      return;
    }
    const t = setTimeout(async () => {
      try {
        const font: SavedFont = {
          id: PREVIEW_ID,
          name: "preview",
          created: 0,
          rev: Date.now(),
          scale: 1,
          files: buildFonts(sheets, "preview").slice(0, 1).map((data) => ({ data, ext: "otf" })),
        };
        await register(font);
        setPreview(`w4u-${PREVIEW_ID}-${font.rev}-0`);
      } catch {
        setStatus("These letters couldn’t be turned into a font.");
      }
    }, 300);
    return () => clearTimeout(t);
  }, [sheets]);
  useEffect(() => () => unregister(PREVIEW_ID), []);

  function close() {
    if (dirty && !window.confirm("Close without saving? The letters you changed will be lost.")) return;
    onClose();
  }

  async function downloadSheet() {
    setBusy(true);
    try {
      if (downloadBlob(await templatePdf(copies), "write4u-handwriting-sheet.pdf")) setStatus("Print at 100% on A4, fill it in, then photograph each page.");
    } catch {
      setStatus("The sheet couldn’t be built. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function onPhotos(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setBusy(true);
    setStatus("Reading…");
    const added: Photo[] = [];
    const failed: string[] = [];
    for (const file of files.slice(0, MAX_VARIANTS - photos.length)) {
      try {
        added.push(await readPhoto(file));
      } catch {
        failed.push(file.name);
      }
    }
    setPhotos((p) => [...p, ...added]);
    if (added.length) setDirty(true);
    setStatus(
      failed.length
        ? `Couldn’t open ${failed.join(", ")}. Use a JPG or PNG.`
        : files.length + photos.length > MAX_VARIANTS
          ? `Only ${MAX_VARIANTS} copies are used.`
          : ""
    );
    setBusy(false);
  }

  function tapCorner(i: number, e: React.MouseEvent<HTMLImageElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const p = photos[i];
    const taps: Point[] = [...p.taps, [((e.clientX - r.left) / r.width) * p.flat.w, ((e.clientY - r.top) / r.height) * p.flat.h]];
    const done = taps.length === 4;
    setPhotos(photos.map((x, j) => (j === i ? { ...x, taps: done ? [] : taps, corners: done ? taps : null } : x)));
  }

  function cut() {
    setBusy(true);
    setStatus("Cutting out the letters…");
    // A frame's pause so the message shows before the work starts.
    setTimeout(() => {
      const out = photos.map((p) => extractGlyphs(p.flat, p.corners!, level));
      setBusy(false);
      if (!out.some((s) => s.length)) {
        setStatus("No writing found. Check the photo is the filled-in sheet, or raise the pen sensitivity.");
        return;
      }
      setSheets(out);
      setCopy(0);
      setStatus("");
    }, 30);
  }

  function setGlyph(next: Glyph | undefined) {
    setDirty(true);
    setSheets((all) =>
      all!.map((sheet, i) => {
        if (i !== copy) return sheet;
        const rest = sheet.filter((g) => g.ch !== ch);
        return next ? [...rest, next] : rest;
      })
    );
  }

  async function save() {
    const written = sheets!.filter((s) => s.length);
    const title = name.trim() || "My handwriting";
    setBusy(true);
    setStatus("Building your font…");
    try {
      const font: SavedFont = {
        id: edit?.id ?? newId(),
        name: title,
        created: edit?.created ?? Date.now(),
        rev: (edit?.rev ?? 0) + 1,
        scale: edit?.scale ?? 1,
        files: buildFonts(written, title).map((data) => ({ data, ext: "otf" })),
        sheets: written,
      };
      await register(font);
      onSaved(font, await saveFont(font));
    } catch {
      setStatus("The font couldn’t be built. Check the letters and try again.");
      setBusy(false);
    }
  }

  const sheet = sheets?.[copy] ?? [];
  const byChar = new Map(sheet.map((g) => [g.ch, g]));
  const missing = sheets ? missingChars(sheets) : [];
  const waiting = photos.findIndex((p) => !p.corners);

  return (
    <dialog
      ref={dialog}
      className="maker-dialog"
      aria-labelledby="mk-h"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="panel-head">
        <h2 id="mk-h">{edit ? "Edit my handwriting" : "Create my handwriting"}</h2>
        <button type="button" className="btn small" onClick={close}>
          Close
        </button>
      </div>

      {!sheets ? (
        <div className="tool-body">
          <p className="muted">Your photos stay on this device. Nothing is uploaded.</p>
          <section>
            <h3>1. Print the sheet</h3>
            <div className="row">
              <label className="ctl inline">
                Copies
                <select value={copies} onChange={(e) => setCopies(Number(e.target.value))}>
                  <option value={1}>1</option>
                  <option value={2}>2</option>
                  <option value={3}>3 (most natural)</option>
                </select>
              </label>
              <button type="button" className="btn" onClick={downloadSheet} disabled={busy}>
                Download sheet (PDF)
              </button>
            </div>
          </section>
          <section>
            <h3>2. Fill it in and photograph it</h3>
            <p className="muted">One photo per page, flat, in even light, with all four black squares showing. A scan works too.</p>
            <div className="row">
              <label className="btn">
                Add photos
                <input type="file" accept="image/*" multiple hidden onChange={onPhotos} disabled={busy || photos.length >= MAX_VARIANTS} />
              </label>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSheets([[]]);
                  setDirty(false);
                }}
              >
                No printer? Draw on screen
              </button>
            </div>
          </section>
          {photos.map((p, i) => (
            <div key={i} className="photo">
              <div className="row">
                <strong>Copy {i + 1}</strong>
                <span className="muted">{p.name}</span>
                <span className="muted">{p.corners ? "Corner squares found." : ""}</span>
                <button type="button" className="btn small" onClick={() => setPhotos(photos.filter((_, j) => j !== i))}>
                  Remove
                </button>
                <button type="button" className="btn small" onClick={() => setPhotos(photos.map((x, j) => (j === i ? { ...x, corners: null, taps: [] } : x)))}>
                  Pick corners myself
                </button>
              </div>
              {!p.corners && (
                <>
                  <p>
                    Click the centre of the <strong>{CORNER_NAMES[p.taps.length]}</strong> black square.
                  </p>
                  <div className="tap">
                    <img src={p.url} alt={`Photo ${i + 1}`} onClick={(e) => tapCorner(i, e)} />
                    {p.taps.map(([x, y], k) => (
                      <i key={k} style={{ left: `${(x / p.flat.w) * 100}%`, top: `${(y / p.flat.h) * 100}%` }} />
                    ))}
                  </div>
                </>
              )}
            </div>
          ))}
          {photos.length > 0 && (
            <div className="row">
              <label className="ctl">
                Pen sensitivity (raise it if strokes come out broken)
                <input type="range" min={0.45} max={0.78} step={0.01} value={level} onChange={(e) => setLevel(Number(e.target.value))} />
              </label>
              <button type="button" className="btn primary" onClick={cut} disabled={busy || waiting >= 0}>
                Cut out the letters
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="tool-body">
          <div className="row">
            <label className="ctl inline">
              Font name
              <input type="text" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
            {sheets.length > 1 && (
              <span className="seg">
                {sheets.map((_, i) => (
                  <button type="button" key={i} aria-pressed={copy === i} onClick={() => setCopy(i)}>
                    Copy {i + 1}
                  </button>
                ))}
              </span>
            )}
            {sheets.length < MAX_VARIANTS && (
              <button type="button" className="btn small" onClick={() => (setSheets([...sheets, []]), setCopy(sheets.length))}>
                Add a copy
              </button>
            )}
          </div>
          <div className="review">
            <div className="cells">
              {CHARSET.map((c) => (
                <Cell key={c} ch={c} g={byChar.get(c)} active={c === ch} onSelect={() => setCh(c)} />
              ))}
            </div>
            <Editor key={`${copy}-${ch}`} ch={ch} g={byChar.get(ch)} onChange={setGlyph} />
          </div>
          <div className="preview" style={{ fontFamily: preview ? `"${preview}", cursive` : undefined }}>
            {preview ? PREVIEW : "Your sample sentence appears here."}
          </div>
          {missing.length > 0 && (
            <p className="warn">
              {missing.length === CHARSET.length ? (
                "No letters yet."
              ) : (
                <>
                  Not written: <code>{missing.join(" ")}</code>. These will show in a different font.
                </>
              )}
            </p>
          )}
          <div className="row">
            <button type="button" className="btn primary" onClick={save} disabled={busy || missing.length === CHARSET.length}>
              Save to my fonts
            </button>
            {!edit && !start && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (dirty && !window.confirm("Go back? Changes to the letters will be lost.")) return;
                  setSheets(null);
                }}
              >
                Back to photos
              </button>
            )}
          </div>
        </div>
      )}
      <p className="status" role="status" aria-live="polite">
        {status}
      </p>
    </dialog>
  );
}
