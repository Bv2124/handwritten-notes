"use client";

import { useEffect, useState } from "react";

/**
 * Centred loading animation over a half-transparent veil. `delay` (ms) keeps quick jobs from flashing it.
 * `passive` lets clicks through, for work that shouldn't stop you using the page.
 */
export default function Loading({ show, delay = 0, passive }: { show: boolean; delay?: number; passive?: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!show) return setLate(false);
    const t = setTimeout(() => setLate(true), delay);
    return () => clearTimeout(t);
  }, [show, delay]);
  if (!show || !late) return null;
  return (
    <div className="loading" role="presentation" style={passive ? { pointerEvents: "none" } : undefined}>
      <img src="/gif/transparent/write4u-3-loading-loop-transparent.gif" alt="Working…" />
    </div>
  );
}
