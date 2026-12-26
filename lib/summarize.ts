// Summaries made on the device. Where the browser has its own AI summariser (recent desktop Chrome), that writes
// the summary; elsewhere the most telling sentences are picked from the text itself. Nothing is sent anywhere.

export type SummaryLength = "short" | "medium" | "long";
export type SummaryStyle = "points" | "paragraph";

// ---- Key sentences, picked locally (pure, so it can be tested in Node) ----

const ABBREVIATIONS = /\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|fig|no|vol|approx|inc|ltd|co)\.$/i;

/** The text's sentences, in order. Breaks at . ! ? followed by a capital, and at paragraph breaks. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n|\n(?=\s*(?:[*•\-]|\d+\.)\s)/)) {
    const flat = para.replace(/\s+/g, " ").trim();
    if (!flat) continue;
    let start = 0;
    const re = /[.!?]["”’)]*\s+(?=["“‘(]?[A-Z0-9])/g;
    for (let m; (m = re.exec(flat)); ) {
      const end = m.index + m[0].length;
      const piece = flat.slice(start, end).trim();
      if (ABBREVIATIONS.test(piece.replace(/["”’)]+$/, ""))) continue;
      out.push(piece);
      start = end;
    }
    const rest = flat.slice(start).trim();
    if (rest) out.push(rest);
  }
  return out.map((s) => s.replace(/^[*•\-]\s+/, ""));
}

const STOP = new Set(
  "a an the and or but if then than so of to in on at by for with from into onto about as is are was were be been being it its this that these those there here which who whom whose what when where why how not no nor do does did done have has had having can could will would shall should may might must i you he she we they me him her us them my your his our their also just only very more most such each other any all some one two up down out over under again further once both few own same too s t".split(
    " "
  )
);
const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !STOP.has(w));

/** How many sentences each length keeps. */
export const SENTENCES_FOR: Record<SummaryLength, number> = { short: 3, medium: 6, long: 10 };

/**
 * The sentences that best stand for the whole text, in their original order. Each sentence is scored by how
 * close its words are to the text's overall vocabulary (TF-IDF), with a small lift for opening sentences; then
 * sentences that repeat one already picked are passed over, so the summary covers more ground.
 */
export function keySentences(text: string, length: SummaryLength = "medium"): string[] {
  const all = splitSentences(text);
  const sents = all.filter((s) => {
    const n = s.split(" ").length;
    return n >= 5 && n <= 80;
  });
  const pool = sents.length >= 2 ? sents : all;
  const want = Math.min(SENTENCES_FOR[length], pool.length);
  if (pool.length <= want) return pool;

  const toks = pool.map(words);
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const N = pool.length;
  const vecs = toks.map((t) => {
    const tf = new Map<string, number>();
    for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
    const v = new Map<string, number>();
    let norm = 0;
    for (const [w, n] of tf) {
      const x = (1 + Math.log(n)) * Math.log(1 + N / (df.get(w) ?? 1));
      v.set(w, x);
      norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [w, x] of v) v.set(w, x / norm);
    return v;
  });
  const centroid = new Map<string, number>();
  for (const v of vecs) for (const [w, x] of v) centroid.set(w, (centroid.get(w) ?? 0) + x);
  let cn = 0;
  for (const x of centroid.values()) cn += x * x;
  cn = Math.sqrt(cn) || 1;
  const cos = (a: Map<string, number>, b: Map<string, number>, bn = 1) => {
    let s = 0;
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    for (const [w, x] of small) s += x * (big.get(w) ?? 0);
    return s / bn;
  };
  const score = vecs.map((v, i) => cos(v, centroid, cn) + (i === 0 ? 0.08 : i < 3 ? 0.04 : 0));

  // Maximal marginal relevance: good sentences that don't say what a chosen one already said.
  const chosen: number[] = [];
  const left = new Set(pool.map((_, i) => i));
  while (chosen.length < want && left.size) {
    let best = -1;
    let bestV = -Infinity;
    for (const i of left) {
      const overlap = chosen.length ? Math.max(...chosen.map((j) => cos(vecs[i], vecs[j]))) : 0;
      const v = 0.7 * score[i] - 0.3 * overlap;
      if (v > bestV) (bestV = v), (best = i);
    }
    chosen.push(best);
    left.delete(best);
  }
  return chosen.sort((a, b) => a - b).map((i) => pool[i]);
}

