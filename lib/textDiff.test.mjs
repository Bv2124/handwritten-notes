// Run with: npm test
import assert from "node:assert/strict";
import { compareTokens, diff, tokenize } from "./textDiff.ts";

/** Replays ops to rebuild b from a, checking every run points where it says. */
function apply(a, b, ops) {
  const out = [];
  for (const o of ops) {
    if (o.kind === "same") for (let i = 0; i < o.n; i++) {
      assert.equal(a[o.a + i], b[o.b + i], "same run must match");
      out.push(a[o.a + i]);
    }
    if (o.kind === "ins") for (let i = 0; i < o.n; i++) out.push(b[o.b + i]);
  }
  return out;
}
const edits = (ops) => ops.filter((o) => o.kind !== "same").reduce((n, o) => n + o.n, 0);
function lcs(a, b) {
  const t = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) t[i][j] = a[i - 1] === b[j - 1] ? t[i - 1][j - 1] + 1 : Math.max(t[i - 1][j], t[i][j - 1]);
  return t[a.length][b.length];
}

// known cases
assert.deepEqual(diff([], []), []);
assert.deepEqual(diff(["a"], []), [{ kind: "del", a: 0, b: 0, n: 1 }]);
assert.deepEqual(diff([], ["a"]), [{ kind: "ins", a: 0, b: 0, n: 1 }]);
const s = "the quick brown fox jumps".split(" ");
const t = "the slow brown fox jumps high".split(" ");
assert.deepEqual(apply(s, t, diff(s, t)), t);
assert.equal(edits(diff(s, t)), 3);

// random cases: the script rebuilds b and is as short as possible (|a| + |b| - 2·LCS)
let seed = 7;
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
for (let run = 0; run < 400; run++) {
  const a = Array.from({ length: rnd(25) }, () => "abcd"[rnd(4)]);
  const b = Array.from({ length: rnd(25) }, () => "abcd"[rnd(4)]);
  const ops = diff(a, b);
  assert.deepEqual(apply(a, b, ops), b);
  assert.equal(edits(ops), a.length + b.length - 2 * lcs(a, b), `minimal for ${a.join("")} → ${b.join("")}`);
}

// over the limit: null, so callers can fall back
assert.equal(diff(["a", "b", "c"], ["x", "y", "z"], 2), null);

// tokens and the two-level comparison
const A = tokenize(["Hello world\nsecond line here", "page two text"]);
const B = tokenize(["Hello there world\nsecond line here", "page two"]);
assert.equal(A[3].line, 1);
assert.equal(A[5].page, 1);
const c = compareTokens(A, B);
assert.deepEqual([...c.added].map((i) => B[i].text), ["there"]);
assert.deepEqual([...c.removed].map((i) => A[i].text), ["text"]);
// through the line-level fallback: 80 word changes overall is over the limit of 30, but only 4 lines changed,
// and each changed line on its own is 20 word changes, under the limit, so its words are still compared
const doc = (w) => Array.from({ length: 40 }, (_, i) => (i % 10 === 3 ? `line ${i} ` + Array.from({ length: 10 }, (_, j) => w + j).join(" ") : `line ${i} same`)).join("\n");
const P = tokenize([doc("old")]);
const Q = tokenize([doc("new")]);
const f = compareTokens(P, Q, 30);
assert.equal(f.removed.size, 40);
assert.equal(f.added.size, 40);
assert.ok([...f.removed].every((i) => P[i].text.startsWith("old")), "only the changed words, not 'line' or the numbers");
// both levels over the limit: everything counts as changed, rather than failing
const g = compareTokens(tokenize(["a b c\nd e f"]), tokenize(["u v w\nx y z"]), 1);
assert.equal(g.removed.size, 6);

console.log("textDiff tests passed");
