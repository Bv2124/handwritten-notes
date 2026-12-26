import {
  Caveat,
  Cedarville_Cursive,
  Covered_By_Your_Grace,
  Gochi_Hand,
  Homemade_Apple,
  Indie_Flower,
  Kalam,
  Nothing_You_Could_Do,
  Patrick_Hand,
  Reenie_Beanie,
  Shadows_Into_Light,
  Zeyada,
} from "next/font/google";
import localFont from "next/font/local";

// next/font downloads these at build time and serves them from your own site.
// preload: false keeps the first page load light; each font loads when it is picked.
const cedarville = Cedarville_Cursive({ weight: "400", subsets: ["latin"], preload: false });
const homemade = Homemade_Apple({ weight: "400", subsets: ["latin"], preload: false });
const caveat = Caveat({ weight: "400", subsets: ["latin"], preload: false });
const kalam = Kalam({ weight: "400", subsets: ["latin"], preload: false });
const indie = Indie_Flower({ weight: "400", subsets: ["latin"], preload: false });
const shadows = Shadows_Into_Light({ weight: "400", subsets: ["latin"], preload: false });
const reenie = Reenie_Beanie({ weight: "400", subsets: ["latin"], preload: false });
const nothing = Nothing_You_Could_Do({ weight: "400", subsets: ["latin"], preload: false });
const patrick = Patrick_Hand({ weight: "400", subsets: ["latin"], preload: false });
const zeyada = Zeyada({ weight: "400", subsets: ["latin"], preload: false });
const gochi = Gochi_Hand({ weight: "400", subsets: ["latin"], preload: false });
const covered = Covered_By_Your_Grace({ weight: "400", subsets: ["latin"], preload: false });
// Made in Write4U from a filled-in handwriting sheet, and shipped with the site.
const cedric = localFont({ src: "../app/fonts/Cedric.otf", weight: "400", preload: false, display: "swap" });

export type HandFont = {
  id: string;
  label: string;
  /** CSS font-family value, usable directly in a canvas font string. */
  family: string;
  /** Evens out how big each font looks at the same size setting. */
  scale: number;
  /** More families of the same handwriting, picked per letter (personal fonts only). */
  variants?: string[];
  /** Joined letter pairs this font draws as one shape (personal fonts made from a sheet with pairs). */
  pairs?: string[];
};

export const HAND_FONTS: HandFont[] = [
  { id: "cedarville", label: "Cedarville Cursive", family: cedarville.style.fontFamily, scale: 1.0 },
  { id: "homemade", label: "Homemade Apple", family: homemade.style.fontFamily, scale: 0.78 },
  { id: "caveat", label: "Caveat", family: caveat.style.fontFamily, scale: 1.18 },
  { id: "kalam", label: "Kalam", family: kalam.style.fontFamily, scale: 0.9 },
  { id: "indie", label: "Indie Flower", family: indie.style.fontFamily, scale: 0.95 },
  { id: "shadows", label: "Shadows Into Light", family: shadows.style.fontFamily, scale: 1.02 },
  { id: "reenie", label: "Reenie Beanie", family: reenie.style.fontFamily, scale: 1.32 },
  { id: "nothing", label: "Nothing You Could Do", family: nothing.style.fontFamily, scale: 0.95 },
  { id: "patrick", label: "Patrick Hand", family: patrick.style.fontFamily, scale: 1.0 },
  { id: "zeyada", label: "Zeyada", family: zeyada.style.fontFamily, scale: 1.28 },
  { id: "gochi", label: "Gochi Hand", family: gochi.style.fontFamily, scale: 0.95 },
  { id: "covered", label: "Covered By Your Grace", family: covered.style.fontFamily, scale: 1.15 },
  { id: "cedric", label: "Cedric", family: cedric.style.fontFamily, scale: 1.0 },
];
