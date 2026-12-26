"use client";

// A page of a PDF shown as a picture, with marks laid over it that can be placed, moved and resized by mouse,
// touch or keyboard. Positions are in "seen" PDF points (see lib/pdfEdit.ts), so the tool using it can write
// them into the PDF exactly where they were put. Shared by Edit, Sign, Redact, Crop and Forms.

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import type { Rect } from "@/lib/pdfEdit";
import s from "./tools/edit.module.css";

export type Pt = [number, number];
export type Placed = { id: string; page: number } & Rect;
export type Draw =
  | { mode: "box"; onDone: (r: Rect, from: Pt, to: Pt) => void }
  | { mode: "ink"; onDone: (points: Pt[]) => void; color: string; width: number; opacity: number }
  | { mode: "point"; onDone: (p: Pt) => void };
export type Size = { width: number; height: number };

/** Opens a PDF with pdf.js for showing pages; closed again when the file changes. */
export function usePdfDoc(file: File | Blob | null) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setDoc(null);
    setFailed(false);
    if (!file) return;
    let alive = true;
    let opened: PDFDocumentProxy | null = null;
    (async () => {
      try {
        const { openPdf } = await import("@/lib/pdfImport");
        const d = await openPdf(await file.arrayBuffer());
        if (!alive) return void d.destroy();
        opened = d;
        setDoc(d);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
      opened?.destroy();
    };
  }, [file]);
  return { doc, failed };
}

type Handle = "move" | "nw" | "ne" | "sw" | "se";
const MIN = 6;

