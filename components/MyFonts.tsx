"use client";

// The "Your handwriting" controls: make, import, rename, download and delete personal fonts.

import { useRef, useState } from "react";
import { buildFonts, safeFamily } from "@/lib/buildFont";
import { FONT_EXT, MAX_VARIANTS, fromBackup, toBackup, type SavedFont } from "@/lib/fontFile";
import { deleteFont, newId, register, saveFont } from "@/lib/fontLibrary";
import { downloadBlob } from "@/lib/handwriting";
import CreateFont from "./CreateFont";

export default function MyFonts({
  current,
  onSaved,
  onDeleted,
  setStatus,
}: {
  current?: SavedFont; // the personal font selected in the Font list, if any
  onSaved: (font: SavedFont) => void;
  onDeleted: (id: string) => void;
  setStatus: (s: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<"new" | "edit" | null>(null);
  const [busy, setBusy] = useState(false); // a change is being saved; a second one would race it

  async function working(what: string, job: () => Promise<void>) {
    setBusy(true);
    setStatus(what);
    // A frame's pause so the message shows before the work starts.
    await new Promise((r) => setTimeout(r, 30));
    try {
      await job();
    } finally {
      setBusy(false);
    }
  }

  const stored = (ok: boolean, what: string) =>
    setStatus(ok ? `${what} Saved in this browser.` : `${what} This browser wouldn’t store it, so download a backup before closing.`);

  async function add(font: SavedFont) {
    await register(font);
    const ok = await saveFont(font);
    onSaved(font);
    stored(ok, `“${font.name}” is ready.`);
  }

  async function onImport(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    const backups = files.filter((f) => /\.json$/i.test(f.name));
    const fontFiles = files.filter((f) => FONT_EXT.test(f.name)).slice(0, MAX_VARIANTS);
    if (!backups.length && !fontFiles.length) {
      setStatus("Choose a .ttf, .otf, .woff, .woff2 or .write4u.json file.");
      return;
    }
    const base = { id: newId(), created: Date.now(), rev: 1 };
    await working("Importing…", async () => {
      try {
        for (const [i, file] of backups.entries()) {
          await add({ ...fromBackup(await file.text()), ...base, id: newId(), created: base.created + i });
        }
        if (fontFiles.length) {
          await add({
            ...base,
            created: base.created + backups.length,
            // "Name-2.otf" downloads come back as "Name".
            name: fontFiles[0].name.replace(FONT_EXT, "").replace(/-\d$/, "").slice(0, 60),
            scale: 1,
            files: await Promise.all(
              fontFiles.map(async (f) => ({ ext: f.name.split(".").pop()!.toLowerCase(), data: await f.arrayBuffer() }))
            ),
          });
        }
      } catch {
        setStatus("That file couldn’t be read as a font or a Write4U backup.");
      }
    });
  }

  async function rename() {
    if (!current) return;
    const name = window.prompt("Font name", current.name)?.trim().slice(0, 60);
    if (!name || name === current.name) return;
    await working("Renaming…", async () => {
      try {
        // Fonts made here are rebuilt so the downloaded file carries the new name too.
        const files = current.sheets ? buildFonts(current.sheets, name).map((data) => ({ data, ext: "otf" })) : current.files;
        await add({ ...current, name, files, rev: current.rev + 1 });
      } catch {
        setStatus("The font couldn’t be renamed.");
      }
    });
  }

  function download() {
    if (!current) return;
    const base = safeFamily(current.name);
    // map, not some: every file gets its own save prompt even if one is cancelled.
    const saved = current.files.map((f, i) =>
      downloadBlob(new Blob([f.data], { type: `font/${f.ext}` }), `${base}${i ? `-${i + 1}` : ""}.${f.ext}`)
    );
    if (!saved.includes(true)) return;
    setStatus(
      current.files.length > 1
        ? `Downloaded ${current.files.length} font files. Allow multiple downloads if your browser asks.`
        : "Font downloaded. Open it to install it on your computer."
    );
  }

  function backup() {
    if (!current) return;
    if (!downloadBlob(new Blob([toBackup(current)], { type: "application/json" }), `${safeFamily(current.name)}.write4u.json`)) return;
    setStatus("Backup downloaded. Import it on another device to keep editing.");
  }

  async function remove() {
    if (!current || !window.confirm(`Delete “${current.name}” from this browser?`)) return;
    await deleteFont(current.id);
    onDeleted(current.id);
    setStatus(`“${current.name}” was deleted.`);
  }

  return (
    <div className="ctl">
      Your handwriting
      <div className="row">
        <button type="button" className="btn small primary" disabled={busy} onClick={() => setDialog("new")}>
          Create my handwriting
        </button>
        <button
          type="button"
          className="btn small"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          title={`A font file (or ${MAX_VARIANTS} copies of one handwriting), or a .write4u.json backup`}
        >
          Import
        </button>
        {current && (
          <>
            {current.sheets && (
              <button type="button" className="btn small" disabled={busy} onClick={() => setDialog("edit")}>
                Edit letters
              </button>
            )}
            <button type="button" className="btn small" disabled={busy} onClick={rename}>
              Rename
            </button>
            <button type="button" className="btn small" disabled={busy} onClick={download}>
              Download font
            </button>
            <button type="button" className="btn small" disabled={busy} onClick={backup}>
              Backup
            </button>
            <button type="button" className="btn small" disabled={busy} onClick={remove}>
              Delete
            </button>
          </>
        )}
      </div>
      <input ref={fileRef} type="file" accept=".ttf,.otf,.woff,.woff2,.json" multiple hidden onChange={onImport} />
      {dialog && (
        <CreateFont
          edit={dialog === "edit" ? current : undefined}
          onClose={() => setDialog(null)}
          onSaved={(font, ok) => {
            setDialog(null);
            onSaved(font);
            stored(ok, `“${font.name}” is ready.`);
          }}
        />
      )}
    </div>
  );
}
