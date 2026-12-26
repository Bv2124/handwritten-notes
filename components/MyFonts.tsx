"use client";

// The "Your handwriting" controls: make, import, rename, download and delete personal fonts.

import { useRef, useState } from "react";
import { buildFonts, safeFamily } from "@/lib/buildFont";
import { FONT_EXT, MAX_VARIANTS, fromBackupFile, hasLetters, toBackup, toBackupAll, uniqueName, type SavedFont } from "@/lib/fontFile";
import { newId, register, removeFont, saveFont } from "@/lib/fontLibrary";
import { downloadBlob } from "@/lib/handwriting";
import { DOC_ACCEPT } from "@/lib/docxImport";
import CreateFont, { readFile, type Photo } from "./CreateFont";
import { askConfirm, askText } from "./ask";

const NEWER = "This font was changed in another tab, so this change wasn’t saved. Reload the page to see the latest version.";

export default function MyFonts({
  current,
  names,
  all = [],
  onSaved,
  onDeleted,
  setStatus,
  onDocument,
}: {
  current?: SavedFont; // the personal font selected in the Font list, if any
  names: string[]; // names of all personal fonts, so new ones get a name of their own
  all?: SavedFont[]; // every personal font, for backing them all up in one file
  onSaved: (font: SavedFont, stored: boolean) => void;
  onDeleted: (id: string) => void;
  setStatus: (s: string) => void;
  onDocument: (file: File) => Promise<void>; // puts a document's text into Your text
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<"new" | "edit" | null>(null);
  const [startPhotos, setStartPhotos] = useState<Photo[]>(); // sheet pages picked with Import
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

  /** Registers and stores a font. Returns false when another tab holds a newer version (nothing changes then). */
  async function add(font: SavedFont): Promise<boolean> {
    await register(font);
    const outcome = await saveFont(font);
    if (outcome === "newer") {
      await register(current?.id === font.id ? current : font); // put back what is shown
      return false;
    }
    onSaved(font, outcome === "saved");
    return true;
  }

  /**
   * One Import button for everything a user might pick here, each sent where it belongs:
   * fonts and backups are added to the font list; a scan or photo of the filled-in sheet opens
   * "Create my handwriting" with those pages; any other PDF, and Word or text files, go into Your text.
   */
  async function onImport(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    const isPdf = (f: File) => /\.pdf$/i.test(f.name) || f.type === "application/pdf";
    const isImage = (f: File) => f.type.startsWith("image/");
    const fonts = files.filter((f) => /\.json$/i.test(f.name) || FONT_EXT.test(f.name));
    const scans = files.filter((f) => !fonts.includes(f) && (isPdf(f) || isImage(f)));
    const documents = files.filter((f) => !fonts.includes(f) && !scans.includes(f));
    if (fonts.length) await importFonts(fonts);

    const sheet: Photo[] = [];
    const notes: string[] = [];
    if (scans.length)
      await working("Reading…", async () => {
        for (const file of scans) {
          const room = MAX_VARIANTS - sheet.length;
          let pages: Photo[] = [];
          try {
            pages = await readFile(file, Math.max(room, 1));
          } catch {
            if (isImage(file)) notes.push(`Couldn’t open ${file.name}. Use a JPG or PNG photo (on iPhone, share it as JPG).`);
            else documents.push(file); // the document importer explains what is wrong with it
            continue;
          }
          // A PDF counts as a sheet only if the corner squares are found; otherwise it is a document to write out.
          // A photo can only be a sheet: where the squares aren't found, the font maker lets you tap them.
          if (isPdf(file) && !pages.some((p) => p.auto)) documents.push(file);
          else if (room <= 0) notes.push(`Only ${MAX_VARIANTS} copies of the sheet are used, so ${file.name} was left out.`);
          else sheet.push(...pages.slice(0, room));
        }
      });
    for (const file of documents) await onDocument(file);
    if (sheet.length) {
      setStartPhotos(sheet);
      setDialog("new");
    }
    if (notes.length) setStatus(notes.join(" "));
    else if (sheet.length) setStatus("Your handwriting sheet is open in “Create my handwriting”.");
  }

  async function importFonts(files: File[]) {
    const backups = files.filter((f) => /\.json$/i.test(f.name));
    const allFontFiles = files.filter((f) => FONT_EXT.test(f.name));
    const fontFiles = allFontFiles.slice(0, MAX_VARIANTS);
    const other = files.filter((f) => !backups.includes(f) && !allFontFiles.includes(f));
    if (!backups.length && !fontFiles.length) {
      setStatus("Choose a .ttf, .otf, .woff, .woff2 or .write4u.json file.");
      return;
    }
    await working("Importing…", async () => {
      // Each file on its own, so one bad file doesn't hide the ones that worked.
      const done: string[] = [];
      const failed: string[] = [];
      let notStored = false;
      const taken = [...names];
      const created = Date.now();
      const tryAdd = async (label: string, make: () => Promise<Omit<SavedFont, "id" | "created" | "rev">>) => {
        try {
          const font = await make();
          const name = uniqueName(font.name, taken);
          const saved = { ...font, name, id: newId(), created: created + done.length, rev: 1 };
          await register(saved);
          const outcome = await saveFont(saved);
          onSaved(saved, outcome === "saved");
          if (outcome !== "saved") notStored = true;
          taken.push(name);
          done.push(`“${name}”`);
        } catch {
          failed.push(label);
        }
      };
      for (const file of backups) {
        let inside: ReturnType<typeof fromBackupFile>;
        try {
          inside = fromBackupFile(await file.text());
        } catch {
          failed.push(file.name);
          continue;
        }
        // A backup of all fonts holds several; each is added on its own.
        for (const [k, font] of inside.entries())
          await tryAdd(inside.length > 1 ? `font ${k + 1} in ${file.name}` : file.name, async () => {
            if (font instanceof Error) throw font;
            return font;
          });
      }
      if (fontFiles.length) {
        await tryAdd(fontFiles.map((f) => f.name).join(", "), async () => ({
          // "Name-2.otf" downloads come back as "Name".
          name: fontFiles[0].name.replace(FONT_EXT, "").replace(/-\d$/, "").slice(0, 60),
          scale: 1,
          files: await Promise.all(
            fontFiles.map(async (f) => ({ ext: f.name.split(".").pop()!.toLowerCase(), data: await f.arrayBuffer() }))
          ),
        }));
      }
      const parts = [
        done.length ? `Imported ${done.join(", ")}.` : "",
        fontFiles.length > 1 && failed.length === 0 ? `The ${fontFiles.length} font files became one font, with letters mixed between them.` : "",
        allFontFiles.length > MAX_VARIANTS ? `Only the first ${MAX_VARIANTS} font files were used.` : "",
        failed.length ? `Couldn’t read ${failed.join("; ")} as a font or a Write4U backup.` : "",
        other.length ? `Skipped ${other.map((f) => f.name).join(", ")}: not a font or backup file.` : "",
        notStored ? "This browser wouldn’t store them, so they will be gone when you close this page." : done.length ? "Saved in this browser." : "",
      ];
      setStatus(parts.filter(Boolean).join(" "));
    });
  }

  async function rename() {
    if (!current) return;
    const name = (await askText("New name for this font", current.name, { ok: "Rename" }))?.trim().slice(0, 60);
    if (!name || name === current.name) return;
    await working("Renaming…", async () => {
      try {
        // Fonts made here are rebuilt so the downloaded file carries the new name too.
        const files = hasLetters(current) ? buildFonts(current.sheets!, name).map((data) => ({ data, ext: "otf" })) : current.files;
        const saved = { ...current, name, files, rev: current.rev + 1 };
        if (!(await add(saved))) return setStatus(NEWER);
        stored(true, `Renamed to “${name}”.`);
      } catch {
        setStatus("The font couldn’t be renamed.");
      }
    });
  }

  function download() {
    if (!current) return;
    // One file: the first copy is the one to install. The others only vary the letters inside Write4U,
    // and the backup keeps them all.
    const [first] = current.files;
    if (!downloadBlob(new Blob([first.data], { type: `font/${first.ext}` }), `${safeFamily(current.name)}.${first.ext}`)) return;
    setStatus(
      current.files.length > 1
        ? `Font downloaded. Open it to install it on your computer. Your other ${current.files.length - 1} ${current.files.length === 2 ? "copy is" : "copies are"} only used inside Write4U; “Backup” keeps them all.`
        : "Font downloaded. Open it to install it on your computer."
    );
  }

  function backupAll() {
    if (!downloadBlob(new Blob([toBackupAll(all)], { type: "application/json" }), "my-handwriting-fonts.write4u.json")) return;
    setStatus(`Backup of all ${all.length} fonts downloaded. Import it on another device, or here after clearing your data, to get them all back.`);
  }

  function backup() {
    if (!current) return;
    if (!downloadBlob(new Blob([toBackup(current)], { type: "application/json" }), `${safeFamily(current.name)}.write4u.json`)) return;
    setStatus("Backup downloaded. Import it on another device to keep editing.");
  }

  async function remove() {
    if (!current) return;
    const sure = await askConfirm(
      `Delete “${current.name}” from this browser? This can’t be undone. Choose Cancel and use “Backup” first if you might want it again.`,
      { ok: "Delete", danger: true }
    );
    if (!sure) return;
    const gone = await removeFont(current.id);
    onDeleted(current.id);
    setStatus(
      gone
        ? `“${current.name}” was deleted.`
        : `“${current.name}” is hidden for now, but this browser wouldn’t delete it, so it will be back next time. Try again later, or use “Your data”.`
    );
  }

  return (
    <div className="ctl">
      Your handwriting
      <span className="ctl-hint">Your exact letters, from a sheet you print and fill in (about 15 minutes).</span>
      <div className="row">
        <button type="button" className="btn small primary" disabled={busy} onClick={() => setDialog("new")}>
          Create my handwriting
        </button>
        <button
          type="button"
          className="btn small"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          title={`A font file (or ${MAX_VARIANTS} copies of one handwriting) or a .write4u.json backup; a scan or photo of your filled-in sheet; or a PDF or Word document to write out`}
        >
          Import
        </button>
        {current && (
          <>
            {hasLetters(current) && (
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
        {all.length > 1 && (
          <button type="button" className="btn small" disabled={busy} onClick={backupAll} title="One file with every font you made or imported">
            Back up all {all.length} fonts
          </button>
        )}
      </div>
      <input ref={fileRef} type="file" accept={`.ttf,.otf,.woff,.woff2,.json,image/*,${DOC_ACCEPT},.doc`} multiple hidden onChange={onImport} />
      {dialog && (
        <CreateFont
          edit={dialog === "edit" ? current : undefined}
          takenNames={names}
          startPhotos={dialog === "new" ? startPhotos : undefined}
          onClose={() => {
            setDialog(null);
            setStartPhotos(undefined);
          }}
          onSaved={(font, ok) => {
            setDialog(null);
            setStartPhotos(undefined);
            onSaved(font, ok);
            stored(ok, `“${font.name}” is ready.`);
          }}
        />
      )}
    </div>
  );
}
