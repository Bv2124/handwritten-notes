// Run with: npm test
// Drives the real page renderer against a recording canvas and checks the things that make a page read as
// written by a hand rather than set by a machine. Each check names the giveaway it guards against.
import assert from "node:assert/strict";
import { PAGE_H, PAGE_W, allowedImage, renderPages } from "./handwriting.ts";

// ---- A canvas that draws nothing and records every letter: where, how tilted, how big, which font ----
const log = { letters: [], strips: 0, box: [] };
const charW = (font) => parseFloat(font) * (font.includes("Wide") ? 0.8 : 0.5);
let canvasId = 0;
function fakeCanvas() {
  const id = ++canvasId;
  let st = { font: "10px x", x: 0, y: 0, rot: 0, scale: 1 };
  let from = [0, 0];
  const stack = [];
  // What reading the pixels back sees: 1px squares filled with rgb() (the renderer's readback check), and as a
  // stand-in for the ink, every letter written here with its place, size, colour and strength.
  const squares = [];
  let written = "";
  const own = {
    save: () => stack.push({ ...st }),
    restore: () => (st = stack.pop()),
    translate: (x, y) => ((st.x += x), (st.y += y)), // the renderer always moves before it turns
    rotate: (a) => (st.rot += a),
    scale: (s) => (st.scale *= s),
    measureText: (t) => ({ width: t.length * charW(st.font) }),
    fillText: (ch) => {
      log.letters.push({ ch, x: st.x, y: st.y, rot: st.rot, scale: st.scale, font: st.font, cv: id });
      written += [ch, st.x, st.y, st.rot, st.scale, st.font, own.fillStyle, own.globalAlpha].join() + ";";
    },
    fillRect: (x, y, w, h) => w === 1 && h === 1 && squares.push([x, y, own.fillStyle]),
    getImageData: (x, y, w, h) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (const [sx, sy, fill] of squares) {
        const rgb = /rgb\((\d+),(\d+),(\d+)\)/.exec(fill);
        const i = ((sy - y) * w + (sx - x)) * 4;
        if (rgb && sx >= x && sx < x + w && sy >= y && sy < y + h) data.set([+rgb[1], +rgb[2], +rgb[3], 255], i);
      }
      if (y === 0) for (let i = 0; i < written.length; i++) data[i % data.length] ^= written.charCodeAt(i) + i;
      return { data };
    },
    moveTo: (x, y) => (from = [x, y]),
    // The pencil box is the only straight-stroked thing in this colour; remember when it was drawn relative to the ink bending.
    lineTo: (x, y) => own.strokeStyle === "#2b2b2b" && log.box.push({ from, to: [x, y], strips: log.strips }),
    // 1px-wide or 1px-tall slices are the ink being bent.
    drawImage: (...a) => a.length === 9 && (a[3] === 1 || a[4] === 1) && log.strips++,
    createPattern: () => ({}),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  const ctx = new Proxy(own, {
    get: (t, k) => (k === "font" ? st.font : (t[k] ?? (() => {}))),
    set: (t, k, v) => (k === "font" ? (st.font = v) : (t[k] = v), true),
  });
  return { width: 0, height: 0, getContext: () => ctx };
}
globalThis.document = { createElement: fakeCanvas, fonts: { load: async () => [] } };

const BASE = { family: "Base", scale: 1, size: 24, gap: 1.6, mess: 0.5, paper: "plain", look: "print", ink: "#1c3593", seed: 7 };
async function render(opts) {
  log.letters = [];
  log.strips = 0;
  log.box = [];
  const pages = await renderPages({ ...BASE, ...opts });
  // Canvas ids count up across renders; make them page numbers so identical renders compare equal.
  const first = Math.min(...log.letters.map((l) => l.cv));
  const letters = log.letters.map((l) => ({ ...l, cv: l.cv - first }));
  return { letters, strips: log.strips, box: log.box, pages: pages.length };
}
/** A new word starts where the gap from the previous letter is clearly wider than a letter's own advance. */
const words = (line) =>
  line.reduce((ws, l, i) => (i && l.x - line[i - 1].x < charW(line[i - 1].font) * 1.6 ? ws[ws.length - 1].push(l) : ws.push([l]), ws), []);
