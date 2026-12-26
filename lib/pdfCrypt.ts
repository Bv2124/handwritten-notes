// PDF passwords, done here because pdf-lib can neither encrypt nor decrypt. This is the PDF "standard security
// handler": AES-256 (revision 6) for locking, and RC4 40/128-bit, AES-128 and AES-256 (revisions 2 to 6) for
// unlocking. Pages are never redrawn: every string and stream is encrypted or decrypted in place, so text stays
// text. MD5, RC4 and AES are written out below because decryption has to happen while pdf-lib parses, which
// can't wait for WebCrypto; only the SHA-2 hashes of the key setup use WebCrypto.

import type { PDFContext, PDFDict, PDFObject, PDFRef } from "pdf-lib";

type Lib = typeof import("pdf-lib");
const pdfLib = (): Promise<Lib> => import("pdf-lib");

// ---------------------------------------------------------------- byte helpers

const enc = new TextEncoder();
const concat = (...parts: ArrayLike<number>[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

// ---------------------------------------------------------------- MD5 (RFC 1321)

const MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5(data: Uint8Array): Uint8Array {
  const len = data.length;
  const padded = new Uint8Array(((len + 8) >> 6) * 64 + 64);
  padded.set(data);
  padded[len] = 0x80;
  const bits = len * 8;
  const pv = new DataView(padded.buffer);
  pv.setUint32(padded.length - 8, bits >>> 0, true);
  pv.setUint32(padded.length - 4, Math.floor(bits / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) m[i] = pv.getUint32(off + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) (f = (b & c) | (~b & d)), (g = i);
      else if (i < 32) (f = (d & b) | (~d & c)), (g = (5 * i + 1) & 15);
      else if (i < 48) (f = b ^ c ^ d), (g = (3 * i + 5) & 15);
      else (f = c ^ (b | ~d)), (g = (7 * i) & 15);
      const t = d;
      d = c;
      c = b;
      const x = (a + f + MD5_K[i] + m[g]) >>> 0;
      b = (b + ((x << MD5_S[i]) | (x >>> (32 - MD5_S[i])))) >>> 0;
      a = t;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  return new Uint8Array([...le32(a0), ...le32(b0), ...le32(c0), ...le32(d0)]);
}

// ---------------------------------------------------------------- RC4

export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 0xff];
  }
  return out;
}

// ---------------------------------------------------------------- AES (table-driven, 128 and 256-bit keys)

const ENC_T = [0, 1, 2, 3].map(() => new Int32Array(256));
const DEC_T = [0, 1, 2, 3].map(() => new Int32Array(256));
const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
(() => {
  const d: number[] = [];
  const th: number[] = [];
  for (let i = 0; i < 256; i++) th[(d[i] = (i << 1) ^ ((i >> 7) * 283)) ^ i] = i;
  for (let x = 0, xi = 0; !SBOX[x]; x ^= d[x] || 1, xi = th[xi] || 1) {
    let s = xi ^ (xi << 1) ^ (xi << 2) ^ (xi << 3) ^ (xi << 4);
    s = (s >> 8) ^ (s & 255) ^ 99;
    SBOX[x] = s;
    INV_SBOX[s] = x;
    const x2 = d[x], x4 = d[x2], x8 = d[x4];
    let tDec = (x8 * 0x1010101) ^ (x4 * 0x10001) ^ (x2 * 0x101) ^ (x * 0x1010100);
    let tEnc = (d[s] * 0x101) ^ (s * 0x1010100);
    for (let i = 0; i < 4; i++) {
      ENC_T[i][x] = tEnc = (tEnc << 24) ^ (tEnc >>> 8);
      DEC_T[i][s] = tDec = (tDec << 24) ^ (tDec >>> 8);
    }
  }
})();

