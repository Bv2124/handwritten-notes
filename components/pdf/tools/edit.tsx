"use client";

// Tools that draw on pages: edit (text, drawings, shapes, pictures), sign, redact, crop, fill forms, rotate.
// Marks are placed over a picture of the page (PageEditor) and written into the PDF by lib/pdfEdit.ts.

import { useEffect, useRef, useState } from "react";
import { downloadBlob } from "@/lib/handwriting";
import { HAND_FONTS } from "@/lib/fonts";
import {
  LINE_HEIGHT,
  applyItems,
  arrowHead,
  cropPdf,
  cropRect,
  ellipsePath,
  fillForm,
  findText,
  lineEnds,
  readFields,
  redactPdf,
  rotatePdf,
  smoothPath,
  wrapText,
  type FieldInfo,
  type FontName,
  type Item,
  type Margins,
  type NewField,
  type Rect,
  type Rgb,
  type TextItem,
  type TextRun,
} from "@/lib/pdfEdit";
import Icon from "../../Icon";
import { askConfirm } from "../../ask";
import PageEditor, { usePdfDoc, type Draw, type Placed, type Pt, type Size } from "../PageEditor";
import { PickPdf, Status, ToolHead, baseName, isImage, useOnePdf, usePageThumbs, useRunner } from "../ui";
import { TurnedPage } from "./core";
import s from "./edit.module.css";
import { SIGNATURE_KEY } from "@/lib/pdfSaved";

// ---------------------------------------------------------------------------------------------------------
// Shared helpers

const uid = () => Math.random().toString(36).slice(2, 10);
const toCss = (c: Rgb) => `rgb(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)})`;
const toHex = (c: Rgb) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;
const sameColour = (a: Rgb, b: Rgb) => a.every((v, i) => Math.abs(v - b[i]) < 0.01);

const INK: { name: string; c: Rgb }[] = [
  { name: "Black", c: [0, 0, 0] },
  { name: "Red", c: [0.85, 0.1, 0.1] },
  { name: "Blue", c: [0.1, 0.3, 0.85] },
  { name: "Green", c: [0.1, 0.55, 0.25] },
  { name: "White", c: [1, 1, 1] },
];
const MARKER: { name: string; c: Rgb }[] = [
  { name: "Yellow", c: [1, 0.92, 0.2] },
  { name: "Green", c: [0.55, 0.95, 0.45] },
  { name: "Pink", c: [1, 0.6, 0.8] },
  { name: "Blue", c: [0.55, 0.8, 1] },
];

const FAMILY: Record<FontName, string> = {
  helvetica: "Helvetica, Arial, sans-serif",
  times: '"Times New Roman", Times, serif',
  courier: '"Courier New", Courier, monospace',
};
const FONT_LABEL: Record<FontName, string> = { helvetica: "Sans (Helvetica)", times: "Serif (Times)", courier: "Typewriter (Courier)" };

let measureCtx: CanvasRenderingContext2D | null = null;
/** Text widths in points, measured with the closest screen font (Arial for Helvetica and so on). */
function measureFor(t: Pick<TextItem, "font" | "bold" | "italic" | "size">) {
  measureCtx ??= document.createElement("canvas").getContext("2d")!;
  const ctx = measureCtx;
  const font = `${t.italic ? "italic " : ""}${t.bold ? "bold " : ""}${t.size}px ${FAMILY[t.font]}`;
  return (str: string) => {
    ctx.font = font;
    return ctx.measureText(str).width;
  };
}
const textLines = (t: TextItem) => wrapText(t.text, Math.max(t.w, t.size), measureFor(t));
const textHeight = (t: TextItem) => Math.max(1, textLines(t).length) * t.size * LINE_HEIGHT;

/** Asks before the browser tab is closed or reloaded while there is unsaved work. */
function useLeaveGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);
}

/**
 * The PDF a tool with unsaved work is busy with. It follows the PDF shared between tools, except while there
 * is unsaved work here: then a PDF picked in another tool doesn't pull this one away.
 */
function useWorkingPdf(dirty: boolean) {
  const shared = useOnePdf();
  const [file, setFile] = useState<File | null>(shared.file);
  useEffect(() => {
    if (!dirty) setFile(shared.file);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new shared PDF should move this one
  }, [shared.file]);
  const choose = (f: File | null) => {
    setFile(f);
    shared.setFile(f);
  };
  return { file, choose, recent: shared.recent };
}

/** "Choose another PDF", asking first when there is unsaved work. */
function ChangeButton({ file, dirty, what, onChange }: { file: File | null; dirty: boolean; what: string; onChange: () => void }) {
  if (!file) return null;
  return (
    <button
      className="btn"
      onClick={async () => {
        if (dirty && !(await askConfirm(`Choose another PDF? Your ${what} on ${file.name} will be lost.`, { ok: "Discard and choose", cancel: "Keep working", danger: true })))
          return;
        onChange();
      }}
    >
      Choose another PDF
    </button>
  );
}

function ColourPick({ value, onPick, colours, label }: { value: Rgb; onPick: (c: Rgb) => void; colours: { name: string; c: Rgb }[]; label: string }) {
  return (
    <span className={s.swatches} role="group" aria-label={label}>
      {colours.map((k) => (
        <button
          key={k.name}
          type="button"
          className={s.swatch}
          style={{ background: toCss(k.c) }}
          aria-label={k.name}
          aria-pressed={sameColour(value, k.c)}
          onClick={() => onPick(k.c)}
        />
      ))}
      <input type="color" aria-label="Other colour" value={toHex(value)} onChange={(e) => onPick(fromHex(e.target.value))} />
    </span>
  );
}

/** A picture file as a PNG or JPEG data URL (other formats go through a canvas), no bigger than `max` pixels. */
async function readImageFile(f: File, max = 2000): Promise<{ src: string; w: number; h: number }> {
  const bmp = await createImageBitmap(f);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const jpeg = f.type === "image/jpeg";
  const g = c.getContext("2d")!;
  if (jpeg) {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
  }
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const src = c.toDataURL(jpeg ? "image/jpeg" : "image/png", 0.92);
  const out = { src, w: c.width, h: c.height };
  c.width = c.height = 0;
  return out;
}

/** Cuts a canvas down to its inked part (plus a little room) and returns it as a PNG. */
function trimmed(c: HTMLCanvasElement, pad = 6): { src: string; w: number; h: number } | null {
  const g = c.getContext("2d")!;
  const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad);
  y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext("2d")!.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return { src: out.toDataURL("image/png"), w: out.width, h: out.height };
}

