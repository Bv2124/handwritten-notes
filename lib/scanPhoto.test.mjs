// Run with: npm test
import assert from "node:assert/strict";
import { applyFilter, findPage, warp, warpSize, wholeImage } from "./scanPhoto.ts";

const inside = (q, x, y) => {
  let c = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const [xi, yi] = q[i];
    const [xj, yj] = q[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const image = (w, h, paint) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x + 0.5, y + 0.5);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  return { data, w, h };
};
let seed = 7;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 30;

// a bright, tilted page on a dark desk, with some grain: its corners are found, in order
const page = [[160, 90], [660, 140], [620, 560], [110, 500]];
const photo = image(800, 600, (x, y) => {
  const v = (inside(page, x, y) ? 215 : 60) + noise();
  return [v, v, v - 10];
});
const found = findPage(photo);
assert.ok(found, "page found");
found.forEach(([x, y], i) => {
  const d = Math.hypot(x - page[i][0], y - page[i][1]);
  assert.ok(d < 8, `corner ${i} off by ${d.toFixed(1)}px`);
});
// nothing page-like on a plain picture
assert.equal(findPage(image(200, 150, () => [120, 120, 120])), null);
// a page that fills the frame comes back as (about) the whole picture
const full = findPage(image(300, 200, () => [230, 230, 230]));
assert.ok(full && full.every(([x, y], i) => Math.hypot(x - wholeImage(300, 200)[i][0], y - wholeImage(300, 200)[i][1]) < 3));

// warp: the left half of the tilted page is red and the right half blue; straightened, they land left and right
const colour = image(800, 600, (x, y) => {
  if (!inside(page, x, y)) return [0, 0, 0];
  // which side of the line joining the midpoints of the top and bottom edges
  const [mx1, my1] = [(page[0][0] + page[1][0]) / 2, (page[0][1] + page[1][1]) / 2];
  const [mx2, my2] = [(page[3][0] + page[2][0]) / 2, (page[3][1] + page[2][1]) / 2];
  return (mx2 - mx1) * (y - my1) - (my2 - my1) * (x - mx1) > 0 ? [230, 20, 20] : [20, 20, 230];
});
const { w, h } = warpSize(page);
assert.ok(Math.abs(w - 510) < 6 && Math.abs(h - 420) < 6, `size ${w}x${h}`);
const flat = warp(colour, page, w, h);
const at = (x, y) => Array.from(flat.data.slice((y * w + x) * 4, (y * w + x) * 4 + 3));
const left = at(Math.round(w * 0.25), Math.round(h / 2));
const right = at(Math.round(w * 0.75), Math.round(h / 2));
assert.ok(left[0] > 200 && left[2] < 50, `left is red: ${left}`);
assert.ok(right[2] > 200 && right[0] < 50, `right is blue: ${right}`);
// corners map to the page, not the desk
assert.ok(at(3, 3)[0] + at(3, 3)[2] > 200, "top-left is on the page");

// filters: grey paper with dark writing and a shadow down one side
const sheet = () =>
  image(300, 200, (x, y) => {
    const shade = x > 200 ? 0.6 : 1; // a shadow across the right third
    const ink = y > 90 && y < 96 && x > 20 && x < 280;
    const v = (ink ? 50 : 180) * shade;
    return [v, v, v + 5];
  });
const px = (p, x, y) => p.data[(y * p.w + x) * 4];
const bw = applyFilter(sheet(), "bw");
assert.equal(px(bw, 100, 50), 255, "paper is white");
assert.equal(px(bw, 250, 50), 255, "shadowed paper is still white");
assert.equal(px(bw, 100, 93), 0, "ink is black");
assert.equal(px(bw, 250, 93), 0, "ink in the shadow is black");
const boost = applyFilter(sheet(), "boost");
assert.ok(px(boost, 100, 50) > 240, "boost whitens the paper");
const grey = applyFilter(sheet(), "grey");
const g = grey.data.slice((50 * 300 + 100) * 4, (50 * 300 + 100) * 4 + 3);
assert.ok(g[0] === g[1] && g[1] === g[2], "grey has no colour");
assert.equal(applyFilter(sheet(), "original").data[0], sheet().data[0]);

console.log("scanPhoto tests passed");
