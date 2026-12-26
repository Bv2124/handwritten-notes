// Translation with the translator built into the browser (recent desktop Chrome). The language models run on
// the device, so the text is never sent anywhere. Browsers without it get no translation, rather than a fake one.

type AiState = "available" | "downloadable" | "downloading" | "unavailable";
type Pair = { sourceLanguage: string; targetLanguage: string };
type TranslatorApi = {
  availability(p: Pair): Promise<AiState>;
  create(p: Pair & { signal?: AbortSignal; monitor?: (m: EventTarget) => void }): Promise<{ translate(text: string, o?: { signal?: AbortSignal }): Promise<string>; destroy?(): void }>;
};
type DetectorApi = {
  create(): Promise<{ detect(text: string): Promise<{ detectedLanguage: string; confidence: number }[]>; destroy?(): void }>;
};

const translatorApi = (): TranslatorApi | null =>
  typeof self !== "undefined" && "Translator" in self ? (self as unknown as { Translator: TranslatorApi }).Translator : null;
const detectorApi = (): DetectorApi | null =>
  typeof self !== "undefined" && "LanguageDetector" in self ? (self as unknown as { LanguageDetector: DetectorApi }).LanguageDetector : null;

export const hasTranslator = () => !!translatorApi();

/** Languages offered, as BCP 47 codes. The browser decides which pairs it can actually do. */
export const LANGUAGES = [
  "en", "es", "fr", "de", "it", "pt", "nl", "sv", "da", "nb", "fi", "pl", "cs", "sk", "hu", "ro", "bg", "hr", "sl", "lt",
  "el", "tr", "ru", "uk", "ar", "he", "hi", "bn", "ta", "te", "mr", "kn", "vi", "th", "id", "zh", "zh-Hant", "ja", "ko",
];

export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The text's language, if the browser can tell with some confidence; null otherwise. */
export async function detectLanguage(text: string): Promise<string | null> {
  const d = detectorApi();
  if (!d) return null;
  try {
    const det = await d.create();
    const [top] = await det.detect(text.slice(0, 4000));
    det.destroy?.();
    if (!top || top.confidence < 0.5 || top.detectedLanguage === "und") return null;
    return top.detectedLanguage;
  } catch {
    return null;
  }
}

export async function translatorState(from: string, to: string): Promise<AiState | "absent"> {
  const t = translatorApi();
  if (!t) return "absent";
  try {
    return await t.availability({ sourceLanguage: from, targetLanguage: to });
  } catch {
    return "unavailable";
  }
}

/** One line of the text: its words, and the list marker (if any) that is kept out of the translation. */
export type Unit = { lead: string; text: string };

/** The text in lines, each a paragraph or list item; blank strings keep the paragraph breaks. */
export function toUnits(text: string): Unit[] {
  return text.split("\n").map((line) => {
    const m = line.match(/^(\s*(?:[*•\-]|\d+[.)])\s+)(.*)$/);
    return m ? { lead: m[1], text: m[2] } : { lead: "", text: line };
  });
}
export const fromUnits = (units: Unit[]) => units.map((u) => u.lead + u.text).join("\n");

/**
 * Every line translated, in order, with progress. Call it straight from a click: when the language pack still
 * has to be downloaded, the browser only allows it right after the person did something.
 */
export async function translateUnits(
  units: Unit[],
  from: string,
  to: string,
  opts: { onStep?: (done: number, total: number) => void; onDownload?: (fraction: number) => void; signal?: AbortSignal } = {}
): Promise<Unit[]> {
  const api = translatorApi();
  if (!api) throw new Error("no translator");
  const monitor = (m: EventTarget) => m.addEventListener("downloadprogress", (e) => opts.onDownload?.((e as Event & { loaded: number }).loaded));
  const tr = await api.create({ sourceLanguage: from, targetLanguage: to, signal: opts.signal, monitor });
  try {
    const out: Unit[] = [];
    const todo = units.filter((u) => /\p{L}/u.test(u.text)).length;
    let done = 0;
    for (const u of units) {
      opts.signal?.throwIfAborted();
      if (!/\p{L}/u.test(u.text)) {
        out.push(u); // blank lines, page numbers and figures stay as they are
        continue;
      }
      out.push({ lead: u.lead, text: await tr.translate(u.text, { signal: opts.signal }) });
      opts.onStep?.(++done, todo);
    }
    return out;
  } finally {
    tr.destroy?.();
  }
}
