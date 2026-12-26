"use client";

import { useEffect, useState } from "react";
import { DEFAULT_PREFS, loadPrefs, savePrefs, type Prefs } from "@/lib/prefs";
import HandwritingApp from "./HandwritingApp";
import PdfTools from "./PdfTools";
import DataPanel, { type Cleared } from "./DataPanel";
import AdRail from "./AdRail";
import { ADS_ON } from "@/lib/ads";
import Icon from "./Icon";

const SPLASH_GIF = "/gif/transparent/write4u-2-write-name-transparent.gif";
const SPLASH_MS = 6000; // one full play of SPLASH_GIF
const SPLASH_SEEN = "w4u-splash-seen"; // in sessionStorage

type Tab = "write" | "pdf" | "data";

const TABS: { id: Tab; label: string; icon: Parameters<typeof Icon>[0]["name"]; sub: string }[] = [
  { id: "write", label: "Handwriting", icon: "pen", sub: "Type or paste on the left. Your handwriting appears on the right, ready to download." },
  { id: "pdf", label: "PDF & Word", icon: "files", sub: "Work with PDF, Word, Excel and PowerPoint files right here." },
  { id: "data", label: "Your data", icon: "lock", sub: "Everything is kept in this browser only. See what is saved and delete it." },
];

type ConsentWindow = Window & { googlefc?: { callbackQueue?: unknown[]; showRevocationMessage?: () => void } };

/** Opens Google's consent message again, so visitors in the EEA, UK and Switzerland can change or withdraw consent. */
function showConsent() {
  const w = window as ConsentWindow;
  w.googlefc = w.googlefc || {};
  w.googlefc.callbackQueue = w.googlefc.callbackQueue || [];
  w.googlefc.callbackQueue.push(() => w.googlefc?.showRevocationMessage?.());
}

export default function AppShell() {
  const [tab, setTab] = useState<Tab>("write");
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  // Bumped when saved text or fonts are deleted, so the Handwriting tab starts over from what is left.
  const [writeKey, setWriteKey] = useState(0);
  // A link straight to a PDF tool (#pdf/merge), or Back/Forward onto one, shows the PDF tab.
  useEffect(() => {
    const follow = () => location.hash.startsWith("#pdf/") && setTab("pdf");
    follow();
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);
  // Opening splash. The GIF is only attached after the page has mounted and its clock starts when it has
  // loaded, so it always plays from its first frame to its last (150 frames, 6 s) before fading out.
  const [splash, setSplash] = useState<"wait" | "play" | "fade" | "gone">("wait");
  // Shown once per browser session, not on every reload, and skipped for people who ask for less motion.
  // Esc, Enter or Space skips it, as does a click.
  useEffect(() => {
    let seen = false;
    try {
      seen = sessionStorage.getItem(SPLASH_SEEN) === "1";
      sessionStorage.setItem(SPLASH_SEEN, "1");
    } catch {
      // storage blocked: show it
    }
    setSplash(seen || window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "gone" : "play");
  }, []);
  useEffect(() => {
    if (splash === "gone" || splash === "fade") return;
    const skip = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") setSplash("fade");
    };
    window.addEventListener("keydown", skip);
    return () => window.removeEventListener("keydown", skip);
  }, [splash]);
  useEffect(() => {
    if (splash !== "fade") return;
    const t = setTimeout(() => setSplash("gone"), 500);
    return () => clearTimeout(t);
  }, [splash]);
  const [gifLoaded, setGifLoaded] = useState(false);
  useEffect(() => {
    if (!gifLoaded) return;
    const t = setTimeout(() => setSplash((s) => (s === "gone" ? s : "fade")), SPLASH_MS);
    return () => clearTimeout(t);
  }, [gifLoaded]);

  // Read saved settings after the first client render (avoids a hydration mismatch).
  useEffect(() => setPrefs(loadPrefs()), []);

  const updatePrefs = (p: Prefs) => {
    setPrefs(p);
    savePrefs(p);
  };

  // Tabs follow the usual keyboard pattern: arrows (and Home/End) move between them, Tab goes into the panel.
  const onTabKey = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = TABS[(to + TABS.length) % TABS.length].id;
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  const onCleared = (what: Cleared) => {
    if (what.prefs) setPrefs(loadPrefs());
    if (what.notes || what.fonts || what.cover) setWriteKey((k) => k + 1);
  };

  return (
    <>
      {/* Fetched with the page, so the splash starts without waiting for the app to load first. */}
      <link rel="preload" as="image" href={SPLASH_GIF} />
      {splash !== "gone" && (
        <div className="splash" data-fade={splash === "fade"} role="presentation" onClick={() => setSplash("fade")}>
          {splash !== "wait" && (
            <img src={SPLASH_GIF} alt="Write4U" onLoad={() => setGifLoaded(true)} />
          )}
        </div>
      )}
      <header className="appbar">
        <div className="brand">
          <h1>
            <button className="home" aria-label="Write4U home" onClick={() => (setTab("write"), window.scrollTo({ top: 0 }))}>
              <picture>
                <source srcSet="/logo-white.svg" media="(prefers-color-scheme: dark)" />
                <img src="/logo.svg" alt="Write4U" width={141} height={36} />
              </picture>
            </button>
          </h1>
          <p>{TABS.find((t) => t.id === tab)!.sub}</p>
        </div>
        <nav className="tabs" role="tablist" aria-label="Sections" onKeyDown={onTabKey}>
          {TABS.map((t) => (
            <button
              key={t.id}
              id={`tab-${t.id}`}
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
            >
              <Icon name={t.icon} />
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Kept mounted while hidden so the handwriting pages and PDF work survive a tab switch. */}
      <div id="panel-write" role="tabpanel" aria-labelledby="tab-write" hidden={tab !== "write"}>
        <HandwritingApp key={writeKey} prefs={prefs} setPrefs={updatePrefs} onManageData={() => (setTab("data"), window.scrollTo({ top: 0 }))} />
      </div>
      <div id="panel-pdf" role="tabpanel" aria-labelledby="tab-pdf" hidden={tab !== "pdf"}>
        <PdfTools />
      </div>
      <div id="panel-data" role="tabpanel" aria-labelledby="tab-data" hidden={tab !== "data"}>
        {tab === "data" && <DataPanel onCleared={onCleared} />}
      </div>

      <AdRail />

      <footer className="site-foot">
        <span>© {new Date().getFullYear()} Write4U · Built by</span>
        <a className="maker" href="https://bv2124.vercel.app/" target="_blank" rel="noopener noreferrer" aria-label="Bv2124, opens in a new tab">
          Bv2124
        </a>
        <span aria-hidden>·</span>
        <a href="/privacy">Privacy policy</a>
        {ADS_ON && (
          <>
            <span aria-hidden>·</span>
            <button type="button" className="foot-link" onClick={showConsent}>
              Privacy and cookie settings
            </button>
          </>
        )}
      </footer>
    </>
  );
}
