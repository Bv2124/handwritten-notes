// Run with: npm test
import assert from "node:assert/strict";
import { pageHand } from "./pageHand.ts";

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
  assert.ok(h.size > 0.97 && h.size < 1.08, `size ${h.size}`);
  assert.ok(Math.abs(h.skew) < 0.09, `skew ${h.skew}`);
  assert.ok(h.ink >= 0.9 && h.ink <= 1);
  assert.ok(h.mess <= 1);
}

console.log("pageHand tests passed");
