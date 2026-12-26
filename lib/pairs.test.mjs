// The everyday-size sheet (version 2) and joined letter pairs: the sheet tells its layout, cells are cut
// at the right scale, and a pair ends up in the font where the renderer looks for it.
import assert from "node:assert/strict";
import opentype from "opentype.js";
import { buildFont } from "./buildFont.ts";
import { fromBackup, toBackup } from "./fontFile.ts";
import { BASELINE, CAP_H, CHARSET, GLYPH_W, PAIRS, inkBounds, pairCode } from "./glyphs.ts";
import { extractGlyphs, findMarkers, flatten, sheetLayout } from "./scanSheet.ts";
import { DOT, MARKER, MARKERS, V1, V2, VERSION_DOT, writingArea } from "./template.ts";

const K = 10; // photo pixels per mm
const W = 2100;
const H = 2970;

/** A flat photo of a sheet; `version2` adds the layout square. Returns a painter in sheet millimetres. */
function sheet(version2) {
  const data = new Uint8Array(W * H).fill(240);
  const paint = (x0, y0, x1, y1) => {
    for (let y = Math.round(y0 * K); y < Math.round(y1 * K); y++)
      for (let x = Math.round(x0 * K); x < Math.round(x1 * K); x++) data[y * W + x] = 30;
  };
  const square = (s) => paint(s.x - s.size / 2, s.y - s.size / 2, s.x + s.size / 2, s.y + s.size / 2);
  for (const [cx, cy] of MARKERS) paint(cx - MARKER / 2, cy - MARKER / 2, cx + MARKER / 2, cy + MARKER / 2);
  square(DOT);
  if (version2) square(VERSION_DOT);
  return { data, paint };
}
const corners = MARKERS.map(([x, y]) => [x * K, y * K]);

// Layout: every cell of the new sheet is on the page, inside the corner squares, and none overlap.
{
  const areas = V2.chars.map((_, i) => writingArea(i, V2));
  for (const a of areas) {
    assert.ok(a.x > 16 && a.x + a.w < 194 && a.y > 18 && a.y + a.h < 281, `cell inside the squares: ${JSON.stringify(a)}`);
  }
  const key = (a) => `${a.x.toFixed(2)},${a.y.toFixed(2)}`;
  assert.equal(new Set(areas.map(key)).size, areas.length, "no two cells share a place");
  // Capitals are 5 mm: everyday size, where the old sheet asked for 8 mm.
  assert.equal(CAP_H / V2.pxPerMm, 5);
  assert.equal(CAP_H / V1.pxPerMm, 8);
  // Pairs start on a row of their own.
  assert.equal(writingArea(CHARSET.length, V2).x, writingArea(0, V2).x);
}

// A version 2 sheet: told apart by its square, letters and pairs cut at everyday size.
{
  const { data, paint } = sheet(true);
  const at = (ch) => writingArea(V2.chars.indexOf(ch), V2);
  const base = (a) => a.y + BASELINE / V2.pxPerMm;
  // An "l": a 0.5 mm stroke, 5 mm tall, standing on the baseline.
  const l = at("l");
  paint(l.x + 4, base(l) - 5, l.x + 4.5, base(l));
  // A joined "th": t stem, bar running on into the h, and the h.
  const th = at("th");
  paint(th.x + 2, base(th) - 4.5, th.x + 2.5, base(th));
  paint(th.x + 1, base(th) - 3.1, th.x + 5.5, base(th) - 2.6);
  paint(th.x + 5.5, base(th) - 5, th.x + 6, base(th));
  paint(th.x + 6, base(th) - 3.1, th.x + 8, base(th) - 2.6);
  paint(th.x + 8, base(th) - 3.1, th.x + 8.5, base(th));
  const flat = flatten({ data, w: W, h: H });
  // The second small square is not mistaken for a corner.
  const found = findMarkers(flat);
  assert.ok(found && found.every(([x, y], i) => Math.hypot(x - corners[i][0], y - corners[i][1]) < 5), "corners found");
  assert.equal(sheetLayout(flat, found).version, 2);
  const got = Object.fromEntries(extractGlyphs(flat, corners).map((g) => [g.ch, g]));
  assert.deepEqual(Object.keys(got).sort(), ["l", "th"]);
  // 5 mm on paper is a capital's height in the picture, so everyday writing fills the font's em properly.
  const box = inkBounds(got.l.bits);
  assert.ok(Math.abs(box.y1 - box.y0 - CAP_H) <= 2, `l is ${box.y1 - box.y0} px tall`);
  assert.ok(Math.abs(box.y1 - BASELINE) <= 1, "l stands on the baseline");
  assert.ok(Math.abs(box.x1 - box.x0 - 8) <= 2, `stroke keeps its 0.5 mm weight (${box.x1 - box.x0} px)`);

  // The pair is in the font at its private code, and survives a backup.
  const font = opentype.parse(buildFont([got.l, got.th], "Pairs"));
  const g = font.charToGlyph(String.fromCharCode(pairCode("th")));
  assert.ok(g && g.index > 0 && g.advanceWidth > font.charToGlyph("l").advanceWidth, "th is one wide glyph");
  assert.equal(pairCode("th"), 0xe000);
  const saved = { id: "x", name: "P", created: 0, rev: 1, scale: 1, files: [{ data: new ArrayBuffer(4), ext: "otf" }], sheets: [[got.l, got.th]] };
  const back = fromBackup(toBackup(saved));
  assert.deepEqual(back.sheets[0].map((x) => x.ch), ["l", "th"]);
}

// An old sheet, with no layout square, is still read with the old big boxes.
{
  const { data, paint } = sheet(false);
  const a = writingArea(CHARSET.indexOf("l"), V1);
  paint(a.x + 8, a.y + 3.5, a.x + 8.6, a.y + 11.5);
  const flat = flatten({ data, w: W, h: H });
  assert.equal(sheetLayout(flat, corners).version, 1);
  const got = extractGlyphs(flat, corners);
  assert.deepEqual(got.map((g) => g.ch), ["l"]);
}

// Pairs are unique, two small letters each, and never wider than a cell can hold.
assert.equal(new Set(PAIRS).size, PAIRS.length);
assert.ok(PAIRS.every((p) => /^[a-z]{2}$/.test(p)));
assert.ok(GLYPH_W / V2.pxPerMm < V2.cellW, "the picture fits inside its cell");

console.log("pairs tests passed");