/** Shows one placed item over the page picture. */
function ItemView({ it, z }: { it: Item; z: number }) {
  switch (it.kind) {
    case "text": {
      const lh = it.size * LINE_HEIGHT * z;
      return (
        <div style={{ color: toCss(it.color), fontFamily: FAMILY[it.font], fontWeight: it.bold ? 700 : 400, fontStyle: it.italic ? "italic" : "normal", fontSize: it.size * z }}>
          {textLines(it).map((l, i) => (
            <div key={i} className={s.textLine} style={{ height: lh, lineHeight: `${lh}px` }}>
              {l || "\u00a0"}
            </div>
          ))}
        </div>
      );
    }
    case "image":
      return (
        <span className={s.fill}>
          <img src={it.src} alt="" draggable={false} />
        </span>
      );
    case "highlight":
      return <span className={s.fill} style={{ background: toCss(it.color), opacity: 0.4, mixBlendMode: "multiply" }} />;
    case "whiteout":
      return <span className={s.fill} style={{ background: toCss(it.color), outline: "1px dashed rgb(0 0 0 / 0.25)" }} />;
    default: {
      // Shapes, lines and ink are drawn in seen points and scaled to the zoom.
      const local = (x: number, y: number) => `${(x - it.x) * z} ${(y - it.y) * z}`;
      let body: React.ReactNode = null;
      if (it.kind === "rect" || it.kind === "ellipse") {
        const pad = it.stroke ? it.width / 2 : 0;
        const inner = { x: it.x + pad, y: it.y + pad, w: Math.max(0, it.w - 2 * pad), h: Math.max(0, it.h - 2 * pad) };
        const d =
          it.kind === "rect"
            ? `M ${local(inner.x, inner.y)} L ${local(inner.x + inner.w, inner.y)} L ${local(inner.x + inner.w, inner.y + inner.h)} L ${local(inner.x, inner.y + inner.h)} Z`
            : ellipsePath({ x: (inner.x - it.x) * z, y: (inner.y - it.y) * z, w: inner.w * z, h: inner.h * z });
        body = <path d={d} fill={it.fill ? toCss(it.fill) : "none"} stroke={it.stroke ? toCss(it.stroke) : "none"} strokeWidth={it.width * z} />;
      } else if (it.kind === "line" || it.kind === "arrow") {
        const { from, to } = lineEnds(it);
        const head = it.kind === "arrow" ? arrowHead(from, to, it.width) : null;
        body = (
          <>
            <path d={`M ${local(...from)} L ${local(...to)}`} stroke={toCss(it.color)} strokeWidth={it.width * z} strokeLinecap="round" />
            {head && <path d={`M ${local(...head[0])} L ${local(...head[1])} L ${local(...head[2])} Z`} fill={toCss(it.color)} />}
          </>
        );
      } else if (it.kind === "ink")
        body = it.strokes.map((st, i) => (
          <path
            key={i}
            d={smoothPath(st.map(([u, v]) => [u * it.w * z, v * it.h * z]))}
            fill="none"
            stroke={toCss(it.color)}
            strokeOpacity={it.opacity}
            strokeWidth={it.width * z}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ));
      return (
        <svg className={s.fill} aria-hidden>
          {body}
        </svg>
      );
    }
  }
}

const KIND_LABEL: Record<Item["kind"], string> = {
  text: "Text",
  rect: "Rectangle",
  ellipse: "Ellipse",
  line: "Line",
  arrow: "Arrow",
  ink: "Drawing",
  highlight: "Highlight",
  whiteout: "White-out",
  image: "Picture",
};
const labelOf = (it: Item) => (it.kind === "text" ? `Text: ${it.text.slice(0, 40) || "empty"}` : KIND_LABEL[it.kind]);

/** Placed items with undo, moving, deleting and text editing in place: the part Edit and Sign share. */
function useItems() {
  const [items, setItems] = useState<Item[]>([]);
  const [past, setPast] = useState<Item[][]>([]);
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const latest = useRef(items);
  latest.current = items;

  const remember = () => setPast((p) => [...p.slice(-60), latest.current]);
  const commit = (next: Item[]) => {
    remember();
    setItems(next);
    setDirty(true);
  };
  const add = (it: Item, edit = false) => {
    commit([...latest.current, it]);
    setSelected(it.id);
    if (edit) setEditing(it.id);
  };
  const update = (id: string, patch: Partial<Item>, record = true) => {
    const next = latest.current.map((it) => {
      if (it.id !== id) return it;
      const n = { ...it, ...patch } as Item;
      return n.kind === "text" ? { ...n, h: textHeight(n) } : n;
    });
    if (record) commit(next);
    else {
      setItems(next);
      setDirty(true);
    }
  };
  const remove = (id: string) => {
    commit(latest.current.filter((it) => it.id !== id));
    setSelected(null);
    setEditing(null);
  };
  const undo = () => {
    if (!past.length) return;
    setItems(past[past.length - 1]);
    setPast(past.slice(0, -1));
    setSelected(null);
    setEditing(null);
    setDirty(true);
  };
  const reset = () => {
    setItems([]);
    setPast([]);
    setDirty(false);
    setSelected(null);
    setEditing(null);
  };
  const change = (id: string, r: Rect, phase: "start" | "move" | "end") => {
    if (phase === "start") return remember();
    const next = latest.current.map((it) => {
      if (it.id !== id) return it;
      const n = { ...it, ...r } as Item;
      return n.kind === "text" ? { ...n, h: textHeight(n) } : n;
    });
    setItems(next);
    if (phase === "end") setDirty(true);
  };

  const render = (it: Item, z: number) => {
    if (it.kind === "text" && editing === it.id)
      return (
        <textarea
          className={s.textEdit}
          autoFocus
          aria-label="Text"
          value={it.text}
          style={{ color: toCss(it.color), fontFamily: FAMILY[it.font], fontWeight: it.bold ? 700 : 400, fontStyle: it.italic ? "italic" : "normal", fontSize: it.size * z, lineHeight: `${it.size * LINE_HEIGHT * z}px` }}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") (e.target as HTMLTextAreaElement).blur();
          }}
          onFocus={remember}
          onChange={(e) => update(it.id, { text: e.target.value }, false)}
          onBlur={() => {
            setEditing(null);
            if (!latest.current.find((x) => x.id === it.id && x.kind === "text" && x.text.trim())) {
              setItems(latest.current.filter((x) => x.id !== it.id));
              setSelected(null);
            }
          }}
        />
      );
    return <ItemView it={it} z={z} />;
  };

  return { items, setItems, past, dirty, setDirty, selected, setSelected, editing, setEditing, add, update, remove, undo, reset, change, render, commit };
}

const newText = (page: number, x: number, y: number, style: Pick<TextItem, "font" | "bold" | "italic" | "size" | "color">, text = ""): TextItem => {
  const t: TextItem = { kind: "text", id: uid(), page, x, y, w: 220, h: 0, text, ...style };
  return { ...t, h: textHeight({ ...t, text: text || " " }) };
};

/** The page the editor is on and its seen size, reset when the file changes. */
function usePageState(file: File | null) {
  const [page, setPage] = useState(0);
  const [size, setSize] = useState<Size>({ width: 595, height: 842 });
  useEffect(() => setPage(0), [file]);
  return { page, setPage, size, setSize };
}

// ---------------------------------------------------------------------------------------------------------
// Edit PDF

type EditTool = "select" | "text" | "ink" | "highlight" | "rect" | "ellipse" | "line" | "arrow" | "whiteout";
const EDIT_TOOLS: { id: EditTool; label: string; hint: string }[] = [
  { id: "select", label: "Select", hint: "Click a mark to select it, drag to move it, and pull a corner to resize. Double-click text to change it." },
  { id: "text", label: "Text", hint: "Click where the text should go, then type." },
  { id: "ink", label: "Draw", hint: "Draw with your mouse, finger or pen." },
  { id: "highlight", label: "Highlight", hint: "Drag over the words to highlight." },
  { id: "rect", label: "Box", hint: "Drag to draw a box." },
  { id: "ellipse", label: "Circle", hint: "Drag to draw a circle or oval." },
  { id: "line", label: "Line", hint: "Drag to draw a line." },
  { id: "arrow", label: "Arrow", hint: "Drag from where the arrow starts to where it points." },
  { id: "whiteout", label: "White-out", hint: "Drag over something to cover it with white. It is only covered: the text underneath can still be copied. To remove it for good, use Redact PDF." },
];

