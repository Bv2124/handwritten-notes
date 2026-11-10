// How one page's handwriting differs from the others. Each page is a new sitting, so size, slant,
// spacing, ink and margins shift a little; over a long answer the hand also tires and gets
// bigger, looser, more slanted and messier. mess 0 keeps every page identical.

export type PageHand = {
  size: number; // font size factor
  gap: number; // line spacing factor
  space: number; // word spacing factor
  skew: number; // forward lean of the letters
  ink: number; // ink density factor
  mess: number; // messiness for this page, 0-1
  top: number; // first line starts this many line heights lower
  left: number; // left margin shift, page px
  bottom: number; // page ends this many line heights early
};

/**
 * A value that drifts instead of shaking: each step stays close to the last one, the way a hand's tilt,
 * height and size change over a word rather than letter by letter. Long-run spread is about ±1.
 */
export function wander(r: () => number, keep = 0.85) {
  const k = Math.sqrt(1 - keep * keep); // same spread for any `keep`
  let v = (r() - 0.5) * 2;
  return () => (v = v * keep + (r() - 0.5) * 2 * k);
}

/**
 * A smooth wobble along one axis of the page, in px: a slow bend, a word-sized wave and a letter-sized
 * tremor (two tremors, so it never repeats evenly). Used to bend the finished ink. 0 at mess 0.
 */
export function sway(r: () => number, mess: number) {
  const ph = [r(), r(), r(), r()].map((v) => v * Math.PI * 2);
  const L1 = 90 + r() * 60;
  const L2 = 28 + r() * 14;
  const L3 = 7 + r() * 3;
  return (t: number) =>
    mess *
    (2 * Math.sin(t / L1 + ph[0]) +
      0.7 * Math.sin(t / L2 + ph[1]) +
      0.6 * Math.sin(t / L3 + ph[2]) +
      0.6 * Math.sin(t / (L3 * 1.37) + ph[3]));
}

export function pageHand(r: () => number, mess: number, page: number): PageHand {
  const tired = 1 - Math.exp(-page / 6); // 0 on the first page, ~0.8 by page 10
  const v = (k: number) => (r() - 0.5) * k * mess;
  return {
    size: 1 + v(0.16) + tired * 0.05 * mess,
    gap: 1 + v(0.04),
    space: 1 + tired * 0.15 * mess,
    skew: v(0.08) + tired * 0.04 * mess,
    ink: 1 - r() * 0.1 * mess,
    mess: Math.min(1, mess * (1 + tired * 0.4)),
    top: r() * 0.4 * mess,
    left: v(24),
    bottom: r() * mess,
  };
}
