"use client";

// Making a personal font: print the sheet, photograph it, check the letters, save.

import { useEffect, useRef, useState } from "react";
import { buildFonts } from "@/lib/buildFont";
import { MAX_VARIANTS, uniqueName, type SavedFont } from "@/lib/fontFile";
import { dropExtra, getExtra, newId, putExtra, register, saveFont, unregister } from "@/lib/fontLibrary";
import {
  BASELINE,
  CAP_H,
  CHARSET,
  DISPLAY_ORDER,
  GLYPH_H,
  GLYPH_W,
  X_H,
  isLetter,
  missingChars,
  type Glyph,
  type Sheet,
} from "@/lib/glyphs";
import { downloadBlob } from "@/lib/handwriting";
import { openPdf } from "@/lib/pdfImport";
import { INK_LEVEL, extractGlyphs, findMarkers, flatten, orderCorners, type Gray, type Point } from "@/lib/scanSheet";
import { templatePdf } from "@/lib/template";
import NumberField from "./NumberField";
import { useModal } from "./useModal";
import { askConfirm } from "./ask";

/** Letters of a new font not yet saved, kept as they are made so a closed or reloaded tab loses nothing. */
type Draft = { sheets: Sheet[]; name: string; savedAt: number };

export type Photo = {
  name: string;
  key: string; // file name, size and page, to notice the same page added twice
  flat: Gray;
  url: string;
  corners: Point[] | null; // in use; null while the user is tapping them
  auto: Point[] | null; // what detection found, kept so "Use detected corners" can bring it back
  taps: Point[];
  manual?: boolean;
};
const PREVIEW = "The quick brown fox jumps over the lazy dog. PACK MY BOX! 0123456789 (a+b) = \"ok\"?";
const PREVIEW_ID = "preview";

/** The first character in display order that this copy has, so checking starts on real writing. */
const firstWritten = (sheet: Sheet | undefined) => DISPLAY_ORDER.find((c) => sheet?.some((g) => g.ch === c)) ?? "a";

/** A white canvas of the given size, with `draw` painted onto it. */
function whiteCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.round(w);
  c.height = Math.round(h);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  return { c, g };
}

function toPhoto(name: string, key: string, c: HTMLCanvasElement): Photo {
  const rgba = c.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data;
  // The darkest of the three colour channels, not brightness: light-blue ink and pencil stay dark enough
  // to read (blue ink is dark in red), while the pale grey guide lines stay pale in every channel.
  const gray = new Uint8Array(c.width * c.height);
  for (let i = 0; i < gray.length; i++) gray[i] = Math.min(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  const flat = flatten({ data: gray, w: c.width, h: c.height });
  const auto = findMarkers(flat);
  return { name, key, flat, url: c.toDataURL("image/jpeg", 0.8), corners: auto, auto, taps: [] };
}

/** A photo, or every page of a scanned PDF (as many as `room` allows), ready for finding the corners. */
export async function readFile(file: File, room: number): Promise<Photo[]> {
  const key = `${file.name}|${file.size}`;
  if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
    const doc = await openPdf(await file.arrayBuffer());
    try {
      const out: Photo[] = [];
      for (let n = 1; n <= doc.numPages && out.length < room; n++) {
        const page = await doc.getPage(n);
        // About 2000 px across: the same detail as a good phone photo of the sheet.
        const viewport = page.getViewport({ scale: 2000 / page.getViewport({ scale: 1 }).width });
        const { c, g } = whiteCanvas(viewport.width, viewport.height);
        await page.render({ canvas: c, canvasContext: g, viewport }).promise;
        page.cleanup();
        out.push(toPhoto(doc.numPages > 1 ? `${file.name}, page ${n}` : file.name, `${key}|${n}`, c));
      }
      return out;
    } finally {
      await doc.destroy();
    }
  }
  // A big photo (a 48 MP phone camera) is decoded straight to a working size instead of at full size,
  // which can run a phone out of memory. 2400 across is the most the reading uses anyway.
  const bmp = await createImageBitmap(
    file,
    file.size > 3_000_000 ? { imageOrientation: "from-image", resizeWidth: 2400, resizeQuality: "high" } : { imageOrientation: "from-image" }
  );
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const { c, g } = whiteCanvas(bmp.width * k, bmp.height * k);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return [toPhoto(file.name, key, c)];
}