export function EditPdf() {
  const ed = useItems();
  const { file, choose, recent } = useWorkingPdf(ed.dirty);
  const { doc, failed } = usePdfDoc(file);
  const { page, setPage, size, setSize } = usePageState(file);
  const [tool, setTool] = useState<EditTool>("select");
  const [colour, setColour] = useState<Rgb>([0, 0, 0]);
  const [marker, setMarker] = useState<Rgb>(MARKER[0].c);
  const [width, setWidth] = useState(2);
  const [filled, setFilled] = useState(false);
  const [font, setFont] = useState<{ font: FontName; bold: boolean; italic: boolean; size: number }>({ font: "helvetica", bold: false, italic: false, size: 14 });
  const picture = useRef<HTMLInputElement>(null);
  const { busy, status, setStatus, run } = useRunner();
  useLeaveGuard(ed.dirty);
  useEffect(() => {
    ed.reset();
    setStatus("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- start over for each PDF
  }, [file]);

  const sel = ed.items.find((it) => it.id === ed.selected) ?? null;
  // The style controls change the selected mark, or set how the next one is made.
  const showKind: Item["kind"] | EditTool = sel?.kind ?? tool;
  const curColour = sel && "color" in sel ? sel.color : sel && "stroke" in sel ? sel.stroke ?? colour : showKind === "highlight" ? marker : colour;
  const setCol = (c: Rgb) => {
    if (sel?.kind === "rect" || sel?.kind === "ellipse") ed.update(sel.id, { stroke: c, fill: sel.fill ? c : null } as Partial<Item>);
    else if (sel && "color" in sel) ed.update(sel.id, { color: c } as Partial<Item>);
    else if (showKind === "highlight") setMarker(c);
    else setColour(c);
  };
  const curWidth = sel && "width" in sel ? sel.width : width;
  const setW = (w: number) => (sel && "width" in sel ? ed.update(sel.id, { width: w } as Partial<Item>) : setWidth(w));
  const curFont = sel?.kind === "text" ? { font: sel.font, bold: sel.bold, italic: sel.italic, size: sel.size } : font;
  const setF = (p: Partial<typeof font>) => (sel?.kind === "text" ? ed.update(sel.id, p as Partial<Item>) : setFont({ ...font, ...p }));
  const curFilled = sel?.kind === "rect" || sel?.kind === "ellipse" ? !!sel.fill : filled;
  const setFill = (f: boolean) => (sel?.kind === "rect" || sel?.kind === "ellipse" ? ed.update(sel.id, { fill: f ? sel.stroke ?? colour : null } as Partial<Item>) : setFilled(f));

  const made = (it: Item) => {
    ed.add(it);
    if (tool !== "ink" && tool !== "highlight") setTool("select");
  };
  const draw: Draw | null = !doc
    ? null
    : tool === "text"
      ? {
          mode: "point",
          onDone: ([x, y]) => {
            ed.add(newText(page, Math.min(x, size.width - 40), Math.min(y, size.height - font.size), { ...font, color: colour }), true);
            setTool("select");
          },
        }
      : tool === "ink"
        ? {
            mode: "ink",
            color: toCss(colour),
            width,
            opacity: 1,
            onDone: (pts) => {
              const pad = width / 2 + 1;
              const xs = pts.map((p) => p[0]);
              const ys = pts.map((p) => p[1]);
              const x = Math.min(...xs) - pad;
              const y = Math.min(...ys) - pad;
              const w = Math.max(1, Math.max(...xs) - Math.min(...xs) + 2 * pad);
              const h = Math.max(1, Math.max(...ys) - Math.min(...ys) + 2 * pad);
              ed.add({ kind: "ink", id: uid(), page, x, y, w, h, strokes: [pts.map(([px, py]) => [(px - x) / w, (py - y) / h] as [number, number])], color: colour, width, opacity: 1 });
            },
          }
        : tool === "select"
          ? null
          : {
              mode: "box",
              onDone: (r: Rect, from: Pt, to: Pt) => {
                const tiny = r.w < 4 && r.h < 4;
                const box = tiny ? { x: from[0], y: from[1], w: tool === "highlight" ? 120 : 100, h: tool === "highlight" ? 16 : tool === "line" || tool === "arrow" ? 0 : 70 } : r;
                const base = { id: uid(), page, ...box };
                if (tool === "rect" || tool === "ellipse") made({ ...base, kind: tool, stroke: colour, fill: filled ? colour : null, width });
                else if (tool === "line" || tool === "arrow")
                  made({ ...base, w: Math.max(1, box.w), h: Math.max(1, box.h), kind: tool, rising: (to[0] - from[0]) * (to[1] - from[1]) < 0, reverse: from[0] > to[0], color: colour, width });
                else if (tool === "highlight") made({ ...base, kind: "highlight", color: marker });
                else if (tool === "whiteout") made({ ...base, kind: "whiteout", color: [1, 1, 1] });
              },
            };

  const addPicture = (f: File) =>
    run("Adding the picture…", async () => {
      const img = await readImageFile(f);
      const w = Math.min(200, size.width * 0.6);
      const h = (w * img.h) / img.w;
      made({ kind: "image", id: uid(), page, x: (size.width - w) / 2, y: (size.height - h) / 2, w, h, src: img.src });
      return "Picture added. Drag it into place and pull a corner to resize it.";
    });

  const save = () =>
    run("Saving…", async () => {
      const { blob, swapped } = await applyItems(file!, ed.items);
      if (!downloadBlob(blob, `${baseName(file!)}-edited.pdf`)) return "Download cancelled.";
      ed.setDirty(false);
      return swapped ? "Saved. Some characters the built-in PDF fonts can’t show were printed as “?”." : "Saved with your changes.";
    });

  return (
    <div
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          ed.undo();
        }
      }}
    >
      <ToolHead title="Edit PDF">
        <ChangeButton file={file} dirty={ed.dirty} what="unsaved changes" onChange={() => (ed.reset(), choose(null))} />
        {file && (
          <button className="btn" disabled={!ed.past.length} onClick={ed.undo}>
            Undo
          </button>
        )}
        <button className="btn primary" disabled={busy || !file || !ed.items.length} onClick={save}>
          Save PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        {!file ? (
          <PickPdf file={file} setFile={choose} recent={recent} hint="Then add text, drawings, shapes and pictures on its pages." />
        ) : failed ? (
          <p className="warn">That PDF can’t be opened. It may be damaged or locked with a password.</p>
        ) : (
          <>
            <div className={s.tools} role="toolbar" aria-label="Tools">
              {EDIT_TOOLS.map((t) => (
                <button key={t.id} className={s.tool} aria-pressed={tool === t.id} onClick={() => (setTool(t.id), ed.setSelected(null))}>
                  {t.label}
                </button>
              ))}
              <button className={s.tool} onClick={() => picture.current?.click()}>
                <Icon name="image" /> Picture
              </button>
              <input
                ref={picture}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f && isImage(f)) addPicture(f);
                }}
              />
            </div>

            {(showKind !== "select" || sel) && showKind !== "image" && (
              <div className={s.style}>
                {showKind !== "whiteout" && (
                  <ColourPick label="Colour" value={curColour} onPick={setCol} colours={showKind === "highlight" ? MARKER : INK} />
                )}
                {(showKind === "ink" || showKind === "rect" || showKind === "ellipse" || showKind === "line" || showKind === "arrow") && (
                  <label className="ctl inline">
                    Thickness
                    <input type="range" min={0.5} max={12} step={0.5} value={curWidth} onChange={(e) => setW(Number(e.target.value))} />
                  </label>
                )}
                {(showKind === "rect" || showKind === "ellipse") && (
                  <label className="ctl check">
                    <input type="checkbox" checked={curFilled} onChange={(e) => setFill(e.target.checked)} />
                    Filled
                  </label>
                )}
                {showKind === "text" && (
                  <>
                    <select aria-label="Font" value={curFont.font} onChange={(e) => setF({ font: e.target.value as FontName })}>
                      {(Object.keys(FAMILY) as FontName[]).map((f) => (
                        <option key={f} value={f}>
                          {FONT_LABEL[f]}
                        </option>
                      ))}
                    </select>
                    <label className="ctl inline">
                      Size
                      <input type="number" min={4} max={144} value={curFont.size} onChange={(e) => setF({ size: Math.min(144, Math.max(4, Number(e.target.value) || 12)) })} />
                    </label>
                    <label className="ctl check">
                      <input type="checkbox" checked={curFont.bold} onChange={(e) => setF({ bold: e.target.checked })} />
                      Bold
                    </label>
                    <label className="ctl check">
                      <input type="checkbox" checked={curFont.italic} onChange={(e) => setF({ italic: e.target.checked })} />
                      Italic
                    </label>
                  </>
                )}
              </div>
            )}

            {doc && (
              <PageEditor
                doc={doc}
                page={page}
                onPage={(n) => (setPage(n), ed.setSelected(null))}
                items={ed.items}
                selected={ed.selected}
                onSelect={(id) => (ed.setSelected(id), id !== ed.editing && ed.setEditing(null))}
                renderItem={(it, z) => ed.render(it, z)}
                onChange={ed.change}
                onDelete={ed.remove}
                onOpen={(id) => ed.items.find((x) => x.id === id)?.kind === "text" && ed.setEditing(id)}
                keepRatio={(it) => it.kind === "image"}
                labelOf={labelOf}
                draw={draw}
                onSize={setSize}
                extraBar={
                  sel && (
                    <button className="btn small" onClick={() => ed.remove(sel.id)}>
                      <Icon name="trash" /> Delete
                    </button>
                  )
                }
              />
            )}
            <p className={s.hint}>
              {EDIT_TOOLS.find((t) => t.id === tool)!.hint} Arrow keys nudge the selected mark; Delete removes it.
            </p>
            <p className="muted">Text uses the fonts built into every PDF, so letters outside Western European languages print as “?”.</p>
          </>
        )}
      </div>
      <Status text={status} busy={busy} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Sign PDF

