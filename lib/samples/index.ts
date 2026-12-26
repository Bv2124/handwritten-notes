// The examples the editor can load. The first one is also the text a new visitor starts with.

import { BIODIVERSITY_TEXT, BIOGRAPHY_TEXT, INDIA_TEXT } from "./essays.ts";
import { APPRAISAL_TEXT, LEAVE_TEXT } from "./letters.ts";

export type Sample = { id: string; label: string; text: string };

export const SAMPLES: Sample[] = [
  { id: "biodiversity", label: "Essay: Biodiversity", text: BIODIVERSITY_TEXT },
  { id: "india", label: "Essay: My India", text: INDIA_TEXT },
  { id: "biography", label: "Biography: Dr. A. P. J. Abdul Kalam", text: BIOGRAPHY_TEXT },
  { id: "leave", label: "Leave letter", text: LEAVE_TEXT },
  { id: "appraisal", label: "Appraisal letter", text: APPRAISAL_TEXT },
];

export const SAMPLE_TEXT = SAMPLES[0].text;

/** True when the text is one of the examples, so replacing it loses nothing the user wrote. */
export const isSample = (text: string) => SAMPLES.some((s) => s.text.trim() === text.trim());
