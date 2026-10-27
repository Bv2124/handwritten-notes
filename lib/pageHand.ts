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

export function pageHand(r: () => number, mess: number, page: number): PageHand {
  const tired = 1 - Math.exp(-page / 6); // 0 on the first page, ~0.8 by page 10
  const v = (k: number) => (r() - 0.5) * k * mess;
  return {
    size: 1 + v(0.04) + tired * 0.05 * mess,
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
