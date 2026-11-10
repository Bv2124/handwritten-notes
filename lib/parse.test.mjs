// Run with: npm test  (Node 22.18+ strips the TypeScript types itself)
import assert from "node:assert/strict";
import { parseInline, parseText } from "./parse.ts";

const types = (t) => parseText(t).map((b) => b.type);

assert.deepEqual(
  types(
    "::center Title\n## Advantages\n# Old heading\n\tIndented para\n>> Also para\n1. First\n5.\na) sub\n(ii) roman\n* star\n=> arrow\n$x_1 (+) y^2$\n---page\n\nplain"
  ),
  ["center", "section", "heading", "paragraph", "paragraph", "numbered", "numbered", "subitem", "subitem", "bullet", "arrowbullet", "formula", "pagebreak", "blank", "text"]
);

const [sec] = parseText("## Advantages");
assert.equal(sec.runs[0].text, "Advantages :-");
assert.equal(parseText("## Done:")[0].runs[0].text, "Done:");
assert.deepEqual(parseText("5.")[0], { type: "numbered", label: "5.", runs: [] });
assert.equal(parseText("1.5 is a number")[0].type, "text");

const tbl = parseText("| A | B |\n|---|---|\n| 1 | **2** |")[0];
assert.equal(tbl.type, "table");
assert.equal(tbl.header, true);
assert.equal(tbl.rows.length, 2);
assert.equal(tbl.rows[1][1][0].bold, true);
assert.equal(types("| not | a table |")[0], "text");

assert.deepEqual(parseInline("$C_{i} (+) K^2 -> P$"), [
  { text: "C", bold: false },
  { text: "i", bold: false, v: "sub" },
  { text: " ", bold: false },
  { text: "⊕", bold: false, sym: "xor" },
  { text: " K", bold: false },
  { text: "2", bold: false, v: "sup" },
  { text: " ", bold: false },
  { text: "→", bold: false, sym: "arrow" },
  { text: " P", bold: false },
]);
assert.deepEqual(parseInline("costs $5 **now**"), [
  { text: "costs $5 ", bold: false },
  { text: "now", bold: true },
]);
// bold and math nest either way, no marks left over
assert.deepEqual(parseInline("$**x^2**$").map((r) => r.text), ["x", "2"]);
assert.equal(parseInline("**$x$ y**").every((r) => r.bold), true);

console.log("parse.ts: all checks passed");

// PDF reflow: wrapped lines join, short lines and list markers break, big gaps leave a blank line.
const { reflow } = await import("./pdfImport.ts");
const L = (text, y, right = 500) => ({ text, y, right });
assert.equal(
  reflow([L("1. Define Digital Image.", 700, 200), L("A digital image is a", 686), L("function f(x, y).", 672, 150), L("• Pixel", 658, 80), L("SECTION B", 600, 90)]),
  "1. Define Digital Image.\nA digital image is a function f(x, y).\n* Pixel\n\nSECTION B"
);

assert.deepEqual(parseText("![image](data:image/png;base64,AAA=)")[0], { type: "image", src: "data:image/png;base64,AAA=" });
assert.equal(parseText("see ![x](y) inline")[0].type, "text");
