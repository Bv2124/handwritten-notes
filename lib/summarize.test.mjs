// Run with: npm test
import assert from "node:assert/strict";
import { keySentences, splitSentences, tidy } from "./summarize.ts";
import { fromUnits, toUnits } from "./translate.ts";

// sentences: abbreviations and decimals don't split, paragraphs and list items do
assert.deepEqual(splitSentences("Dr. Smith arrived at 3.30 pm. He was late! Was he? Yes."), ["Dr. Smith arrived at 3.30 pm.", "He was late!", "Was he?", "Yes."]);
assert.deepEqual(splitSentences("First para here\n\nSecond para."), ["First para here", "Second para."]);
assert.deepEqual(splitSentences("Items:\n* apples are red\n* pears are green"), ["Items:", "apples are red", "pears are green"]);
assert.deepEqual(splitSentences("See e.g. the report. Then act."), ["See e.g. the report.", "Then act."]);

// key sentences: on-topic sentences win, filler and near-repeats lose, original order is kept
const text = [
  "Solar panels turn sunlight into electricity using photovoltaic cells made of silicon.",
  "The weather on Tuesday was pleasant and many people went for a walk in the park.",
  "Photovoltaic cells in solar panels produce more electricity when sunlight is strong.",
  "Photovoltaic cells in solar panels produce more electricity whenever sunlight is strong.",
  "Battery storage lets households keep solar electricity for use after the sun sets.",
  "My cousin has a red bicycle that he rides to the bakery every single morning.",
  "Grid operators balance solar electricity with other sources as sunlight changes during the day.",
].join(" ");
const short = keySentences(text, "short");
assert.equal(short.length, 3);
assert.ok(!short.some((s) => /bicycle|weather/.test(s)), "filler sentences are not picked");
assert.ok(!(short.some((s) => s.includes("when sunlight")) && short.some((s) => s.includes("whenever sunlight"))), "near-duplicates are not both picked");
const order = short.map((s) => text.indexOf(s));
assert.deepEqual(order, [...order].sort((a, b) => a - b), "original order kept");
// short texts come back whole
assert.deepEqual(keySentences("One short line.", "medium"), ["One short line."]);
assert.deepEqual(keySentences("", "short"), []);

assert.equal(tidy("* one\n- two\n• three"), "• one\n• two\n• three");

// translation units keep list markers and blank lines out of the text to translate
const u = toUnits("Heading\n\n* first item\n2. second\nplain");
assert.deepEqual(u.map((x) => x.lead), ["", "", "* ", "2. ", ""]);
assert.equal(fromUnits(u), "Heading\n\n* first item\n2. second\nplain");

console.log("summarize tests passed");