class Aes {
  private enc: Int32Array;
  private dec: Int32Array;
  constructor(key: Uint8Array) {
    const kl = key.length / 4;
    if (kl !== 4 && kl !== 8) throw new Error("AES key must be 16 or 32 bytes");
    const total = 4 * kl + 28;
    const e = new Int32Array(total);
    for (let i = 0; i < kl; i++) e[i] = (key[i * 4] << 24) | (key[i * 4 + 1] << 16) | (key[i * 4 + 2] << 8) | key[i * 4 + 3];
    let rcon = 1;
    for (let i = kl; i < total; i++) {
      let t = e[i - 1];
      if (i % kl === 0 || (kl === 8 && i % kl === 4)) {
        t = (SBOX[t >>> 24] << 24) ^ (SBOX[(t >> 16) & 255] << 16) ^ (SBOX[(t >> 8) & 255] << 8) ^ SBOX[t & 255];
        if (i % kl === 0) {
          t = (t << 8) ^ (t >>> 24) ^ (rcon << 24);
          rcon = (rcon << 1) ^ ((rcon >> 7) * 283);
        }
      }
      e[i] = e[i - kl] ^ t;
    }
    const dk = new Int32Array(total);
    for (let j = 0, i = total; i; j++, i--) {
      const t = e[j & 3 ? i : i - 4];
      dk[j] = i <= 4 || j < 4 ? t : DEC_T[0][SBOX[t >>> 24]] ^ DEC_T[1][SBOX[(t >> 16) & 255]] ^ DEC_T[2][SBOX[(t >> 8) & 255]] ^ DEC_T[3][SBOX[t & 255]];
    }
    this.enc = e;
    this.dec = dk;
  }

  /** One 16-byte block, in place in `w` (four big-endian words). */
  private crypt(w: Int32Array, decrypt: boolean) {
    const key = decrypt ? this.dec : this.enc;
    const T = decrypt ? DEC_T : ENC_T;
    const box = decrypt ? INV_SBOX : SBOX;
    let a = w[0] ^ key[0], b = w[decrypt ? 3 : 1] ^ key[1], c = w[2] ^ key[2], d = w[decrypt ? 1 : 3] ^ key[3];
    const inner = key.length / 4 - 2;
    let k = 4;
    for (let i = 0; i < inner; i++) {
      const a2 = T[0][a >>> 24] ^ T[1][(b >> 16) & 255] ^ T[2][(c >> 8) & 255] ^ T[3][d & 255] ^ key[k];
      const b2 = T[0][b >>> 24] ^ T[1][(c >> 16) & 255] ^ T[2][(d >> 8) & 255] ^ T[3][a & 255] ^ key[k + 1];
      const c2 = T[0][c >>> 24] ^ T[1][(d >> 16) & 255] ^ T[2][(a >> 8) & 255] ^ T[3][b & 255] ^ key[k + 2];
      d = T[0][d >>> 24] ^ T[1][(a >> 16) & 255] ^ T[2][(b >> 8) & 255] ^ T[3][c & 255] ^ key[k + 3];
      k += 4;
      a = a2;
      b = b2;
      c = c2;
    }
    for (let i = 0; i < 4; i++) {
      w[decrypt ? 3 & -i : i] = (box[a >>> 24] << 24) ^ (box[(b >> 16) & 255] << 16) ^ (box[(c >> 8) & 255] << 8) ^ box[d & 255] ^ key[k++];
      const t = a;
      a = b;
      b = c;
      c = d;
      d = t;
    }
  }

  /** CBC. With `pad`, PKCS#7 padding is added; without, `data` must be whole blocks. */
  encryptCbc(iv: Uint8Array, data: Uint8Array, pad: boolean): Uint8Array {
    const n = pad ? 16 - (data.length % 16) : 0;
    if (!pad && data.length % 16) throw new Error("not whole blocks");
    const src = new Uint8Array(data.length + n);
    src.set(data);
    src.fill(n, data.length);
    const out = new Uint8Array(src.length);
    const w = new Int32Array(4);
    const prev = Uint8Array.from(iv);
    for (let off = 0; off < src.length; off += 16) {
      for (let i = 0; i < 4; i++) {
        const p = off + i * 4;
        w[i] = ((src[p] ^ prev[i * 4]) << 24) | ((src[p + 1] ^ prev[i * 4 + 1]) << 16) | ((src[p + 2] ^ prev[i * 4 + 2]) << 8) | (src[p + 3] ^ prev[i * 4 + 3]);
      }
      this.crypt(w, false);
      for (let i = 0; i < 4; i++) {
        const p = off + i * 4;
        out[p] = w[i] >>> 24;
        out[p + 1] = (w[i] >>> 16) & 255;
        out[p + 2] = (w[i] >>> 8) & 255;
        out[p + 3] = w[i] & 255;
      }
      prev.set(out.subarray(off, off + 16));
    }
    return out;
  }

