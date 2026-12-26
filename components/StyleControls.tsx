"use client";

import { useEffect, useState } from "react";
import type { Look } from "@/lib/handwriting";
import { INKS, PAPERS, type Style } from "@/lib/prefs";
import NumberField from "./NumberField";

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * A collapsible block of options inside the Options panel. Closed, it is one row showing its title and a short
 * summary of the current values, so the whole panel stays compact. Its open/closed state is remembered per `id`.
 */
export function OptGroup({
  id,
  title,
  summary,
  defaultOpen = false,
  cols,
  children,
}: {
  id: string;
  title: string;
  summary?: React.ReactNode;
  defaultOpen?: boolean;
  /** Lay the controls out side by side instead of stacked. */
  cols?: boolean;
  children: React.ReactNode;
}) {
  const key = `write4u:opt-open:${id}`;
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved !== null) setOpen(saved === "1");
    } catch {}
  }, [key]);

  return (
    <details
      className="opt-group"
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (next === open) return;
        setOpen(next);
        try {
          localStorage.setItem(key, next ? "1" : "0");
        } catch {}
      }}
    >
      <summary>
        <span className="opt-title">{title}</span>
        {summary && <span className="opt-sum">{summary}</span>}
      </summary>
      <div className={cols ? "opt-body cols" : "opt-body"}>{children}</div>
    </details>
  );
}

const EXTRAS: { key: keyof Style; label: string; short: string; title?: string }[] = [
  { key: "pageNumbers", label: "Page numbers", short: "Page no." },
  { key: "questionPerPage", label: "New page per question", short: "Page per Q" },
  { key: "underline", label: "Underline questions", short: "Underline" },
  { key: "breaker", label: "Question breaker", short: "Breaker" },
  {
    key: "slips",
    label: "Crossed-out words",
    short: "Cross-outs",
    title: "Now and then a word is started, struck through and written again. About one per page.",
  },
];

/** Page-style controls on the Handwriting tab. */
export default function StyleControls({
  v,
  set,
  idPrefix = "write",
  defaultOpen = false,
}: {
  v: Style;
  set: (patch: Partial<Style>) => void;
  /** Keeps the open/closed memory of these groups apart from other copies of them. */
  idPrefix?: string;
  defaultOpen?: boolean;
}) {
  const ink = INKS.find((i) => i.value === v.ink);
  const extrasOn = EXTRAS.filter((x) => v[x.key]);

  return (
    <>
      <OptGroup
        id={`${idPrefix}:writing`}
        title="Writing"
        defaultOpen={defaultOpen}
        cols
        summary={`Size ${v.size} · Gap ${v.gap.toFixed(2)} · ${Math.round(v.mess * 100)}% messy`}
      >
        <NumberField label="Size" value={v.size} min={16} max={40} step={1} onChange={(size) => set({ size })} />
        <NumberField label="Line gap" value={v.gap} min={1.2} max={3} step={0.05} digits={2} onChange={(gap) => set({ gap })} />
        <NumberField
          label="Messiness"
          title="Also sets how much each page differs and how the hand tires on later pages. 0% gives identical, tidy pages."
          value={v.mess}
          min={0}
          max={1}
          step={0.05}
          scale={100}
          unit="%"
          onChange={(mess) => set({ mess })}
        />
      </OptGroup>

      <OptGroup
        id={`${idPrefix}:page`}
        title="Page"
        defaultOpen={defaultOpen}
        cols
        summary={
          <>
            {cap(v.paper)} · {cap(v.look)} · <i className="opt-dot" style={{ background: v.ink }} aria-hidden />
            {ink?.name ?? "Custom"} ink
          </>
        }
      >
        <div className="ctl">
          Paper
          <div className="seg" role="group" aria-label="Paper">
            {PAPERS.map((p) => (
              <button type="button" key={p} aria-pressed={v.paper === p} onClick={() => set({ paper: p })}>
                {cap(p)}
              </button>
            ))}
          </div>
        </div>

        <div className="ctl">
          Look
          <div className="seg" role="group" aria-label="Look">
            {(["print", "photo", "scan", "phone"] as Look[]).map((l) => (
              <button type="button" key={l} aria-pressed={v.look === l} onClick={() => set({ look: l })}>
                {cap(l)}
              </button>
            ))}
          </div>
        </div>

        <div className="ctl">
          <span className="ctl-head">
            Ink <output>{ink?.name ?? "Custom"}</output>
          </span>
          <div className="swatches" role="group" aria-label="Ink color">
            {INKS.map((i) => (
              <button
                type="button"
                key={i.value}
                className="sw"
                style={{ background: i.value }}
                aria-label={`${i.name} ink`}
                title={i.name}
                aria-pressed={v.ink === i.value}
                onClick={() => set({ ink: i.value })}
              />
            ))}
          </div>
        </div>
      </OptGroup>

      <OptGroup
        id={`${idPrefix}:extras`}
        title="Extras"
        defaultOpen={defaultOpen}
        summary={extrasOn.length === 0 ? "None" : extrasOn.length > 3 ? `${extrasOn.length} on` : extrasOn.map((x) => x.short).join(" · ")}
      >
        <div className="chips">
          {EXTRAS.map((x) => (
            <label className="chip" key={x.key} title={x.title}>
              <input type="checkbox" checked={v[x.key] as boolean} onChange={(e) => set({ [x.key]: e.target.checked })} />
              {x.label}
            </label>
          ))}
        </div>
      </OptGroup>
    </>
  );
}
