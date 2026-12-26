"use client";

import type { Look } from "@/lib/handwriting";
import { INKS, PAPERS, type Style } from "@/lib/prefs";
import NumberField from "./NumberField";

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** A titled block of options inside the Options panel. `wide` spans every column. */
export function OptGroup({ title, wide, children }: { title: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <fieldset className={wide ? "opt-group wide" : "opt-group"}>
      <legend>{title}</legend>
      {children}
    </fieldset>
  );
}

/** Page-style controls, shared by the Handwriting tab and the preset editor in Settings. */
export default function StyleControls({ v, set }: { v: Style; set: (patch: Partial<Style>) => void }) {
  const toggle = (key: keyof Style, label: string, title?: string) => (
    <label className="chip" title={title}>
      <input type="checkbox" checked={v[key] as boolean} onChange={(e) => set({ [key]: e.target.checked })} />
      {label}
    </label>
  );

  return (
    <>
      <OptGroup title="Writing">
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

      <OptGroup title="Page">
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
            Ink <output>{INKS.find((i) => i.value === v.ink)?.name ?? "Custom"}</output>
          </span>
          <div className="swatches" role="group" aria-label="Ink color">
            {INKS.map((ink) => (
              <button
                type="button"
                key={ink.value}
                className="sw"
                style={{ background: ink.value }}
                aria-label={`${ink.name} ink`}
                title={ink.name}
                aria-pressed={v.ink === ink.value}
                onClick={() => set({ ink: ink.value })}
              />
            ))}
          </div>
        </div>
      </OptGroup>

      <OptGroup title="Extras">
        <div className="chips">
          {toggle("pageNumbers", "Page numbers")}
          {toggle("questionPerPage", "New page per question")}
          {toggle("underline", "Underline questions")}
          {toggle("breaker", "Question breaker")}
          {toggle("slips", "Crossed-out words", "Now and then a word is started, struck through and written again. About one per page.")}
        </div>
      </OptGroup>
    </>
  );
}
