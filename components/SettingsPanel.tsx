"use client";

import { DEFAULT_PREFS, type Identity, type Prefs } from "@/lib/prefs";
import StyleControls from "./StyleControls";
import Icon from "./Icon";

export default function SettingsPanel({ prefs, set, onManageData }: { prefs: Prefs; set: (p: Prefs) => void; onManageData: () => void }) {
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
          <span className="muted">Used on every generated title page. You can also fill these in under Options › Title page.</span>
        </div>
        <div className="form-grid">
          {field("Name", "name", "As it should appear on the title page")}
          {field("Register / roll number", "regNo")}
          {field("University or college", "university")}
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
          “Apply” on the Handwriting tab sets everything below in one click, and the message it shows lets you undo it. The font and your text
          stay as they are.
        </p>
        <div className="form-grid">
          <label className="ctl wide">
            Preset name
            <input type="text" value={prefs.presetName} onChange={(e) => set({ ...prefs, presetName: e.target.value })} />
          </label>
        </div>
        <div className="opt-groups">
          <StyleControls v={prefs.preset} set={(patch) => set({ ...prefs, preset: { ...prefs.preset, ...patch } })} />
        </div>
      </section>

      <p className="muted privacy">
        <button type="button" className="local-note" onClick={onManageData}>
          <Icon name="lock" />
          Settings are saved only in this browser. See or delete them
        </button>
      </p>
    </main>
  );
}
