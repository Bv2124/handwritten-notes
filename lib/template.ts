// The printable sheet: one page holds one copy of every character. All positions are in millimetres
// on A4, and scanSheet.ts reads the same numbers back from the photo.
//
// Two layouts exist. Version 1 had big boxes (capitals 8 mm tall), which made people write slower, bigger
// and stiffer than they really do: the letters came out leaning and spidery. Version 2 has boxes at
// everyday size (capitals 5 mm) and adds joined letter pairs. Old filled-in sheets still read as version 1.

import { BASELINE, CAP_H, CHARSET, GLYPH_H, GLYPH_W, PAIRS, PX_PER_MM, X_H } from "./glyphs.ts";

export const PAGE_MM = { w: 210, h: 297 };
export const MARKER = 7;
/** Centres of the four corner squares: top-left, top-right, bottom-right, bottom-left. */
export const MARKERS: [number, number][] = [
  [12, 12],
  [198, 12],
  [198, 285],
  [12, 285],
];
/** A smaller square beside the top-left one tells which way up the sheet is. */
export const DOT = { x: 24, y: 12, size: 4 };
/** A second small square, on version 2 sheets only, tells the layout apart. */
export const VERSION_DOT = { x: 32, y: 12, size: 4 };

export type Layout = {
  version: 1 | 2;
  chars: string[]; // what each cell holds, in order
  cols: number;
  cellW: number;
  cellH: number;
  gridX: number;
  gridY: number;
  padX: number; // writing area inside a cell
  padY: number; // room for the label above the writing area
  pxPerMm: number; // glyph picture pixels per millimetre of paper
  skip: number; // empty cells before the first pair, so the pairs start on a row of their own
};

export const V1: Layout = {
  version: 1,
  chars: CHARSET,
  cols: 8,
  cellW: 22.5,
  cellH: 21,
  gridX: 15,
  gridY: 22,
  padX: 1,
  padY: 4.5,
  pxPerMm: PX_PER_MM,
  skip: 0,
};

/** Everyday size: a capital is 5 mm, the measured height of the owner's capitals on lined paper. */
export const V2: Layout = {
  version: 2,
  chars: [...CHARSET, ...PAIRS],
  cols: 12,
  cellW: 15,
  cellH: 14.5,
  gridX: 15,
  gridY: 22,
  padX: (15 - GLYPH_W / (CAP_H / 5)) / 2,
  padY: 3.4,
  pxPerMm: CAP_H / 5,
  skip: 2,
};

/** Where cell i sits: pairs after the single characters, on a fresh row. */
function slot(i: number, l: Layout) {
  return i < CHARSET.length ? i : i + l.skip;
}

export function writingArea(i: number, l: Layout = V1) {
  const n = slot(i, l);
  return {
    x: l.gridX + (n % l.cols) * l.cellW + l.padX,
    y: l.gridY + Math.floor(n / l.cols) * l.cellH + l.padY,
    w: GLYPH_W / l.pxPerMm,
    h: GLYPH_H / l.pxPerMm,
  };
}

/** Builds the PDF. Guides are pale grey so the scanner can drop them. */
export async function templatePdf(copies: number, l: Layout = V2): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  for (let page = 0; page < copies; page++) {
    if (page) pdf.addPage();
    pdf.setFillColor(0, 0, 0);
    for (const [x, y] of MARKERS) pdf.rect(x - MARKER / 2, y - MARKER / 2, MARKER, MARKER, "F");
    pdf.rect(DOT.x - DOT.size / 2, DOT.y - DOT.size / 2, DOT.size, DOT.size, "F");
    if (l.version === 2) pdf.rect(VERSION_DOT.x - VERSION_DOT.size / 2, VERSION_DOT.y - VERSION_DOT.size / 2, VERSION_DOT.size, VERSION_DOT.size, "F");
    pdf.setTextColor(110);
    if (l.version === 2) {
      pdf.setFontSize(8);
      pdf.text(`Write4U handwriting sheet, copy ${page + 1} of ${copies}. Dark pen. Write at your normal size and speed,`, PAGE_MM.w / 2, 11, { align: "center" });
      pdf.text("exactly as on an exam page. Sit letters on the solid line; tall letters may go past the dashes.", PAGE_MM.w / 2, 15, { align: "center" });
    } else {
      pdf.setFontSize(9);
      pdf.text(
        `Write4U handwriting sheet, copy ${page + 1} of ${copies}. Use a dark pen. Sit each letter on the solid line.`,
        PAGE_MM.w / 2,
        13,
        { align: "center" }
      );
    }
    pdf.setFontSize(9);
    pdf.text("Keep all four black squares in the photo.", PAGE_MM.w / 2, 286, { align: "center" });
    pdf.setLineWidth(0.2);
    const base0 = BASELINE / l.pxPerMm;
    const cap = CAP_H / l.pxPerMm;
    const xh = X_H / l.pxPerMm;
    l.chars.forEach((ch, i) => {
      const a = writingArea(i, l);
      const base = a.y + base0;
      pdf.setDrawColor(215);
      pdf.rect(a.x - l.padX, a.y - l.padY, l.cellW, l.cellH);
      pdf.line(a.x, base, a.x + a.w, base); // baseline
      pdf.setLineDashPattern([0.8, 1.2], 0);
      pdf.line(a.x, base - cap, a.x + a.w, base - cap); // top of capitals
      pdf.line(a.x, base - xh, a.x + a.w, base - xh); // top of small letters
      pdf.setLineDashPattern([], 0);
      pdf.setFontSize(l.version === 2 ? 8 : 9);
      pdf.setTextColor(130);
      pdf.text(ch, a.x - l.padX + 1.2, a.y - (l.version === 2 ? 0.9 : 1.2));
    });
    if (l.skip) {
      // The empty cells before the pairs explain them.
      const n = CHARSET.length;
      const x = l.gridX + (n % l.cols) * l.cellW + 1;
      const y = l.gridY + Math.floor(n / l.cols) * l.cellH + 3;
      pdf.setFontSize(7);
      pdf.setTextColor(90);
      pdf.text(["Pairs below: write the", "two letters joined, the", "way you join them", "when writing fast."], x, y);
    }
  }
  return pdf.output("blob");
}
