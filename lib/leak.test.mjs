// Run with: npm test
// Nothing the user can produce should put markup ("::center", "**", "#", "$", "---page") on the handwritten page:
// a stray marker in the ink gives the page away as machine-made.
import assert from "node:assert/strict";
import { parseText } from "./parse.ts";
import { TOOLS } from "./format.ts";
import { DIP_TEXT } from "./samples/dip.ts";
import { EXAM_TEXT } from "./samples/exam.ts";

const runsText = (runs) => runs.map((r) => r.text).join("");
/** Every string that will be written on the page, one per block (table: one per cell). */
function visible(text) {
  return parseText(text).flatMap((b) => {
    if (b.type === "table") return b.rows.flat().map(runsText);
    if (!("runs" in b)) return [];
    // Inside math "* " is a times sign, not a bullet marker; the tag keeps the line-start rules off it.
    if (b.type === "formula") return ["math:" + runsText(b.runs)];
    return [("label" in b ? b.label + " " : "") + runsText(b.runs)];
  });
}
const LEAK = /::center|\*\*|---page|^\s*(#{1,3}\s|=>|\*\s)|\|\s*-{3}/;
const leaks = (text, money = false) =>
  visible(text).filter((s) => LEAK.test(s) || (!money && s.includes("$")) || /(^|\s)::?\w*center/i.test(s));

// ---- 1. Hand-written edge cases: what a user might type or paste ----
const typed = [
  "::center **::center SECTION A**", // the bug from the screenshot
  "**::center SECTION A**",
  "::center ::center SECTION A",
  "# ::center Title",
  "::center # Title",
  "**# Heading**",
  "$::center x$",
  "**1. Define Digital Image.**",
  "## **Section**",
  "::center",
  "::centerSECTION",
  "SECTION ::center A",
  "=> **=> point**",
  "**bold** and **more bold**",
  "| A | B |\n| --- | --- |\n| ::center x | **y** |",
];
const typedFails = typed.flatMap((t) => leaks(t).map((s) => `${JSON.stringify(t)} -> ${JSON.stringify(s)}`));
assert.deepEqual(typedFails, [], "typed input leaked markup");

// The repaired line keeps its meaning.
assert.equal(parseText("::center **::center SECTION A**")[0].type, "center");
assert.equal(runsText(parseText("::center **::center SECTION A**")[0].runs), "SECTION A");
assert.equal(parseText("**::center SECTION A**")[0].runs[0].bold, true);
assert.equal(parseText("**1. Define**")[0].type, "numbered");

// ---- 2. Every toolbar sequence (up to 3 clicks) on every kind of selection ----
const bases = [
  "SECTION A",
  "::center SECTION A",
  "1. Define Digital Image.",
  "A digital image is a function f(x, y).",
  "first line\nsecond line\n\nthird line",
  "",
  DIP_TEXT.split("\n").slice(0, 6).join("\n"),
];
// Selections relative to the text: [start, end].
const selections = (t) => {
  const nl = t.indexOf("\n");
  const l1 = nl < 0 ? t.length : nl;
  const sp = t.indexOf(" ");
  return [
    [0, 0], // cursor at start
    [Math.floor(l1 / 2), Math.floor(l1 / 2)], // cursor mid-line
    [l1, l1], // cursor at end of line
    [0, l1], // whole first line
    [0, t.length], // select all
    sp > 0 ? [sp + 1, Math.min(l1, sp + 5)] : [0, Math.min(3, l1)], // part of a word / words
    [Math.min(3, l1), Math.min(t.length, l1 + 4)], // across a line break
    [Math.min(2, l1), Math.min(2, l1)], // cursor inside a marker like "::center"
  ];
};
const seqs = [[]];
for (let d = 0; d < 3; d++) for (const s of [...seqs]) if (s.length === d) for (let i = 0; i < TOOLS.length; i++) seqs.push([...s, i]);

let runs = 0;
const fails = new Map();
for (const base of bases) {
  for (const [s0, e0] of selections(base)) {
    for (const seq of seqs.slice(1)) {
      // keep: selection the editor restores after each click (what a real user gets); fresh: the user reselects the same range.
      for (const keep of [true, false]) {
        let text = base;
        let [a, b] = [s0, e0];
        for (const i of seq) {
          if (!keep) [a, b] = [Math.min(s0, text.length), Math.min(e0, text.length)];
          const out = TOOLS[i][2](text, a, b);
          text = out.text;
          [a, b] = [out.start, out.end];
          assert.ok(a >= 0 && b <= text.length && a <= b, "selection out of range");
        }
        runs++;
        const bad = leaks(text);
        if (bad.length) {
          const key = seq.map((i) => TOOLS[i][0]).join(" > ") + ` | ${JSON.stringify(base.slice(0, 20))} [${s0},${e0}] ${keep ? "kept" : "fresh"}`;
          if (!fails.has(key)) fails.set(key, `${JSON.stringify(text.slice(0, 80))} -> ${JSON.stringify(bad[0])}`);
        }
      }
    }
  }
}
if (fails.size) {
  console.log([...fails].slice(0, 25).map(([k, v]) => `${k}\n    ${v}`).join("\n"));
  assert.fail(`${fails.size} toolbar sequences leaked markup (first 25 above)`);
}

// ---- 3. Toolbar does what the button says ----
const click = (label, text, a = 0, b = text.length) => TOOLS.find((t) => t[0] === label)[2](text, a, b).text;
assert.equal(parseText(click("Center", "SECTION A"))[0].type, "center");
assert.equal(click("Center", click("Bold", "::center SECTION A")), "SECTION A".replace(/.*/, "**SECTION A**")); // center toggles off, bold stays
assert.equal(click("Bold", "::center SECTION A"), "::center **SECTION A**");
assert.equal(click("Bold", "::center **SECTION A**"), "::center SECTION A"); // toggles off
assert.equal(click("Bold", "make it bold", 8, 12), "make it **bold**");
assert.equal(click("Bold", "make it **bold**", 10, 14), "make it bold"); // selection inside the marks
assert.equal(click("Bold", "::center X", 0, 0), "::center **bold text**X"); // never inside the marker
assert.equal(click("Heading", "**::center SECTION A**"), "# **SECTION A**");
assert.equal(click("Math", "x^2 + y", 0, 3), "$x^2$ + y");
assert.equal(click("Bold", "a\n\nb"), "**a**\n\n**b**"); // per line, blank lines left alone

// ---- 4. Fuzz: every mix of up to 5 markup pieces, as if typed or pasted ----
// An unpaired "$" stays (it may be money), so "$" is allowed here; nothing else may show.
const PIECES = ["::center ", "**", "$", "# ", "## ", "* ", "=> ", "1. ", "---page", "Word", " "];
let fuzz = 0;
const fuzzFails = [];
const grow = (s, d) => {
  if (s) {
    fuzz++;
    // With a "$" in play, a leading "* " may be a times sign inside math ("$* x$"), not a bullet.
    const bad = leaks(s, true).filter((v) => !(s.includes("$") && /^\s*\*\s/.test(v)));
    if (bad.length && fuzzFails.length < 15) fuzzFails.push(`${JSON.stringify(s)} -> ${JSON.stringify(bad[0])}`);
  }
  if (d < 5) for (const p of PIECES) grow(s + p, d + 1);
};
grow("", 0);
assert.deepEqual(fuzzFails, [], "fuzzed markup leaked");

// ---- 5. The bundled samples are clean (they may contain "$" only as math) ----
for (const [name, t] of [["DIP", DIP_TEXT], ["EXAM", EXAM_TEXT]]) assert.deepEqual(leaks(t), [], `${name} sample leaks`);

console.log(`leak tests passed (${runs} toolbar runs)`);
