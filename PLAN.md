# Plan: make the output match the owner's own handwriting

## Context you need

This app turns typed text into handwritten-looking A4 pages on a canvas. It is a personal tool with one
user, so his handwriting style is hard-coded as the default. Do not add settings, sliders or options for
any of this, except the one new "Phone" look in step 8.

The renderer is `renderPages()` in `lib/handwriting.ts`. Per-page variation is `pageHand()` in
`lib/pageHand.ts`. Read both files fully before editing. Things already in place that you must keep:

- **Messiness 0 is a neutral, steady hand.** The typed title page renders with `mess: 0` in Times. Every
  change below must do nothing at `mess === 0` (`m` is the per-page messiness inside `renderPages`).
- **Randomness is seeded per line and per page** (`rng(salt, i)`, reseeded in `startLine` and `newPage`).
  New random draws belong inside the line being written (in `drawWord`, `flow`, `startLine`) or use the
  per-page `fr` stream in the final compositing `inks.map(...)`. Never add a draw whose position in the
  stream depends on text in another line.
- **Ink is bent after writing** by `warpInk()`. Anything drawn on the ink layer gets wobbled.
- Imports inside `lib/` use `.ts` extensions so Node can run the tests directly.
- No new dependencies.

## What the real handwriting looks like (the target)

Measured from a 9-page scan of the owner's pages. Lengths are in this app's page pixels (page is 1240 x 1754).

- **Letters**: upright, round, wide, mostly unjoined. No built-in font matches. The owner will upload his
  own font (see "Owner's step" at the end); nothing to code for this.
- **Word gaps**: wide and uneven. Typical gap is about 1.5 letter widths, and some are twice that.
- **Size**: changes from word to word by about 10%, and from page to page by about 8%.
- **Baseline**: lines are level across the page (he writes over a ruled sheet). Whole words sit 2-4 px
  above or below the line. Letters inside a word are steady.
- **Line ends**: he keeps writing up to the box and squeezes the last word smaller to fit. He does not
  leave a gap at the right.
- **Numbered steps**: the number is indented about 65 px; wrapped lines go back to the left margin.
- **Box**: drawn with a ruler in thin dark pencil or black pen, not in the ink colour. Straight lines,
  slightly out of square, overshooting the corners by a few px. Left and right about 45 px from the paper
  edge, top about 150 px down, bottom about 140 px up. Text starts about 50 px inside the left line and
  runs to within 10-20 px of the right line.
- **Ink**: blue ballpoint whose colour shifts a little from page to page (blue to blue-violet). Some words
  are heavier than others.
- **Scan**: a phone scanner app. Pure white background, ink stays in colour with boosted contrast, page
  turned by under 1 degree, a dark wedge in one or two corners, and on some pages the writing on the back
  of the sheet shows through faintly, mirrored.

## Steps

Do them in order. Run `npm test` and `npx tsc --noEmit` after each step. Steps 3, 4 and 5 break existing
assertions in `lib/render.test.mjs` and `lib/pageHand.test.mjs` on purpose; step 9 says how to rewrite them.

### 1. Page geometry (`lib/handwriting.ts`, constants at the top)

```ts
const MARGIN_L = 95;
const MARGIN_R = PAGE_W - 80;
const MARGIN_T = 185;
const MARGIN_B = PAGE_H - 185;
const BOX_L = 45;
const BOX_R = PAGE_W - 45;
const BOX_T = 150;
const BOX_B = PAGE_H - 140;
```

These also move the typed title page's frame; that is fine.

### 2. Ruler-drawn pencil box, kept out of the ink bend

`traceBox()` is currently a closure inside `renderPages`, drawn in `newPage()` with wobbly `inkLine` in
the ink colour. Replace it:

- Move it to module level as `function traceBox(g: CanvasRenderingContext2D, r: () => number)`.
- Straight strokes only (`moveTo` / `lineTo`), `strokeStyle = "#2b2b2b"`, `lineWidth = 1.6`,
  `globalAlpha = 0.85`, `lineCap = "round"`, wrapped in `save()` / `restore()`.
- Keep the existing corner jitter (each corner moved by up to +-4 px) and overshoot (each end runs
  0-10 px past its corner).
- Remove the `traceBox()` call from `newPage()`. Call `traceBox(g, fr)` in the final `inks.map(...)`,
  right after the ink layer is drawn onto the paper and before any look finish, when `o.paper === "box"`.

`breaker()` still uses `BOX_L` / `BOX_R` and `inkLine`; leave it.

### 3. Level lines, words that bob, sizes that change

In `newPage()`: `pageSlope = (r() - 0.5) * 0.006 * m`.