const SIG_KEY = SIGNATURE_KEY;
const SIG_FONTS = ["cedarville", "homemade", "zeyada", "nothing", "reenie", "caveat", "cedric"];
type Sig = { src: string; w: number; h: number };

function SignaturePad({ colour, onDone }: { colour: string; onDone: (sig: Sig | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number; t: number; w: number; mx: number; my: number } | null>(null);
  const [empty, setEmpty] = useState(true);
  const scale = useRef(2);

  useEffect(() => {
    const c = ref.current!;
    const fit = () => {
      scale.current = Math.min(3, (window.devicePixelRatio || 1) * 1.5);
      c.width = Math.round(c.clientWidth * scale.current);
      c.height = Math.round(c.clientHeight * scale.current);
      setEmpty(true);
    };
    fit();
  }, []);

  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) * scale.current, y: (e.clientY - r.top) * scale.current };
  };
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    ref.current!.setPointerCapture(e.pointerId);
    const p = at(e);
    last.current = { ...p, t: e.timeStamp, w: 2.6 * scale.current, mx: p.x, my: p.y };
    const g = ref.current!.getContext("2d")!;
    g.fillStyle = colour;
    g.beginPath();
    g.arc(p.x, p.y, 1.3 * scale.current, 0, Math.PI * 2);
    g.fill();
    setEmpty(false);
  };
  const move = (e: React.PointerEvent) => {
    const l = last.current;
    if (!l) return;
    const p = at(e);
    const dist = Math.hypot(p.x - l.x, p.y - l.y);
    if (dist < 1.5) return;
    // Faster strokes come out thinner, as with a real pen; the width eases so it doesn't jump.
    const speed = dist / scale.current / Math.max(1, e.timeStamp - l.t);
    const target = Math.min(3.6, Math.max(1.2, 3.6 - speed * 1.4)) * scale.current;
    const w = l.w * 0.7 + target * 0.3;
    const mx = (l.x + p.x) / 2;
    const my = (l.y + p.y) / 2;
    const g = ref.current!.getContext("2d")!;
    g.strokeStyle = colour;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(l.mx, l.my);
    g.quadraticCurveTo(l.x, l.y, mx, my);
    g.stroke();
    last.current = { ...p, t: e.timeStamp, w, mx, my };
  };
  const up = () => {
    if (!last.current) return;
    last.current = null;
    onDone(trimmed(ref.current!));
  };
  const clear = () => {
    const c = ref.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
    onDone(null);
  };
  return (
    <div className={s.sigTabs}>
      <canvas ref={ref} className={s.pad} aria-label="Signature pad: draw your signature here" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      <div className="row">
        <span className="muted">{empty ? "Sign above with your mouse, finger or pen." : "Not happy with it? Clear and try again."}</span>
        <button className="btn small" disabled={empty} onClick={clear}>
          Clear
        </button>
      </div>
    </div>
  );
}

async function typedSignature(text: string, family: string, scale: number, colour: string): Promise<Sig | null> {
  const px = Math.round(110 * scale);
  const font = `${px}px ${family}`;
  try {
    await document.fonts.load(font, text);
  } catch {
    // drawn with whatever the browser has
  }
  const c = document.createElement("canvas");
  const g = c.getContext("2d")!;
  g.font = font;
  c.width = Math.ceil(g.measureText(text).width + px);
  c.height = Math.ceil(px * 1.8);
  g.font = font;
  g.fillStyle = colour;
  g.textBaseline = "middle";
  g.fillText(text, px / 2, c.height / 2);
  return trimmed(c, 10);
}

/** A photo or scan of a signature with the paper made see-through: light pixels fade out, ink stays. */
async function cleanedSignature(f: File): Promise<Sig | null> {
  const bmp = await createImageBitmap(f);
  const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const g = c.getContext("2d")!;
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  // The paper's brightness is taken from the brighter part of the picture, so grey photos work too.
  const lums: number[] = [];
  for (let i = 0; i < d.length; i += 4 * 97) lums.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
  lums.sort((a, b) => a - b);
  const paper = lums[Math.floor(lums.length * 0.75)] ?? 235;
  const hi = paper - 18;
  const lo = Math.max(0, paper - 90);
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const a = Math.min(1, Math.max(0, (hi - l) / (hi - lo)));
    d[i + 3] = Math.round(d[i + 3] * a);
  }
  g.putImageData(img, 0, 0);
  return trimmed(c, 8);
}

const today = () => new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

