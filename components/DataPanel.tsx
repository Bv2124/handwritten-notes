"use client";

// "Your data": everything Write4U keeps in this browser, what is in it, and a way to delete each part or all of it.

import { useCallback, useEffect, useRef, useState } from "react";
import { safeFamily } from "@/lib/buildFont";
import { toBackup, type SavedFont } from "@/lib/fontFile";
import { clearLibrary, deleteFont, dropExtra, getExtra, readLibrary } from "@/lib/fontLibrary";
import type { Sheet } from "@/lib/glyphs";
import { downloadBlob } from "@/lib/handwriting";
import { NOTES_KEY, PREFS_KEY } from "@/lib/prefs";
import { SIGNATURE_KEY, WORKFLOWS_KEY } from "@/lib/pdfSaved";
import Icon from "./Icon";
import { ADS_ON } from "@/lib/ads";

/** What was cleared, so the app can drop its in-memory copy too. */
export type Cleared = { notes?: boolean; prefs?: boolean; fonts?: boolean; cover?: boolean };

type Snapshot = {
  notes: { raw: string; text: string; words: number; subject: string } | null;
  prefs: { raw: string; name: string; regNo: string; university: string; department: string; presetName: string } | null;
  fonts: SavedFont[];
  cover: { bytes: number } | null; // the uploaded title page, kept with the fonts
  draft: { name: string; letters: number; savedAt: number; bytes: number } | null; // an unfinished handwriting
  pdf: { key: string; label: string; detail: string; raw: string }[]; // the saved signature and workflows from the PDF tools
  other: { key: string; raw: string }[]; // anything else this site left in storage, e.g. from an older version
};

const KNOWN = [NOTES_KEY, PREFS_KEY, SIGNATURE_KEY, WORKFLOWS_KEY];

function readJson(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

async function snapshot(): Promise<Snapshot> {
  const notesRaw = localStorage.getItem(NOTES_KEY);
  const prefsRaw = localStorage.getItem(PREFS_KEY);
  const n = readJson(notesRaw);
  const p = readJson(prefsRaw);
  const text = str(n?.text);
  const other: Snapshot["other"] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    if (!KNOWN.includes(key)) other.push({ key, raw: localStorage.getItem(key) ?? "" });
  }
  const pdf: Snapshot["pdf"] = [];
  const sigRaw = localStorage.getItem(SIGNATURE_KEY);
  if (sigRaw !== null) pdf.push({ key: SIGNATURE_KEY, label: "Your signature", detail: "Remembered by Sign PDF", raw: sigRaw });
  const flowsRaw = localStorage.getItem(WORKFLOWS_KEY);
  if (flowsRaw !== null) {
    let names: string[] = [];
    try {
      const v = JSON.parse(flowsRaw);
      if (Array.isArray(v)) names = v.map((w) => str(w?.name)).filter(Boolean);
    } catch {}
    const n = names.length;
    pdf.push({ key: WORKFLOWS_KEY, label: n === 1 ? "1 saved workflow" : `${n} saved workflows`, detail: names.join(", ") || "From Create a workflow", raw: flowsRaw });
  }
  const [cover, draft] = await Promise.all([
    getExtra<{ image?: Blob }>("__cover__"),
    getExtra<{ sheets?: Sheet[]; name?: string; savedAt?: number }>("__draft__"),
  ]);
  const sheets = draft?.sheets ?? [];
  return {
    cover: cover?.image ? { bytes: cover.image.size } : null,
    draft: sheets.some((sh) => sh.length)
      ? {
          name: str(draft?.name),
          letters: sheets.reduce((n, sh) => n + sh.length, 0),
          savedAt: draft?.savedAt ?? 0,
          bytes: sheets.reduce((n, sh) => n + sh.reduce((m, g) => m + g.bits.byteLength, 0), 0),
        }
      : null,
    notes: notesRaw === null ? null : { raw: notesRaw, text, words: text.trim() ? text.trim().split(/\s+/).length : 0, subject: str((n?.title as Record<string, unknown> | undefined)?.subject) },
    prefs: prefsRaw === null ? null : { raw: prefsRaw, name: str(p?.name), regNo: str(p?.regNo), university: str(p?.university), department: str(p?.department), presetName: str(p?.presetName) },
    fonts: await readLibrary(),
    pdf,
    other,
  };
}

