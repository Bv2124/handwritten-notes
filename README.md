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

## Features

- 12 handwriting fonts, plus your own font file (.ttf, .otf, .woff, .woff2)
- Size, line gap and messiness controls
- Every page looks like its own sitting: size, slant, spacing, ink and margins shift a little, and the
  hand tires over long answers. Optional crossed-out words. Messiness 0% keeps all pages identical.
- Plain or boxed paper (printed border); Print, Photo, Scan or Phone (phone-scanner app) look; optional underlined questions and a double-line breaker between questions
- Five ink colors
- Automatic page breaks, page thumbnails
- Download the current page as PNG, or all pages as a PDF
- `#` at the start of a line makes a heading; `**text**` makes text bold
- Text, settings and your uploaded font are saved in the browser (localStorage)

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
  customFont.ts       Loading and saving your own font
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

## Use your own handwriting

1. Make a font from your handwriting (for example with Calligraphr) and download the .ttf.
2. Click "Upload font file" and choose it. It appears as "My handwriting" in the font list.

To ship your font with the app for everyone, put the file in `public/fonts/` and
register it with `next/font/local` in `lib/fonts.ts`.