export function SignPdf() {
  const ed = useItems();
  const { file, choose, recent } = useWorkingPdf(ed.dirty);
  const { doc, failed } = usePdfDoc(file);
  const { page, setPage, size, setSize } = usePageState(file);
  const [how, setHow] = useState<"draw" | "type" | "upload">("draw");
  const [blue, setBlue] = useState(false);
  const [sig, setSig] = useState<Sig | null>(null);
  const [name, setName] = useState("");
  const [fontId, setFontId] = useState(SIG_FONTS[0]);
  const [remember, setRemember] = useState(false);
  const [saved, setSaved] = useState<Sig | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const { busy, status, setStatus, run } = useRunner();
  const colour = blue ? "#1b3f9e" : "#111111";
  const fonts = HAND_FONTS.filter((f) => SIG_FONTS.includes(f.id));
  useLeaveGuard(ed.dirty);
  useEffect(() => {
    ed.reset();
    setStatus("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- start over for each PDF
  }, [file]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SIG_KEY);
      if (raw) {
        const v = JSON.parse(raw) as Sig;
        if (v?.src?.startsWith("data:image/png")) setSaved(v);
      }
    } catch {
      // nothing saved, or storage blocked
    }
  }, []);

  // A typed signature is redrawn whenever the name, font or ink changes.
  useEffect(() => {
    if (how !== "type") return;
    const f = fonts.find((x) => x.id === fontId);
    if (!name.trim() || !f) return setSig(null);
    let alive = true;
    typedSignature(name.trim(), f.family, f.scale, colour).then((v) => alive && setSig(v));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fonts is derived from a constant list
  }, [how, name, fontId, colour]);

  const keep = (v: Sig | null, on: boolean) => {
    try {
      if (on && v) {
        localStorage.setItem(SIG_KEY, JSON.stringify(v));
        setSaved(v);
      } else if (!on) {
        localStorage.removeItem(SIG_KEY);
        setSaved(null);
      }
    } catch {
      setStatus("This browser won’t store the signature, so it will need making again next time.", true);
    }
  };

  const centre = (w: number, h: number) => ({ x: (size.width - w) / 2, y: (size.height - h) / 2 });
  const place = (v: Sig) => {
    const w = Math.min(170, size.width * 0.4);
    const h = (w * v.h) / v.w;
    ed.add({ kind: "image", id: uid(), page, ...centre(w, h), w, h, src: v.src });
    if (remember) keep(v, true);
    setStatus("Signature placed. Drag it where it belongs and pull a corner to resize it.");
  };
  const placeText = (text: string, edit = false) => {
    const t = newText(page, 0, 0, { font: "helvetica", bold: false, italic: false, size: 12, color: blue ? [0.1, 0.25, 0.62] : [0, 0, 0] }, text);
    const w = Math.max(60, measureFor(t)(text || "Text") + 8);
    const at = centre(w, t.h);
    ed.add({ ...t, w, x: at.x, y: at.y + 40 }, edit);
  };
  const sel = ed.items.find((it) => it.id === ed.selected) ?? null;
  const copyToAll = () => {
    if (!sel || !doc) return;
    const copies: Item[] = [];
    for (let p = 0; p < doc.numPages; p++) if (p !== sel.page) copies.push({ ...sel, id: uid(), page: p });
    ed.commit([...ed.items, ...copies]);
    setStatus(`Copied to the other ${copies.length} page${copies.length === 1 ? "" : "s"}, in the same spot.`);
  };

  const save = () =>
    run("Saving…", async () => {
      const { blob, swapped } = await applyItems(file!, ed.items);
      if (!downloadBlob(blob, `${baseName(file!)}-signed.pdf`)) return "Download cancelled.";
      ed.setDirty(false);
      return swapped ? "Saved. Some characters the built-in PDF fonts can’t show were printed as “?”." : "Saved the signed PDF.";
    });

  return (
    <>
      <ToolHead title="Sign PDF">
        <ChangeButton file={file} dirty={ed.dirty} what="placed signature" onChange={() => (ed.reset(), choose(null))} />
        {file && (
          <button className="btn" disabled={!ed.past.length} onClick={ed.undo}>
            Undo
          </button>
        )}
        <button className="btn primary" disabled={busy || !file || !ed.items.length} onClick={save}>
          Save signed PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={choose} recent={recent} hint="Then make your signature and put it on the page." />
        {failed && <p className="warn">That PDF can’t be opened. It may be damaged or locked with a password.</p>}

        <div className="row">
          <div className="seg" role="group" aria-label="How to sign">
            <button aria-pressed={how === "draw"} onClick={() => (setHow("draw"), setSig(null))}>
              Draw
            </button>
            <button aria-pressed={how === "type"} onClick={() => setHow("type")}>
              Type
            </button>
            <button aria-pressed={how === "upload"} onClick={() => (setHow("upload"), setSig(null))}>
              Upload
            </button>
          </div>
          <div className="seg" role="group" aria-label="Ink">
            <button aria-pressed={!blue} onClick={() => (setBlue(false), how === "draw" && setSig(null))}>
              Black ink
            </button>
            <button aria-pressed={blue} onClick={() => (setBlue(true), how === "draw" && setSig(null))}>
              Blue ink
            </button>
          </div>
        </div>

        {how === "draw" && <SignaturePad key={colour} colour={colour} onDone={setSig} />}
        {how === "type" && (
          <div className={s.sigTabs}>
            <label className="ctl wide">
              Your name
              <input type="text" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Type your name" />
            </label>
            <div className={s.typed} role="group" aria-label="Signature style">
              {fonts.map((f) => (
                <button key={f.id} className={s.typedChoice} aria-pressed={fontId === f.id} style={{ fontFamily: f.family, fontSize: 30 * f.scale, color: colour }} onClick={() => setFontId(f.id)}>
                  {name.trim() || "Your name"}
                </button>
              ))}
            </div>
          </div>
        )}
        {how === "upload" && (
          <div className="row">
            <button className="btn" onClick={() => upload.current?.click()}>
              <Icon name="upload" /> Choose a photo of your signature
            </button>
            <span className="muted">Sign on white paper. The paper is made see-through.</span>
            <input
              ref={upload}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f && isImage(f))
                  run("Cleaning up the picture…", async () => {
                    const v = await cleanedSignature(f);
                    setSig(v);
                    return v ? "" : { error: "No signature could be found in that picture." };
                  });
              }}
            />
          </div>
        )}

        <div className={s.sigPreview}>
          {sig && <img src={sig.src} alt="Your signature" />}
          {saved && !sig && <img src={saved.src} alt="Your saved signature" />}
          {/* Placing needs an open PDF, so these only appear once there is one. */}
          {doc ? (
            <div className="row">
              <button className="btn primary" disabled={!(sig ?? saved)} onClick={() => place((sig ?? saved)!)}>
                Put signature on page {page + 1}
              </button>
              <button className="btn" onClick={() => placeText(name.trim() || "Your name", !name.trim())}>
                Add name
              </button>
              <button className="btn" onClick={() => placeText(today())}>
                Add date
              </button>
              <button className="btn" onClick={() => placeText("", true)}>
                Add text
              </button>
            </div>
          ) : (
            <p className="muted">Once your PDF is open, you can put the signature, your name, the date or any text on its pages.</p>
          )}
        </div>
        <label className="ctl check">
          <input
            type="checkbox"
            checked={remember || (!!saved && !sig)}
            onChange={(e) => {
              setRemember(e.target.checked);
              keep(sig ?? saved, e.target.checked);
            }}
          />
          Remember my signature in this browser (you can delete it in Your data)
        </label>

        {doc && (
          <PageEditor
            doc={doc}
            page={page}
            onPage={(n) => (setPage(n), ed.setSelected(null))}
            items={ed.items}
            selected={ed.selected}
            onSelect={(id) => (ed.setSelected(id), id !== ed.editing && ed.setEditing(null))}
            renderItem={(it, z) => ed.render(it, z)}
            onChange={ed.change}
            onDelete={ed.remove}
            onOpen={(id) => ed.items.find((x) => x.id === id)?.kind === "text" && ed.setEditing(id)}
            keepRatio={(it) => it.kind === "image"}
            labelOf={(it) => (it.kind === "image" ? "Signature" : labelOf(it))}
            onSize={setSize}
            extraBar={
              sel && (
                <>
                  <button className="btn small" onClick={copyToAll} disabled={doc.numPages < 2}>
                    Copy to every page
                  </button>
                  <button className="btn small" onClick={() => ed.remove(sel.id)}>
                    <Icon name="trash" /> Delete
                  </button>
                </>
              )
            }
          />
        )}
        <p className="muted">
          This adds a visible signature, like signing on paper. It isn’t a certificate-based digital signature, so it doesn’t prove who signed or lock the file against changes.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Redact PDF

