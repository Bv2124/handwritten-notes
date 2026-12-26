// Word-level differences between two texts (Myers' algorithm). Pure, so it can be tested without a browser.

export type DiffOp = { kind: "same" | "del" | "ins"; a: number; b: number; n: number };

/**
 * The shortest edit script from `a` to `b`, as runs: `same` (n items from a[a] and b[b]), `del` (n items of a from
 * a[a]) and `ins` (n items of b from b[b]). Returns null when more than `maxEdits` changes would be needed, so a
 * caller can fall back to a coarser comparison instead of using a lot of memory.
 */
export function diff<T>(a: T[], b: T[], maxEdits = 1500): DiffOp[] | null {
  // Common ends are taken off first: cheap, and usually most of a document.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) endA--, endB--;

  const ops: DiffOp[] = [];
  const push = (kind: DiffOp["kind"], ia: number, ib: number, n: number) => {
    if (!n) return;
    const last = ops[ops.length - 1];
    if (last && last.kind === kind && last.a + (kind === "ins" ? 0 : last.n) === ia && last.b + (kind === "del" ? 0 : last.n) === ib) last.n += n;
    else ops.push({ kind, a: ia, b: ib, n });
  };
  push("same", 0, 0, start);

  const N = endA - start, M = endB - start;
  if (N === 0 || M === 0) {
    push("del", start, start, N);
    push("ins", endA, start, M);
  } else {
    const max = Math.min(N + M, maxEdits);
    const off = max + 1;
    let v = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = [];
    let found = -1;
    for (let d = 0; d <= max && found < 0; d++) {
      trace.push(v.slice(off - d - 1, off + d + 2)); // only the part the walk back reads: k from -d-1 to d+1
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < N && y < M && a[start + x] === b[start + y]) x++, y++;
        v[off + k] = x;
        if (x >= N && y >= M) {
          found = d;
          break;
        }
      }
    }
    if (found < 0) return null;
    // Walk back through the saved rows to recover the path, then emit it forwards.
    const steps: [DiffOp["kind"], number, number][] = [];
    let x = N, y = M;
    for (let d = found; d > 0; d--) {
      const row = trace[d];
      const at = (k: number) => row[k + d + 1];
      const k = x - y;
      const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
      const pk = down ? k + 1 : k - 1;
      const px = at(pk);
      const py = px - pk;
      const sx = down ? px : px + 1; // where the snake (run of matches) began
      while (x > sx) steps.push(["same", --x, --y]);
      if (down) steps.push(["ins", px, --y]);
      else steps.push(["del", --x, py]);
      x = px;
      y = py;
    }
    while (x > 0) steps.push(["same", --x, --y]);
    for (let i = steps.length - 1; i >= 0; i--) {
      const [kind, sx, sy] = steps[i];
      push(kind, start + sx, start + sy, 1);
    }
  }
  push("same", endA, endB, a.length - endA);
  return ops;
}

export type Token = { text: string; page: number; line: number };

/** Splits page texts (one string per page, lines separated by "\n") into word tokens. */
export function tokenize(pages: string[]): Token[] {
  const out: Token[] = [];
  let line = 0;
  pages.forEach((text, page) => {
    for (const l of text.split("\n")) {
      for (const w of l.split(/\s+/)) if (w) out.push({ text: w, page, line });
      line++;
    }
  });
  return out;
}

export type Compared = {
  /** Indexes of tokens of the first text that are gone in the second. */
  removed: Set<number>;
  /** Indexes of tokens of the second text that are new. */
  added: Set<number>;
};

/**
 * Which words were removed and added. Very different texts are compared line by line first, and then word by
 * word inside each changed block, so the comparison stays fast and small.
 */
export function compareTokens(a: Token[], b: Token[], maxEdits = 1500): Compared {
  const removed = new Set<number>();
  const added = new Set<number>();
  const mark = (ops: DiffOp[], offA: number, offB: number) => {
    for (const o of ops) {
      if (o.kind === "del") for (let i = 0; i < o.n; i++) removed.add(offA + o.a + i);
      if (o.kind === "ins") for (let i = 0; i < o.n; i++) added.add(offB + o.b + i);
    }
  };
  const words = diff(a.map((t) => t.text), b.map((t) => t.text), maxEdits);
  if (words) {
    mark(words, 0, 0);
    return { removed, added };
  }
  // Line level: each line becomes one item, keeping where its words start.
  const lines = (ts: Token[]) => {
    const out: { text: string; from: number; to: number }[] = [];
    ts.forEach((t, i) => {
      const last = out[out.length - 1];
      if (last && ts[last.from].line === t.line) {
        last.text += " " + t.text;
        last.to = i + 1;
      } else out.push({ text: t.text, from: i, to: i + 1 });
    });
    return out;
  };
  const la = lines(a), lb = lines(b);
  const ops = diff(la.map((l) => l.text), lb.map((l) => l.text), maxEdits);
  if (!ops) {
    a.forEach((_, i) => removed.add(i));
    b.forEach((_, i) => added.add(i));
    return { removed, added };
  }
  // A deletion followed by an insertion is a changed block: compare its words.
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.kind === "same") continue;
    const next = ops[i + 1];
    const delLines = o.kind === "del" ? la.slice(o.a, o.a + o.n) : [];
    const insOp = o.kind === "ins" ? o : next?.kind === "ins" ? next : null;
    if (insOp && insOp !== o) i++;
    const insLines = insOp ? lb.slice(insOp.b, insOp.b + insOp.n) : [];
    const fromA = delLines.length ? delLines[0].from : 0, toA = delLines.length ? delLines[delLines.length - 1].to : 0;
    const fromB = insLines.length ? insLines[0].from : 0, toB = insLines.length ? insLines[insLines.length - 1].to : 0;
    const inner = diff(a.slice(fromA, toA).map((t) => t.text), b.slice(fromB, toB).map((t) => t.text), maxEdits);
    if (inner) mark(inner, fromA, fromB);
    else {
      for (let j = fromA; j < toA; j++) removed.add(j);
      for (let j = fromB; j < toB; j++) added.add(j);
    }
  }
  return { removed, added };
}
