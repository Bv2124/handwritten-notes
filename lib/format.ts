// Toolbar edits for the editor: each returns the new text and the selection to restore.
import { LINE_PREFIX, normalizeLine } from "./parse.ts";

export type Edit = { text: string; start: number; end: number };
export type LineKind = "heading" | "section" | "center" | "bullet" | "arrow" | "numbered";

const PREFIX: Record<LineKind, (i: number) => string> = {
  heading: () => "# ",
  section: () => "## ",
  center: () => "::center ",
  bullet: () => "* ",
  arrow: () => "=> ",
  numbered: (i) => `${i + 1}. `,
};
// The prefixes a toolbar style replaces, so switching e.g. heading -> center swaps instead of stacking.
const ANY = /^(#{1,3}\s+|::center\s*|\*\s+|=>\s*|\d+\.\s+)/;
const KIND_OF = (line: string): LineKind | null => {
  const m = line.match(ANY)?.[1];
  if (!m) return null;
  if (m.startsWith("##")) return m.startsWith("###") ? "heading" : "section";
  if (m.startsWith("#")) return "heading";
  if (m.startsWith("::")) return "center";
  if (m.startsWith("*")) return "bullet";
  if (m.startsWith("=>")) return "arrow";
  return "numbered";
};

// Lines that are a whole block of their own; styling them would print the markup.
const BLOCK_LINE = /^\s*(---page\s*$|\||!\[[^\]]*\]\(\S+\)\s*$)/;

/** Start and end offsets of the whole lines the selection touches (a selection ending right after "\n" stops there). */
function lineSpan(text: string, start: number, end: number) {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const nl = text.indexOf("\n", end > start && text[end - 1] === "\n" ? end - 1 : end);
  return { from, to: nl < 0 ? text.length : nl };
}

/** Sets (or, if every selected line already has it, removes) a line style on all lines touched by the selection. */
export function styleLines(text: string, start: number, end: number, kind: LineKind): Edit {
  const { from, to } = lineSpan(text, start, end);
  const styleable = (l: string) => l.trim() && !BLOCK_LINE.test(l);
  const lines = text.slice(from, to).split("\n").map((l) => (styleable(l) ? normalizeLine(l.trim()) : l));
  const filled = lines.filter(styleable);
  const off = filled.length > 0 && filled.every((l) => KIND_OF(l) === kind);
  let n = 0;
  const out = lines
    .map((l) => (styleable(l) ? (off ? "" : PREFIX[kind](n++)) + l.replace(ANY, "") : l))
    .join("\n");
  return { text: text.slice(0, from) + out + text.slice(to), start: from, end: from + out.length };
}

/**
 * Wraps the selected words in `mark` ("**" or "$"), line by line, leaving line markers like "::center " outside.
 * Selecting text that is already wrapped unwraps it. With nothing selected, inserts a selected placeholder.
 */
export function wrap(text: string, start: number, end: number, mark: string, placeholder: string): Edit {
  const { from, to } = lineSpan(text, start, end);
  if (start === end) {
    const lineText = text.slice(from, to);
    if (BLOCK_LINE.test(lineText)) return { text, start, end };
    // Never type inside a line marker ("::cen**x**ter") or inside existing math/bold marks.
    const pre = lineText.match(LINE_PREFIX)?.[0].length ?? 0;
    let at = Math.max(start, from + pre);
    if (insideMarks(text.slice(from, at))) at = to;
    const ins = mark + placeholder + mark;
    return { text: text.slice(0, at) + ins + text.slice(at), start: at + mark.length, end: at + mark.length + placeholder.length };
  }
  const out: string[] = [];
  let pos = from;
  for (const line of text.slice(from, to).split("\n")) {
    const pre = line.match(LINE_PREFIX)?.[0].length ?? 0;
    out.push(BLOCK_LINE.test(line) ? line : line.slice(0, pre) + toggleMark(line.slice(pre), mark, start - pos - pre, end - pos - pre));
    pos += line.length + 1;
  }
  const joined = out.join("\n");
  return { text: text.slice(0, from) + joined + text.slice(to), start: from, end: from + joined.length };
}

