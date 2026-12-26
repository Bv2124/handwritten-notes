# Write4U

Turn typed text into realistic handwritten A4 pages. Built with Next.js (App Router) and TypeScript.

## Run it

You need Node.js 20.9 or newer.

```bash
npm install
npm run dev
```

Open http://localhost:3000.

For a production build:

```bash
npm run build
npm start
```

The first `dev` or `build` runs `scripts/ocr-assets.mjs`, which puts the OCR reader's files in `public/ocr`
(not committed). The reader comes from `node_modules`; the language data for the seven OCR languages (about 20 MB)
is downloaded once from the tesseract.js data packages. After that the app serves them itself, so OCR never
contacts another site.

## Features

- 12 handwriting fonts, plus your own: make one from your handwriting, or import a font file (.ttf, .otf, .woff, .woff2)
- Size, line gap and messiness controls
- Every page looks like its own sitting: size, slant, spacing, ink and margins shift a little, and the
  hand tires over long answers. Optional crossed-out words. Messiness 0% keeps all pages identical.
- Plain or boxed paper (printed border); Print, Photo, Scan or Phone (phone-scanner app) look; optional underlined questions and a double-line breaker between questions
- Five ink colors
- Automatic page breaks, page thumbnails
- Download the current page as PNG, or all pages as a PDF
- `#` at the start of a line makes a heading; `**text**` makes text bold
- Text and settings are saved in the browser (localStorage); your fonts in IndexedDB

## Your own handwriting

In Options, choose **Create my handwriting**:

1. Download the sheet (1–3 copies) and print it at 100% on A4. More copies look more natural.
2. Write each character in its box with a dark pen, sitting on the solid line.
3. Photograph or scan each page with all four black squares showing, and add the photos.
4. Check the letters. Redraw, move or resize any that look wrong, then save.

No printer? Choose **Draw on screen**. Saved fonts appear in the Font list. Under **Manage fonts**,
**Download font file** gives an .otf you can install and use elsewhere; **Back up** gives a .write4u.json
you can import (**Manage fonts › Import a font file or backup**) on another device and keep editing. Everything happens in the browser. Clearing site data removes the fonts, so
keep a backup.

## Match my writing

In Options, **Match my writing** reads PDFs or photos of pages you wrote (up to 12 pages). It measures
ink colour, letter size, line spacing, word gaps, slant, unevenness and box borders, and applies them.
To reuse your letter shapes, type what the found words say; the letters are cut out and open in the
font editor. It is a close likeness, not a copy: joined-up letters can't be separated, and flat scans
give much better results than angled photos.

## Project layout

```
app/
  layout.tsx          Root layout and UI font
  page.tsx            Home page
  globals.css         Styles (light and dark)
components/
  HandwritingApp.tsx  The editor, controls, preview and downloads
lib/
  handwriting.ts      Canvas rendering engine (the handwriting effect)
  fonts.ts            Handwriting fonts via next/font/google
  glyphs.ts           The captured letters
  template.ts         The printable handwriting sheet
  scanSheet.ts        Cuts letters out of a photo of the sheet
  trace.ts            Letter pictures to smooth outlines
  buildFont.ts        Outlines to an .otf font
  fontFile.ts         Saved font and backup file format
  fontLibrary.ts      Your fonts in IndexedDB
  styleAnalyze.ts     Measures your style and cuts letters from your pages
  sample.ts           Starter text
```

## How the handwriting effect works

Each letter is drawn separately on a canvas. Its tilt, height and size drift slowly along the
line (`wander()`), so neighbouring letters are alike, and each line slopes and bends a little.
The finished ink of each page is then bent by a few pixels (`warpInk()`, `sway()`), so no two
copies of a letter have the same shape. Randomness is seeded per line and per page: editing one
line leaves the others as they were; "Shuffle strokes" picks a new seed for a fresh variation.
Each page also gets its own "sitting" (`lib/pageHand.ts`): slightly different size, slant, line and word
spacing, ink strength and margins, drifting bigger, looser and messier on later pages.
Tune the numbers in `pageHand()`, `drawWord()` and `startLine()`.

## Ship a font with the app

To use your own handwriting in the app, see "Your own handwriting" above. To ship a font with the app for everyone, put the file in `public/fonts/` and
register it with `next/font/local` in `lib/fonts.ts`.
