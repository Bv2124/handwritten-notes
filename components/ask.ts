"use client";

// Questions asked in the page's own dialog instead of window.confirm / window.prompt. The browser's boxes
// can't be styled or read well by screen readers, and once a user ticks "don't let this page ask again" they
// silently answer Cancel, which left buttons that did nothing.

type Choice = { ok?: string; cancel?: string; danger?: boolean };

function open<T>(build: (d: HTMLDialogElement, done: (v: T) => void) => void, none: T): Promise<T> {
  return new Promise((resolve) => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const d = document.createElement("dialog");
    d.className = "ask-dialog";
    let settled = false;
    const done = (v: T) => {
      if (settled) return;
      settled = true;
      if (d.open) d.close();
      d.remove();
      if (opener?.isConnected) opener.focus();
      resolve(v);
    };
    build(d, done);
    // Esc, or the dialog closing any other way, counts as Cancel.
    d.addEventListener("cancel", (e) => {
      e.preventDefault();
      done(none);
    });
    d.addEventListener("close", () => done(none));
    document.body.appendChild(d);
    d.showModal();
  });
}

function buttons(d: HTMLElement, choice: Choice, onOk: () => void, onCancel: () => void) {
  const row = document.createElement("div");
  row.className = "row";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "btn";
  cancel.textContent = choice.cancel ?? "Cancel";
  cancel.addEventListener("click", onCancel);
  const ok = document.createElement("button");
  ok.type = "submit";
  ok.className = choice.danger ? "btn danger-solid" : "btn primary";
  ok.textContent = choice.ok ?? "OK";
  ok.addEventListener("click", (e) => {
    e.preventDefault();
    onOk();
  });
  row.append(cancel, ok);
  d.append(row);
  return { ok, cancel };
}

function message(d: HTMLElement, text: string, id: string) {
  const p = document.createElement("p");
  p.id = id;
  p.textContent = text;
  d.append(p);
  d.setAttribute("aria-labelledby", id);
}

let n = 0;

/** Yes/no in the page. Resolves true for the main button, false for Cancel or Esc. */
export function askConfirm(text: string, choice: Choice = {}): Promise<boolean> {
  return open<boolean>((d, done) => {
    d.setAttribute("role", "alertdialog");
    message(d, text, `ask-${++n}`);
    // The safe answer has focus, so Enter on a destructive question doesn't destroy anything.
    const { ok, cancel } = buttons(d, choice, () => done(true), () => done(false));
    (choice.danger ? cancel : ok).autofocus = true;
  }, false);
}

/** A line of text in the page. Resolves the text, or null for Cancel or Esc. */
export function askText(text: string, value: string, choice: Choice & { max?: number } = {}): Promise<string | null> {
  return open<string | null>((d, done) => {
    const form = document.createElement("form");
    form.method = "dialog";
    const id = `ask-${++n}`;
    const label = document.createElement("label");
    label.htmlFor = `${id}-in`;
    label.id = id;
    label.textContent = text;
    const input = document.createElement("input");
    input.id = `${id}-in`;
    input.type = "text";
    input.value = value;
    input.maxLength = choice.max ?? 60;
    input.autofocus = true;
    form.append(label, input);
    d.append(form);
    d.setAttribute("aria-labelledby", id);
    buttons(form, choice, () => done(input.value), () => done(null));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      done(input.value);
    });
    queueMicrotask(() => input.select());
  }, null);
}
