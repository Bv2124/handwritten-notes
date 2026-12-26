// Personal fonts: tracing, scanning the template, building the font, the backup file.
import assert from "node:assert/strict";
import opentype from "opentype.js";
import { buildFont, buildFonts } from "./buildFont.ts";
import { fromBackup, fromBackupFile, hasLetters, toBackup, toBackupAll, uniqueName } from "./fontFile.ts";
import { BASELINE, CHARSET, DISPLAY_ORDER, GLYPH_H, GLYPH_W, PAIRS, missingChars } from "./glyphs.ts";
import { extractGlyphs, findMarkers, flatten, homography, orderCorners, project } from "./scanSheet.ts";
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

  // Corners tapped by hand, in any order and a little off-centre, come out in the sheet's own order.
  const near = (p, k) => [p[0] + ((k * 7) % 5) - 2, p[1] + ((k * 3) % 5) - 2];
  for (const order of [[2, 0, 3, 1], [0, 3, 2, 1], [1, 2, 3, 0]]) {
    const taps = order.map((k) => near(corners[k], k));
    const { corners: put, sure } = orderCorners(flat, taps);
    assert.ok(sure, `${name}: tapped ${order} is sure`);
    put.forEach(([x, y], i) => assert.ok(Math.hypot(x - corners[i][0], y - corners[i][1]) < 4, `${name}: tapped ${order}, corner ${i}`));
  }
}
// A sheet turned well past the old ~21° limit (45° is the hardest: no corner is "the top-left-most"),
// and one small in a big photo, is still found, in order, and cut into the right cells.
for (const [deg, scale] of [[30, 3.8], [45, 3.8], [60, 3.8], [8, 2.3]]) {
  const a = (deg * Math.PI) / 180;
  const at = ([mx, my]) => {
    const x = (mx - 105) * scale;
    const y = (my - 148.5) * scale;
    return [800 + x * Math.cos(a) - y * Math.sin(a), 800 + x * Math.sin(a) + y * Math.cos(a)];
  };
  const corners = MARKERS.map(at);
  const flat = flatten(photo(corners, 1600, 1600));
  const found = findMarkers(flat);
  assert.ok(found, `${deg}°: corners found`);
  found.forEach(([x, y], i) => assert.ok(Math.hypot(x - corners[i][0], y - corners[i][1]) < 4, `${deg}°: corner ${i}`));
  assert.deepEqual(extractGlyphs(flat, found).map((g) => g.ch).sort(), Object.keys(written).sort(), `${deg}°: exactly the written cells`);
}

// Letters at the edge of their box: a piece of a neighbour is dropped, an underscore written low is kept,
// and a letter reaching the edge is flagged as maybe cut off. A flat sheet at 10 px per mm.
{
  const K = 10;
  const w = 2100;
  const h = 2970;
  const data = new Uint8Array(w * h).fill(240);
  const paint = (x0, y0, x1, y1) => {
    for (let y = Math.round(y0 * K); y < Math.round(y1 * K); y++)
      for (let x = Math.round(x0 * K); x < Math.round(x1 * K); x++) data[y * w + x] = 30;
  };
  for (const [cx, cy] of MARKERS) paint(cx - MARKER / 2, cy - MARKER / 2, cx + MARKER / 2, cy + MARKER / 2);
  paint(DOT.x - DOT.size / 2, DOT.y - DOT.size / 2, DOT.x + DOT.size / 2, DOT.y + DOT.size / 2);
  const cell = (ch) => writingArea(CHARSET.indexOf(ch));
  const t = cell("t");
  paint(t.x + 8, t.y + 3, t.x + 8.6, t.y + 11.5); // stem
  paint(t.x + 5, t.y + 6, t.x + 24, t.y + 6.6); // bar, running on into the next box
  const u = cell("u");
  for (let a = 0; a < 2 * Math.PI; a += 0.002) paint(u.x + 10 + 3 * Math.cos(a), u.y + 8 + 3 * Math.sin(a), u.x + 10.5 + 3 * Math.cos(a), u.y + 8.5 + 3 * Math.sin(a));
  const under = cell("_");
  paint(under.x + 3, under.y + 15.6, under.x + 17, under.y + 16); // low, touching the bottom of its box
  const v = cell("v");
  paint(v.x + 6, v.y + 6, v.x + 12, v.y + 11);
  const got = Object.fromEntries(extractGlyphs(flatten({ data, w, h }), MARKERS.map(([x, y]) => [x * K, y * K])).map((g) => [g.ch, g]));
  assert.deepEqual(Object.keys(got).sort(), ["_", "t", "u", "v"]);
  const leftmost = (g) => Math.min(...[...g.bits.keys()].filter((i) => g.bits[i]).map((i) => i % GLYPH_W));
  assert.ok(leftmost(got.u) > 20, `the t's bar left nothing in the u (leftmost ink at ${leftmost(got.u)})`);
  assert.equal(got.t.edge, true, "the t reaches its box edge, so it is flagged");
  assert.ok(!got.v.edge && !got.u.edge, "letters well inside their box aren't flagged");
}

