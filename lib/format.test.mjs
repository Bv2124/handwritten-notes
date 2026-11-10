// Run with: npm test
import assert from "node:assert/strict";
import { insertBlock, styleLines, wrap } from "./format.ts";

const t = "Intro\nfirst\n\nsecond";
// cursor in a line styles that line only
assert.equal(styleLines(t, 2, 2, "heading").text, "# Intro\nfirst\n\nsecond");
// selection across lines numbers non-blank lines, keeps blanks
assert.equal(styleLines(t, 6, t.length, "numbered").text, "Intro\n1. first\n\n2. second");
// switching style replaces the old prefix instead of stacking
assert.equal(styleLines("# Title", 0, 0, "center").text, "::center Title");
// same style again toggles it off
assert.equal(styleLines("::center Title", 3, 3, "center").text, "Title");
assert.equal(styleLines("## A\n## B", 0, 9, "section").text, "A\nB");
// "## x" is a section, not a heading, so heading replaces it
assert.equal(styleLines("## A", 0, 0, "heading").text, "# A");

assert.equal(wrap("make bold", 5, 9, "**", "x").text, "make **bold**");
assert.deepEqual(wrap("", 0, 0, "$", "x^2"), { text: "$x^2$", start: 1, end: 4 });

// blocks never split a line: mid-line goes below, line start goes above, blank line is used
assert.equal(insertBlock("ab\ncd", 1, 1, "---page").text, "ab\n---page\ncd");
assert.equal(insertBlock("ab", 1, 1, "---page").text, "ab\n---page\n");
assert.equal(insertBlock("ab", 0, 0, "---page").text, "---page\nab");
assert.equal(insertBlock("a\n", 2, 2, "---page").text, "a\n---page\n");

console.log("format ok");