/** Bytes a stored string takes, near enough. */
const textBytes = (s: string) => new Blob([s]).size;
function fontBytes(f: SavedFont) {
  let n = f.files.reduce((sum, x) => sum + x.data.byteLength, 0);
  for (const sheet of f.sheets ?? []) for (const g of sheet) n += g.bits.byteLength;
  return n;
}
function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** A delete button that asks once more, in place, before doing anything. */
function ConfirmButton({ label, confirm, onConfirm, primary, disabled }: { label: string; confirm: string; onConfirm: () => void; primary?: boolean; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) yes.current?.focus();
  }, [asking]);
  if (!asking)
    return (
      <button type="button" className={primary ? "btn danger-solid" : "btn small danger"} disabled={disabled} onClick={() => setAsking(true)}>
        <Icon name="trash" />
        {label}
      </button>
    );
  return (
    <span className="confirm" role="group" aria-label={confirm}>
      <span className="confirm-q">{confirm}</span>
      <button
        ref={yes}
        type="button"
        className={primary ? "btn danger-solid" : "btn small danger-solid"}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        Yes, delete
      </button>
      <button type="button" className={primary ? "btn" : "btn small"} onClick={() => setAsking(false)} onKeyDown={(e) => e.key === "Escape" && setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="data-empty">{children}</p>;
}

export default function DataPanel({ onCleared }: { onCleared: (what: Cleared) => void }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setSnap(await snapshot()), []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function act(done: string, what: Cleared, job: () => void | Promise<void>) {
    setBusy(true);
    try {
      await job();
      onCleared(what);
      setStatus(done);
    } catch {
      setStatus("Something couldn’t be deleted. Reload the page and try again.");
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  const clearAll = () =>
    act("Everything is deleted. Write4U has nothing saved in this browser now.", { notes: true, prefs: true, fonts: true, cover: true }, async () => {
      await clearLibrary();
      localStorage.clear(); // only this site's storage; other sites can't be reached from here
      sessionStorage.clear();
    });

  if (!snap) return <main className="data" aria-busy="true" />;

  const total =
    (snap.notes ? textBytes(snap.notes.raw) : 0) +
    (snap.prefs ? textBytes(snap.prefs.raw) : 0) +
    snap.fonts.reduce((n, f) => n + fontBytes(f), 0) +
    (snap.cover?.bytes ?? 0) +
    (snap.draft?.bytes ?? 0) +
    snap.pdf.reduce((n, o) => n + textBytes(o.key + o.raw), 0) +
    snap.other.reduce((n, o) => n + textBytes(o.key + o.raw), 0);
  const items =
    (snap.notes ? 1 : 0) + (snap.prefs ? 1 : 0) + snap.fonts.length + (snap.cover ? 1 : 0) + (snap.draft ? 1 : 0) + snap.pdf.length + snap.other.length;

  return (
    <main className="data">
      <section className="trust">
        <span className="trust-icon">
          <Icon name="lock" />
        </span>
        <div>
          <h2>Your work stays on this device</h2>
          <p>
            Write4U has no accounts and no server copy of your work. Your text, your details and your handwriting fonts are kept in this
            browser’s own storage, on this device.{" "}
            {ADS_ON
              ? "None of it is ever sent to another website, including the ad service below."
              : "The app is also blocked from sending data to any other website."}
          </p>
          <ul className="trust-points">
            <li>Only this browser on this device can read it. Other browsers, devices and websites can’t.</li>
            <li>Deleting it here removes it for good. There is no copy anywhere else to restore it from.</li>
            <li>Clearing your browser’s “site data” for this site deletes it too.</li>
          </ul>
        </div>
      </section>

      {ADS_ON && (
        <section className="panel ads-note">
          <div className="panel-head">
            <h2>Ads</h2>
          </div>
          <div className="pad-block">
            <p>
              Write4U is free because of the ad shown beside the page on wide screens. The ad comes from Google AdSense, which is the only
              other website the page loads.
            </p>
            <ul className="trust-points">
              <li>
                Third-party vendors, including Google, use cookies to serve ads based on your earlier visits to this and other websites.
                Google’s advertising cookies let it and its partners show you ads based on those visits.
              </li>
              <li>
                You can turn off personalised ads in{" "}
                <a href="https://adssettings.google.com" target="_blank" rel="noopener noreferrer">
                  Google’s Ads Settings
                </a>
                , and read{" "}
                <a href="https://policies.google.com/technologies/partner-sites" target="_blank" rel="noopener noreferrer">
                  how Google uses data from sites that use its services
                </a>
                .
              </li>
              <li>Those cookies belong to Google. Deleting your Write4U data here doesn’t remove them; your browser’s cookie settings do.</li>
            </ul>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Saved in this browser</h2>
            <span className="muted">
              {items ? `${items} ${items === 1 ? "item" : "items"}, about ${size(total)}` : "Nothing is saved"}
            </span>
          </div>
          <ConfirmButton primary label="Delete everything" confirm="Delete all of it from this browser?" disabled={busy || !items} onConfirm={clearAll} />
        </div>

        <div className="data-list">
          <article className="data-item">
            <header>
              <h3>Your text and page options</h3>
              {snap.notes && <span className="muted">{size(textBytes(snap.notes.raw))}</span>}
            </header>
            {snap.notes ? (
              <>
                <p className="muted">The text in the editor, the font you picked, size, ink, paper and the title page fields.</p>
                <dl className="data-facts">
                  <div>
                    <dt>Text</dt>
                    <dd>
                      {snap.notes.words} {snap.notes.words === 1 ? "word" : "words"}
                      {snap.notes.text.trim() && <q className="data-peek">{snap.notes.text.trim().split("\n")[0].slice(0, 80)}</q>}
                    </dd>
                  </div>
                  {snap.notes.subject && (
                    <div>
                      <dt>Subject</dt>
                      <dd>{snap.notes.subject}</dd>
                    </div>
                  )}
                </dl>
                <div className="row">
                  {snap.notes.text.trim() && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => downloadBlob(new Blob([snap.notes!.text], { type: "text/plain" }), "my-notes.txt")}
                    >
                      Download text
                    </button>
                  )}
                  <ConfirmButton
                    label="Delete"
                    confirm="Delete your text and page options?"
                    disabled={busy}
                    onConfirm={() => act("Your text and page options are deleted.", { notes: true }, () => localStorage.removeItem(NOTES_KEY))}
                  />
                </div>
              </>
            ) : (
              <Empty>Nothing saved. It is saved again as soon as you type or change an option.</Empty>
            )}
          </article>

          <article className="data-item">
            <header>
              <h3>Your details and preset</h3>
              {snap.prefs && <span className="muted">{size(textBytes(snap.prefs.raw))}</span>}
            </header>
            {snap.prefs ? (
              <>
                <p className="muted">From the Handwriting tab: your title page details and your one-click preset.</p>
                <dl className="data-facts">
                  {(
                    [
                      ["Name", snap.prefs.name],
                      ["Register number", snap.prefs.regNo],
                      ["University", snap.prefs.university],
                      ["Department", snap.prefs.department],
                      ["Preset", snap.prefs.presetName],
                    ] as const
                  )
                    .filter(([, v]) => v)
                    .map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                </dl>
                <div className="row">
                  <ConfirmButton
                    label="Delete"
                    confirm="Delete your details and preset?"
                    disabled={busy}
                    onConfirm={() => act("Your details and preset are deleted.", { prefs: true }, () => localStorage.removeItem(PREFS_KEY))}
                  />
                </div>
              </>
            ) : (
              <Empty>Nothing saved. Your details are saved once you fill in the title page or save a preset on the Handwriting tab.</Empty>
            )}
          </article>

          <article className="data-item">
            <header>
              <h3>Your handwriting fonts</h3>
              {snap.fonts.length > 0 && <span className="muted">{size(snap.fonts.reduce((n, f) => n + fontBytes(f), 0))}</span>}
            </header>
            {snap.fonts.length ? (
              <>
                <p className="muted">
                  Fonts you made or imported, with the letters cut from your photos (the photos themselves are not kept). Download a backup first
                  to use one on another device.
                </p>
                <ul className="data-fonts">
                  {snap.fonts.map((f) => (
                    <li key={f.id}>
                      <span className="data-font-name">
                        <strong>{f.name}</strong>
                        <span className="muted">
                          {f.created ? `Added ${new Date(f.created).toLocaleDateString()} · ` : ""}
                          {size(fontBytes(f))}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => downloadBlob(new Blob([toBackup(f)], { type: "application/json" }), `${safeFamily(f.name)}.write4u.json`)}
                      >
                        Backup
                      </button>
                      <ConfirmButton
                        label="Delete"
                        confirm={`Delete “${f.name}”?`}
                        disabled={busy}
                        onConfirm={() => act(`“${f.name}” is deleted.`, { fonts: true }, () => deleteFont(f.id))}
                      />
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <Empty>No fonts saved. “Create my handwriting” under Options makes one.</Empty>
            )}
          </article>

          {(snap.cover || snap.draft) && (
            <article className="data-item">
              <header>
                <h3>Title page and unfinished handwriting</h3>
              </header>
              <p className="muted">Kept with your fonts so they are still here next time.</p>
              <ul className="data-fonts">
                {snap.cover && (
                  <li>
                    <span className="data-font-name">
                      <strong>Your uploaded title page</strong>
                      <span className="muted">{size(snap.cover.bytes)}</span>
                    </span>
                    <ConfirmButton
                      label="Delete"
                      confirm="Delete your title page?"
                      disabled={busy}
                      onConfirm={() => act("Your title page is deleted.", { cover: true }, () => dropExtra("__cover__"))}
                    />
                  </li>
                )}
                {snap.draft && (
                  <li>
                    <span className="data-font-name">
                      <strong>Unfinished handwriting{snap.draft.name ? ` “${snap.draft.name}”` : ""}</strong>
                      <span className="muted">
                        {snap.draft.letters} {snap.draft.letters === 1 ? "letter" : "letters"}{snap.draft.savedAt ? ` · ${new Date(snap.draft.savedAt).toLocaleDateString()}` : ""} · {size(snap.draft.bytes)}
                      </span>
                    </span>
                    <ConfirmButton
                      label="Delete"
                      confirm="Delete the unfinished handwriting?"
                      disabled={busy}
                      onConfirm={() => act("The unfinished handwriting is deleted.", {}, () => dropExtra("__draft__"))}
                    />
                  </li>
                )}
              </ul>
            </article>
          )}

          {snap.pdf.length > 0 && (
            <article className="data-item">
              <header>
                <h3>PDF tools</h3>
              </header>
              <p className="muted">Kept only because you asked: a signature you chose to remember, and workflows you saved.</p>
              <ul className="data-fonts">
                {snap.pdf.map((o) => (
                  <li key={o.key}>
                    <span className="data-font-name">
                      <strong>{o.label}</strong>
                      <span className="muted">
                        {o.detail} · {size(textBytes(o.key + o.raw))}
                      </span>
                    </span>
                    <ConfirmButton
                      label="Delete"
                      confirm={`Delete ${o.key === SIGNATURE_KEY ? "your saved signature" : "your saved workflows"}?`}
                      disabled={busy}
                      onConfirm={() => act(o.key === SIGNATURE_KEY ? "Your saved signature is deleted." : "Your saved workflows are deleted.", {}, () => localStorage.removeItem(o.key))}
                    />
                  </li>
                ))}
              </ul>
            </article>
          )}

          {snap.other.length > 0 && (
            <article className="data-item">
              <header>
                <h3>Other saved items</h3>
              </header>
              <p className="muted">Left by an older version of Write4U. The app no longer uses them.</p>
              <ul className="data-fonts">
                {snap.other.map((o) => (
                  <li key={o.key}>
                    <span className="data-font-name">
                      <code>{o.key}</code>
                      <span className="muted">{size(textBytes(o.key + o.raw))}</span>
                    </span>
                    <ConfirmButton
                      label="Delete"
                      confirm={`Delete “${o.key}”?`}
                      disabled={busy}
                      onConfirm={() => act(`“${o.key}” is deleted.`, {}, () => localStorage.removeItem(o.key))}
                    />
                  </li>
                ))}
              </ul>
            </article>
          )}
        </div>
        <p className="status" role="status" aria-live="polite">
          {status}
        </p>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Never saved</h2>
          <span className="muted">Kept in memory only, gone when you close or reload the tab</span>
        </div>
        <ul className="never">
          <li>PDFs and images you open in PDF tools</li>
          <li>Photos of your writing used by “Match my writing” and “Create my handwriting”</li>
          <li>The handwritten page previews (files you download go to your own Downloads folder)</li>
        </ul>
      </section>
    </main>
  );
}
