// Run with: npm test
import assert from "node:assert/strict";
import { blocksToMarkdown, bodySize, joinAcrossPages, toBlocks, toLines, toNumber, toTable, toDocBlocks } from "./pdfLayout.ts";
import { colName, docxBytes, pptxBytes, sheetNames, toCsv, xlsxBytes, xmlText } from "./officeWrite.ts";
import { cellRef, colorOf, familyFor, formatCellNumber, formatDate, isDateFormat, parseXml, readPptx, readXlsx, resolvePath, textOf } from "./officeRead.ts";
import { readZip } from "./docxImport.ts";

const buf = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

// --- XML reading
const x = parseXml('<?xml version="1.0"?><!-- c --><a:p xmlns:a="x" b="1 &amp; 2"><a:r><a:t xml:space="preserve"> Hi &lt;there&gt; &#233;&#x263A;</a:t></a:r><a:br/><![CDATA[<raw>]]></a:p>');
assert.equal(x.local, "p");
assert.equal(x.attrs.b, "1 & 2");
assert.equal(x.kids[0].kids[0].text, " Hi <there> é☺");
assert.equal(x.kids[1].local, "br");
assert.equal(textOf(x), "<raw> Hi <there> é☺"); // own text first: Office files never mix text between child elements
assert.equal(parseXml('<a t="x>y"/>').attrs.t, "x>y");
assert.equal(resolvePath("ppt/slides/slide1.xml", "../media/image1.png"), "ppt/media/image1.png");
assert.equal(resolvePath("xl/workbook.xml", "/xl/worksheets/sheet1.xml"), "xl/worksheets/sheet1.xml");

// --- Excel number formats
assert.deepEqual(cellRef("AB12"), { r: 11, c: 27 });
assert.equal(colName(0), "A");
assert.equal(colName(27), "AB");
assert.equal(colName(701), "ZZ");
assert.equal(formatCellNumber(1234.5, "#,##0.00"), "1,234.50");
assert.equal(formatCellNumber(0.125, "0.0%"), "12.5%");
assert.equal(formatCellNumber(-5, "#,##0;(#,##0)"), "(5)");
assert.equal(formatCellNumber(3, "General"), "3");
assert.equal(formatCellNumber(1 / 3, "General"), "0.3333333333");
assert.equal(formatCellNumber(9.99, '"$"#,##0.00'), "$9.99");
assert.equal(formatCellNumber(1500, "[$€-x-euro2] #,##0"), "€ 1,500");
assert.ok(isDateFormat("dd/mm/yyyy"));
assert.ok(isDateFormat("h:mm AM/PM"));
assert.ok(!isDateFormat("#,##0.00"));
assert.ok(!isDateFormat('0.00 "days"')); // letters inside quotes don't make a date
assert.equal(formatDate(46023, "dd/mm/yyyy"), "01/01/2026");
assert.equal(formatDate(46023.75, "yyyy-mm-dd hh:mm"), "2026-01-01 18:00");
assert.equal(formatDate(46023.75, "h:mm AM/PM"), "6:00 PM");
assert.equal(formatDate(46023, "d mmmm yyyy"), "1 January 2026");
assert.equal(formatDate(44561, "dd/mm/yyyy", true), "01/01/2026"); // 1904 date system

// --- PowerPoint colours and fonts
const ctx = { scheme: new Map([["accent1", [0.2667, 0.4471, 0.7686]], ["lt1", [1, 1, 1]]]), map: new Map([["bg1", "lt1"]]) };
assert.deepEqual(colorOf(parseXml('<s><a:srgbClr val="FF0000"/></s>'), ctx), [1, 0, 0]);
assert.deepEqual(colorOf(parseXml('<s><a:schemeClr val="bg1"/></s>'), ctx), [1, 1, 1]);
const darker = colorOf(parseXml('<s><a:schemeClr val="accent1"><a:lumMod val="50000"/></a:schemeClr></s>'), ctx);
assert.ok(darker[2] < 0.5 && darker[2] > 0.3);
assert.equal(colorOf(parseXml('<s><a:srgbClr val="FF0000"><a:alpha val="0"/></a:srgbClr></s>'), ctx), null);
assert.equal(familyFor("Times New Roman"), "Times");
assert.equal(familyFor("Consolas"), "Courier");
assert.equal(familyFor("Calibri"), "Helvetica");
assert.equal(familyFor("Open Sans"), "Helvetica");

// --- numbers in tables
assert.equal(toNumber("1,234.50"), 1234.5);
assert.equal(toNumber("(12)"), -12);
assert.equal(toNumber("-3.5"), -3.5);
assert.equal(toNumber("$9.99"), 9.99);
assert.equal(toNumber("007"), null); // a code, not a number
assert.equal(toNumber("1,23"), null); // not a real thousands group
assert.equal(toNumber("12%"), null);
assert.equal(toNumber("4111111111111111111"), null);
assert.equal(toNumber("(12"), null);

