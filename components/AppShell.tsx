"use client";

import { useEffect, useState } from "react";
import { DEFAULT_PREFS, loadPrefs, savePrefs, type Prefs } from "@/lib/prefs";
import HandwritingApp from "./HandwritingApp";
import PdfTools from "./PdfTools";
import SettingsPanel from "./SettingsPanel";
import Icon from "./Icon";

type Tab = "write" | "pdf" | "settings";

const TABS: { id: Tab; label: string; icon: Parameters<typeof Icon>[0]["name"]; sub: string }[] = [
  { id: "write", label: "Handwriting", icon: "pen", sub: "Type or paste on the left. Your handwriting appears on the right, ready to download." },
  { id: "pdf", label: "PDF tools", icon: "files", sub: "Merge, trim, convert and resize PDFs without leaving the page." },
  { id: "settings", label: "Settings", icon: "settings", sub: "Your title page details and your one-click preset." },
];

export default function AppShell() {
  const [tab, setTab] = useState<Tab>("write");
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);

  // Read saved settings after the first client render (avoids a hydration mismatch).
  useEffect(() => setPrefs(loadPrefs()), []);

  const updatePrefs = (p: Prefs) => {
    setPrefs(p);
    savePrefs(p);
  };

  return (
    <>
      <header className="appbar">
        <div className="brand">
          <h1>
            <picture>
              <source srcSet="/logo-white.svg" media="(prefers-color-scheme: dark)" />
              <img src="/logo.svg" alt="Write4U" width={141} height={36} />
            </picture>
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
        <HandwritingApp prefs={prefs} />
      </div>
      <div hidden={tab !== "pdf"}>
        <PdfTools />
      </div>
      {tab === "settings" && <SettingsPanel prefs={prefs} set={updatePrefs} />}

      <footer className="muted credit">
        Built by{" "}
        <a href="https://bv2124.vercel.app/" target="_blank" rel="noopener noreferrer">
          bv2124.vercel.app
        </a>
      </footer>
    </>
  );
}
