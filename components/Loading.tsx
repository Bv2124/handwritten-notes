"use client";

import { useEffect, useState } from "react";

/** Centred loading animation over a half-transparent veil. `delay` (ms) keeps quick jobs from flashing it. */
export default function Loading({ show, delay = 0 }: { show: boolean; delay?: number }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!show) return setLate(false);
    const t = setTimeout(() => setLate(true), delay);
    return () => clearTimeout(t);
  }, [show, delay]);
  if (!show || !late) return null;
  return (
    <div className="loading" role="presentation">
      <img src="/gif/transparent/write4u-3-loading-loop-transparent.gif" alt="Working…" />
    </div>
  );
}
