// Personal fonts: tracing, scanning the template, building the font, the backup file.
import assert from "node:assert/strict";
import opentype from "opentype.js";
import { buildFont, buildFonts } from "./buildFont.ts";
import { fromBackup, toBackup } from "./fontFile.ts";
import { BASELINE, CHARSET, GLYPH_H, GLYPH_W, missingChars } from "./glyphs.ts";
import { extractGlyphs, findMarkers, flatten, homography, project } from "./scanSheet.ts";
import { analysePage, combine, matchWord, toGlyph, toSheets } from "./styleAnalyze.ts";
import { DOT, MARKER, MARKERS, PAGE_MM, writingArea } from "./template.ts";
import { trace } from "./trace.ts";

const picture = (inside) => {
  const bits = new Uint8Array(GLYPH_W * GLYPH_H);
  for (let y = 0; y < GLYPH_H; y++) for (let x = 0; x < GLYPH_W; x++) if (inside(x + 0.5, y + 0.5)) bits[y * GLYPH_W + x] = 1;
  return bits;
};
const signedArea = (p) => p.reduce((a, [x, y], i) => a + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0) / 2;

// Trace: a ring keeps its hole (two loops turning opposite ways), at about the right size.
const ring = picture((x, y) => {
  const d = Math.hypot(x - 100, y - 85);
  return d < 30 && d > 22;
});
const loops = trace(ring, GLYPH_W, GLYPH_H).map(signedArea).sort((a, b) => a - b);
assert.equal(loops.length, 2);
assert.ok(loops[0] < 0 && loops[1] > 0, "hole turns the other way");
assert.ok(Math.abs(loops[1] + loops[0] - Math.PI * (30 ** 2 - 22 ** 2)) < 150, "stroke thickness kept");
assert.equal(trace(picture((x, y) => x < 2 && y < 2), GLYPH_W, GLYPH_H).length, 1);
assert.equal(trace(new Uint8Array(GLYPH_W * GLYPH_H), GLYPH_W, GLYPH_H).length, 0);

// Build: the font loads and holds every captured character, on the right baseline.
const bar = (ch, top, bottom) => ({ ch, bits: picture((x, y) => x > 60 && x < 68 && y > top && y < bottom) });
const sheet = [{ ch: "o", bits: ring }, bar("l", BASELINE - 80, BASELINE), bar("p", BASELINE - 50, BASELINE + 30), bar("'", 35, 55)];
const font = opentype.parse(buildFont(sheet, "Test hand ✍"));
assert.equal(font.names.fontFamily.en, "Test hand");
for (const g of sheet) assert.ok(font.charToGlyph(g.ch).path.commands.length > 4, `glyph ${g.ch}`);
assert.equal(font.charToGlyph("’").index, font.charToGlyph("'").index, "curly quote uses the straight one");
assert.ok(font.charToGlyph(" ").advanceWidth > 0);
const box = (ch) => font.charToGlyph(ch).getBoundingBox();
assert.ok(Math.abs(box("l").y1) < 15 && Math.abs(box("l").y2 - 700) < 25, "capital height is 700 units");
assert.ok(box("p").y1 < -200, "descender goes below the line");
const nudged = opentype.parse(buildFont([{ ...sheet[1], dy: 8, k: 1.5 }], "n")).charToGlyph("l").getBoundingBox();
assert.ok(nudged.y1 > 50 && nudged.y2 > 1000, "nudge and size correction apply");

const dashes = opentype.parse(buildFont([{ ch: "-", bits: picture((x, y) => x > 60 && x < 90 && y > 80 && y < 86) }], "d"));
const [hy, en, em] = ["-", "–", "—"].map((c) => dashes.charToGlyph(c).advanceWidth);
assert.ok(hy < en && en < em, "long dashes are wider than the hyphen");

// Copies borrow each other's missing characters.
const two = buildFonts([[sheet[0]], [sheet[1]]], "Two").map((b) => opentype.parse(b));
for (const f of two) for (const ch of "ol") assert.ok(f.charToGlyph(ch).index > 0);
assert.equal(two[1].names.fontFamily.en, "Two 2");
assert.equal(missingChars([sheet]).length, CHARSET.length - 4);