// --- lines, blocks and Markdown from text runs
const bit = (str, x, y, size = 11, bold = false) => ({ str, x, y, w: str.length * size * 0.5, size, bold });
const page1 = [
  bit("Big Title", 50, 800, 24, true),
  bit("Body line one that runs nearly across the whole width of the page here ok", 50, 760),
  bit("and wraps here.", 50, 746),
  bit("•", 50, 720), bit("A point", 70, 720),
  bit("2.", 50, 706), bit("Numbered", 70, 706),
  bit("Name", 50, 680), bit("Qty", 250, 680),
  bit("Pears", 50, 666), bit("12", 250, 666),
];
const lines = toLines(page1);
assert.equal(lines[1].text, "Body line one that runs nearly across the whole width of the page here ok");
assert.deepEqual(lines[3].cells, ["• A point"]); // a bullet set apart is not a table cell
assert.deepEqual(lines[5].cells, ["Name", "Qty"]);
assert.equal(bodySize(lines), 11);
const blocks = toBlocks([lines, toLines([bit("next page words", 50, 800)])]);
assert.deepEqual(
  blocks.map((b) => [b.kind, b.level ?? b.ordered ?? null]),
  [["heading", 1], ["para", null], ["item", false], ["item", true], ["table", null], ["para", null]]
);
assert.equal(blocks[1].text.endsWith("ok and wraps here."), true);
assert.deepEqual(blocks[4].rows, [["Name", "Qty"], ["Pears", "12"]]);
assert.equal(blocks[5].newPage, true);
const md = blocksToMarkdown(joinAcrossPages(blocks));
assert.match(md, /^# Big Title\n\nBody line one/);
assert.match(md, /\n- A point\n1\. Numbered\n/);
assert.match(md, /\| Name \| Qty \|\n\| --- \| --- \|\n\| Pears \| 12 \|/);
assert.equal(blocksToMarkdown([{ kind: "para", text: "# not a heading *really*" }]), "\\# not a heading \\*really\\*\n");
// hyphen at a line end mends the word
assert.equal(toBlocks([toLines([bit("This line is long enough to fill the page width and ends with a hyphen-", 50, 700), bit("ated word.", 50, 686)])])[0].text.includes("hyphenated word."), true);
const doc = toDocBlocks(blocks);
assert.equal(doc[0].heading, 1);
assert.equal(doc[2].item, "bullet");
assert.deepEqual(doc[4].table, [["Name", "Qty"], ["Pears", "12"]]);
assert.equal(doc[5].pageBreak, true);

// --- tables: columns from the usual rows, a title line goes to the first column
const t = toTable([
  bit("Sales report", 50, 800),
  bit("Region", 50, 780), bit("Amount", 300, 780),
  bit("North East", 50, 766), bit("1,200", 310, 766),
  bit("West", 50, 752), bit("80", 320, 752),
]);
assert.deepEqual(t, [["Sales report", null], ["Region", "Amount"], ["North East", 1200], ["West", 80]]);

// --- writers
assert.equal(xmlText('a<b>&"\u0001'), "a&lt;b&gt;&amp;&quot;");
assert.deepEqual(sheetNames(["Page 1", "page 1", "a/b", "x".repeat(40)]), ["Page 1", "page 1 (2)", "a b", "x".repeat(31)]);
assert.equal(toCsv([["a,b", 1, null], ['q"x', " lead"]]), '"a,b",1,\r\n"q""x"," lead"');
for (const bytes of [docxBytes([{ text: "Hi", heading: 1 }, { text: "x", table: [["a", "b"]] }]), xlsxBytes([{ name: "S", rows: [["a", 1]] }]), pptxBytes([{ data: new Uint8Array([1]), type: "png", width: 9144000, height: 6858000 }])]) {
  const entries = readZip(buf(bytes));
  assert.equal(entries[0].name, "[Content_Types].xml");
  for (const e of entries) if (/\.(xml|rels)$/.test(e.name)) parseXml(new TextDecoder().decode(await e.read())); // every part parses
}

// --- round trips: what the writers make, the readers read back
const sheets = await readXlsx(buf(xlsxBytes([{ name: "Data", rows: [["Item", "Qty"], ["Apple", 3], [null, 2.5]], boldRows: [0] }, { name: "Two", rows: [["x"]] }])));
assert.deepEqual(sheets.map((s) => s.name), ["Data", "Two"]);
assert.deepEqual(sheets[0].rows.map((r) => r.map((c) => c?.text ?? null)), [["Item", "Qty"], ["Apple", "3"], [null, "2.5"]]);
assert.equal(sheets[0].rows[0][0].bold, true);
assert.equal(sheets[0].rows[1][1].align, "right");
const deck = await readPptx(buf(pptxBytes([{ data: new Uint8Array([9, 9]), type: "jpeg", width: 12700 * 842, height: 12700 * 595 }, { data: new Uint8Array([8]), type: "jpeg", width: 12700 * 595, height: 12700 * 842 }])));
assert.equal(deck.slides.length, 2);
assert.equal(Math.round(deck.width), 842);
assert.equal(deck.slides[0].items[0].kind, "picture");
assert.equal(deck.slides[0].items[0].mime, "image/jpeg");
assert.ok(Math.abs(deck.slides[1].items[0].box.h - 595) < 1); // a portrait page fitted into a landscape slide

console.log("office tests passed");
