// Run with: npm test
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { _forTests, aesDecryptCbc, aesEncryptCbc, lockInfo, md5, passwordStrength, permissionBits, protectPdf, rc4, toHex, unlockPdf, unlockPdfDetailed } from "./pdfCrypt.ts";

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const require = createRequire(import.meta.url);

// ---- primitives against Node's own crypto and published vectors
assert.equal(toHex(md5(new Uint8Array())), "d41d8cd98f00b204e9800998ecf8427e");
for (const n of [1, 55, 56, 63, 64, 65, 1000]) {
  const b = randomBytes(n);
  assert.equal(toHex(md5(b)), createHash("md5").update(b).digest("hex"), `md5 of ${n} bytes`);
}
const asc = (s) => new TextEncoder().encode(s);
assert.equal(toHex(rc4(asc("Key"), asc("Plaintext"))), "bbf316e8d940af0ad3");
assert.equal(toHex(rc4(asc("Wiki"), asc("pedia"))), "1021bf0420");
for (const bits of [128, 256]) {
  for (const n of [0, 5, 16, 31, 32, 1000]) {
    const key = randomBytes(bits / 8), iv = randomBytes(16), data = randomBytes(n);
    const ref = createCipheriv(`aes-${bits}-cbc`, key, iv);
    const want = Buffer.concat([ref.update(data), ref.final()]);
    assert.equal(toHex(aesEncryptCbc(key, iv, data, true)), want.toString("hex"), `aes-${bits} encrypt ${n}`);
    assert.equal(toHex(aesDecryptCbc(key, iv, want, true)), data.toString("hex"), `aes-${bits} decrypt ${n}`);
  }
  const key = randomBytes(bits / 8), iv = randomBytes(16), data = randomBytes(64);
  const ref = createCipheriv(`aes-${bits}-cbc`, key, iv).setAutoPadding(false);
  assert.equal(toHex(aesEncryptCbc(key, iv, data, false)), Buffer.concat([ref.update(data), ref.final()]).toString("hex"), "no padding");
}
// /P: reserved bits set, print and copy on by default, changes off
assert.equal(permissionBits({}) >>> 0, 0xfffffad4);
assert.equal(permissionBits({ allowPrint: false, allowCopy: false }) >>> 0, 0xfffff2c0);
assert.equal(passwordStrength("abc").score, 0);
assert.equal(passwordStrength("correct horse battery").score, 3);

// ---- helpers
async function textOf(bytes, password) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), password, verbosity: 0 }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str).join(" ") + "\n";
  await doc.destroy();
  return text;
}
async function opens(bytes, password) {
  try {
    await textOf(bytes, password);
    return true;
  } catch (e) {
    assert.equal(e.name, "PasswordException");
    return false;
  }
}
const blobBytes = async (b) => new Uint8Array(await b.arrayBuffer());
const hasEncrypt = (bytes) => Buffer.from(bytes).toString("latin1").includes("/Encrypt");

// A two-page document with text, a title, and object streams (pdf-lib's default).
const src = await PDFDocument.create();
const font = await src.embedFont(StandardFonts.Helvetica);
src.setTitle("Quarterly figures");
src.addPage([300, 300]).drawText("Secret plans for page one", { x: 20, y: 150, size: 14, font });
src.addPage([300, 300]).drawText("Second page words", { x: 20, y: 150, size: 14, font });
const plain = new Blob([await src.save()]);

// ---- protect then unlock, for AES-256 (the default) and the older revisions this also writes for testing
for (const revision of [6, 4, 3]) {
  const locked = await blobBytes(await protectPdf(plain, { userPassword: "pässword 1", ownerPassword: "owner!" }, revision));
  assert.ok(hasEncrypt(locked), `R${revision} has /Encrypt`);
  assert.ok(!Buffer.from(locked).toString("latin1").includes("Secret plans"), `R${revision} hides the text`);
  // pdf.js, an independent reader, agrees on the lock
  assert.equal(await opens(locked, undefined), false, `R${revision} needs a password`);
  assert.equal(await opens(locked, "wrong"), false, `R${revision} refuses a wrong one`);
  const t = await textOf(locked, "pässword 1");
  assert.match(t, /Secret plans for page one/);
  assert.match(t, /Second page words/);
  assert.equal(await opens(locked, "owner!"), true, `R${revision} opens with the owner password`);
  const meta = await pdfjs.getDocument({ data: locked.slice(), password: "pässword 1", verbosity: 0 }).promise;
  assert.equal((await meta.getMetadata()).info.Title, "Quarterly figures", `R${revision} title survives`);
  await meta.destroy();

  const info = await lockInfo(new Blob([locked]));
  assert.deepEqual(info.locked && [info.supported, info.needsPassword], [true, true]);
  await assert.rejects(unlockPdf(new Blob([locked]), "nope"), /wrong-password/);
  for (const pw of ["pässword 1", "owner!"]) {
    const r = await unlockPdfDetailed(new Blob([locked]), pw);
    assert.equal(r.redrawn, false);
    const open = await blobBytes(r.blob);
    assert.ok(!hasEncrypt(open), `R${revision} unlocked with ${pw}: no /Encrypt`);
    assert.match(await textOf(open), /Secret plans for page one/);
    assert.equal((await PDFDocument.load(open)).getTitle(), "Quarterly figures");
  }
}