// Scan: a sheet photographed at an angle, in uneven light, on a dark table, cuts into the right cells.
const written = { A: 0, o: 1, ".": 2, "~": 3 }; // character -> shape
const shapes = [
  (x, y) => x > 6 && x < 7 && y > 3.5 && y < 11.5, // tall bar
  (x, y) => Math.abs(Math.hypot(x - 10, y - 9) - 2.3) < 0.35, // ring
  (x, y) => Math.hypot(x - 4, y - 11) < 0.5, // dot on the baseline
  (x, y) => x > 8 && x < 14 && y > 7 && y < 7.8, // dash
];
function photo(corners, w, h) {
  const toSheet = homography(corners, MARKERS);
  const inSquare = (x, y, cx, cy, s) => Math.abs(x - cx) < s / 2 && Math.abs(y - cy) < s / 2;
  const data = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const [x, y] = project(toSheet, i, j);
      const light = 1 - 0.45 * (i / w) - 0.1 * (j / h);
      let v = 70; // table
      if (x > 0 && y > 0 && x < PAGE_MM.w && y < PAGE_MM.h) {
        v = 240;
        if (MARKERS.some(([cx, cy]) => inSquare(x, y, cx, cy, MARKER)) || inSquare(x, y, DOT.x, DOT.y, DOT.size)) v = 15;
        for (let c = 0; c < CHARSET.length; c++) {
          const a = writingArea(c);
          if (x < a.x - 1 || y < a.y - 4.5 || x > a.x + 21.5 || y > a.y + 16.5) continue;
          if (Math.abs(y - a.y - 11.5) < 0.15) v = 205; // pale baseline guide
          const shape = written[CHARSET[c]];
          if (shape !== undefined && shapes[shape](x - a.x, y - a.y)) v = 45;
        }
      }
      data[j * w + i] = v * light;
    }
  }
  return { data, w, h };
}
const upright = [[95, 120], [1010, 80], [1060, 1420], [60, 1380]];
const turns = {
  upright,
  "upside down": upright.map((_, i) => upright[(i + 2) % 4]),
  sideways: [[1420, 95], [1380, 1010], [80, 1060], [120, 60]],
};
for (const [name, corners] of Object.entries(turns)) {
  const [w, h] = name === "sideways" ? [1500, 1100] : [1100, 1500];
  const flat = flatten(photo(corners, w, h));
  const found = findMarkers(flat);
  assert.ok(found, `${name}: corners found`);
  found.forEach(([x, y], i) => assert.ok(Math.hypot(x - corners[i][0], y - corners[i][1]) < 4, `${name}: corner ${i}`));
  const got = extractGlyphs(flat, found);
  assert.deepEqual(got.map((g) => g.ch).sort(), Object.keys(written).sort(), `${name}: exactly the written cells`);
  const o = got.find((g) => g.ch === "o");
  assert.equal(trace(o.bits, GLYPH_W, GLYPH_H).length, 2, `${name}: the ring survives`);
}
assert.equal(findMarkers(flatten({ data: new Uint8Array(400 * 400).fill(250), w: 400, h: 400 })), null);

// Backup: everything comes back, and junk is refused.
const saved = {
  id: "user-1",
  name: "Mine",
  created: 1,
  rev: 1,
  scale: 1.1,
  files: [{ ext: "otf", data: buildFont(sheet, "Mine") }],
  sheets: [[{ ...sheet[0], dy: 3, k: 1.05 }]],
};
const back = fromBackup(toBackup(saved));
assert.equal(back.name, "Mine");
assert.equal(back.scale, 1.1);
assert.deepEqual(new Uint8Array(back.files[0].data), new Uint8Array(saved.files[0].data));
assert.deepEqual(back.sheets[0][0].bits, ring);
assert.deepEqual([back.sheets[0][0].dy, back.sheets[0][0].k], [3, 1.05]);
for (const junk of ["{}", '{"format":"write4u-hand","version":1,"files":[]}', '{"format":"write4u-hand","version":1,"files":[{"ext":"exe","data":""}]}', "nope"]) {
  assert.throws(() => fromBackup(junk));
}