  /** CBC. With `unpad`, PKCS#7 padding is removed when it is well formed. A trailing partial block is dropped. */
  decryptCbc(iv: Uint8Array, data: Uint8Array, unpad: boolean): Uint8Array {
    const len = data.length - (data.length % 16);
    const out = new Uint8Array(len);
    const w = new Int32Array(4);
    let prev = iv;
    for (let off = 0; off < len; off += 16) {
      for (let i = 0; i < 4; i++) {
        const p = off + i * 4;
        w[i] = (data[p] << 24) | (data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3];
      }
      this.crypt(w, true);
      for (let i = 0; i < 4; i++) {
        const p = off + i * 4;
        out[p] = (w[i] >>> 24) ^ prev[i * 4];
        out[p + 1] = ((w[i] >>> 16) & 255) ^ prev[i * 4 + 1];
        out[p + 2] = ((w[i] >>> 8) & 255) ^ prev[i * 4 + 2];
        out[p + 3] = (w[i] & 255) ^ prev[i * 4 + 3];
      }
      prev = data.subarray(off, off + 16);
    }
    if (unpad && len) {
      const n = out[len - 1];
      if (n >= 1 && n <= 16 && out.subarray(len - n).every((x) => x === n)) return out.subarray(0, len - n);
    }
    return out;
  }
}

export const aesEncryptCbc = (key: Uint8Array, iv: Uint8Array, data: Uint8Array, pad = true) => new Aes(key).encryptCbc(iv, data, pad);
export const aesDecryptCbc = (key: Uint8Array, iv: Uint8Array, data: Uint8Array, unpad = true) => new Aes(key).decryptCbc(iv, data, unpad);

// ---------------------------------------------------------------- SHA-2 (WebCrypto)

const sha = async (alg: "SHA-256" | "SHA-384" | "SHA-512", data: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest(alg, data as BufferSource));

// ---------------------------------------------------------------- the standard security handler

const PAD = new Uint8Array([0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a]);

/** Revisions 2-4 take a password as Latin-1 bytes, padded or cut to 32. */
const padPassword = (pw: string) => {
  const b = Uint8Array.from(Array.from(pw).slice(0, 32), (c) => c.charCodeAt(0) & 0xff);
  return concat(b, PAD.subarray(0, 32 - b.length));
};
/** Revisions 5-6 take UTF-8 (after Unicode normalisation, close to the SASLprep the spec asks for), cut to 127 bytes. */
const utf8Password = (pw: string) => enc.encode(pw.normalize("NFKC")).subarray(0, 127);

type Cipher = "none" | "rc4" | "aes";

/** Everything needed to encrypt or decrypt a document's objects. */
export type Handler = {
  revision: number;
  key: Uint8Array;
  strings: Cipher;
  streams: Cipher;
  encryptMetadata: boolean;
};

/** The key for one object: revisions 2-4 mix in its number; revisions 5-6 use the file key as it is. */
function objectKey(h: Handler, num: number, gen: number, cipher: Cipher) {
  if (h.revision >= 5) return h.key;
  const salt = cipher === "aes" ? [0x73, 0x41, 0x6c, 0x54] : [];
  return md5(concat(h.key, [num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, gen & 0xff, (gen >> 8) & 0xff], salt)).subarray(0, Math.min(h.key.length + 5, 16));
}

function cryptBytes(h: Handler, cipher: Cipher, num: number, gen: number, data: Uint8Array, decrypt: boolean): Uint8Array {
  if (cipher === "none") return data;
  const key = objectKey(h, num, gen, cipher);
  if (cipher === "rc4") return rc4(key, data);
  if (decrypt) return data.length < 16 ? new Uint8Array(0) : aesDecryptCbc(key, data.subarray(0, 16), data.subarray(16), true);
  const iv = random(16);
  return concat(iv, aesEncryptCbc(key, iv, data, true));
}