/**
 * Marks (or, if all already marked, unmarks) characters [a, b) of `s`, counted in `s` itself.
 * Strips the marks, flips the chosen characters, then writes marks back, so they always come in pairs
 * and never hug a space ("** word**" isn't bold markup).
 */
function toggleMark(s: string, mark: string, a: number, b: number): string {
  // shortcut: a line with an unpaired mark (money like "$5") is left alone; new pairs would re-pair with it.
  if ((s.split(mark).length - 1) % 2) return s;
  const chars: { ch: string; on: boolean; at: number }[] = [];
  let on = false;
  for (let i = 0; i < s.length; ) {
    if (s.startsWith(mark, i)) {
      on = !on;
      i += mark.length;
    } else {
      // The other mark ("**" while toggling "$") moves as one piece; splitting it would print a "*".
      const ch = mark !== "**" && s.startsWith("**", i) ? "**" : s[i];
      chars.push({ ch, on, at: i });
      i += ch.length;
    }
  }
  const picked = chars.filter((c) => c.at >= a && c.at < b);
  const words = picked.filter((c) => /\S/.test(c.ch));
  if (!words.length) return s;
  const state = !words.every((c) => c.on);
  const first = picked.indexOf(words[0]);
  const last = picked.lastIndexOf(words[words.length - 1]);
  picked.slice(first, last + 1).forEach((c) => (c.on = state));
  // Spaces at the edge of a marked run stay outside it.
  for (let i = 0; i < chars.length; i++) {
    if (!chars[i].on || /\S/.test(chars[i].ch)) continue;
    const before = chars.slice(0, i).reverse().find((c) => /\S/.test(c.ch));
    const after = chars.slice(i + 1).find((c) => /\S/.test(c.ch));
    if (!before?.on || !after?.on) chars[i].on = false;
  }
  let res = "";
  on = false;
  for (const c of chars) {
    if (c.on !== on) res += mark;
    on = c.on;
    res += c.ch;
  }
  return on ? res + mark : res;
}

type Tool = [label: string, title: string, fn: (text: string, start: number, end: number) => Edit];
const line = (k: LineKind): Tool[2] => (t, a, b) => styleLines(t, a, b, k);
/** The editor toolbar, in display order. */
export const TOOLS: Tool[] = [
  ["Heading", "Make the line a heading (#). Click again to undo.", line("heading")],
  ["Section", "Make the line a section title (##)", line("section")],
  ["Center", "Center the line (::center)", line("center")],
  ["Bold", "Bold the selected words (**bold**). Click again to undo.", (t, a, b) => wrap(t, a, b, "**", "bold text")],
  ["• Bullet", "Bullet the selected lines (*)", line("bullet")],
  ["⇒ Arrow", "Arrow bullet the selected lines (=>)", line("arrow")],
  ["1. List", "Number the selected lines", line("numbered")],
  ["Math", "Write the selection as math ($x^2$)", (t, a, b) => wrap(t, a, b, "$", "x^2")],
  ["Table", "Insert a table", (t, a, b) => insertBlock(t, a, b, "| Column 1 | Column 2 |\n| --- | --- |\n| a | b |")],
  ["New page", "Start a new page here (---page)", (t, a, b) => insertBlock(t, a, b, "---page")],
];

/** True when `s` leaves a "$" or "**" open, i.e. a cursor after it sits inside math or bold. */
const insideMarks = (s: string) => (s.split("$").length - 1) % 2 === 1 || (s.split("**").length - 1) % 2 === 1;

/**
 * Inserts a block on its own lines. Never splits a line (a cut sentence, or "$" pairs torn apart, would show):
 * at the start of a line it goes above it, otherwise below. The selection is kept, not replaced.
 */
export function insertBlock(text: string, start: number, _end: number, block: string): Edit {
  const { from, to } = lineSpan(text, start, start);
  // Cursor at a line start or on a blank line: the block goes here, the line moves down.
  // Otherwise below the line. Either way the cursor ends on the line after the block, ready to type.
  const at = start === from || !text.slice(from, to).trim() ? from : to + 1;
  const head = text.slice(0, at) + (at > text.length ? "\n" : "");
  const out = head + block + "\n" + text.slice(at);
  const cursor = head.length + block.length + 1;
  return { text: out, start: cursor, end: cursor };
}
