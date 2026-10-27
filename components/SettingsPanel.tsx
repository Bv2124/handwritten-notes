"use client";

import { DEFAULT_PREFS, type Identity, type Prefs } from "@/lib/prefs";
import StyleControls from "./StyleControls";

export default function SettingsPanel({ prefs, set }: { prefs: Prefs; set: (p: Prefs) => void }) {
  const field = (label: string, key: keyof Identity, hint?: string) => (
    <label className="ctl wide">
      {label}
      <input type="text" value={prefs[key]} placeholder={hint} onChange={(e) => set({ ...prefs, [key]: e.target.value })} />
    </label>
  );

  return (
    <main className="settings">
      <section className="panel">
        <div className="panel-head">
          <h2>Title page details</h2>
          <span className="muted">Used on every generated title page</span>
        </div>
        <div className="form-grid">
          {field("Name", "name")}
          {field("Register number", "regNo")}
          {field("University", "university")}
          {field("Department or programme line", "department", "Leave empty to skip")}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Quick preset</h2>
          <button className="btn" onClick={() => set({ ...prefs, presetName: DEFAULT_PREFS.presetName, preset: DEFAULT_PREFS.preset })}>
            Reset to default
          </button>
        </div>
        <p className="muted pad">
          One click on this button in the Handwriting tab applies everything below. The font and your text stay as they are.
        </p>
        <div className="form-grid">
          <label className="ctl wide">
            Button name
            <input type="text" value={prefs.presetName} onChange={(e) => set({ ...prefs, presetName: e.target.value })} />
          </label>
        </div>
        <div className="controls">
          <StyleControls v={prefs.preset} set={(patch) => set({ ...prefs, preset: { ...prefs.preset, ...patch } })} />
        </div>
      </section>

      <p className="muted privacy">Settings are saved in this browser.</p>
    </main>
  );
}