/** Algorithm 2: the file key from a (user) password, for revisions 2-4. */
function legacyKey(pw: Uint8Array, O: Uint8Array, P: number, id0: Uint8Array, revision: number, bytes: number, encryptMetadata: boolean) {
  let h = md5(concat(pw, O.subarray(0, 32), le32(P), id0, revision >= 4 && !encryptMetadata ? [255, 255, 255, 255] : []));
  const n = revision === 2 ? 5 : bytes;
  if (revision >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
  return h.subarray(0, n);
}

/** Algorithms 4 and 5: the /U value a file key should give. */
function legacyU(key: Uint8Array, id0: Uint8Array, revision: number) {
  if (revision === 2) return rc4(key, PAD);
  let x = rc4(key, md5(concat(PAD, id0)));
  for (let i = 1; i <= 19; i++) x = rc4(key.map((b) => b ^ i), x);
  return concat(x, new Uint8Array(16));
}

/** The RC4 key made from an owner password (first half of algorithm 3). */
function ownerRc4Key(ownerPw: Uint8Array, revision: number, bytes: number) {
  let h = md5(ownerPw);
  if (revision >= 3) for (let i = 0; i < 50; i++) h = md5(h);
  return h.subarray(0, revision === 2 ? 5 : bytes);
}

/** Algorithm 3: /O, which hides the padded user password under the owner password. */
function legacyO(ownerPw: Uint8Array, userPw: Uint8Array, revision: number, bytes: number) {
  const key = ownerRc4Key(ownerPw, revision, bytes);
  let x = rc4(key, userPw);
  if (revision >= 3) for (let i = 1; i <= 19; i++) x = rc4(key.map((b) => b ^ i), x);
  return x;
}

/** Algorithm 2.B (revision 6) and 2.A's plain SHA-256 (revision 5). */
async function hash2B(pw: Uint8Array, salt: Uint8Array, udata: Uint8Array, revision: number) {
  let k = await sha("SHA-256", concat(pw, salt, udata));
  if (revision < 6) return k;
  let e: Uint8Array = new Uint8Array([0]);
  for (let i = 0; i < 64 || e[e.length - 1] > i - 32; i++) {
    const unit = concat(pw, k, udata);
    const k1 = new Uint8Array(unit.length * 64);
    for (let j = 0; j < 64; j++) k1.set(unit, j * unit.length);
    e = aesEncryptCbc(k.subarray(0, 16), k.subarray(16, 32), k1, false);
    let sum = 0;
    for (let j = 0; j < 16; j++) sum += e[j];
    k = await sha((["SHA-256", "SHA-384", "SHA-512"] as const)[sum % 3], e);
  }
  return k.subarray(0, 32);
}

const ZERO_IV = new Uint8Array(16);

/** Bits of /P. Bits 7-8 and 13-32 must be set; 10 (copying for accessibility tools) is always allowed. */
export function permissionBits(o: { allowPrint?: boolean; allowCopy?: boolean; allowEdit?: boolean }): number {
  let p = 0xfffff0c0 | 0x200;
  if (o.allowPrint !== false) p |= 0x4 | 0x800;
  if (o.allowCopy !== false) p |= 0x10;
  if (o.allowEdit) p |= 0x8 | 0x20 | 0x100 | 0x400;
  return p | 0;
}

export type ProtectOptions = { userPassword: string; ownerPassword?: string; allowPrint?: boolean; allowCopy?: boolean; allowEdit?: boolean };

/** The /Encrypt entries and handler for a new lock. Revision 6 (AES-256) by default; 3 and 4 exist for tests. */
async function newLock(opts: ProtectOptions, id0: Uint8Array, revision: 3 | 4 | 6) {
  const P = permissionBits(opts);
  // Without its own owner password, a random one: the limits then can't be lifted by changing permissions.
  const ownerPassword = opts.ownerPassword || toHex(random(16));
  if (revision === 6) {
    const key = random(32);
    const upw = utf8Password(opts.userPassword);
    const opw = utf8Password(ownerPassword);
    const [uv, uk, ov, ok] = [random(8), random(8), random(8), random(8)];
    const U = concat(await hash2B(upw, uv, new Uint8Array(0), 6), uv, uk);
    const UE = aesEncryptCbc(await hash2B(upw, uk, new Uint8Array(0), 6), ZERO_IV, key, false);
    const O = concat(await hash2B(opw, ov, U, 6), ov, ok);
    const OE = aesEncryptCbc(await hash2B(opw, ok, U, 6), ZERO_IV, key, false);
    const perms = concat(le32(P), [255, 255, 255, 255], [0x54], enc.encode("adb"), random(4));
    const Perms = aesEncryptCbc(key, ZERO_IV, perms, false);
    const handler: Handler = { revision: 6, key, strings: "aes", streams: "aes", encryptMetadata: true };
    const entries = { V: 5, R: 6, Length: 256, CFM: "AESV3", cfLength: 32, O, U, OE, UE, P, Perms };
    return { handler, entries };
  }
  const bytes = 16;
  const upw = padPassword(opts.userPassword);
  const O = legacyO(padPassword(ownerPassword), upw, revision, bytes);
  const key = legacyKey(upw, O, P, id0, revision, bytes, true);
  const U = legacyU(key, id0, revision);
  const cipher: Cipher = revision === 4 ? "aes" : "rc4";
  const handler: Handler = { revision, key, strings: cipher, streams: cipher, encryptMetadata: true };
  const entries = { V: revision === 4 ? 4 : 2, R: revision, Length: 128, CFM: "AESV2", cfLength: 16, O, U, P };
  return { handler, entries };
}

// ---------------------------------------------------------------- walking a document's objects

/** Every string inside `obj` (nested in dicts and arrays) run through `fn`. Dicts and arrays change in place. */
function mapStrings(lib: Lib, obj: PDFObject, fn: (b: Uint8Array) => Uint8Array): PDFObject {
  if (obj instanceof lib.PDFString || obj instanceof lib.PDFHexString) return lib.PDFHexString.of(toHex(fn(obj.asBytes())));
  if (obj instanceof lib.PDFDict) {
    for (const [k, v] of obj.entries()) {
      const n = mapStrings(lib, v, fn);
      if (n !== v) obj.set(k, n);
    }
  } else if (obj instanceof lib.PDFArray) {
    for (let i = 0; i < obj.size(); i++) {
      const v = obj.get(i);
      const n = mapStrings(lib, v, fn);
      if (n !== v) obj.set(i, n);
    }
  }
  return obj;
}

const nameOf = (lib: Lib, d: PDFDict, key: string) => {
  const v = d.get(lib.PDFName.of(key));
  return v instanceof lib.PDFName ? v.decodeText() : undefined;
};

/** Whether a stream is left as it is: cross-reference streams always, metadata when the lock leaves it readable, and identity crypt filters. */
function streamExempt(lib: Lib, h: Handler, dict: PDFDict) {
  const type = nameOf(lib, dict, "Type");
  if (type === "XRef") return true;
  if (type === "Metadata" && !h.encryptMetadata) return true;
  const filter = dict.get(lib.PDFName.of("Filter"));
  const names = filter instanceof lib.PDFArray ? filter.asArray() : filter ? [filter] : [];
  return names.some((n) => n instanceof lib.PDFName && n.decodeText() === "Crypt");
}

/** One indirect object, encrypted or decrypted. Streams come back as new objects. */
function cryptObject(lib: Lib, h: Handler, ref: PDFRef, obj: PDFObject, decrypt: boolean): PDFObject {
  const { objectNumber: num, generationNumber: gen } = ref;
  const strings = (b: Uint8Array) => cryptBytes(h, h.strings, num, gen, b, decrypt);
  if (obj instanceof lib.PDFRawStream) {
    if (streamExempt(lib, h, obj.dict)) return obj;
    mapStrings(lib, obj.dict, strings);
    return lib.PDFRawStream.of(obj.dict, cryptBytes(h, h.streams, num, gen, obj.contents, decrypt));
  }
  return mapStrings(lib, obj, strings);
}

// ---------------------------------------------------------------- locking

export async function protectPdf(file: File | Blob, opts: ProtectOptions, revision: 3 | 4 | 6 = 6): Promise<Blob> {
  const lib = await pdfLib();
  const src = await lib.PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { updateMetadata: false, ignoreEncryption: true });
  if (src.isEncrypted) throw new Error("already-protected");
  // Saved once without object streams and loaded again, so every object is a plain object or raw stream.
  const flat = await src.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false });
  const doc = await lib.PDFDocument.load(flat, { updateMetadata: false });
  const ctx = doc.context;

  const oldId = ctx.lookup(ctx.trailerInfo.ID as PDFObject);
  const first = oldId instanceof lib.PDFArray ? oldId.get(0) : undefined;
  const id0 = first instanceof lib.PDFHexString || first instanceof lib.PDFString ? first.asBytes() : random(16);
  const { handler, entries } = await newLock(opts, id0, revision);

  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    const out = cryptObject(lib, handler, ref, obj, false);
    if (out !== obj) ctx.assign(ref, out);
  }

  const hex = (b: Uint8Array) => lib.PDFHexString.of(toHex(b));
  const dict = ctx.obj({}) as PDFDict;
  const set = (k: string, v: PDFObject) => dict.set(lib.PDFName.of(k), v);
  set("Filter", lib.PDFName.of("Standard"));
  set("V", lib.PDFNumber.of(entries.V));
  set("R", lib.PDFNumber.of(entries.R));
  set("Length", lib.PDFNumber.of(entries.Length));
  set("P", lib.PDFNumber.of(entries.P));
  set("O", hex(entries.O));
  set("U", hex(entries.U));
  if ("OE" in entries) {
    set("OE", hex(entries.OE));
    set("UE", hex(entries.UE));
    set("Perms", hex(entries.Perms));
  }
  if (entries.V >= 4) {
    const cf = ctx.obj({ AuthEvent: "DocOpen", CFM: entries.CFM, Length: entries.cfLength });
    set("CF", ctx.obj({ StdCF: cf }));
    set("StmF", lib.PDFName.of("StdCF"));
    set("StrF", lib.PDFName.of("StdCF"));
    set("EncryptMetadata", lib.PDFBool.True);
  }
  ctx.trailerInfo.Encrypt = ctx.register(dict);
  const ids = lib.PDFArray.withContext(ctx);
  ids.push(hex(id0));
  ids.push(hex(id0));
  ctx.trailerInfo.ID = ids;
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false });
  return new Blob([bytes as BlobPart], { type: "application/pdf" });
}

