"use client";

import { useEffect } from "react";

export type Tone = "info" | "success" | "error";
export type Note = { id: number; text: string; tone: Tone; action?: { label: string; run: () => void } };

let n = 0;
/** A message for the toast. An empty text clears it. */
export const note = (text: string, tone: Tone = "info", action?: Note["action"]): Note | null =>
  text ? { id: ++n, text, tone, action } : null;

/**
 * Messages shown at the bottom of the screen, in view whichever panel or tab you are in. Errors are red and stay
 * until closed; other messages go after a few seconds (longer when they offer an action such as Undo).
 */
export default function Toast({ note, onClose }: { note: Note | null; onClose: () => void }) {
  useEffect(() => {
    if (!note || note.tone === "error") return;
    const t = setTimeout(onClose, note.action ? 10000 : 6000);
    return () => clearTimeout(t);
  }, [note, onClose]);

  return (
    <div className="toast-region">
      {/* Always present, so screen readers announce each message. */}
      <p className="sr-only" role="status" aria-live="polite">
        {note && note.tone !== "error" ? note.text : ""}
      </p>
      <p className="sr-only" role="alert">
        {note?.tone === "error" ? note.text : ""}
      </p>
      {note && (
        <div key={note.id} className="toast" data-tone={note.tone}>
          <span aria-hidden="true">{note.text}</span>
          {note.action && (
            <button
              type="button"
              className="btn small"
              onClick={() => note.action!.run()}
            >
              {note.action.label}
            </button>
          )}
          <button type="button" className="toast-x" aria-label="Dismiss message" onClick={onClose}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