function drawGlyph(c: HTMLCanvasElement, g: Glyph | undefined, guides: boolean) {
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, GLYPH_W, GLYPH_H);
  if (guides) {
    ctx.fillStyle = "#7f8fc0"; // at least 3:1 against the white pad, so the guides can be seen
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
  // One stop in the Tab order for the whole grid: only the selected letter can take focus; arrows move it.
  const ref = useRef<HTMLCanvasElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ref.current) drawGlyph(ref.current, g, false);
  }, [g]);
  // The selected letter is always in view in the scrolling grid, including when the grid first opens.
  useEffect(() => {
    if (active) button.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  // A missing letter is marked as a problem; missing digits and punctuation only as not written.
  const empty = g ? undefined : isLetter(ch) ? "letter" : "other";
  return (
    <button
      ref={button}
      type="button"
      className="cell"
      data-empty={empty}
      data-edge={g?.edge || undefined}
      role="radio"
      aria-checked={active}
      tabIndex={active ? 0 : -1}
      aria-label={`Letter ${ch}${g ? (g.edge ? ", may be cut off" : "") : ", not written"}`}
      onClick={onSelect}
    >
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
          // Only the main button or the first finger draws. A second finger (a pinch or a scroll) or a
          // right-click must not leave a line, so it cancels the stroke in progress instead.
          if (!e.isPrimary || e.button !== 0) {
            if (work.current) {
              work.current = null;
              drawGlyph(ref.current!, g, true);
            }
            return;
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          // Drawing on a moved or resized letter would not line up, so it is drawn over as it was captured.
          work.current = g ? g.bits.slice() : new Uint8Array(GLYPH_W * GLYPH_H);
          last.current = at(e);
          stroke(last.current);
        }}
        onPointerMove={(e) => e.isPrimary && work.current && stroke(at(e))}
        onPointerUp={end}
        onPointerCancel={end}
      />
      <div className="row">
        <strong className="glyph-name">{ch}</strong>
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
        {/* Last and apart from the others: it can't be undone. */}
        <button type="button" className="btn small clear" disabled={!g} onClick={() => onChange(undefined)}>
          Clear
        </button>
      </div>
      {g?.edge && (
        <p className="warn">
          On the sheet this letter reached the edge of its box, so part of it may be cut off. If it looks clipped, clear it
          and draw it again.
        </p>
      )}
      <p className="muted">Draw on the pad to add ink. Clear first to write the letter again.</p>
    </div>
  );
}