export default function PageEditor<T extends Placed>({
  doc,
  page,
  onPage,
  items,
  selected,
  onSelect,
  renderItem,
  onChange,
  onDelete,
  onOpen,
  keepRatio,
  labelOf,
  draw,
  overlay,
  onSize,
  extraBar,
}: {
  doc: PDFDocumentProxy;
  /** 0-based. */
  page: number;
  onPage: (n: number) => void;
  items: T[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  renderItem: (it: T, zoom: number, selected: boolean) => ReactNode;
  /** Live while dragging ("move"), with "start" before and "end" after, so the caller can keep undo steps. */
  onChange?: (id: string, r: Rect, phase: "start" | "move" | "end") => void;
  onDelete?: (id: string) => void;
  /** Double-click or Enter on an item. */
  onOpen?: (id: string) => void;
  keepRatio?: (it: T) => boolean;
  labelOf?: (it: T) => string;
  /** When set, pressing on the page draws instead of picking. */
  draw?: Draw | null;
  overlay?: (zoom: number, size: Size) => ReactNode;
  onSize?: (size: Size) => void;
  extraBar?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [proxy, setProxy] = useState<PDFPageProxy | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [room, setRoom] = useState(600);
  const [factor, setFactor] = useState(1); // 1 = fit the width
  const [band, setBand] = useState<Rect | null>(null);
  const [ink, setInk] = useState<Pt[] | null>(null);
  const drag = useRef<{ id: string; handle: Handle; start: Pt; rect: Rect; last: Rect; ratio: number } | null>(null);
  const drawing = useRef<{ from: Pt; pts: Pt[] } | null>(null);
  const total = doc.numPages;

  // The space there is to show the page in.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRoom(Math.max(200, el.clientWidth - 22)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    doc.getPage(Math.min(total, page + 1)).then((p) => {
      if (!alive) return;
      const vp = p.getViewport({ scale: 1 });
      setProxy(p);
      setSize({ width: vp.width, height: vp.height });
      onSize?.({ width: vp.width, height: vp.height });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onSize is a callback that may change every render
  }, [doc, page, total]);

  const fit = size ? Math.min(room / size.width, 2.2) : 1;
  const zoom = fit * factor;

  useEffect(() => {
    if (!proxy || !canvas.current) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2.5);
    const vp = proxy.getViewport({ scale: zoom * ratio });
    const c = canvas.current;
    let task: RenderTask | null = null;
    const t = setTimeout(() => {
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      task = proxy.render({ canvas: c, canvasContext: g, viewport: vp });
      task.promise.catch(() => {}); // cancelled when the page or zoom changes
    }, 60); // wait for zooming to settle
    return () => {
      clearTimeout(t);
      task?.cancel();
    };
  }, [proxy, zoom]);

  const seenAt = (e: { clientX: number; clientY: number }): Pt => {
    const r = layer.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom];
  };
  const clamp = (r: Rect): Rect => {
    if (!size) return r;
    const w = Math.min(Math.max(MIN, r.w), size.width);
    const h = Math.min(Math.max(MIN, r.h), size.height);
    return { x: Math.min(Math.max(0, r.x), size.width - w), y: Math.min(Math.max(0, r.y), size.height - h), w, h };
  };

  const startItem = (e: React.PointerEvent, it: T, handle: Handle) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelect(it.id);
    if (!onChange) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const rect = { x: it.x, y: it.y, w: it.w, h: it.h };
    drag.current = { id: it.id, handle, start: seenAt(e), rect, last: rect, ratio: keepRatio?.(it) ? it.h / it.w : 0 };
    onChange(it.id, rect, "start");
  };
  const moveItem = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = seenAt(e);
    const dx = x - d.start[0];
    const dy = y - d.start[1];
    const r = d.rect;
    let next: Rect;
    if (d.handle === "move") next = { ...r, x: r.x + dx, y: r.y + dy };
    else {
      const west = d.handle.includes("w");
      const north = d.handle.includes("n");
      let w = Math.max(MIN, west ? r.w - dx : r.w + dx);
      let h = Math.max(MIN, north ? r.h - dy : r.h + dy);
      if (d.ratio) h = w * d.ratio;
      if (size) {
        w = Math.min(w, west ? r.x + r.w : size.width - r.x);
        h = Math.min(h, north ? r.y + r.h : size.height - r.y);
        if (d.ratio) w = Math.min(w, h / d.ratio);
        if (d.ratio) h = w * d.ratio;
      }
      next = { x: west ? r.x + r.w - w : r.x, y: north ? r.y + r.h - h : r.y, w, h };
    }
    d.last = d.handle === "move" ? clamp(next) : next;
    onChange?.(d.id, d.last, "move");
  };
  const endItem = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    onChange?.(d.id, d.last, "end");
  };

  const keyItem = (e: React.KeyboardEvent, it: T) => {
    const step = e.shiftKey ? 10 : 1;
    const arrows: Record<string, Pt> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (arrows[e.key] && onChange) {
      e.preventDefault();
      const [dx, dy] = arrows[e.key];
      const r = { x: it.x, y: it.y, w: it.w, h: it.h };
      // Alt (Option) with the arrows resizes instead of moving.
      let next = e.altKey ? { ...r, w: Math.max(MIN, r.w + dx), h: keepRatio?.(it) ? Math.max(MIN, r.w + dx) * (r.h / r.w) : Math.max(MIN, r.h + dy) } : { ...r, x: r.x + dx, y: r.y + dy };
      next = clamp(next);
      onChange(it.id, r, "start");
      onChange(it.id, next, "end");
    } else if ((e.key === "Delete" || e.key === "Backspace") && onDelete) {
      e.preventDefault();
      onDelete(it.id);
    } else if (e.key === "Enter" && onOpen) {
      e.preventDefault();
      onOpen(it.id);
    } else if (e.key === "Escape") {
      onSelect(null);
      (e.currentTarget as HTMLElement).blur();
    }
  };

  const downLayer = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (!draw) return onSelect(null);
    e.preventDefault();
    const p = seenAt(e);
    if (draw.mode === "point") return draw.onDone(p);
    layer.current!.setPointerCapture(e.pointerId);
    drawing.current = { from: p, pts: [p] };
    if (draw.mode === "ink") setInk([p]);
    else setBand({ x: p[0], y: p[1], w: 0, h: 0 });
  };
  const moveLayer = (e: React.PointerEvent) => {
    const d = drawing.current;
    if (!d || !draw) return;
    const p = seenAt(e);
    if (size) {
      p[0] = Math.min(Math.max(0, p[0]), size.width);
      p[1] = Math.min(Math.max(0, p[1]), size.height);
    }
    if (draw.mode === "ink") {
      const last = d.pts[d.pts.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) * zoom < 2) return;
      d.pts.push(p);
      setInk([...d.pts]);
    } else {
      d.pts = [d.from, p];
      setBand({ x: Math.min(d.from[0], p[0]), y: Math.min(d.from[1], p[1]), w: Math.abs(p[0] - d.from[0]), h: Math.abs(p[1] - d.from[1]) });
    }
  };
  const upLayer = () => {
    const d = drawing.current;
    drawing.current = null;
    setBand(null);
    setInk(null);
    if (!d || !draw) return;
    if (draw.mode === "ink") draw.onDone(d.pts);
    else if (draw.mode === "box") {
      const to = d.pts[d.pts.length - 1];
      const r = { x: Math.min(d.from[0], to[0]), y: Math.min(d.from[1], to[1]), w: Math.abs(to[0] - d.from[0]), h: Math.abs(to[1] - d.from[1]) };
      draw.onDone(r, d.from, to);
    }
  };

  const here = items.filter((it) => it.page === page);
  const z = zoom;

  return (
    <div className={s.editor}>
      <div className={s.bar}>
        <button className="btn small" aria-label="Previous page" disabled={page <= 0} onClick={() => onPage(page - 1)}>
          ‹
        </button>
        <span className={s.pageNum}>
          Page {page + 1} of {total}
        </span>
        <button className="btn small" aria-label="Next page" disabled={page >= total - 1} onClick={() => onPage(page + 1)}>
          ›
        </button>
        <span className={s.grow} />
        {extraBar}
        <button className="btn small" aria-label="Zoom out" disabled={factor <= 0.5} onClick={() => setFactor((f) => Math.max(0.5, f / 1.25))}>
          −
        </button>
        <button className="btn small" onClick={() => setFactor(1)} aria-label="Fit the page to the width">
          {Math.round(zoom * 100)}%
        </button>
        <button className="btn small" aria-label="Zoom in" disabled={factor >= 4} onClick={() => setFactor((f) => Math.min(4, f * 1.25))}>
          +
        </button>
      </div>
      <div className={s.scroller} ref={scroller}>
        <div className={s.sheet} style={size ? { width: size.width * z, height: size.height * z } : { width: room, height: room * 1.4 }}>
          <canvas ref={canvas} aria-label={`Page ${page + 1}`} />
          <div
            ref={layer}
            className={s.layer}
            data-draw={!!draw}
            onPointerDown={downLayer}
            onPointerMove={moveLayer}
            onPointerUp={upLayer}
            onPointerCancel={upLayer}
          >
            {size && overlay?.(z, size)}
            {here.map((it) => {
              const sel = it.id === selected;
              return (
                <div
                  key={it.id}
                  className={s.item}
                  data-selected={sel}
                  tabIndex={0}
                  role="button"
                  aria-label={labelOf?.(it) ?? "Placed item"}
                  aria-pressed={sel}
                  style={{ left: it.x * z, top: it.y * z, width: it.w * z, height: it.h * z, pointerEvents: draw ? "none" : undefined }}
                  onPointerDown={(e) => startItem(e, it, "move")}
                  onPointerMove={moveItem}
                  onPointerUp={endItem}
                  onPointerCancel={endItem}
                  onDoubleClick={() => onOpen?.(it.id)}
                  onKeyDown={(e) => keyItem(e, it)}
                  onFocus={() => onSelect(it.id)}
                >
                  {renderItem(it, z, sel)}
                  {sel &&
                    onChange &&
                    (["nw", "ne", "sw", "se"] as const).map((h) => (
                      <span
                        key={h}
                        className={s.handle}
                        aria-hidden
                        style={{ left: h.includes("w") ? 0 : "100%", top: h.includes("n") ? 0 : "100%", cursor: h === "nw" || h === "se" ? "nwse-resize" : "nesw-resize" }}
                        onPointerDown={(e) => startItem(e, it, h)}
                        onPointerMove={moveItem}
                        onPointerUp={endItem}
                        onPointerCancel={endItem}
                      />
                    ))}
                </div>
              );
            })}
            {band && <div className={s.band} style={{ left: band.x * z, top: band.y * z, width: band.w * z, height: band.h * z }} />}
            {ink && draw?.mode === "ink" && (
              <svg className={s.live} aria-hidden>
                <polyline
                  points={ink.map(([x, y]) => `${x * z},${y * z}`).join(" ")}
                  fill="none"
                  stroke={draw.color}
                  strokeWidth={draw.width * z}
                  strokeOpacity={draw.opacity}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