// Taps that miss the squares can't be confirmed: the order then starts at the photo's top-left.
{
  const flat = flatten(photo(upright, 1100, 1500));
  const off = upright.map(([x, y]) => [x + 60, y + 60]);
  const { corners: put, sure } = orderCorners(flat, [off[2], off[1], off[0], off[3]]);
  assert.equal(sure, false);
  assert.deepEqual(put, off);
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
// A backup with only empty letter sheets has no letters, so it is never rebuilt from nothing.
const emptySheets = JSON.parse(toBackup(saved));
emptySheets.sheets = [[], []];
assert.equal(fromBackup(JSON.stringify(emptySheets)).sheets, undefined);
emptySheets.sheets = [[], JSON.parse(toBackup(saved)).sheets[0]];
assert.equal(fromBackup(JSON.stringify(emptySheets)).sheets.length, 1, "empty copies are dropped, written ones kept");
assert.equal(hasLetters({ sheets: [[]] }), false);
assert.equal(hasLetters({}), false);
assert.equal(hasLetters(saved), true);

// A backup of all fonts round-trips, a damaged font in it doesn't spoil the others, and single backups still read.
{
  const set = JSON.parse(toBackupAll([saved, { ...saved, name: "Second" }]));
  set.fonts.push({ format: "write4u-hand", version: 1, files: [] });
  const back = fromBackupFile(JSON.stringify(set));
  assert.deepEqual(back.slice(0, 2).map((f) => f.name), ["Mine", "Second"]);
  assert.deepEqual(new Uint8Array(back[1].files[0].data), new Uint8Array(saved.files[0].data));
  assert.ok(back[2] instanceof Error);
  assert.equal(fromBackupFile(toBackup(saved)).length, 1);
  assert.throws(() => fromBackupFile('{"format":"write4u-hand-set","version":9,"fonts":[]}'));
}

// Reading a colour photo: light-blue ink counts as dark, pale grey guides stay pale (darkest channel, not brightness).
{
  const { toFlat, readPixels } = await import("./photoRead.ts");
  const w = 200;
  const h = 200;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(245);
  const put = (x, y, rgb) => rgba.set([...rgb, 255], (y * w + x) * 4);
  for (let x = 20; x < 180; x++) for (let y = 98; y < 103; y++) put(x, y, [100, 150, 230]); // light-blue stroke
  for (let x = 20; x < 180; x++) put(x, 150, [215, 215, 215]); // printed guide
  const flat = toFlat(rgba, w, h);
  assert.ok(flat.data[100 * w + 100] < 0.62 * 255, `light-blue ink reads as ink (${flat.data[100 * w + 100]})`);
  assert.ok(flat.data[150 * w + 100] > 0.8 * 255, "the grey guide stays pale");
  assert.equal(readPixels(rgba, w, h).auto, null, "no corner squares on this one");
}

// New fonts get a name of their own.
assert.equal(uniqueName("My handwriting", []), "My handwriting");
assert.equal(uniqueName("My handwriting", ["my handwriting"]), "My handwriting 2");
assert.equal(uniqueName("My handwriting", ["My handwriting", "My handwriting 2"]), "My handwriting 3");
assert.equal(uniqueName("My handwriting 2", ["My handwriting 2"]), "My handwriting 3");
assert.equal(uniqueName("  ", []), "My handwriting");

// The checking grid shows letters first and every character exactly once.
assert.deepEqual([...DISPLAY_ORDER].sort(), [...CHARSET, ...PAIRS].sort()); // joined pairs come last
assert.deepEqual(DISPLAY_ORDER.slice(0, 3), ["a", "b", "c"]);
assert.equal(DISPLAY_ORDER[26], "A");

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