/** Splits the letters into written lines: a line ends where the pen jumps back to the left. */
const lines = (letters) =>
  letters.reduce((ls, l, i) => (i && l.x > letters[i - 1].x - 200 ? ls[ls.length - 1].push(l) : ls.push([l]), ls), []);
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const sd = (a) => Math.sqrt(mean(a.map((v) => (v - mean(a)) ** 2)));
/** Average change between neighbouring letters on the same line. */
const step = (ls, key) => mean(ls.flatMap((l) => l.slice(1).map((c, i) => Math.abs(c[key] - l[i][key]))));

const WORDS = "the quick brown fox jumps over a lazy dog and then walks slowly back home again before night falls".split(" ");
const para = (n, from = 0) => Array.from({ length: n }, (_, i) => WORDS[(i + from) % WORDS.length]).join(" ");
const LONG = [para(140), para(140, 5), para(140, 9)].join("\n");
const SEEDS = [1, 2, 3, 4, 5];

// ---- 1. Messiness 0 is a neat, steady hand: nothing tilts, grows, bounces or bends ----
{
  const { letters, strips } = await render({ text: LONG, mess: 0 });
  assert.ok(letters.length > 1000, "the text was written");
  assert.ok(letters.every((l) => l.rot === 0 && l.scale === 1), "no tilt or size change at mess 0");
  for (const l of lines(letters)) assert.ok(l.every((c) => c.y === l[0].y), "letters sit on one straight baseline at mess 0");
  assert.equal(strips, 0, "ink is not bent at mess 0");
}

// ---- 2. Same seed, same page; a new seed is a new variation ----
{
  const a = await render({ text: LONG });
  const b = await render({ text: LONG });
  const c = await render({ text: LONG, seed: 8 });
  assert.deepEqual(a.letters, b.letters, "same seed gives the same page");
  assert.notDeepEqual(a.letters, c.letters, "another seed gives another page");
}

// ---- 3. Giveaway: letters that shake on their own. A hand drifts, so neighbours must be alike ----
// For independent jitter the step between neighbours is about 1.15x the overall spread; drifting keeps it well under.
// Size is compared inside words only: each word is deliberately written a little bigger or smaller.
for (const seed of SEEDS) {
  const ls = lines((await render({ text: LONG, seed })).letters);
  const all = ls.flat();
  const inWord = ls.flatMap(words);
  const scaleSteps = inWord.flatMap((w) => w.slice(1).map((c, i) => Math.abs(c.scale - w[i].scale)));
  const rotRatio = step(ls, "rot") / sd(all.map((l) => l.rot));
  const scaleRatio = mean(scaleSteps) / sd(all.map((l) => l.scale));
  assert.ok(rotRatio < 0.8, `seed ${seed}: rot changes too abruptly between neighbours (${rotRatio.toFixed(2)})`);
  assert.ok(scaleRatio < 0.5, `seed ${seed}: size changes too abruptly inside words (${scaleRatio.toFixed(2)})`);
  assert.ok(all.every((l) => Math.abs(l.rot) < 0.15), "letters stay upright enough to read");
  assert.ok(all.every((l) => Math.abs(l.scale - 1) < 0.25), "letters stay near their size");
}

// ---- 4. Giveaway: lines that slope with steady words. His lines are level, but each word bobs a little ----
{
  const rise = [];
  const hop = [];
  const letterStep = [];
  for (const seed of SEEDS) {
    const ls = lines((await render({ text: LONG, seed })).letters).filter((l) => l.length > 30);
    rise.push(...ls.map((l) => Math.abs(l[l.length - 1].y - l[0].y)));
    for (const l of ls) {
      const ws = words(l);
      ws.forEach((w, i) => {
        w.slice(1).forEach((c, k) => letterStep.push(Math.abs(c.y - w[k].y)));
        if (i) hop.push(Math.abs(w[0].y - ws[i - 1][ws[i - 1].length - 1].y));
      });
    }
  }
  assert.ok(mean(rise) < 6, `lines should stay level (mean rise ${mean(rise).toFixed(2)}px)`);
  assert.ok(mean(hop) > 1.2, `words should bob (mean ${mean(hop).toFixed(2)}px)`);
  assert.ok(mean(letterStep) < 1, `letters inside a word stay steady (mean ${mean(letterStep).toFixed(2)}px)`);
  assert.ok(mean(hop) >= 2 * mean(letterStep), "words move more than letters");
}

