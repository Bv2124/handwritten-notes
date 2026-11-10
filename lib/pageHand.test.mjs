// Run with: npm test
import assert from "node:assert/strict";
import { pageHand, sway, wander } from "./pageHand.ts";
import { seededRandom } from "./handwriting.ts";

const NEUTRAL = { size: 1, gap: 1, space: 1, skew: 0, ink: 1, mess: 0, top: 0, left: 0, bottom: 0 };
const close = (a, b) => Object.keys(b).forEach((k) => assert.ok(Math.abs(a[k] - b[k]) < 1e-12, `${k}: ${a[k]} vs ${b[k]}`));

// Messiness 0: every page is written exactly the same.
for (const page of [0, 3, 40]) close(pageHand(Math.random, 0, page), NEUTRAL);

// With randomness held still, the hand tires: later pages are bigger, looser, leaner and messier.
const still = () => 0.5;
const first = pageHand(still, 0.5, 0);
const tenth = pageHand(still, 0.5, 9);
assert.equal(first.size, 1);
assert.ok(tenth.size > first.size && tenth.space > first.space && tenth.skew > first.skew && tenth.mess > first.mess);

// Stays subtle and in range for any randomness, even at full messiness on a very long answer.
for (let page = 0; page < 60; page++) {
  const h = pageHand(Math.random, 1, page);
  assert.ok(h.size > 0.9 && h.size < 1.14, `size ${h.size}`);
  assert.ok(Math.abs(h.skew) < 0.09, `skew ${h.skew}`);
  assert.ok(h.ink >= 0.9 && h.ink <= 1);
  assert.ok(h.mess <= 1);
}

// wander: a drifting value. Neighbouring steps are alike (unlike independent jitter), and it stays in range.
{
  const w = wander(seededRandom(3));
  const v = Array.from({ length: 5000 }, w);
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const spread = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length);
  const lag1 = v.slice(1).reduce((s, x, i) => s + (x - mean) * (v[i] - mean), 0) / (v.length * spread ** 2);
  assert.ok(Math.abs(mean) < 0.15, `wander is centred (${mean})`);
  assert.ok(spread > 0.4 && spread < 0.8, `wander spread is about 0.58 (${spread})`);
  assert.ok(lag1 > 0.75, `neighbouring values are alike (${lag1})`);
  assert.ok(v.every((x) => Math.abs(x) < 3.6), "wander stays bounded");
}

// sway: the wobble that bends the ink. Nothing at mess 0, a few px at most, and smooth enough to keep strokes joined.
{
  const flat = sway(seededRandom(5), 0);
  const bent = sway(seededRandom(5), 1);
  let far = 0;
  let jump = 0;
  for (let t = 0; t < 1754; t++) {
    assert.equal(Math.abs(flat(t)), 0);
    far = Math.max(far, Math.abs(bent(t)));
    jump = Math.max(jump, Math.abs(bent(t + 1) - bent(t)));
  }
  assert.ok(far > 1 && far <= 3.9, `sway moves ink by a few px (${far})`);
  assert.ok(jump < 0.25, `sway never tears a stroke (${jump}px between neighbouring rows)`);
  assert.equal(sway(seededRandom(5), 0.5)(100), bent(100) / 2); // scales with messiness
}

console.log("pageHand tests passed");