// ---------------------------------------------------------------- unlocking

/** What a document's /Encrypt asks for, read without decrypting anything. */
type LockParams = {
  filter: string;
  V: number;
  R: number;
  lengthBytes: number;
  O: Uint8Array;
  U: Uint8Array;
  OE?: Uint8Array;
  UE?: Uint8Array;
  P: number;
  id0: Uint8Array;
  strings: Cipher | "unknown";
  streams: Cipher | "unknown";
  encryptMetadata: boolean;
};

type Parsed = { ctx: PDFContext; encryptRef?: PDFRef };

/**
 * Parses with pdf-lib, letting `onTop` see (and replace) each top-level indirect object straight after it is read,
 * before pdf-lib unpacks object streams. That is where decryption must happen: an object stream is encrypted as a
 * whole, and the objects inside it are not encrypted again.
 */
async function parseWith(lib: Lib, bytes: Uint8Array, onTop?: (ref: PDFRef, obj: PDFObject) => PDFObject): Promise<PDFContext> {
  const parser = lib.PDFParser.forBytesWithOptions(bytes, 100, false, false);
  if (onTop) {
    // These are pdf-lib's own (private) parser steps, wrapped on this one parser only.
    const p = parser as unknown as {
      parseIndirectObjectHeader: () => PDFRef;
      parseObject: () => PDFObject;
      tryToParseInvalidIndirectObject: () => PDFRef;
    };
    let pending: PDFRef | null = null;
    const header = p.parseIndirectObjectHeader.bind(p);
    const object = p.parseObject.bind(p);
    const invalid = p.tryToParseInvalidIndirectObject.bind(p);
    p.parseIndirectObjectHeader = () => (pending = header());
    p.parseObject = () => {
      const ref = pending;
      pending = null; // nested values go straight through
      const obj = object();
      return ref ? onTop(ref, obj) : obj;
    };
    p.tryToParseInvalidIndirectObject = () => {
      try {
        return invalid();
      } finally {
        pending = null;
      }
    };
  }
  return parser.parseDocument();
}