// ---- 5. Giveaway (and annoyance): editing one line reshuffles the whole document ----
{
  const p1 = para(60);
  const p3 = para(60, 7);
  const count = (t) => t.replace(/\s/g, "").length;
  const a = (await render({ text: `${p1}\none short line about a cat\n${p3}` })).letters;
  const b = (await render({ text: `${p1}\none short line about a catalogue\n${p3}` })).letters;
  assert.deepEqual(b.slice(0, count(p1)), a.slice(0, count(p1)), "lines before the edit are untouched");
  assert.deepEqual(b.slice(-count(p3)), a.slice(-count(p3)), "lines after the edit are untouched");
}

// ---- 6. Uploaded handwriting variants: each letter is spaced by the font it is drawn in ----
{
  const text = Array.from({ length: 30 }, () => "balloon coffee little apple").join(" ");
  const { letters } = await render({ text, mess: 0, variants: ["Wide"] });
  const used = new Set(letters.map((l) => l.font));
  assert.equal(used.size, 2, "both variants are used");
  let i = 0;
  for (const word of text.split(" ")) {
    for (let k = 1; k < word.length; k++) {
      const [prev, cur] = [letters[i + k - 1], letters[i + k]];
      assert.ok(Math.abs(cur.x - prev.x - charW(prev.font)) < 1e-6, `"${word}": letter ${k} overlaps or gaps`);
      if (word[k] === word[k - 1]) assert.notEqual(cur.font, prev.font, `"${word}": doubled letter drawn identically`);
    }
    i += word.length;
  }
  assert.equal(i, letters.length);
}

// ---- 7. Lines run up to the box. Now and then the last word is written a little smaller to fit, never much ----
{
  const edge = PAGE_W - 45 - 12;
  const px = (l) => Math.round(parseFloat(l.font) * 10) / 10;
  const r1 = await render({ text: LONG, paper: "box", mess: 1 });
  assert.ok(r1.letters.every((l) => l.x + charW(l.font) * l.scale <= edge), "no ink past the box");
  const byPage = Map.groupBy(r1.letters, (l) => l.cv);
  let squeezed = 0;
  for (const page of byPage.values()) {
    const counts = new Map();
    for (const l of page) counts.set(px(l), (counts.get(px(l)) ?? 0) + 1);
    const usual = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    for (const line of lines(page)) {
      const ws = words(line);
      ws.forEach((w, i) => {
        if (px(w[0]) < usual * 0.95) {
          squeezed++;
          assert.equal(i, ws.length - 1, "only the last word of a line is squeezed");
          // His pages never show a word shrunk to fit; a much smaller last word is a giveaway.
          assert.ok(px(w[0]) >= usual * 0.82, "a squeezed word is at most a little smaller");
        }
      });
    }
  }
  assert.ok(squeezed >= 1 && squeezed <= byPage.size * 4, "a squeezed last word is occasional");

  const r0 = await render({ text: LONG, paper: "box", mess: 0 });
  assert.ok(new Set(r0.letters.map(px)).size === 1, "a neat hand never squeezes a word");
}

// ---- 8. Giveaway: identical letter shapes. Every page's ink is bent, row by row and column by column ----
{
  const { strips, pages } = await render({ text: LONG });
  assert.ok(pages >= 1);
  assert.equal(strips, pages * (PAGE_W + PAGE_H), "every row and column of every page is shifted");
}