In `startLine()`: `slope = pageSlope + (r() - 0.5) * 0.008 * m` and `driftA = r() * 0.08 * m`.

In `drawWord()`, once per word before the letter loop:

```ts
const hop = (r() - 0.5) * 0.22 * p * m; // the whole word sits a little above or below the line
const big = 1 + (r() - 0.5) * 0.2 * m; // and is written a little bigger or smaller
const heavy = r() < 0.3 * m; // some words are pressed harder
```

Then in the letter loop: add `hop` to `cy`; use `x + off * track * big` for `cx`; scale by `s * big`;
stroke the letter when `bold || heavy` (line width `Math.max(1, p * 0.04)` for bold, `p * 0.018` for
heavy only). Return `off * track * big`.

In `lib/pageHand.ts`, `pageHand()`: change `size` to `1 + v(0.16) + tired * 0.05 * mess`.

### 4. Wide, uneven word gaps

In `flow()`, replace the `sw` line with:

```ts
// Gaps are wide, and now and then much wider; a neat hand (mess 0) keeps the font's own space.
const sw = spaceW(p) * pending * hand.space * (m ? 1.5 + r() * r() * 2.2 * m : 1);
```

### 5. Write up to the box and squeeze the last word

In `startLine()`: `lineEnd = MARGIN_R + (r() - 0.5) * 30 * m`.

Inside `renderPages`, next to the other layout constants:

```ts
const hardEnd = o.paper === "box" ? BOX_R - 12 : MARGIN_R + 30; // ink never goes past this
```

In `flow()`, replace the wrap decision (`if (x > x0 && pending && x + sw + w > lineEnd) nextLine(rest); else x += sw;`) with:

```ts
if (x > x0 && pending && x + sw + w > lineEnd) {
  // The word doesn't fit. Often the hand writes it anyway, smaller, up to the edge.
  const q = (hardEnd - x - sw * 0.6) / w;
  if (m && !tk.sym && !tk.v && q >= 0.72 && r() < 0.6) {
    x += sw * 0.6;
    x += drawWord(tk.word, p * Math.min(1, q) * 0.92, tk.bold);
    pending = 0;
    continue;
  }
  nextLine(rest);
} else x += sw;
```

The `0.92` leaves room for the word's own `big` factor. The next word then fails to fit and wraps.

### 6. Numbered steps: number indented, wrapped lines flush left

In the `case "numbered":` branch, call `indent(px * 1.2)` just before `ulFlow(...)` and pass `0` as the
`rest` argument instead of `px * 0.9`. Leave `subitem`, `bullet` and `paragraph` as they are.

### 7. Ink colour shifts per page

In the final `inks.map(...)`, the ink layer is drawn with `g.filter = "blur(0.3px)"` when
`o.mess > 0 && hasFilter()`. Extend that filter string:

```ts
g.filter = `blur(0.3px) hue-rotate(${(fr() - 0.5) * 24 * o.mess}deg) brightness(${1 + (fr() - 0.5) * 0.16 * o.mess})`;
```

Draw `fr()` values into constants before the `if`, so the stream is the same with or without filter support.

### 8. New look: "phone" (phone scanner app)

- `lib/handwriting.ts`: `export type Look = "print" | "photo" | "scan" | "phone";`
- `components/StyleControls.tsx`: add `"phone"` to the look list.
- `lib/prefs.ts`, `DEFAULT_PRESET`: `size: 30, gap: 1.75, mess: 0.95, paper: "box", look: "phone", ink: "#1e1f24"`.
  Leave the other fields.
- `README.md`: mention the Phone look where Print / Photo / Scan are listed.

In the final `inks.map((ink, i) => ...)`, when `o.look === "phone"`:

1. Paper is flat white: fill `#fff` instead of calling `drawPaper`.
2. Show-through, before the ink is drawn, on about 40% of pages (`fr() < 0.4`) when another page exists
   (`inks[i + 1] ?? inks[i - 1]`): draw that page's ink mirrored left-to-right
   (`translate(PAGE_W, 0); scale(-1, 1)`) with `globalAlpha = 0.05 + fr() * 0.04` and, if `hasFilter()`,
   `filter = "blur(1.2px) grayscale(0.6)"`.
3. Ink and box are drawn as for the other looks.
4. Finish with a new module-level `function phoneFinish(src: HTMLCanvasElement, r: () => number)` that
   returns a new canvas, modelled on `scanFinish()`:
   - fill white, rotate about the page centre by +-(0.2 to 0.6) degrees, draw `src` with
     `filter = "contrast(1.15) saturate(1.2)"` when `hasFilter()`;
   - then, in one or two randomly chosen canvas corners, fill a triangle in `#111` whose legs along the
     two edges are 20-60 px and 8-25 px, with `shadowColor = "#000"` and `shadowBlur = 6`.

