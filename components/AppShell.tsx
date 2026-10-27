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
          <span className="logo" aria-hidden>
            <Icon name="pen" />
          </span>
          <div>
            <h1>Handwritten notes</h1>
            <p>{TABS.find((t) => t.id === tab)!.sub}</p>
          </div>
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
    </>
  );
}
