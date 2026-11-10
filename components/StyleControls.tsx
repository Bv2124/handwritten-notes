"use client";

import type { Look } from "@/lib/handwriting";
import { INKS, PAPERS, type Style } from "@/lib/prefs";

/** Page-style controls, shared by the Handwriting tab and the preset editor in Settings. */
export default function StyleControls({ v, set }: { v: Style; set: (patch: Partial<Style>) => void }) {
  return (
    <>
      <label className="ctl">
        Size <output>{v.size}</output>
        <input type="range" min={16} max={40} step={1} value={v.size} onChange={(e) => set({ size: +e.target.value })} />
      </label>

      <label className="ctl">
        Line gap <output>{v.gap.toFixed(2)}</output>
        <input type="range" min={1.2} max={2.4} step={0.05} value={v.gap} onChange={(e) => set({ gap: +e.target.value })} />
      </label>

      <label className="ctl" title="Also sets how much each page differs and how the hand tires on later pages. 0% gives identical, tidy pages.">
        Messiness <output>{Math.round(v.mess * 100)}%</output>
        <input type="range" min={0} max={1} step={0.05} value={v.mess} onChange={(e) => set({ mess: +e.target.value })} />
      </label>

      <div className="ctl">
        Paper
        <div className="seg" role="group" aria-label="Paper">
          {PAPERS.map((p) => (
            <button key={p} aria-pressed={v.paper === p} onClick={() => set({ paper: p })}>
              {p[0].toUpperCase() + p.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="ctl">
        Look
        <div className="seg" role="group" aria-label="Look">
          {(["print", "photo", "scan", "phone"] as Look[]).map((l) => (
            <button key={l} aria-pressed={v.look === l} onClick={() => set({ look: l })}>
              {l[0].toUpperCase() + l.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="ctl">
        Ink
        <div className="swatches" role="group" aria-label="Ink color">
          {INKS.map((ink) => (
            <button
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

      <label className="ctl check">
        <input type="checkbox" checked={v.pageNumbers} onChange={(e) => set({ pageNumbers: e.target.checked })} />
        Page numbers
      </label>

      <label className="ctl check">
        <input type="checkbox" checked={v.questionPerPage} onChange={(e) => set({ questionPerPage: e.target.checked })} />
        New page per question
      </label>

      <label className="ctl check">
        <input type="checkbox" checked={v.underline} onChange={(e) => set({ underline: e.target.checked })} />
        Underline questions
      </label>

      <label className="ctl check">
        <input type="checkbox" checked={v.breaker} onChange={(e) => set({ breaker: e.target.checked })} />
        Question breaker
      </label>

      <label className="ctl check" title="Now and then a word is started, struck through and written again. About one per page.">
        <input type="checkbox" checked={v.slips} onChange={(e) => set({ slips: e.target.checked })} />
        Crossed-out words
      </label>
    </>
  );
}