type MarkBox = Placed;

export function RedactPdf() {
  const [marks, setMarks] = useState<MarkBox[]>([]);
  const [result, setResult] = useState<Blob | null>(null);
  const dirty = marks.length > 0 || !!result;
  const { file, choose, recent } = useWorkingPdf(dirty);
  const { doc, failed } = usePdfDoc(file);
  const { doc: shown } = usePdfDoc(result);
  const { page, setPage } = usePageState(file);
  const [resultPage, setResultPage] = useState(0);
  const [drawing, setDrawing] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(true);
  const { busy, status, setStatus, run } = useRunner();
  useLeaveGuard(dirty);
  useEffect(() => {
    setMarks([]);
    setResult(null);
    setStatus("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- start over for each PDF
  }, [file]);

  const pagesMarked = new Set(marks.map((m) => m.page)).size;
  const markAll = () =>
    run("Searching…", async () => {
      if (!doc) return;
      const found: MarkBox[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const pg = await doc.getPage(p);
        const vp = pg.getViewport({ scale: 1 });
        const { items } = await pg.getTextContent();
        const runs = items.filter((it): it is typeof it & TextRun => "str" in it) as unknown as TextRun[];
        for (const r of findText(runs, query, (x, y) => vp.convertToViewportPoint(x, y) as [number, number], { caseSensitive, wholeWord }))
          found.push({ id: uid(), page: p - 1, x: r.x - 1, y: r.y - 1, w: r.w + 2, h: r.h + 2 });
        pg.cleanup();
      }
      const fresh = found.filter((f) => !marks.some((m) => m.page === f.page && Math.abs(m.x - f.x) < 1 && Math.abs(m.y - f.y) < 1 && Math.abs(m.w - f.w) < 1));
      setMarks([...marks, ...fresh]);
      if (!found.length) return { error: `“${query.trim()}” wasn’t found. If the PDF is a scan, its words are pictures: draw boxes over them instead.` };
      const pages = new Set(found.map((f) => f.page + 1));
      if (fresh.length && !pages.has(page + 1)) setPage([...pages][0] - 1);
      return `Marked ${fresh.length} match${fresh.length === 1 ? "" : "es"} on ${pages.size} page${pages.size === 1 ? "" : "s"}. Check each one before you save.`;
    });

  const make = () =>
    run("Redacting…", async () => {
      const out = await redactPdf(file!, marks, { onPage: (d, t) => setStatus(`Redacting page ${d} of ${t}…`) });
      setResult(out);
      setResultPage(marks[0]?.page ?? 0);
      return "Here is the redacted copy. Look through it, then save it.";
    });

  const save = () => {
    if (!downloadBlob(result!, `${baseName(file!)}-redacted.pdf`)) return setStatus("Download cancelled.");
    setMarks([]);
    setResult(null);
    setStatus("Saved the redacted PDF. Keep the original somewhere safe, or delete it, as you need.");
  };

  return (
    <>
      <ToolHead title="Redact PDF">
        <ChangeButton file={file} dirty={dirty} what="redaction marks" onChange={() => (setMarks([]), setResult(null), choose(null))} />
        {result ? (
          <>
            <button className="btn" onClick={() => setResult(null)}>
              Back to the marks
            </button>
            <button className="btn primary" onClick={save}>
              Save PDF
            </button>
          </>
        ) : (
          <button className="btn primary" disabled={busy || !file || !marks.length} onClick={make}>
            {marks.length ? `Redact ${marks.length} area${marks.length === 1 ? "" : "s"}` : "Redact"}
          </button>
        )}
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={choose} recent={recent} hint="Then mark the words and areas to black out." />
        {failed && <p className="warn">That PDF can’t be opened. It may be damaged or locked with a password.</p>}

        {result && shown ? (
          <>
            <p className="muted">This is the result. Black boxes now replace what was under them.</p>
            <PageEditor doc={shown} page={resultPage} onPage={setResultPage} items={[]} selected={null} onSelect={() => {}} renderItem={() => null} />
          </>
        ) : (
          doc && (
            <>
              <div className={s.search}>
                <label className="ctl">
                  Find words to black out
                  <input type="text" value={query} placeholder="e.g. a name, account number or email" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && query.trim() && markAll()} />
                </label>
                <label className="ctl check">
                  <input type="checkbox" checked={wholeWord} onChange={(e) => setWholeWord(e.target.checked)} />
                  Whole words
                </label>
                <label className="ctl check">
                  <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} />
                  Match capitals
                </label>
                <button className="btn" disabled={busy || !query.trim()} onClick={markAll}>
                  Mark all
                </button>
              </div>
              <div className="row">
                <div className="seg" role="group" aria-label="Mode">
                  <button aria-pressed={drawing} onClick={() => setDrawing(true)}>
                    Draw boxes
                  </button>
                  <button aria-pressed={!drawing} onClick={() => setDrawing(false)}>
                    Move and resize
                  </button>
                </div>
                <span className="muted">
                  {marks.length ? `${marks.length} area${marks.length === 1 ? "" : "s"} on ${pagesMarked} page${pagesMarked === 1 ? "" : "s"}` : "Nothing marked yet."}
                </span>
                {marks.length > 0 && (
                  <button className="btn small" onClick={() => (setMarks([]), setSelected(null))}>
                    Clear all
                  </button>
                )}
              </div>
              <PageEditor
                doc={doc}
                page={page}
                onPage={(n) => (setPage(n), setSelected(null))}
                items={marks}
                selected={selected}
                onSelect={setSelected}
                renderItem={() => <span className={s.redactBox} />}
                onChange={(id, r, phase) => phase !== "start" && setMarks((ms) => ms.map((m) => (m.id === id ? { ...m, ...r } : m)))}
                onDelete={(id) => (setMarks((ms) => ms.filter((m) => m.id !== id)), setSelected(null))}
                labelOf={() => "Area to black out"}
                draw={drawing ? { mode: "box", onDone: (r) => r.w > 3 && r.h > 3 && setMarks((ms) => [...ms, { id: uid(), page, ...r }]) } : null}
                extraBar={
                  selected && (
                    <button className="btn small" onClick={() => (setMarks((ms) => ms.filter((m) => m.id !== selected)), setSelected(null))}>
                      <Icon name="trash" /> Remove box
                    </button>
                  )
                }
              />
            </>
          )
        )}
        <p className="muted">
          Pages with black boxes are turned into pictures, so what’s under the boxes is removed for good, and text on those pages can no longer be selected. Other pages stay as they are. Bookmarks, the file name and document properties aren’t changed, so check those too.
        </p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Crop PDF

const MM = 72 / 25.4;
const ZERO: Margins = { top: 0, right: 0, bottom: 0, left: 0 };

export function CropPdf() {
  const { file, setFile, recent } = useOnePdf();
  const { doc, failed } = usePdfDoc(file);
  const { page, setPage, size, setSize } = usePageState(file);
  const [m, setM] = useState<Margins>(ZERO);
  const [every, setEvery] = useState(true);
  const [trim, setTrim] = useState(false);
  const { busy, status, setStatus, run } = useRunner();
  useEffect(() => setM(ZERO), [file]);

  const r = cropRect(size, m);
  const crop: Placed = { id: "crop", page, ...r };
  const fromRect = (x: Rect) => setM({ top: x.y, left: x.x, right: size.width - x.x - x.w, bottom: size.height - x.y - x.h });
  const sides: (keyof Margins)[] = ["top", "right", "bottom", "left"];
  const changed = sides.some((k) => m[k] > 0.1);

  const go = () =>
    run("Cropping…", async () => {
      const out = await cropPdf(file!, m, every ? undefined : [page], trim);
      if (!downloadBlob(out, `${baseName(file!)}-cropped.pdf`)) return "Download cancelled.";
      return every ? "Cropped every page." : `Cropped page ${page + 1}.`;
    });

  return (
    <>
      <ToolHead title="Crop PDF">
        {file && (
          <button className="btn" onClick={() => (setFile(null), setStatus(""))}>
            Choose another PDF
          </button>
        )}
        {file && (
          <button className="btn" disabled={!changed} onClick={() => setM(ZERO)}>
            Reset
          </button>
        )}
        <button className="btn primary" disabled={busy || !file || !changed} onClick={go}>
          Crop PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then drag the edges of the box to the part you want to keep." />
        {failed && <p className="warn">That PDF can’t be opened. It may be damaged or locked with a password.</p>}
        {doc && (
          <>
            <div className={s.margins}>
              {sides.map((k) => (
                <label key={k} className="ctl">
                  {k[0].toUpperCase() + k.slice(1)} (mm)
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={Math.round((m[k] / MM) * 10) / 10}
                    onChange={(e) => setM({ ...m, [k]: Math.max(0, (Number(e.target.value) || 0) * MM) })}
                  />
                </label>
              ))}
            </div>
            <div className="row">
              <div className="seg" role="group" aria-label="Pages to crop">
                <button aria-pressed={every} onClick={() => setEvery(true)}>
                  Every page
                </button>
                <button aria-pressed={!every} onClick={() => setEvery(false)}>
                  Only page {page + 1}
                </button>
              </div>
              <label className="ctl check">
                <input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} />
                Remove the cut parts for good
              </label>
            </div>
            <PageEditor
              doc={doc}
              page={page}
              onPage={setPage}
              items={[crop]}
              selected="crop"
              onSelect={() => {}}
              renderItem={() => <span className={s.cropBox} />}
              onChange={(_, x, phase) => phase !== "start" && fromRect(x)}
              labelOf={() => "Area to keep. Arrow keys move it; Alt and arrow keys resize it."}
              onSize={setSize}
              overlay={(z, sz) => (
                <>
                  <span className={s.shade} style={{ left: 0, top: 0, width: sz.width * z, height: r.y * z }} />
                  <span className={s.shade} style={{ left: 0, top: (r.y + r.h) * z, width: sz.width * z, height: (sz.height - r.y - r.h) * z }} />
                  <span className={s.shade} style={{ left: 0, top: r.y * z, width: r.x * z, height: r.h * z }} />
                  <span className={s.shade} style={{ left: (r.x + r.w) * z, top: r.y * z, width: (sz.width - r.x - r.w) * z, height: r.h * z }} />
                </>
              )}
            />
            <p className="muted">
              {trim
                ? "The page itself is made smaller, so the cut parts are gone from view in every program."
                : "The cut parts are hidden, not deleted, so someone with a PDF editor could bring them back. Tick “Remove the cut parts for good” to shrink the page itself."}{" "}
              With every page chosen, the same margins are cut from each one.
            </p>
          </>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------
// PDF Forms

type Added = NewField & { id: string };

export function PdfForms() {
  const [fields, setFields] = useState<FieldInfo[] | null>(null);
  const [values, setValues] = useState<Record<string, FieldInfo["value"]>>({});
  const [added, setAdded] = useState<Added[]>([]);
  const changedNames = fields ? fields.filter((f) => JSON.stringify(values[f.name]) !== JSON.stringify(f.value)).map((f) => f.name) : [];
  const dirty = changedNames.length > 0 || added.length > 0;
  const { file, choose, recent } = useWorkingPdf(dirty);
  const { doc, failed } = usePdfDoc(file);
  const { page, setPage, size, setSize } = usePageState(file);
  const [active, setActive] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [flatten, setFlatten] = useState(false);
  const { busy, status, setStatus, run } = useRunner();
  useLeaveGuard(dirty);

  useEffect(() => {
    setFields(null);
    setValues({});
    setAdded([]);
    setActive(null);
    if (!file) return;
    let stale = false;
    run("Reading the form…", async () => {
      const f = await readFields(file);
      if (stale) return;
      setFields(f);
      setValues(Object.fromEntries(f.map((x) => [x.name, x.value])));
      return f.length ? `${f.length} field${f.length === 1 ? "" : "s"}. Fill them in, then save.` : "";
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new file should re-read
  }, [file]);

  const focusField = (f: FieldInfo) => {
    setActive(f.name);
    const w = f.widgets[0];
    if (w && w.page !== page) setPage(w.page);
  };
  const addField = (kind: "text" | "checkbox") => {
    const w = kind === "text" ? 160 : 14;
    const h = kind === "text" ? 22 : 14;
    const n = added.filter((a) => a.kind === kind).length + 1;
    const f: Added = { id: uid(), kind, name: kind === "text" ? `Text ${n}` : `Tick ${n}`, page, x: (size.width - w) / 2, y: (size.height - h) / 2, w, h };
    setAdded([...added, f]);
    setSelected(f.id);
    setStatus("New field placed in the middle of the page. Drag it into place and resize it.");
  };
  const save = () =>
    run("Saving…", async () => {
      const changed = Object.fromEntries(changedNames.map((n) => [n, values[n]]));
      const { blob, skipped } = await fillForm(file!, changed, added, flatten);
      if (!downloadBlob(blob, `${baseName(file!)}-${flatten ? "filled-flat" : "filled"}.pdf`)) return "Download cancelled.";
      setFields(fields!.map((f) => ({ ...f, value: skipped.includes(f.name) ? f.value : values[f.name] })));
      setAdded([]);
      if (skipped.length) return { error: `Saved, but these fields were left as they were because their text has letters the form’s font can’t show: ${skipped.join(", ")}.` };
      return flatten ? "Saved. The answers are now part of the pages and can’t be changed." : "Saved the filled-in form.";
    });

  const set = (name: string, v: FieldInfo["value"]) => setValues({ ...values, [name]: v });
  const fillable = fields?.filter((f) => f.kind !== "button" && f.kind !== "signature") ?? [];

  return (
    <>
      <ToolHead title="PDF forms">
        <ChangeButton file={file} dirty={dirty} what="answers" onChange={() => (setAdded([]), setFields(null), choose(null))} />
        <button className="btn primary" disabled={busy || !file || (!dirty && !flatten)} onClick={save}>
          Save PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={choose} recent={recent} hint="Fill in its form, or add fields to make it fillable." />
        {failed && <p className="warn">That PDF can’t be opened. It may be damaged or locked with a password.</p>}
        {doc && fields && (
          <div className={s.formLayout}>
            <div className={s.fieldList}>
              {!fields.length && <p className="muted">This PDF has no form fields. Add text boxes and tick boxes to make it fillable.</p>}
              {fillable.map((f) => (
                <div key={f.name} className={s.field} data-active={active === f.name} onFocusCapture={() => focusField(f)}>
                  <span className={s.fieldHead}>
                    <span>{f.name}</span>
                    {f.widgets[0] && <span>page {f.widgets[0].page + 1}</span>}
                  </span>
                  {f.kind === "text" &&
                    (f.multiline ? (
                      <textarea rows={3} disabled={f.readOnly} value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} />
                    ) : (
                      <input type="text" disabled={f.readOnly} value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} />
                    ))}
                  {f.kind === "checkbox" && (
                    <label>
                      <input type="checkbox" disabled={f.readOnly} checked={!!values[f.name]} onChange={(e) => set(f.name, e.target.checked)} />
                      Ticked
                    </label>
                  )}
                  {(f.kind === "radio" || f.kind === "dropdown") && (
                    <select disabled={f.readOnly} value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)}>
                      <option value="">(none)</option>
                      {f.options.map((o) => (
                        <option key={o}>{o}</option>
                      ))}
                    </select>
                  )}
                  {f.kind === "list" && (
                    <select multiple disabled={f.readOnly} value={(values[f.name] as string[]) ?? []} onChange={(e) => set(f.name, Array.from(e.target.selectedOptions, (o) => o.value))}>
                      {f.options.map((o) => (
                        <option key={o}>{o}</option>
                      ))}
                    </select>
                  )}
                  {f.readOnly && <span>This field is locked.</span>}
                </div>
              ))}
              {fields.length > fillable.length && (
                <p className="muted">
                  {fields.length - fillable.length} button or signature field{fields.length - fillable.length === 1 ? "" : "s"} can’t be filled here.
                </p>
              )}

              <div className="row">
                <button className="btn small" onClick={() => addField("text")}>
                  <Icon name="plus" /> Text box
                </button>
                <button className="btn small" onClick={() => addField("checkbox")}>
                  <Icon name="plus" /> Tick box
                </button>
              </div>
              {added.map((a) => (
                <div key={a.id} className={s.field} data-active={selected === a.id} onFocusCapture={() => (setSelected(a.id), a.page !== page && setPage(a.page))}>
                  <span className={s.fieldHead}>
                    <span>New {a.kind === "text" ? "text box" : "tick box"}</span>
                    <span>page {a.page + 1}</span>
                  </span>
                  <input type="text" aria-label="Field name" value={a.name} onChange={(e) => setAdded(added.map((x) => (x.id === a.id ? { ...x, name: e.target.value } : x)))} />
                  <button className="btn small" onClick={() => setAdded(added.filter((x) => x.id !== a.id))}>
                    Remove
                  </button>
                </div>
              ))}
              <label className="ctl check">
                <input type="checkbox" checked={flatten} onChange={(e) => setFlatten(e.target.checked)} />
                Flatten: make the answers part of the page, so they can’t be changed
              </label>
            </div>
            <PageEditor
              doc={doc}
              page={page}
              onPage={setPage}
              items={added}
              selected={selected}
              onSelect={setSelected}
              renderItem={(a) => <span className={s.newField}>{a.kind === "text" ? a.name : ""}</span>}
              onChange={(id, r, phase) => phase !== "start" && setAdded((xs) => xs.map((x) => (x.id === id ? { ...x, ...r } : x)))}
              onDelete={(id) => setAdded((xs) => xs.filter((x) => x.id !== id))}
              keepRatio={(a) => a.kind === "checkbox"}
              labelOf={(a) => `New field ${a.name}`}
              onSize={setSize}
              overlay={(z) =>
                fields.flatMap((f) =>
                  f.widgets
                    .filter((w) => w.page === page)
                    .map((w, i) => <span key={`${f.name}-${i}`} className={s.outline} data-active={active === f.name} style={{ left: w.x * z, top: w.y * z, width: w.w * z, height: w.h * z }} />)
                )
              }
            />
          </div>
        )}
        <p className="muted">Answers use a built-in PDF font, so letters outside Western European languages can’t be filled in.</p>
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Rotate PDF

export function RotatePdf() {
  const { file, setFile, recent } = useOnePdf();
  const { busy, status, setStatus, run } = useRunner();
  const thumbs = usePageThumbs(file, run);
  const [turns, setTurns] = useState<number[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  useEffect(() => {
    setTurns(thumbs.map(() => 0));
    setPicked(new Set());
  }, [thumbs]);

  const targets = picked.size ? [...picked] : thumbs.map((_, i) => i);
  const turn = (by: number) => setTurns(turns.map((t, i) => (targets.includes(i) ? (t + by + 360) % 360 : t)));
  const changed = turns.some((t) => t % 360);
  const toggle = (i: number) => {
    const next = new Set(picked);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    setPicked(next);
  };
  const which = picked.size ? `${picked.size} page${picked.size === 1 ? "" : "s"}` : "all";

  const save = () =>
    run("Rotating…", async () => {
      let out: Blob = file!;
      for (const t of [90, 180, 270] as const) {
        const pages = turns.map((x, i) => (x === t ? i : -1)).filter((i) => i >= 0);
        if (pages.length) out = await rotatePdf(out, t, pages);
      }
      if (!downloadBlob(out, `${baseName(file!)}-rotated.pdf`)) return "Download cancelled.";
      const n = turns.filter((t) => t).length;
      return `Saved with ${n} page${n === 1 ? "" : "s"} turned.`;
    });

  return (
    <>
      <ToolHead title="Rotate PDF">
        {file && (
          <button className="btn" onClick={() => (setFile(null), setStatus(""))}>
            Choose another PDF
          </button>
        )}
        {file && (
          <button className="btn" disabled={!changed} onClick={() => setTurns(thumbs.map(() => 0))}>
            Reset
          </button>
        )}
        <button className="btn primary" disabled={busy || !file || !changed} onClick={save}>
          Save PDF
        </button>
      </ToolHead>
      <div className="tool-body">
        <PickPdf file={file} setFile={setFile} recent={recent} hint="Then turn every page, or pick the pages to turn." />
        {thumbs.length > 0 && (
          <>
            <div className="row">
              <button className="btn small" onClick={() => turn(-90)}>
                <Icon name="rotateLeft" /> Turn {which} left
              </button>
              <button className="btn small" onClick={() => turn(90)}>
                <Icon name="rotate" /> Turn {which} right
              </button>
              <button className="btn small" onClick={() => turn(180)}>
                Turn {which} upside down
              </button>
              {picked.size > 0 && (
                <button className="btn small" onClick={() => setPicked(new Set())}>
                  Clear selection
                </button>
              )}
            </div>
            <p className="muted">{picked.size ? "Only the selected pages will turn." : "Click pages to turn only those, or turn them all."}</p>
            <div className="page-grid">
              {thumbs.map((c, i) => (
                <button
                  key={i}
                  className={`page-tile ${s.pick}`}
                  aria-pressed={picked.has(i)}
                  aria-label={`Page ${i + 1}${turns[i] ? `, turned ${turns[i]}°` : ""}${picked.has(i) ? ", selected" : ""}`}
                  onClick={() => toggle(i)}
                >
                  <TurnedPage canvas={c} turn={turns[i] ?? 0} />
                  <span className="page-n">
                    {i + 1}
                    {turns[i] ? ` · ${turns[i]}°` : ""}
                  </span>
                  {picked.has(i) && (
                    <span className={s.tick} aria-hidden>
                      ✓
                    </span>
                  )}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <Status text={status} busy={busy} />
    </>
  );
}