// Style: a page of "letters" with a known size, spacing, lean, ink and box is measured back.
function writtenPage({ slant = 0, boxed = false } = {}) {
  const w = 1240, h = 1000;
  const data = new Uint8ClampedArray(w * h * 4).fill(245);
  const put = (x, y) => {
    const i = (Math.round(y) * w + Math.round(x)) * 4;
    data.set([30, 45, 140, 255], i);
  };
  // 8 lines 90px apart; words of 4 letters, each letter two 3px uprights and a base, 20px tall.
  for (let line = 0; line < 8; line++) {
    const base = 180 + line * 90;
    for (let word = 0; word < 6; word++) {
      for (let c = 0; c < 4; c++) {
        const x = 100 + word * 160 + c * 24;
        for (let dy = 0; dy < 20; dy++) for (const dx of [0, 1, 2, 12, 13, 14]) put(x + dx + slant * dy, base - dy);
        for (let dx = 0; dx < 15; dx++) for (let t = 0; t < 3; t++) put(x + dx, base - t);
      }
    }
  }
  if (boxed) for (let y = 40; y < 960; y++) for (const x of [45, 46, 1194, 1195]) put(x, y);
  return { data, w, h };
}
const plain = analysePage(writtenPage());
assert.ok(Math.abs(plain.stats.xh - 20) <= 3, `letter height ${plain.stats.xh}`);
assert.ok(Math.abs(plain.stats.pitch - 90) <= 3, `line gap ${plain.stats.pitch}`);
// Words start every 160px and are 87px wide.
assert.ok(Math.abs(plain.stats.wordGap - 73) <= 4, `word gap ${plain.stats.wordGap}`);
assert.ok(Math.abs(plain.stats.slant) < 0.08, `upright ${plain.stats.slant}`);
assert.ok(plain.stats.wobble < 0.05);
assert.ok(plain.stats.ink[2] > plain.stats.ink[0] + 60, "blue ink stays blue");
assert.equal(plain.stats.lines, 8);
assert.equal(plain.stats.boxed, false);
assert.equal(analysePage(writtenPage({ boxed: true })).stats.boxed, true);
const leaning = analysePage(writtenPage({ slant: 0.3 })).stats.slant;
assert.ok(Math.abs(leaning - 0.3) < 0.08, `lean ${leaning}`);
// Diagonal strokes (z, x, v, w) must not read as a lean: tall upright stems decide it.
{
  const w = 1240, h = 700;
  const data = new Uint8ClampedArray(w * h * 4).fill(245);
  const put = (x, y) => data.set([20, 20, 20, 255], (Math.round(y) * w + Math.round(x)) * 4);
  for (let line = 0; line < 5; line++) {
    const base = 150 + line * 100;
    for (let word = 0; word < 6; word++) {
      for (let c = 0; c < 4; c++) {
        const x = 100 + word * 170 + c * 26;
        if (c === 0) for (let dy = 0; dy < 34; dy++) for (const dx of [0, 1, 2]) put(x + dx, base - dy); // an "l"
        else for (let dy = 0; dy < 22; dy++) for (const dx of [0, 1, 2, 3, 4]) put(x + dx + 16 - dy * 0.7, base - dy); // bold "/" strokes
      }
    }
  }
  const lean = analysePage({ data, w, h }).stats.slant;
  assert.ok(Math.abs(lean) < 0.08, `diagonals don't count as lean: ${lean}`);
}
assert.equal(combine([plain.stats, plain.stats]).lines, 16);
assert.equal(combine([]).lines, 0);

// Letters: a typed word is matched to its shapes, cut out, and sorted into copies.
const word = plain.words[0];
assert.equal(plain.words.length, 48);
assert.deepEqual(matchWord(word, "mnuv"), ["m", "n", "u", "v"]);
assert.equal(matchWord(word, "mn"), null, "joined or missing letters are skipped");
const glyph = toGlyph("n", word.shapes[0], word, plain.w);
const ys = [...glyph.bits.keys()].filter((i) => glyph.bits[i]).map((i) => (i / GLYPH_W) | 0);
const [hi, lo] = [Math.min(...ys), Math.max(...ys)];
assert.ok(Math.abs(lo - (BASELINE - 1)) <= 3, `sits on the baseline ${lo}`);
assert.ok(Math.abs(lo - hi - 50) <= 9, `scaled to the font's small-letter height ${lo - hi}`);
const copies = toSheets([glyph, { ...glyph }, { ...glyph }, { ...glyph }, { ...glyph, ch: "é" }]);
assert.equal(copies.length, 3);
assert.ok(copies.every((c) => c.length === 1));

console.log("myfont tests passed");
