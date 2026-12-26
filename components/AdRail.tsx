"use client";

import { useEffect, useRef, useState } from "react";
import { ADS_ON, ADSENSE_CLIENT, ADSENSE_SLOT } from "@/lib/ads";

declare global {
  interface Window {
    adsbygoogle?: unknown[];
  }
}

/** Wide and tall enough for a 160 × 600 ad beside the page. Keep in step with .ad-rail in globals.css. */
const WIDE = "(min-width: 1280px) and (min-height: 720px)";

/**
 * One AdSense unit fixed to the right edge on wide screens. Phones, tablets and narrow windows get nothing.
 * The unit is only created once the screen is wide, because AdSense can't fill a slot that has no width.
 */
export default function AdRail() {
  const [wide, setWide] = useState(false);
  const pushed = useRef(false);

  useEffect(() => {
    if (!ADS_ON || !ADSENSE_SLOT) return;
    const mq = window.matchMedia(WIDE);
    const follow = () => mq.matches && setWide(true); // once shown it stays mounted; CSS hides it if the window narrows
    follow();
    mq.addEventListener("change", follow);
    return () => mq.removeEventListener("change", follow);
  }, []);

  useEffect(() => {
    if (!wide || pushed.current) return;
    pushed.current = true;
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch {
      // blocked by an ad blocker or not ready: the rail just stays empty
    }
  }, [wide]);

  if (!ADS_ON || !ADSENSE_SLOT || !wide) return null;
  return (
    <aside className="ad-rail" aria-label="Advertisement">
      <span className="ad-label">Advertisement</span>
      <ins
        className="adsbygoogle"
        style={{ display: "inline-block", width: 160, height: 600 }}
        data-ad-client={ADSENSE_CLIENT}
        data-ad-slot={ADSENSE_SLOT}
      />
    </aside>
  );
}