// ---- The browser's own summariser (Chrome's on-device AI) ----

type AiState = "available" | "downloadable" | "downloading" | "unavailable";
type SummarizerOptions = { type: string; format: string; length: SummaryLength; outputLanguage?: string };
type SummarizerSession = {
  summarize(text: string, opts?: { signal?: AbortSignal }): Promise<string>;
  measureInputUsage?(text: string): Promise<number>;
  inputQuota?: number;
  destroy?(): void;
};
type SummarizerApi = {
  availability(opts?: Partial<SummarizerOptions>): Promise<AiState>;
  create(opts: SummarizerOptions & { signal?: AbortSignal; monitor?: (m: EventTarget) => void }): Promise<SummarizerSession>;
};
const api = (): SummarizerApi | null => (typeof self !== "undefined" && "Summarizer" in self ? (self as unknown as { Summarizer: SummarizerApi }).Summarizer : null);

// It writes English, Spanish or Japanese; the reader's own language when it is one of those.
const outputLanguage = () => {
  const l = (typeof navigator !== "undefined" ? navigator.language : "en").slice(0, 2);
  return ["en", "es", "ja"].includes(l) ? l : "en";
};
const optionsFor = (style: SummaryStyle, length: SummaryLength): SummarizerOptions => ({
  type: style === "points" ? "key-points" : "tldr",
  format: "plain-text",
  length,
  outputLanguage: outputLanguage(),
});

/** Whether this browser can summarise on its own: "absent" when it has no summariser at all. */
export async function builtInSummarizer(): Promise<AiState | "absent"> {
  const s = api();
  if (!s) return "absent";
  try {
    return await s.availability(optionsFor("points", "medium"));
  } catch {
    return "unavailable";
  }
}

/** Pieces of `paras` joined back up, each small enough to pass `fits`. */
async function chunk(paras: string[], fits: (t: string) => Promise<boolean>): Promise<string[]> {
  const out: string[] = [];
  let cur = "";
  for (const p of paras) {
    const next = cur ? `${cur}\n\n${p}` : p;
    if (await fits(next)) {
      cur = next;
      continue;
    }
    if (cur) out.push(cur);
    if (await fits(p)) cur = p;
    else {
      // One paragraph too big on its own: cut it at sentence breaks.
      const parts = await chunk(splitSentences(p), fits);
      out.push(...parts.slice(0, -1));
      cur = parts.at(-1) ?? "";
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * A summary written by the browser's built-in AI. Long text is summarised in pieces that fit what the model
 * takes at once, then those summaries are summarised. Call it straight from a click: the first use may need
 * to download the model, which the browser only allows right after the person did something.
 */
export async function summarizeOnDevice(
  text: string,
  opts: { style: SummaryStyle; length: SummaryLength; onDownload?: (fraction: number) => void; onStep?: (done: number, total: number) => void; signal?: AbortSignal }
): Promise<string> {
  const s = api();
  if (!s) throw new Error("no summariser");
  const monitor = (m: EventTarget) =>
    m.addEventListener("downloadprogress", (e) => opts.onDownload?.((e as Event & { loaded: number }).loaded));
  const final = await s.create({ ...optionsFor(opts.style, opts.length), signal: opts.signal, monitor });
  const middle = await s.create({ ...optionsFor("paragraph", "long"), signal: opts.signal });
  try {
    const quota = final.inputQuota ?? 4000;
    const fits = async (t: string) =>
      final.measureInputUsage ? (await final.measureInputUsage(t)) <= quota * 0.9 : t.length <= quota * 3;
    let pieces = await chunk(text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean), fits);
    let round = 0;
    while (pieces.length > 1 && round++ < 4) {
      const out: string[] = [];
      for (const [i, p] of pieces.entries()) {
        opts.signal?.throwIfAborted();
        opts.onStep?.(i, pieces.length);
        out.push(await middle.summarize(p, { signal: opts.signal }));
      }
      pieces = await chunk(out, fits);
    }
    opts.onStep?.(1, 1);
    return tidy(await final.summarize(pieces[0] ?? "", { signal: opts.signal }));
  } finally {
    final.destroy?.();
    middle.destroy?.();
  }
}

/** Bullets as "• ", whatever the model used. */
export function tidy(summary: string): string {
  return summary
    .split("\n")
    .map((l) => l.replace(/^\s*[*\-•]\s+/, "• ").trimEnd())
    .join("\n")
    .trim();
}
