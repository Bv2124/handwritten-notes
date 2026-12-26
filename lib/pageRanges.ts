// Page ranges typed by a person, such as "1-3, 5, 8-". Pure, so it can be tested without a browser.

/**
 * Parses ranges into groups of 0-based page indexes, one group per comma-separated part.
 * "8-" runs to the last page, "-3" starts at the first, "5-2" counts backwards.
 * Returns a message instead when the text can't be used.
 */
export function parseRanges(text: string, total: number): number[][] | string {
  const parts = text.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return "Type the pages, for example 1-3, 5, 8-.";
  const groups: number[][] = [];
  for (const part of parts) {
    const m = part.match(/^(\d*)\s*(?:[-–—]|to)\s*(\d*)$/i) ?? part.match(/^(\d+)$/);
    if (!m) return `“${part}” isn’t a page or a range. Use numbers like 4 or 2-6.`;
    const single = m.length === 2;
    const a = m[1] ? Number(m[1]) : 1;
    const b = single ? a : m[2] ? Number(m[2]) : total;
    for (const n of [a, b]) {
      if (n < 1 || n > total) return `There is no page ${n}. This PDF has ${total} page${total === 1 ? "" : "s"}.`;
    }
    const step = a <= b ? 1 : -1;
    const g: number[] = [];
    for (let n = a; n !== b + step; n += step) g.push(n - 1);
    groups.push(g);
  }
  return groups;
}

/** Consecutive groups of `size` pages: 0-1, 2-3, … */
export function chunkPages(total: number, size: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < total; i += size) out.push(Array.from({ length: Math.min(size, total - i) }, (_, j) => i + j));
  return out;
}

/** "3", or "2-5" for a run, as a file name part. */
export function groupLabel(g: number[]): string {
  return g.length === 1 ? `${g[0] + 1}` : `${g[0] + 1}-${g[g.length - 1] + 1}`;
}
