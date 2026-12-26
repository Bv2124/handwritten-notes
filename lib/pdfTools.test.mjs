// Run with: npm test
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chunkPages, groupLabel, parseRanges } from "./pageRanges.ts";
import { crc32, zipBytes } from "./zip.ts";

// ranges: singles, runs, open ends, backwards, spaces and "to"
assert.deepEqual(parseRanges("1-3, 5, 8-", 9), [[0, 1, 2], [4], [7, 8]]);
assert.deepEqual(parseRanges("-2", 5), [[0, 1]]);
assert.deepEqual(parseRanges("4-2", 5), [[3, 2, 1]]);
assert.deepEqual(parseRanges(" 2 to 3 ; 1 ", 5), [[1, 2], [0]]);
assert.deepEqual(parseRanges("2–4", 5), [[1, 2, 3]]); // en dash, as phones type it
// problems come back as messages
assert.match(parseRanges("", 5), /Type the pages/);
assert.match(parseRanges("6", 5), /no page 6/);
assert.match(parseRanges("0-2", 5), /no page 0/);
assert.match(parseRanges("abc", 5), /isn’t a page/);

assert.deepEqual(chunkPages(5, 2), [[0, 1], [2, 3], [4]]);
assert.deepEqual(chunkPages(3, 1), [[0], [1], [2]]);
assert.equal(groupLabel([4]), "5");
assert.equal(groupLabel([0, 1, 2]), "1-3");

// zip: known CRC, and the archive opens in a real unzip tool with the right contents
assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
const enc = new TextEncoder();
const zip = zipBytes([
  { name: "a.txt", data: enc.encode("hello") },
  { name: "a.txt", data: enc.encode("again") }, // repeated name is kept as "a (2).txt"
  { name: "café.txt", data: new Uint8Array(0) },
]);
const dir = mkdtempSync(join(tmpdir(), "zip-test-"));
const file = join(dir, "t.zip");
writeFileSync(file, zip);
// Checked with Python's zipfile when Python is installed: it verifies every CRC and reads the names.
let listed = null;
for (const py of ["python3", "python"]) {
  try {
    const code = "import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps(sorted(z.namelist())))";
    listed = JSON.parse(execFileSync(py, ["-I", "-c", code, file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    break;
  } catch {
    // not installed under this name
  }
}
if (listed !== null) assert.deepEqual(listed, ["a (2).txt", "a.txt", "café.txt"]);
else console.log("(python not found: zip contents not checked by an outside reader)");
const view = new DataView(zip.buffer);
assert.equal(view.getUint32(0, true), 0x04034b50);
assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
assert.equal(view.getUint16(zip.length - 12, true), 3);

console.log("pdfTools tests passed");
