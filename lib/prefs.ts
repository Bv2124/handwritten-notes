// Title page details and the one-click preset, set on the Handwriting tab and kept in this browser.

import type { Look, Paper } from "./handwriting";

/** The page-style controls a preset can set. */
export type Style = {
  size: number;
  gap: number;
  mess: number;
  paper: Paper;
  look: Look;
  ink: string;
  pageNumbers: boolean;
  questionPerPage: boolean;
  underline: boolean;
  breaker: boolean;
  slips: boolean;
};

/** Who and where, printed on the generated title page. */
export type Identity = {
  name: string;
  regNo: string;
  university: string;
  department: string;
};

export type Prefs = Identity & {
  presetName: string;
  preset: Style;
};

export const INKS = [
  { name: "Blue", value: "#1c3593" },
  { name: "Black", value: "#1e1f24" },
  { name: "Blue-black", value: "#262c4a" },
  { name: "Red", value: "#9b1c1c" },
  { name: "Green", value: "#1d5c3a" },
];

export const PAPERS: Paper[] = ["plain", "box"];

// Black ballpoint on a ruled answer sheet, phone-scanned.
export const DEFAULT_PRESET: Style = {
  size: 30,
  gap: 1.75,
  mess: 0.95,
  paper: "box",
  look: "phone",
  ink: "#1e1f24",
  pageNumbers: true,
  questionPerPage: false,
  underline: false,
  breaker: false,
  slips: false,
};

export const DEFAULT_PREFS: Prefs = {
  name: "",
  regNo: "",
  university: "",
  department: "",
  presetName: "Exam answer sheet",
  preset: DEFAULT_PRESET,
};

/** Where the title page details and preset are kept. */
export const PREFS_KEY = "hw-prefs";
/** Where the Handwriting tab keeps your text and page options. */
export const NOTES_KEY = "hw-notes";
const KEY = PREFS_KEY;

export function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...DEFAULT_PREFS, ...saved, preset: { ...DEFAULT_PRESET, ...saved.preset } };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // storage full or blocked; settings last until the tab closes
  }
}
