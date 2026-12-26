"use client";

import { useEffect, useState } from "react";
import { DEFAULT_PREFS, loadPrefs, savePrefs, type Prefs } from "@/lib/prefs";
import HandwritingApp from "./HandwritingApp";
import PdfTools from "./PdfTools";
import SettingsPanel from "./SettingsPanel";
import DataPanel, { type Cleared } from "./DataPanel";
import Icon from "./Icon";

const SPLASH_GIF = "/gif/transparent/write4u-2-write-name-transparent.gif";
const SPLASH_MS = 6000; // one full play of SPLASH_GIF

type Tab = "write" | "pdf" | "settings" | "data";

const TABS: { id: Tab; label: string; icon: Parameters<typeof Icon>[0]["name"]; sub: string }[] = [
  { id: "write", label: "Handwriting", icon: "pen", sub: "Type or paste on the left. Your handwriting appears on the right, ready to download." },
  { id: "pdf", label: "PDF tools", icon: "files", sub: "Merge, trim, convert and resize PDFs, and edit Word files, without leaving the page." },
  { id: "settings", label: "Settings", icon: "settings", sub: "Your title page details and your one-click preset." },
  { id: "data", label: "Your data", icon: "lock", sub: "Everything is kept in this browser only. See what is saved and delete it." },
];

export default function AppShell() {
  const [tab, setTab] = useState<Tab>("write");
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  // Bumped when saved text or fonts are deleted, so the Handwriting tab starts over from what is left.
  const [writeKey, setWriteKey] = useState(0);
  // Opening splash. The GIF is only attached after the page has mounted and its clock starts when it has
  // loaded, so it always plays from its first frame to its last (150 frames, 6 s) before fading out.
  const [splash, setSplash] = useState<"wait" | "play" | "fade" | "gone">("wait");
  useEffect(() => setSplash("play"), []);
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

  const onCleared = (what: Cleared) => {
    if (what.prefs) setPrefs(loadPrefs());
    if (what.notes || what.fonts) setWriteKey((k) => k + 1);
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
        <nav className="tabs" role="tablist" aria-label="Sections">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
              <Icon name={t.icon} />
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Kept mounted while hidden so the handwriting pages and PDF work survive a tab switch. */}
      <div hidden={tab !== "write"}>
        <HandwritingApp key={writeKey} prefs={prefs} onManageData={() => (setTab("data"), window.scrollTo({ top: 0 }))} />
      </div>
      <div hidden={tab !== "pdf"}>
        <PdfTools />
      </div>
      {tab === "settings" && <SettingsPanel prefs={prefs} set={updatePrefs} onManageData={() => setTab("data")} />}
      {tab === "data" && <DataPanel onCleared={onCleared} />}

      <footer className="site-foot">
        <span>
          © {new Date().getFullYear()} Write4U · Built by 
        </span>
        <a className="maker" href="https://bv2124.vercel.app/" target="_blank" rel="noopener noreferrer" aria-label="BV2124, opens in a new tab">
          Bv2124
        </a>
      </footer>
    </>
  );
}
