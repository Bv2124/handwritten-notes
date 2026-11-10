// Turns plain text into a typed list of layout blocks. Drawing lives in handwriting.ts.

export type Sym = "xor" | "arrow";

/** A piece of inline text. `sym` pieces are drawn as paths, `v` pieces are shrunk and shifted. */
export type Run = { text: string; bold: boolean; v?: "sub" | "sup"; sym?: Sym };

export type Block =
  | { type: "blank" }
  | { type: "pagebreak" }
  | { type: "text"; runs: Run[] }
  | { type: "heading"; runs: Run[] } // "# text": bold, a bit larger
  | { type: "section"; runs: Run[] } // "## text": "Text :-"
  | { type: "center"; runs: Run[] }
  | { type: "paragraph"; runs: Run[] }
  | { type: "numbered"; label: string; runs: Run[] } // empty runs = a bare question number like "5."
  | { type: "subitem"; label: string; runs: Run[] }
  | { type: "bullet"; runs: Run[] }
  | { type: "arrowbullet"; runs: Run[] }
  | { type: "formula"; runs: Run[] }
  | { type: "table"; header: boolean; rows: Run[][][] }
  | { type: "image"; src: string }; // "![alt](src)" on its own line

const MATH = /\(\+\)|->|[_^](?:\{[^}]*\}|[A-Za-z0-9]+)/g;

function mathRuns(s: string, bold: boolean, out: Run[]) {
  let last = 0;
  for (const mt of s.matchAll(MATH)) {
    const t = mt[0];
    const i = mt.index ?? 0;
    if (i > last) out.push({ text: s.slice(last, i), bold });
    if (t === "(+)") out.push({ text: "⊕", bold, sym: "xor" });
    else if (t === "->") out.push({ text: "→", bold, sym: "arrow" });
    else out.push({ text: t.slice(1).replace(/^\{|\}$/g, ""), bold, v: t[0] === "_" ? "sub" : "sup" });
    last = i + t.length;
  }
  if (last < s.length) out.push({ text: s.slice(last), bold });
}

/** `**bold**` and `$math$` inline markup. */
export function parseInline(s: string, bold = false): Run[] {
  const runs: Run[] = [];
  // Math first, so "**$x$**" and "$**x**$" both work; bold state carries across math.
  const segs = s.split("$");
  // An unpaired "$" (e.g. "$5") stays literal text.
  if (segs.length % 2 === 0) {
    const last = segs.pop()!;
    segs[segs.length - 1] += "$" + last;
  }
  let b = false;
  segs.forEach((seg, j) => {
    if (j % 2 === 1) return mathRuns(seg.split("**").join(""), bold || b, runs);
    seg.split("**").forEach((part, k) => {
      if (k > 0) b = !b;
      if (part) runs.push({ text: part, bold: bold || b });
    });
  });
  return runs;
}

/** A line-style marker at the start of a line ("::center ", "# ", "1. ", "* ", ...), as the parser reads them. */
export const LINE_PREFIX = /^(::center\s*|#{1,3}\s+|=>\s*|\*\s+|\d+\.(?:\s+|$)|[a-z]\)\s+|\((?:[ivx]+|[a-z])\)\s+)/;

/**
 * Repairs markers that would otherwise be written out as text, e.g. from toolbar clicks in an odd order:
 * "**::center X**" -> "::center **X**", "::center ::center X" -> "::center X", stray "::center" mid-line dropped.
 */
export function normalizeLine(line: string): string {
  let m: RegExpMatchArray | null;
  // "# ---page", "**---page**": still a page break. Anywhere else "---page" is never meant as words.
  if (line.includes("---page")) {
    if (line.replace(/::center|#{1,3}|=>|\*|\$|\s/g, "") === "---page") return "---page";
    line = line.replace(/---page/g, "");
  }
  // "***", "****", "$$": empty or odd mark runs would leave a stray "*" or "$"; keep only what toggles bold.
  line = line.replace(/\$\$/g, "").replace(/\*{3,}/g, (r) => (Math.floor(r.length / 2) % 2 ? "**" : "")).trim();
  while ((m = line.match(/^((?:\*\*|\$)(?:\*\*|\$|\s)*)(::center\s*|#{1,3}\s+|=>\s*|\*\s+|\d+\.\s+)(.*)$/))) line = m[2] + m[1] + m[3];
  const p = line.match(LINE_PREFIX)?.[0] ?? "";
  let rest = line.slice(p.length);
  // Dragged-in markers right after the first one, possibly inside bold again.
  if (p) while ((m = rest.match(/^((?:\*\*|\$|\s)*)(::center\s*|#{1,3}(?:\s+|$)|=>\s*|\*(?:\s+|$))(.*)$/))) rest = m[1] + m[3];
  return p + rest.replace(/\s*::center\s*/g, " ").replace(/^ | $/g, "");
}

const isSepRow =(l: string) => /^[|\s:-]+$/.test(l) && l.includes("--");
const cells = (row: string) =>
  row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => parseInline(c.replace(/::center\s*/g, "").trim()));

export function parseText(text: string): Block[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = normalizeLine(raw.trim());
    let m: RegExpMatchArray | null;

    if (line.startsWith("|")) {
      let j = i;
      while (j < lines.length && lines[j].trim().startsWith("|")) j++;
      const group = lines.slice(i, j);
      const sep = group.findIndex(isSepRow);
      if (sep >= 0) {
        blocks.push({
          type: "table",
          header: sep === 1,
          rows: group.filter((_, k) => k !== sep).map(cells),
        });
        i = j - 1;
        continue;
      }
    }

    if (!line) blocks.push({ type: "blank" });
    else if (line === "---page") blocks.push({ type: "pagebreak" });
    else if ((m = line.match(/^::center\s*(.*)$/))) blocks.push({ type: "center", runs: parseInline(m[1]) });
    else if ((m = line.match(/^##\s+(.*)$/))) {
      const t = m[1].trim();
      blocks.push({ type: "section", runs: parseInline(/[.:;!?,\-]$/.test(t) ? t : t + " :-") });
    } else if ((m = line.match(/^#{1,3}\s+(.*)$/))) blocks.push({ type: "heading", runs: parseInline(m[1], true) });
    else if (raw.startsWith("\t") || line.startsWith(">> "))
      blocks.push({ type: "paragraph", runs: parseInline(line.replace(/^>>\s+/, "")) });
    else if ((m = line.match(/^(\d+\.)(?:\s+(.*))?$/))) blocks.push({ type: "numbered", label: m[1], runs: parseInline(m[2] ?? "") });
    else if ((m = line.match(/^([a-z]\)|\((?:[ivx]+|[a-z])\))\s+(.*)$/)))
      blocks.push({ type: "subitem", label: m[1], runs: parseInline(m[2]) });
    else if ((m = line.match(/^\*\s+(.*)$/))) blocks.push({ type: "bullet", runs: parseInline(m[1]) });
    else if ((m = line.match(/^=>\s*(.*)$/))) blocks.push({ type: "arrowbullet", runs: parseInline(m[1]) });
    else if ((m = line.match(/^!\[[^\]]*\]\((\S+)\)$/))) blocks.push({ type: "image", src: m[1] });
    else if (/^\$[^$]+\$$/.test(line)) blocks.push({ type: "formula", runs: parseInline(line) });
    else blocks.push({ type: "text", runs: parseInline(line === raw.trim() ? raw.trimEnd() : line) });
  }
  return blocks;
}