/** First pass: the trailer and /Encrypt. Object streams are skipped, as they can't be read yet. */
async function readLock(lib: Lib, bytes: Uint8Array): Promise<(Parsed & { params: LockParams | null; dict?: PDFDict }) | null> {
  const ctx = await parseWith(lib, bytes, (_ref, obj) =>
    obj instanceof lib.PDFRawStream && nameOf(lib, obj.dict, "Type") === "ObjStm" ? lib.PDFNull : obj
  );
  const encRaw = ctx.trailerInfo.Encrypt as PDFObject | undefined;
  if (!encRaw) return null;
  const encryptRef = encRaw instanceof lib.PDFRef ? encRaw : undefined;
  const dict = ctx.lookup(encRaw);
  if (!(dict instanceof lib.PDFDict)) return { ctx, encryptRef, params: null };
  const num = (k: string, d = 0) => {
    const v = ctx.lookup(dict.get(lib.PDFName.of(k)) as PDFObject);
    return v instanceof lib.PDFNumber ? v.asNumber() : d;
  };
  const str = (k: string) => {
    const v = ctx.lookup(dict.get(lib.PDFName.of(k)) as PDFObject);
    return v instanceof lib.PDFString || v instanceof lib.PDFHexString ? v.asBytes() : undefined;
  };
  const ids = ctx.lookup(ctx.trailerInfo.ID as PDFObject);
  const first = ids instanceof lib.PDFArray ? ctx.lookup(ids.get(0)) : undefined;
  const id0 = first instanceof lib.PDFString || first instanceof lib.PDFHexString ? first.asBytes() : new Uint8Array(0);
  const V = num("V");
  const R = num("R");

  // Which cipher strings and streams use: fixed for V1-V3, named crypt filters for V4-V5.
  const filterCipher = (key: "StmF" | "StrF"): Cipher | "unknown" => {
    if (V < 4) return "rc4";
    const name = nameOf(lib, dict, key) ?? "Identity";
    if (name === "Identity") return "none";
    const cfs = ctx.lookup(dict.get(lib.PDFName.of("CF")) as PDFObject);
    const cf = cfs instanceof lib.PDFDict ? ctx.lookup(cfs.get(lib.PDFName.of(name)) as PDFObject) : undefined;
    const cfm = cf instanceof lib.PDFDict ? nameOf(lib, cf, "CFM") : undefined;
    return cfm === "V2" ? "rc4" : cfm === "AESV2" || cfm === "AESV3" ? "aes" : cfm === "None" ? "none" : "unknown";
  };
  const em = ctx.lookup(dict.get(lib.PDFName.of("EncryptMetadata")) as PDFObject);
  const params: LockParams = {
    filter: nameOf(lib, dict, "Filter") ?? "",
    V,
    R,
    lengthBytes: V === 1 ? 5 : Math.max(5, Math.floor(num("Length", 40) / 8)),
    O: str("O") ?? new Uint8Array(0),
    U: str("U") ?? new Uint8Array(0),
    OE: str("OE"),
    UE: str("UE"),
    P: num("P"),
    id0,
    strings: filterCipher("StrF"),
    streams: filterCipher("StmF"),
    encryptMetadata: !(em instanceof lib.PDFBool) || em.asBoolean(),
  };
  return { ctx, encryptRef, dict, params };
}

