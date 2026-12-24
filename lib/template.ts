// The printable sheet: one page holds one copy of every character. All positions are in millimetres
// on A4, and scanSheet.ts reads the same numbers back from the photo.

import { CHARSET, GLYPH_H, GLYPH_W, PX_PER_MM } from "./glyphs.ts";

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

const COLS = 8;
const CELL_W = 22.5;
const CELL_H = 21;
const GRID_X = 15;
const GRID_Y = 22;
/** Writing area inside a cell. */
const PAD_X = 1;
const PAD_Y = 4.5;

export function writingArea(i: number) {
  return {
    x: GRID_X + (i % COLS) * CELL_W + PAD_X,
    y: GRID_Y + Math.floor(i / COLS) * CELL_H + PAD_Y,
    w: GLYPH_W / PX_PER_MM,
    h: GLYPH_H / PX_PER_MM,
  };
}

/** Builds the PDF. Guides are pale grey so the scanner can drop them. */
export async function templatePdf(copies: number): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  for (let page = 0; page < copies; page++) {
    if (page) pdf.addPage();
    pdf.setFillColor(0, 0, 0);
    for (const [x, y] of MARKERS) pdf.rect(x - MARKER / 2, y - MARKER / 2, MARKER, MARKER, "F");
    pdf.rect(DOT.x - DOT.size / 2, DOT.y - DOT.size / 2, DOT.size, DOT.size, "F");
    pdf.setFontSize(9);
    pdf.setTextColor(110);
    pdf.text(
      `Write4U handwriting sheet, copy ${page + 1} of ${copies}. Use a dark pen. Sit each letter on the solid line.`,
      PAGE_MM.w / 2,
      13,
      { align: "center" }
    );
    pdf.text("Keep all four black squares in the photo.", PAGE_MM.w / 2, 286, { align: "center" });
    pdf.setLineWidth(0.2);
    CHARSET.forEach((ch, i) => {
      const a = writingArea(i);
      const base = a.y + 11.5;
      pdf.setDrawColor(215);
      pdf.rect(a.x - PAD_X, a.y - PAD_Y, CELL_W, CELL_H);
      pdf.line(a.x, base, a.x + a.w, base); // baseline
      pdf.setLineDashPattern([0.8, 1.2], 0);
      pdf.line(a.x, base - 8, a.x + a.w, base - 8); // top of capitals
      pdf.line(a.x, base - 5, a.x + a.w, base - 5); // top of small letters
      pdf.setLineDashPattern([], 0);
      pdf.setFontSize(9);
      pdf.setTextColor(130);
      pdf.text(ch, a.x - PAD_X + 1.2, a.y - 1.2);
    });
  }
  return pdf.output("blob");
}