// owner-only lock (no open password): opens freely, unlocks without a password
const limits = await protectPdf(plain, { userPassword: "", allowPrint: false, allowCopy: false });
const li = await lockInfo(limits);
assert.equal(li.locked && li.needsPassword, false);
assert.equal(await opens(await blobBytes(limits), undefined), true);
assert.ok(!hasEncrypt(await blobBytes(await unlockPdf(limits, ""))));

// protecting a locked file is refused; unlocking an open one says so
await assert.rejects(protectPdf(new Blob([await blobBytes(limits)]), { userPassword: "x" }), /already-protected/);
await assert.rejects(unlockPdf(plain, "x"), /not-locked/);
assert.deepEqual(await lockInfo(plain), { locked: false });

// ---- a third-party file: jsPDF's RC4 lock
const { jsPDF } = require("jspdf");
const j = new jsPDF({ encryption: { userPassword: "user", ownerPassword: "owner", userPermissions: ["print"] } });
j.text("Made by another program", 10, 20);
const jsLocked = new Uint8Array(j.output("arraybuffer"));
assert.equal(await opens(jsLocked, undefined), false);
const jsInfo = await lockInfo(new Blob([jsLocked]));
assert.ok(jsInfo.locked && jsInfo.supported, "jsPDF lock is supported");
for (const pw of ["user", "owner"]) {
  const out = await blobBytes(await unlockPdf(new Blob([jsLocked]), pw));
  assert.ok(!hasEncrypt(out));
  assert.match(await textOf(out), /Made by another program/, `jsPDF file unlocked with ${pw}`);
}

// ---- an encrypted object stream, built by hand (AES-128): the objects inside it must not be decrypted twice
{
  const id0 = randomBytes(16);
  const { handler, entries } = await _forTests.newLock({ userPassword: "pw" }, id0, 4);
  const enc = (num, bytes) => Buffer.from(_forTests.cryptBytes(handler, "aes", num, 0, bytes, false));
  const inner = [
    [1, "<</Type/Catalog/Pages 2 0 R/Lang (en-GB)>>"],
    [2, "<</Type/Pages/Kids[3 0 R]/Count 1>>"],
    [3, "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>"],
    [5, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"],
  ];
  let body = "", head = "";
  for (const [n, o] of inner) {
    head += `${n} ${body.length} `;
    body += o + "\n";
  }
  const objstm = enc(6, deflateSync(Buffer.from(head + body, "latin1")));
  const content = enc(4, deflateSync(Buffer.from("BT /F1 18 Tf 20 100 Td (Hidden in a stream) Tj ET", "latin1")));
  const hx = (b) => `<${toHex(b)}>`;
  const parts = [
    Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1"),
    Buffer.from(`4 0 obj\n<</Length ${content.length}/Filter/FlateDecode>>\nstream\n`, "latin1"), content, Buffer.from("\nendstream\nendobj\n", "latin1"),
    Buffer.from(`6 0 obj\n<</Type/ObjStm/N 4/First ${head.length}/Filter/FlateDecode/Length ${objstm.length}>>\nstream\n`, "latin1"), objstm, Buffer.from("\nendstream\nendobj\n", "latin1"),
    Buffer.from(`7 0 obj\n<</Filter/Standard/V 4/R 4/Length 128/CF<</StdCF<</AuthEvent/DocOpen/CFM/AESV2/Length 16>>>>/StmF/StdCF/StrF/StdCF/O ${hx(entries.O)}/U ${hx(entries.U)}/P ${entries.P}>>\nendobj\n`, "latin1"),
    Buffer.from(`trailer\n<</Size 8/Root 1 0 R/Encrypt 7 0 R/ID[${hx(id0)}${hx(id0)}]>>\n%%EOF\n`, "latin1"),
  ];
  const handmade = new Blob([Buffer.concat(parts)]);
  const out = await blobBytes(await unlockPdf(handmade, "pw"));
  assert.ok(!hasEncrypt(out));
  assert.match(await textOf(out), /Hidden in a stream/);
  const doc = await PDFDocument.load(out);
  assert.equal(doc.catalog.lookup(PDFName.of("Lang")).decodeText(), "en-GB", "string inside the object stream decrypted once");
}

console.log("pdfCrypt tests passed");
