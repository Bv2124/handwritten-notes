"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A button that opens a short list of actions. Closes on a choice, on Esc (focus goes back to the button) and on a
 * click elsewhere; ↑/↓ move between the items.
 */
export default function Menu({ label, disabled, children }: { label: string; disabled?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = () => [...(box.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <div className="menu" ref={box}>
      <button ref={button} type="button" className="btn small" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        {label} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div
          className="menu-list"
          role="menu"
          aria-label={label}
          onClick={(e) => (e.target as HTMLElement).closest('[role="menuitem"]') && setOpen(false)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const all = items();
            const i = all.indexOf(document.activeElement as HTMLButtonElement);
            all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onClick, danger, disabled, children }: { onClick: () => void; danger?: boolean; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" role="menuitem" className="menu-item" data-danger={danger || undefined} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

/** A heading between groups of items. */
export function MenuLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="menu-label" role="presentation">
      {children}
    </span>
  );
}