const supported = (p: LockParams) =>
  p.filter === "Standard" && [2, 3, 4, 5, 6].includes(p.R) && p.strings !== "unknown" && p.streams !== "unknown" && p.U.length >= 32 && p.O.length >= 32;

/** The file key for `password`, tried as the user password, then as the owner password. Null when it fits neither. */
async function authenticate(p: LockParams, password: string): Promise<{ key: Uint8Array; as: "user" | "owner" } | null> {
  if (p.R >= 5) {
    if (!p.UE || !p.OE) return null;
    const pw = utf8Password(password);
    const U48 = p.U.subarray(0, 48);
    if (equal(await hash2B(pw, p.U.subarray(32, 40), new Uint8Array(0), p.R), p.U.subarray(0, 32))) {
      const k = await hash2B(pw, p.U.subarray(40, 48), new Uint8Array(0), p.R);
      return { key: aesDecryptCbc(k, ZERO_IV, p.UE.subarray(0, 32), false), as: "user" };
    }
    if (equal(await hash2B(pw, p.O.subarray(32, 40), U48, p.R), p.O.subarray(0, 32))) {
      const k = await hash2B(pw, p.O.subarray(40, 48), U48, p.R);
      return { key: aesDecryptCbc(k, ZERO_IV, p.OE.subarray(0, 32), false), as: "owner" };
    }
    return null;
  }
  const userKey = (upw: Uint8Array) => {
    const key = legacyKey(upw, p.O, p.P, p.id0, p.R, p.lengthBytes, p.encryptMetadata);
    const want = legacyU(key, p.id0, p.R);
    const n = p.R === 2 ? 32 : 16;
    return equal(want.subarray(0, n), p.U.subarray(0, n)) ? key : null;
  };
  const asUser = userKey(padPassword(password));
  if (asUser) return { key: asUser, as: "user" };
  // As the owner: undo algorithm 3 to get the user password, then open as the user.
  const ok = ownerRc4Key(padPassword(password), p.R, p.lengthBytes);
  let x = p.O.subarray(0, 32);
  if (p.R === 2) x = rc4(ok, x);
  else for (let i = 19; i >= 0; i--) x = rc4(ok.map((b) => b ^ i), x);
  const asOwner = userKey(x);
  return asOwner ? { key: asOwner, as: "owner" } : null;
}