// ---- 9. Giveaway: even, narrow word gaps. His gaps are wide and some are much wider ----
{
  const gaps = (ls) =>
    ls.flatMap((l) => {
      const ws = words(l);
      return ws.slice(1).map((w, i) => (w[0].x - ws[i][ws[i].length - 1].x) / charW(w[0].font) - 1); // in letter widths
    });
  const ls = lines((await render({ text: LONG, mess: 0.6 })).letters);
  const g = gaps(ls);
  assert.ok(mean(g) >= 1.5, `word gaps are wide (mean ${mean(g).toFixed(2)} letters)`);
  assert.ok(Math.max(...g) >= 1.8 * Math.min(...g), "some gaps are much wider than others");
  for (const l of lines((await render({ text: LONG, mess: 0 })).letters)) {
    const g0 = gaps([l]);
    assert.ok(g0.every((v) => Math.abs(v - g0[0]) < 1e-6), "a neat hand keeps every gap equal");
  }
}

// ---- 10. Giveaway: wrapped lines tucked under the text. His number is indented and wrapped lines go back to the margin ----
for (const mess of [0, 0.5]) {
  const [first, second] = lines((await render({ text: "1. " + para(40), mess })).letters);
  const dent = first[0].x - second[0].x;
  assert.ok(dent >= (mess ? 30 : 40), `number is indented past the wrapped line (${dent.toFixed(1)}px)`);
}

// ---- 11. Giveaway: a wobbly freehand box. His box is ruled: four straight pencil strokes, not bent with the ink ----
{
  const { box, pages } = await render({ text: LONG, paper: "box" });
  assert.equal(box.length, pages * 4, "four straight strokes per page");
  const corners = [[45, 150], [PAGE_W - 45, 150], [PAGE_W - 45, PAGE_H - 140], [45, PAGE_H - 140]];
  box.forEach((s, i) => {
    const [cx, cy] = corners[i % 4];
    const [nx, ny] = corners[(i + 1) % 4];
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    assert.ok(dist(s.from, [cx, cy]) < 30 && dist(s.to, [nx, ny]) < 30, `stroke ${i} runs corner to corner`);
    assert.equal(s.strips, (Math.floor(i / 4) + 1) * (PAGE_W + PAGE_H), "box is drawn after the ink is bent, so it stays straight");
  });
  assert.equal((await render({ text: LONG, paper: "plain" })).box.length, 0, "no box on plain paper");
}

// ---- 12. Redraws: unchanged pages are reused, a replaced render gives up, and pictures from other sites are refused ----
{
  const cache = new Map();
  const text = para(40) + "\n---page\n" + para(40);
  const before = await renderPages({ ...BASE, text }, { cache });
  const same = await renderPages({ ...BASE, text }, { cache });
  assert.ok(before.length === 2 && same.every((p, i) => p === before[i]), "nothing changed, nothing composed again");
  const edited = await renderPages({ ...BASE, text: text + " more" }, { cache });
  assert.ok(edited[0] === before[0] && edited[1] !== before[1], "only the edited page is composed again");
  assert.equal(cache.size, 2, "pages that are gone don't stay in memory");
  const inked = await renderPages({ ...BASE, text, ink: "#111" }, { cache });
  assert.ok(inked[0] !== edited[0], "a different ink is a different page");
  assert.deepEqual(await renderPages({ ...BASE, text }, { cancelled: () => true }), []);
  let shown;
  const out = await renderPages({ ...BASE, text }, { first: 1, onFirst: (p) => (shown = p) });
  assert.equal(shown, out[1], "the page on screen is delivered first");
  const kept = [...cache.values()];
  assert.deepEqual(await renderPages({ ...BASE, text }, { cache, limit: 1 }), [], "a title that doesn't fit one page isn't composed");
  assert.deepEqual([...cache.values()], kept, "and the pages already kept stay kept");
  assert.equal((await renderPages({ ...BASE, text: para(10) }, { limit: 1 })).length, 1, "one that fits is");

  assert.ok(allowedImage("data:image/png;base64,AAAA"));
  for (const src of ["http://example.com/x.png", "https://example.com/x.png", "//example.com/x.png", "javascript:alert(1)", "data:text/html,x"])
    assert.ok(!allowedImage(src), src);
}

console.log("render tests passed");