export default function CreateFont({
  edit,
  start,
  startPhotos,
  returnTo,
  takenNames = [],
  onSaved,
  onClose,
}: {
  edit?: SavedFont; // reopen a font's letters
  start?: Sheet[]; // begin with letters cut from the user's own pages
  startPhotos?: Photo[]; // begin with these pages of a filled-in sheet, e.g. a scan picked with Import
  returnTo?: string; // closing goes back to this step of another tool, e.g. "your words"
  takenNames?: string[]; // names of the fonts already saved, so a new one gets its own
  onSaved: (font: SavedFont, stored: boolean) => void;
  onClose: () => void;
}) {
  const dialog = useModal(onClose);
  const photoInput = useRef<HTMLInputElement>(null);
  const [sheets, setSheets] = useState<Sheet[] | null>(edit?.sheets ?? start ?? null); // null = still on the sheet step
  const [name, setName] = useState(() => edit?.name ?? uniqueName("My handwriting", takenNames));
  const [copies, setCopies] = useState(1);
  const [photos, setPhotos] = useState<Photo[]>(startPhotos ?? []);
  const [level, setLevel] = useState(INK_LEVEL);
  const [copy, setCopy] = useState(0);
  // For each copy: which photo it was cut from (null: drawn, or from saved or found letters), the pen sensitivity
  // it was cut with, and the letters touched up by hand since. A copy can then be cut again without losing those.
  const [source, setSource] = useState<(number | null)[]>(() => (edit?.sheets ?? start ?? []).map(() => null));
  const [levels, setLevels] = useState<number[]>([]);
  const [edited, setEdited] = useState<string[][]>([]);
  const [ch, setCh] = useState(() => firstWritten((edit?.sheets ?? start)?.[0]));
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState("");
  const [dirty, setDirty] = useState(!!start || !!startPhotos?.length);

  // Rebuild the sample line a moment after the letters change.
  useEffect(() => {
    if (!sheets?.some((s) => s.length)) {
      setPreview("");
      return;
    }
    // A newer change, or closing the window, makes this preview stale: it is then neither shown nor left loaded.
    let stale = false;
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
        const faces = await Promise.all(font.files.map((x) => new FontFace(`w4u-${PREVIEW_ID}-${font.rev}-0`, x.data).load()));
        if (stale) return;
        unregister(PREVIEW_ID);
        for (const face of faces) document.fonts.add(face);
        setPreview(`w4u-${PREVIEW_ID}-${font.rev}-0`);
      } catch {
        if (!stale) setStatus("These letters couldn’t be turned into a font.");
      }
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [sheets]);
  useEffect(() => () => unregister(PREVIEW_ID), []);

  // Photos and letters exist only in this window until saved, so leaving the page asks first.
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);

  async function close() {
    const question = returnTo
      ? `Go back to ${returnTo}? Changes you made to the letters here will be lost.`
      : "Close without saving? The letters you changed will be lost.";
    if (dirty && !(await askConfirm(question, { ok: returnTo ? "Go back" : "Close without saving", cancel: "Keep editing", danger: true })))
      return;
    // Closing on purpose throws the letters away, so they aren't offered again next time.
    if (drafting) void dropExtra("__draft__");
    onClose();
  }

  // Only a brand-new font is kept as a draft: edits of a saved font start from it anyway, and letters
  // from Match come from pages that can be read again.
  const drafting = !edit && !start;
  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    if (!drafting) return;
    let live = true;
    getExtra<Draft>("__draft__").then((d) => live && d?.sheets?.some((s) => s.length) && setDraft(d));
    return () => {
      live = false;
    };
  }, [drafting]);
  useEffect(() => {
    if (!drafting || !dirty || !sheets?.some((s) => s.length)) return;
    const t = setTimeout(() => void putExtra<Draft>("__draft__", { sheets, name, savedAt: Date.now() }), 1000);
    return () => clearTimeout(t);
  }, [drafting, dirty, sheets, name]);

  function resume(d: Draft) {
    setSheets(d.sheets);
    setName(d.name);
    setSource(d.sheets.map(() => null));
    setLevels([]);
    setEdited(d.sheets.map(() => []));
    setCopy(0);
    setCh(firstWritten(d.sheets[0]));
    setDirty(true);
    setDraft(null);
    setStatus(`Picked up where you left off: ${d.sheets.reduce((n, s) => n + s.length, 0)} letters.`);
  }

  async function downloadSheet() {
    setBusy(true);
    try {
      if (downloadBlob(await templatePdf(copies), "write4u-handwriting-sheet.pdf"))
        setStatus("Print it on A4 or Letter paper (“Fit to page” is fine), fill it in, then photograph each page.");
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
    const repeated: string[] = [];
    let extra = false;
    for (const file of files) {
      const room = MAX_VARIANTS - photos.length - added.length;
      if (room <= 0) {
        extra = true;
        break;
      }
      // A breath between files, so the page keeps responding while several big photos are read.
      await new Promise((r) => setTimeout(r, 0));
      try {
        for (const p of await readFile(file, room)) {
          // The same page twice is no second copy: every letter would just repeat.
          if ([...photos, ...added].some((x) => x.key === p.key)) repeated.push(p.name);
          else added.push(p);
        }
      } catch {
        failed.push(file.name);
      }
    }
    setPhotos((p) => [...p, ...added]);
    if (added.length) setDirty(true);
    const lost = added.filter((p) => !p.auto).map((p) => p.name);
    setStatus(
      [
        failed.length
          ? `Couldn’t open ${failed.join(", ")}. Use a JPG or PNG photo, or a PDF scan. iPhone HEIC photos can’t be read here: share them as JPG.`
          : "",
        repeated.length ? `${repeated.join(", ")} ${repeated.length === 1 ? "was" : "were"} already added.` : "",
        extra ? `Only ${MAX_VARIANTS} copies are used.` : "",
        lost.length ? `Corner squares not found in ${lost.join(", ")}: tap them on the photo below.` : "",
      ]
        .filter(Boolean)
        .join(" ")
    );
    setBusy(false);
  }

  /** Back one tap while picking corners by hand. */
  function undoTap(i: number) {
    setPhotos(photos.map((x, j) => (j === i ? { ...x, taps: x.taps.slice(0, -1) } : x)));
  }

  function tapCorner(i: number, e: React.MouseEvent<HTMLImageElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const p = photos[i];
    const taps: Point[] = [...p.taps, [((e.clientX - r.left) / r.width) * p.flat.w, ((e.clientY - r.top) / r.height) * p.flat.h]];
    if (taps.length < 4) {
      setPhotos(photos.map((x, j) => (j === i ? { ...x, taps } : x)));
      return;
    }
    // The order the squares were tapped in doesn't matter: the sheet's own orientation square decides it.
    const { corners, sure } = orderCorners(p.flat, taps);
    setPhotos(photos.map((x, j) => (j === i ? { ...x, taps: [], corners, manual: true } : x)));
    setStatus(
      sure
        ? ""
        : `Copy ${i + 1}: couldn’t tell which way up the sheet is. Check the letters after cutting; if they are wrong, pick the corners again, right on the black squares.`
    );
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
      setSource(out.map((_, i) => i));
      setLevels(out.map(() => level));
      setEdited(out.map(() => []));
      setCopy(0);
      setCh(firstWritten(out[0]));
      const empty = out.map((s, i) => (s.length ? 0 : i + 1)).filter(Boolean);
      setStatus(
        (out.length === 1
          ? `${out[0].length} letters cut out.`
          : `Letters cut out: ${out.map((s, i) => `copy ${i + 1}, ${s.length}`).join("; ")}.`) +
          (empty.length ? ` No writing found in copy ${empty.join(" and ")}: go back and check its corners, or remove it.` : "") +
          " Check them below."
      );
    }, 30);
  }

  // From the user's pages nothing was printed, so the sets are "versions" of each letter rather than copies of a sheet.
  const copyWord = start ? "Version" : "Copy";

  async function removeCopy() {
    const n = sheets![copy].length;
    if (n && !(await askConfirm(`Remove ${copyWord.toLowerCase()} ${copy + 1} and its ${n} letters?`, { ok: "Remove", danger: true }))) return;
    setSheets(sheets!.filter((_, i) => i !== copy));
    setSource(source.filter((_, i) => i !== copy));
    setLevels(levels.filter((_, i) => i !== copy));
    setEdited(edited.filter((_, i) => i !== copy));
    setCopy(Math.max(0, copy - 1));
    setDirty(true);
  }

  /** Arrow keys move through the grid as it is laid out on screen; Home and End go to the first and last letter. */
  function onGridKey(e: React.KeyboardEvent<HTMLDivElement>) {
    const cells = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(".cell")];
    const i = DISPLAY_ORDER.indexOf(ch);
    const cols = Math.max(1, cells.filter((c) => c.offsetTop === cells[0].offsetTop).length);
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols, Home: -i, End: cells.length - 1 - i };
    if (!(e.key in step)) return;
    e.preventDefault();
    const j = Math.min(cells.length - 1, Math.max(0, i + step[e.key]));
    setCh(DISPLAY_ORDER[j]);
    cells[j].focus();
  }

  /** Cuts the current copy from its photo again with another pen sensitivity, keeping letters fixed by hand. */
  function recut(newLevel: number) {
    const from = source[copy];
    if (from == null || !photos[from]?.corners) return;
    const fresh = extractGlyphs(photos[from].flat, photos[from].corners!, newLevel);
    const keep = new Set(edited[copy] ?? []);
    const mine = sheets![copy].filter((g) => keep.has(g.ch));
    setSheets(sheets!.map((s, i) => (i === copy ? [...fresh.filter((g) => !keep.has(g.ch)), ...mine] : s)));
    setLevels(Object.assign([...levels], { [copy]: newLevel }));
    setDirty(true);
    setStatus(
      `${copyWord} ${copy + 1} cut again: ${fresh.length} letters found.` +
        (keep.size ? (keep.size === 1 ? " The letter you fixed by hand was kept." : ` The ${keep.size} letters you fixed by hand were kept.`) : "")
    );
  }

  function setGlyph(next: Glyph | undefined) {
    setDirty(true);
    setEdited((all) => Object.assign([...all], { [copy]: [...new Set([...(all[copy] ?? []), ch])] }));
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
      const outcome = await saveFont(font);
      if (outcome === "newer") {
        // Another tab saved this font since it was opened here. Nothing is overwritten, and these letters stay open.
        if (edit) await register(edit);
        setStatus("This font was changed in another tab since you opened it, so it wasn’t saved here. Reload the page to see that version.");
        setBusy(false);
        return;
      }
      if (drafting) void dropExtra("__draft__");
      onSaved(font, outcome === "saved");
    } catch {
      setStatus("The font couldn’t be built. Check the letters and try again.");
      setBusy(false);
    }
  }

  const sheet = sheets?.[copy] ?? [];
  const byChar = new Map(sheet.map((g) => [g.ch, g]));
  const missing = sheets ? missingChars(sheets) : [];
  const missingLetters = DISPLAY_ORDER.filter((c) => isLetter(c) && missing.includes(c));
  const missingOther = DISPLAY_ORDER.filter((c) => !isLetter(c) && missing.includes(c));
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
          {returnTo ? `← Back to ${returnTo}` : "Close"}
        </button>
      </div>

      {!sheets ? (
        <div className="tool-body">
          <p className="muted">Your photos stay on this device. Nothing is uploaded.</p>
          {draft && (
            <div className="notice" data-kind="info">
              <span>
                You have an unfinished handwriting from {new Date(draft.savedAt).toLocaleString()}:{" "}
                {draft.sheets.reduce((n, s) => n + s.length, 0)} letters, “{draft.name}”.
              </span>
              <div className="row">
                <button type="button" className="btn small primary" onClick={() => resume(draft)}>
                  Carry on with it
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={async () => {
                    if (!(await askConfirm("Discard the unfinished handwriting?", { ok: "Discard", danger: true }))) return;
                    void dropExtra("__draft__");
                    setDraft(null);
                  }}
                >
                  Discard
                </button>
              </div>
            </div>
          )}
          <section>
            <h3>1. Print the sheet</h3>
            <p className="muted">
              Each copy is a full page of the alphabet. Writing it two or three times gives each letter a few versions, mixed
              as you write, so repeated letters don’t look stamped.
            </p>
            <p className="muted">A4 or Letter paper both work, and “Fit to page” is fine: keep all four black squares on the paper.</p>
            <div className="row">
              <label className="ctl inline">
                How many times will you write each letter?
                <select value={copies} onChange={(e) => setCopies(Number(e.target.value))}>
                  <option value={1}>Once (quickest)</option>
                  <option value={2}>Twice</option>
                  <option value={3}>Three times (most natural)</option>
                </select>
              </label>
              <button type="button" className="btn" onClick={downloadSheet} disabled={busy}>
                Download sheet (PDF)
              </button>
            </div>
          </section>
          <section>
            <h3>2. Fill it in and photograph it</h3>
            <p className="muted">One photo per page, flat, in even light, with all four black squares showing. A scan works too, as a JPG, PNG or PDF.</p>
            <div className="row">
              {/* A real button, so it can be reached and pressed from the keyboard; the file input stays hidden. */}
              <button
                type="button"
                className="btn"
                disabled={busy || photos.length >= MAX_VARIANTS}
                onClick={() => photoInput.current?.click()}
              >
                Add photos
              </button>
              <input ref={photoInput} type="file" accept="image/*,application/pdf,.pdf" multiple hidden onChange={onPhotos} />
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSheets([[]]);
                  setSource([null]);
                  setDirty(false);
                }}
              >
                No printer? Draw on screen
              </button>
            </div>
          </section>
          {photos.map((p, i) => (
            <div key={p.key} className="photo">
              <div className="row">
                <strong>Copy {i + 1}</strong>
                <span className="muted">{p.name}</span>
                <span className="muted">{p.corners ? (p.manual ? "Corners set by hand." : "Corner squares found.") : ""}</span>
                <button type="button" className="btn small" onClick={() => setPhotos(photos.filter((_, j) => j !== i))}>
                  Remove
                </button>
                {p.corners && (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => setPhotos(photos.map((x, j) => (j === i ? { ...x, corners: null, taps: [], manual: true } : x)))}
                  >
                    Pick corners myself
                  </button>
                )}
                {p.auto && (p.manual || !p.corners) && (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => setPhotos(photos.map((x, j) => (j === i ? { ...x, corners: x.auto, taps: [], manual: false } : x)))}
                  >
                    Use detected corners
                  </button>
                )}
              </div>
              {p.corners ? (
                <p className="muted">
                  Check the blue outline runs through the four black squares. If it doesn’t, pick the corners yourself.
                </p>
              ) : (
                <p>
                  {!p.auto && !p.manual
                    ? "We couldn’t find all four black corner squares: one may be cut off, in shadow or under glare, or the photo is very tilted. "
                    : ""}
                  Tap or click the centre of each of the four big black squares, in any order <strong>({p.taps.length} of 4)</strong>.{" "}
                  {p.taps.length > 0 && (
                    <button type="button" className="btn small" onClick={() => undoTap(i)}>
                      Undo last tap
                    </button>
                  )}
                </p>
              )}
              {/* Always shown, so a wrong match is visible before cutting: the outline joins the corners in use. */}
              <div className="tap" data-picking={!p.corners}>
                <img src={p.url} alt={`Photo ${i + 1}: ${p.name}`} onClick={p.corners ? undefined : (e) => tapCorner(i, e)} />
                {p.corners && (
                  <svg viewBox={`0 0 ${p.flat.w} ${p.flat.h}`} preserveAspectRatio="none" aria-hidden="true">
                    <polygon points={p.corners.map(([x, y]) => `${x},${y}`).join(" ")} />
                    {p.corners.map(([x, y], k) => (
                      <circle key={k} cx={x} cy={y} r={Math.max(p.flat.w, p.flat.h) / 90} data-first={k === 0} />
                    ))}
                  </svg>
                )}
                {p.taps.map(([x, y], k) => (
                  <i key={k} style={{ left: `${(x / p.flat.w) * 100}%`, top: `${(y / p.flat.h) * 100}%` }} />
                ))}
              </div>
            </div>
          ))}
          {photos.length > 0 && (
            <div className="row">
              <button type="button" className="btn primary" onClick={cut} disabled={busy || waiting >= 0}>
                Cut out the letters
              </button>
              {/* Rarely needed, and only after seeing the result; it can also be changed per copy while checking. */}
              <details className="more">
                <summary>Strokes broken or too thick?</summary>
                <NumberField
                  label="Pen sensitivity"
                  title="Higher picks up fainter ink: raise it if strokes come out broken, lower it if letters look blotchy"
                  value={level}
                  min={0.45}
                  max={0.78}
                  step={0.01}
                  digits={2}
                  onChange={setLevel}
                />
                <span className="muted">Higher picks up fainter ink; lower if letters look blotchy.</span>
              </details>
            </div>
          )}
        </div>
      ) : (
        <div className="tool-body">
          <div className="row">
            <label className="ctl inline">
              Font name
              <input
                type="text"
                value={name}
                maxLength={60}
                onChange={(e) => {
                  setName(e.target.value);
                  setDirty(true);
                }}
              />
            </label>
            {sheets.length > 1 && (
              <span className="seg">
                {sheets.map((s, i) => (
                  <button type="button" key={i} aria-pressed={copy === i} onClick={() => setCopy(i)}>
                    {copyWord} {i + 1} · {s.length}
                  </button>
                ))}
              </span>
            )}
            {sheets.length < MAX_VARIANTS && (
              <button
                type="button"
                className="btn small"
                title={`Another set of the same letters, drawn again, so repeated letters vary`}
                onClick={() => (setSheets([...sheets, []]), setSource([...source, null]), setCopy(sheets.length), setDirty(true))}
              >
                Add a {copyWord.toLowerCase()}
              </button>
            )}
            {sheets.length > 1 && (
              <button type="button" className="btn small" onClick={removeCopy}>
                Remove {copyWord.toLowerCase()} {copy + 1}
              </button>
            )}
          </div>
          {sheets.length > 1 && (
            <p className="muted">
              Each {copyWord.toLowerCase()} is a full set of your letters. They are mixed as you write, so repeated letters vary.
            </p>
          )}
          <div className="review">
            <div className="cells" role="radiogroup" aria-label="Letters (arrow keys move between them)" onKeyDown={onGridKey}>
              {DISPLAY_ORDER.map((c) => (
                <Cell key={c} ch={c} g={byChar.get(c)} active={c === ch} onSelect={() => setCh(c)} />
              ))}
            </div>
            <div className="review-side">
              <Editor key={`${copy}-${ch}`} ch={ch} g={byChar.get(ch)} onChange={setGlyph} />
              {source[copy] != null && (
                <details className="more">
                  <summary>Strokes in {copyWord.toLowerCase()} {copy + 1} broken or too thick?</summary>
                  <div className="row">
                    <NumberField
                      label="Pen sensitivity"
                      title="Higher picks up fainter ink"
                      value={levels[copy] ?? level}
                      min={0.45}
                      max={0.78}
                      step={0.01}
                      digits={2}
                      onChange={(v) => setLevels(Object.assign([...levels], { [copy]: v }))}
                    />
                    <button type="button" className="btn small" onClick={() => recut(levels[copy] ?? level)}>
                      Cut this {copyWord.toLowerCase()} again
                    </button>
                  </div>
                  <p className="muted">Letters you have fixed by hand are kept.</p>
                </details>
              )}
            </div>
          </div>
          <div className="preview" style={{ fontFamily: preview ? `"${preview}", cursive` : undefined }}>
            {preview ? PREVIEW : "Your sample sentence appears here."}
          </div>
          {missing.length === CHARSET.length ? (
            <p className="muted">No letters yet: pick a letter’s box and draw it on the pad.</p>
          ) : (
            <>
              {missingLetters.length > 0 && (
                <p className="warn">
                  Letters not written: <code>{missingLetters.join(" ")}</code>. Draw them on the pad, or they will show in a
                  standard font.
                </p>
              )}
              {missingOther.length > 0 && (
                <p className="muted">
                  {missingOther.length} digits and punctuation marks not written: <code>{missingOther.join(" ")}</code>. They
                  show in a standard font, which is fine for most pages.
                </p>
              )}
            </>
          )}
          <div className="row">
            <button type="button" className="btn primary" onClick={save} disabled={busy || missing.length === CHARSET.length}>
              Save to my fonts
            </button>
            {!edit && !start && (
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  if (dirty && !(await askConfirm("Go back to the photos? Changes to the letters will be lost.", { ok: "Go back", cancel: "Keep editing", danger: true })))
                    return;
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