const describe = (p: LockParams) =>
  p.R >= 5 ? "AES 256-bit" : p.strings === "aes" || p.streams === "aes" ? "AES 128-bit" : p.lengthBytes <= 5 ? "RC4 40-bit" : `RC4 ${p.lengthBytes * 8}-bit`;

export type LockInfo =
  | { locked: false }
  | { locked: true; supported: boolean; needsPassword: boolean; method: string };

/** Whether a PDF is locked, how, and whether opening it needs a password (or only has limits on printing etc.). */
export async function lockInfo(file: File | Blob): Promise<LockInfo> {
  const lib = await pdfLib();
  const lock = await readLock(lib, new Uint8Array(await file.arrayBuffer()));
  if (!lock) return { locked: false };
  if (!lock.params || !supported(lock.params)) return { locked: true, supported: false, needsPassword: true, method: lock.params?.filter || "an unusual lock" };
  return { locked: true, supported: true, needsPassword: !(await authenticate(lock.params, "")), method: describe(lock.params) };
}

export type Unlocked = { blob: Blob; redrawn: boolean; as: "user" | "owner" | "viewer" };

/**
 * An unlocked copy, with everything (text included) as it was. Locks this file can't undo are opened with
 * pdf.js instead and the pages redrawn as pictures (`redrawn`). Throws "wrong-password" or "not-locked".
 */
export async function unlockPdfDetailed(file: File | Blob, password: string): Promise<Unlocked> {
  const lib = await pdfLib();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const lock = await readLock(lib, bytes);
  if (!lock) throw new Error("not-locked");
  if (!lock.params || !supported(lock.params)) {
    const { redrawLocked } = await import("./pdfArchive");
    return { blob: await redrawLocked(bytes, password), redrawn: true, as: "viewer" };
  }
  const p = lock.params;
  const auth = await authenticate(p, password);
  if (!auth) throw new Error("wrong-password");
  const handler: Handler = {
    revision: p.R,
    key: auth.key,
    strings: p.strings as Cipher,
    streams: p.streams as Cipher,
    encryptMetadata: p.encryptMetadata,
  };
  const skip = lock.encryptRef;
  const ctx = await parseWith(lib, bytes, (ref, obj) =>
    skip && ref.objectNumber === skip.objectNumber && ref.generationNumber === skip.generationNumber ? obj : cryptObject(lib, handler, ref, obj, true)
  );
  const encRef = ctx.trailerInfo.Encrypt;
  ctx.trailerInfo.Encrypt = undefined;
  if (encRef instanceof lib.PDFRef) ctx.delete(encRef);
  const raw = await lib.PDFWriter.forContext(ctx, 100).serializeToBuffer();
  // Loaded and saved once more, so the result is written the way pdf-lib writes every other file here.
  const doc = await lib.PDFDocument.load(raw, { updateMetadata: false });
  const out = await doc.save({ updateFieldAppearances: false, addDefaultPage: false });
  return { blob: new Blob([out as BlobPart], { type: "application/pdf" }), redrawn: false, as: auth.as };
}

export async function unlockPdf(file: File | Blob, password: string): Promise<Blob> {
  return (await unlockPdfDetailed(file, password)).blob;
}

/** A rough guide to how hard a password is to guess, for the hint under the field. */
export function passwordStrength(pw: string): { score: 0 | 1 | 2 | 3; label: string } {
  if (!pw) return { score: 0, label: "" };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const common = /^(password|123456|qwerty|letmein|abc123|111111|iloveyou)/i.test(pw);
  const points = common ? 0 : pw.length >= 14 ? 3 : pw.length >= 10 ? (kinds >= 2 ? 3 : 2) : pw.length >= 8 ? (kinds >= 3 ? 2 : 1) : 0;
  return [
    { score: 0, label: "Weak: easy to guess" },
    { score: 1, label: "Fair: longer would be safer" },
    { score: 2, label: "Good" },
    { score: 3, label: "Strong" },
  ][points] as { score: 0 | 1 | 2 | 3; label: string };
}

/** Internals, for tests only. */
export const _forTests = { newLock, objectKey, cryptBytes };