Do not apply grain, dust specks or greyscale to this look.

### 9. Tests

`lib/pageHand.test.mjs`: the size bound becomes `h.size > 0.9 && h.size < 1.14`.

`lib/render.test.mjs` drives the real renderer through a recording fake canvas. Each recorded letter has
`ch, x, y, rot, scale, font`. In the fake, a letter is `0.5 x font px` wide. Update it as follows.

- **Add a word splitter** next to `lines()`: within a line, a new word starts where the gap from the
  previous letter's `x` is more than `1.25 x` that letter's width (`charW(prev.font) * prev.scale`).
- **Check 3** (drift): keep the `rot` assertion as is. For `scale`, compare neighbours inside words only,
  and widen the "letters stay near their size" bound to `0.25`.
- **Check 4**, rewrite as "level lines, bobbing words, steady letters", over the five seeds at mess 0.5:
  - mean rise of a line (last letter `y` minus first, absolute) is under 6 px;
  - mean `y` step between the last letter of one word and the first of the next is over 1.5 px;
  - mean `y` step between neighbouring letters inside a word is under 1 px;
  - the word step is at least twice the letter step.
- **Check 7**, rewrite as "writes up to the edge and squeezes", with `paper: "box"` and `LONG` text:
  - at mess 1, no letter's `x` plus its width is past `PAGE_W - 45 - 12` (the hard edge);
  - at mess 1, at least one word per page is drawn in a font size below 0.95 x the page's usual size
    (parse the px from `font`; the usual size is the most common value on that page), and every such
    word is the last word on its line;
  - at mess 0, no word is drawn smaller and every full line ends within one word of the others.
- **New check 9**, word gaps at mess 0.6: the mean gap between words is at least 1.5 letter widths, and
  the largest gap is at least 1.8 x the smallest. At mess 0 all gaps inside a line are equal.
- **New check 10**, numbered steps: render `"1. " + para(40)`; the first line starts at least 40 px to
  the right of where the second line starts.
- **New check 11**, box: the fake needs to record `moveTo` / `lineTo`. With `paper: "box"`, each page
  gets exactly four straight strokes whose ends are within 15 px of the four `BOX_*` corners, and they
  are drawn on the final page canvas, after the ink-bending strips (so the box is not bent).
- Checks 1, 2, 5, 6 and 8 must still pass unchanged. If one fails, the code is wrong, not the test.

Before settling a threshold, print the measured value and leave a clear margin. Then prove each new or
rewritten check can fail: temporarily revert the matching code change, confirm the check fails, restore.

### 10. Look at it

Tests cannot judge appearance. Render real pages and look at them.

1. Find the dev server: the owner usually has one running on `http://localhost:3001`. If nothing answers,
   start `npx next dev -p 3111` in the background.
2. Add a temporary route `app/zz/page.tsx` (client component) that calls `renderPages` with
   `HAND_FONTS[0]`, `EXAM_TEXT`, size 30, gap 1.75, and reads `mess`, `look`, `paper`, `page` from the query
   string, then appends the chosen canvas to a full-window white `div`.
3. Screenshot with headless Chrome:
   `"C:\Program Files\Google\Chrome\Application\chrome.exe" --headless=new --disable-gpu --hide-scrollbars --window-size=1240,1754 --virtual-time-budget=15000 --screenshot=<file> "<url>"`
4. View at least: `look=phone&paper=box&mess=0.6` pages 0 and 1, `look=print&paper=plain`, and `mess=0`.
5. Check against the target list above: text inside the box and close to its right line, squeezed last
   words readable, gaps wide but not broken-looking, box straight and dark, numbers indented, mess 0
   still clean. Tune only the numbers given in this plan if something is off, and say what you changed.
6. Delete `app/zz` when done.

## Not in this plan

- Overwritten or retraced characters, and random capital letters mid-sentence (the owner types those himself).
- Paper curl, or bowed box lines.
- Any change to tables, images, the photo look or the scan look.

## Done means

- `npm test` and `npx tsc --noEmit` pass.
- Each new check was shown to fail without its code change.
- Screenshots were viewed and match the target list; `app/zz` is removed.
- Report: what changed, any number you tuned away from this plan, and anything you could not verify.
  Do not commit unless asked.

## Owner's step (not for the implementer)

The letter shapes can only come from your own font:

1. Print a handwriting template (for example from Calligraphr), fill it in with the same blue ballpoint,
   and export a `.ttf`. Do this three times, writing every letter fresh each time.
2. In the app: Options, "Upload font file", pick all three files at once.
3. Adjust Size until the letters are as tall as on your real pages, then save it into your preset in Settings.
