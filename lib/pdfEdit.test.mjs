// Run with: npm test
import assert from "node:assert/strict";
import { arrowHead, cropRect, findText, lineEnds, marksByPage, pageRectToSeen, pageToSeen, seenRectToPage, seenSize, seenToPage, wrapText } from "./pdfEdit.ts";

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);

// An offset crop box (not starting at 0,0) on a portrait page, at each rotation.
const box = { x: 50, y: 30, width: 400, height: 600 };
for (const rotate of [0, 90, 180, 270, -90, 450]) {
  const g = { box, rotate };
  const s = seenSize(g);
  const side = ((rotate % 360) + 360) % 180 !== 0;
  assert.deepEqual(s, side ? { width: 600, height: 400 } : { width: 400, height: 600 }, `size at ${rotate}`);
  // round trip
  for (const [x, y] of [[0, 0], [10, 20], [s.width, s.height], [123.5, 7]]) {
    const p = seenToPage(g, x, y);
    const back = pageToSeen(g, p.x, p.y);
    near(back.x, x, `x round trip at ${rotate}`);
    near(back.y, y, `y round trip at ${rotate}`);
    // every seen point of the page lands inside the crop box
    assert.ok(p.x >= box.x - 1e-9 && p.x <= box.x + box.width + 1e-9 && p.y >= box.y - 1e-9 && p.y <= box.y + box.height + 1e-9, `inside at ${rotate}`);
  }
  const r = { x: 10, y: 20, w: 30, h: 40 };
  const back = pageRectToSeen(g, seenRectToPage(g, r));
  for (const k of ["x", "y", "w", "h"]) near(back[k], r[k], `rect ${k} at ${rotate}`);
}
// Known corners: unrotated top-left is the crop box's top-left; at 90° (shown turned clockwise) the seen
// top-left is the box's bottom-left; at 180° its top-right becomes … the box's bottom-right; at 270° its top-right.
assert.deepEqual(seenToPage({ box, rotate: 0 }, 0, 0), { x: 50, y: 630 });
assert.deepEqual(seenToPage({ box, rotate: 90 }, 0, 0), { x: 50, y: 30 });
assert.deepEqual(seenToPage({ box, rotate: 180 }, 0, 0), { x: 450, y: 30 });
assert.deepEqual(seenToPage({ box, rotate: 270 }, 0, 0), { x: 450, y: 630 });
// Seen "right" on a 90° page runs up the page (+y in page space).
assert.deepEqual(seenToPage({ box, rotate: 90 }, 10, 0), { x: 50, y: 40 });

// wrapping by a fixed-width measure
const m = (s) => s.length;
assert.deepEqual(wrapText("one two three", 7, m), ["one two", "three"]);
assert.deepEqual(wrapText("a\n\nb", 10, m), ["a", "", "b"]);
assert.deepEqual(wrapText("abcdefghij", 4, m), ["abcd", "efgh", "ij"]);
assert.deepEqual(wrapText("", 4, m), [""]);

// lines and arrows
assert.deepEqual(lineEnds({ x: 0, y: 0, w: 10, h: 5, rising: false, reverse: false }), { from: [0, 0], to: [10, 5] });
assert.deepEqual(lineEnds({ x: 0, y: 0, w: 10, h: 5, rising: true, reverse: true }), { from: [10, 0], to: [0, 5] });
const head = arrowHead([0, 0], [100, 0], 2);
assert.deepEqual(head[0], [100, 0]);
assert.ok(head[1][0] < 100 && head[2][0] < 100 && head[1][1] * head[2][1] < 0, "head points backwards on both sides");

// crop margins, kept inside the page and never smaller than the minimum
assert.deepEqual(cropRect({ width: 600, height: 800 }, { top: 10, right: 20, bottom: 30, left: 40 }), { x: 40, y: 10, w: 540, h: 760 });
const tiny = cropRect({ width: 100, height: 100 }, { top: 90, right: 90, bottom: 90, left: 90 });
assert.ok(tiny.w >= 10 && tiny.h >= 10 && tiny.x + tiny.w <= 100 && tiny.y + tiny.h <= 100, JSON.stringify(tiny));

// marks group by page and drop empty ones
assert.deepEqual([...marksByPage([{ page: 1, x: 0, y: 0, w: 5, h: 5 }, { page: 1, x: 1, y: 1, w: 0, h: 5 }, { page: 0, x: 2, y: 2, w: 1, h: 1 }]).keys()], [1, 0]);

// text search across runs, case and whole-word options; identity "seen" mapping flips y like a page
const runs = [
  { str: "Call Jane ", transform: [10, 0, 0, 10, 100, 700], width: 50 },
  { str: "Smith on", transform: [10, 0, 0, 10, 150, 700], width: 40, hasEOL: true },
  { str: "Monday. jane", transform: [10, 0, 0, 10, 100, 680], width: 60 },
];
const flip = (x, y) => [x, 800 - y];
const hits = findText(runs, "jane smith", flip);
assert.equal(hits.length, 2, "one match split over two runs gives two boxes");
near(hits[0].x, 125, "starts at the 6th of 10 characters");
assert.equal(findText(runs, "jane", flip).length, 2);
assert.equal(findText(runs, "jane", flip, { caseSensitive: true }).length, 1, "only the lower-case one");
assert.equal(findText(runs, "Jane", flip, { caseSensitive: true }).length, 1);
assert.equal(findText(runs, "on", flip, { wholeWord: true }).length, 1, "'on' but not inside 'Monday'");
assert.equal(findText(runs, "on monday", flip).length, 2, "matches across a line end");
assert.ok(hits.every((r) => r.y < 800 - 700 && r.y + r.h > 800 - 700), "box covers the baseline");

console.log("pdfEdit tests passed");
