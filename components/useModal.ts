"use client";

import { useEffect, useRef } from "react";

/**
 * Opens a <dialog> as a modal for as long as the component is mounted.
 * - If the browser closes it by itself (Chrome closes on a second Esc even when the first was cancelled),
 *   `onClose` runs, so the app never keeps a closed dialog mounted and its button stays usable.
 * - When it goes away, keyboard focus returns to whatever opened it.
 */
export function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!d.open) d.showModal();
    // close() sends its "close" event later, as a separate task. In development React mounts twice, so the event
    // from the first close() arrives after the dialog has been opened again: that one is ignored.
    const closedByBrowser = () => {
      if (!d.open) latest.current();
    };
    d.addEventListener("close", closedByBrowser);
    return () => {
      d.removeEventListener("close", closedByBrowser);
      if (d.open) d.close();
      // Only if it is still on the page; a deleted font's button, for example, is gone.
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return ref;
}
