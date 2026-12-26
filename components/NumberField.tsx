"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * A slider with − and + buttons and a box you can type an exact value into.
 * `scale` turns the stored value into the one shown (100 shows 0.35 as 35), `digits` is how many decimals are shown.
 * Holding − or + keeps stepping. In the box: Enter applies, Esc undoes, ↑/↓ step (Shift for ten steps).
 */
export default function NumberField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  scale = 1,
  digits = 0,
  unit = "",
  title,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  scale?: number;
  digits?: number;
  unit?: string;
  title?: string;
}) {
  const id = useId();
  const show = (v: number) => (v * scale).toFixed(digits);
  const [draft, setDraft] = useState<string | null>(null); // what is being typed, until it is applied

  const latest = useRef(value);
  latest.current = value;
  const timer = useRef<number | undefined>(undefined);
  const repeated = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  // Typed values keep the precision shown; − and + land on the slider's own steps.
  const round = (v: number) => Number(clamp(v).toFixed(digits + Math.round(Math.log10(scale))));
  const onGrid = (v: number) => round(min + Math.round((v - min) / step) * step);

  function nudge(dir: number, times = 1) {
    const from = latest.current;
    const next = onGrid(from + dir * step * times);
    // Coming off an in-between typed value, the first step only goes as far as the next mark.
    const snapped = onGrid(from);
    const to = snapped !== from && Math.sign(snapped - from) === dir ? snapped : next;
    latest.current = to;
    if (to !== from) onChange(to);
    return to;
  }

  function stopRepeat() {
    clearTimeout(timer.current);
  }
  function startRepeat(dir: number) {
    stopRepeat();
    repeated.current = false;
    const tick = (delay: number) => {
      timer.current = window.setTimeout(() => {
        repeated.current = true;
        const at = nudge(dir);
        if (at > min && at < max) tick(70);
      }, delay);
    };
    tick(400);
  }

  function apply() {
    if (draft === null) return;
    const n = parseFloat(draft.replace(",", "."));
    setDraft(null);
    if (Number.isFinite(n)) {
      const to = round(n / scale);
      if (to !== value) onChange(to);
    }
  }

  const stepper = (dir: -1 | 1) => (
    <button
      type="button"
      className="nf-btn"
      aria-label={`${dir < 0 ? "Decrease" : "Increase"} ${label.toLowerCase()}`}
      tabIndex={-1} // the box already steps with the arrow keys
      disabled={dir < 0 ? value <= min : value >= max}
      onPointerDown={(e) => e.button === 0 && startRepeat(dir)}
      onPointerUp={stopRepeat}
      onPointerLeave={stopRepeat}
      onPointerCancel={stopRepeat}
      onClick={() => {
        if (repeated.current) repeated.current = false;
        else nudge(dir);
      }}
    >
      {dir < 0 ? "−" : "+"}
    </button>
  );

  return (
    <div className="ctl nf" title={title}>
      <div className="nf-head">
        <label htmlFor={id}>{label}</label>
        <div className="nf-step">
          {stepper(-1)}
          <input
            id={id}
            className="nf-input"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={draft ?? show(value)}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={apply}
            onKeyDown={(e) => {
              if (e.key === "Enter") apply();
              else if (e.key === "Escape" && draft !== null) {
                e.preventDefault();
                setDraft(null);
              } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                setDraft(null);
                nudge(e.key === "ArrowUp" ? 1 : -1, e.shiftKey ? 10 : 1);
              }
            }}
          />
          {unit && <span className="nf-unit" aria-hidden="true">{unit}</span>}
          {stepper(1)}
        </div>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(+e.target.value)}
      />
    </div>
  );
}
