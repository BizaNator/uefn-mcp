// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Dependency-free image helpers for cu_screenshot: decode the bridge's 8-bit RGB
// PNG and re-encode it as a baseline JPEG (4:4:4, standard Annex K tables). The
// CU bridge stays stdlib-only Python and always returns PNG; JPEG is produced
// here so a vision caller (TypeSafe Jev, chat models) can ask for smaller bytes.
import { inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

/** 8-bit RGB (color type 2, non-interlaced) PNG -> { rgb, width, height }. */
export function decodePngRgb(png) {
  if (!Buffer.isBuffer(png) || png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('invalid_capture_image');
  let pos = 8, width = 0, height = 0;
  const idat = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos), type = png.toString('ascii', pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (data.length !== len) throw new Error('invalid_capture_image');
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 2 || data[12] !== 0) throw new Error('invalid_capture_image');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!width || !height || !idat.length) throw new Error('invalid_capture_image');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 3;
  if (raw.length !== (stride + 1) * height) throw new Error('invalid_capture_image');
  const rgb = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride, prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= 3 ? rgb[dst + x - 3] : 0, b = y ? rgb[prev + x] : 0, c = y && x >= 3 ? rgb[prev + x - 3] : 0;
      let p;
      switch (filter) {
        case 0: p = 0; break;
        case 1: p = a; break;
        case 2: p = b; break;
        case 3: p = (a + b) >> 1; break;
        case 4: { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; break; }
        default: throw new Error('invalid_capture_image');
      }
      rgb[dst + x] = (raw[src + x] + p) & 0xff;
    }
  }
  return { rgb, width, height };
}

// Natural-order index of each zigzag position.
const ZIGZAG = (() => {
  const out = [];
  for (let s = 0; s < 15; s++) {
    const cells = [];
    for (let y = 0; y < 8; y++) { const x = s - y; if (x >= 0 && x < 8) cells.push(y * 8 + x); }
    out.push(...(s % 2 ? cells : cells.reverse()));
  }
  return out;
})();

const LUMA_Q = [16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,
  18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99];
const CHROMA_Q = [17,18,24,47,99,99,99,99,18,21,26,66,99,99,99,99,24,26,56,99,99,99,99,99,47,66,99,99,99,99,99,99,
  ...new Array(32).fill(99)];

const HUFF = {
  dcY: { bits: [0,1,5,1,1,1,1,1,1,0,0,0,0,0,0,0], vals: [0,1,2,3,4,5,6,7,8,9,10,11] },
  dcC: { bits: [0,3,1,1,1,1,1,1,1,1,1,0,0,0,0,0], vals: [0,1,2,3,4,5,6,7,8,9,10,11] },
  acY: { bits: [0,2,1,3,3,2,4,3,5,5,4,4,0,0,1,0x7d], vals: [
    0x01,0x02,0x03,0x00,0x04,0x11,0x05,0x12,0x21,0x31,0x41,0x06,0x13,0x51,0x61,0x07,0x22,0x71,0x14,0x32,0x81,0x91,0xa1,0x08,
    0x23,0x42,0xb1,0xc1,0x15,0x52,0xd1,0xf0,0x24,0x33,0x62,0x72,0x82,0x09,0x0a,0x16,0x17,0x18,0x19,0x1a,0x25,0x26,0x27,0x28,
    0x29,0x2a,0x34,0x35,0x36,0x37,0x38,0x39,0x3a,0x43,0x44,0x45,0x46,0x47,0x48,0x49,0x4a,0x53,0x54,0x55,0x56,0x57,0x58,0x59,
    0x5a,0x63,0x64,0x65,0x66,0x67,0x68,0x69,0x6a,0x73,0x74,0x75,0x76,0x77,0x78,0x79,0x7a,0x83,0x84,0x85,0x86,0x87,0x88,0x89,
    0x8a,0x92,0x93,0x94,0x95,0x96,0x97,0x98,0x99,0x9a,0xa2,0xa3,0xa4,0xa5,0xa6,0xa7,0xa8,0xa9,0xaa,0xb2,0xb3,0xb4,0xb5,0xb6,
    0xb7,0xb8,0xb9,0xba,0xc2,0xc3,0xc4,0xc5,0xc6,0xc7,0xc8,0xc9,0xca,0xd2,0xd3,0xd4,0xd5,0xd6,0xd7,0xd8,0xd9,0xda,0xe1,0xe2,
    0xe3,0xe4,0xe5,0xe6,0xe7,0xe8,0xe9,0xea,0xf1,0xf2,0xf3,0xf4,0xf5,0xf6,0xf7,0xf8,0xf9,0xfa] },
  acC: { bits: [0,2,1,2,4,4,3,4,7,5,4,4,0,1,2,0x77], vals: [
    0x00,0x01,0x02,0x03,0x11,0x04,0x05,0x21,0x31,0x06,0x12,0x41,0x51,0x07,0x61,0x71,0x13,0x22,0x32,0x81,0x08,0x14,0x42,0x91,
    0xa1,0xb1,0xc1,0x09,0x23,0x33,0x52,0xf0,0x15,0x62,0x72,0xd1,0x0a,0x16,0x24,0x34,0xe1,0x25,0xf1,0x17,0x18,0x19,0x1a,0x26,
    0x27,0x28,0x29,0x2a,0x35,0x36,0x37,0x38,0x39,0x3a,0x43,0x44,0x45,0x46,0x47,0x48,0x49,0x4a,0x53,0x54,0x55,0x56,0x57,0x58,
    0x59,0x5a,0x63,0x64,0x65,0x66,0x67,0x68,0x69,0x6a,0x73,0x74,0x75,0x76,0x77,0x78,0x79,0x7a,0x82,0x83,0x84,0x85,0x86,0x87,
    0x88,0x89,0x8a,0x92,0x93,0x94,0x95,0x96,0x97,0x98,0x99,0x9a,0xa2,0xa3,0xa4,0xa5,0xa6,0xa7,0xa8,0xa9,0xaa,0xb2,0xb3,0xb4,
    0xb5,0xb6,0xb7,0xb8,0xb9,0xba,0xc2,0xc3,0xc4,0xc5,0xc6,0xc7,0xc8,0xc9,0xca,0xd2,0xd3,0xd4,0xd5,0xd6,0xd7,0xd8,0xd9,0xda,
    0xe2,0xe3,0xe4,0xe5,0xe6,0xe7,0xe8,0xe9,0xea,0xf2,0xf3,0xf4,0xf5,0xf6,0xf7,0xf8,0xf9,0xfa] },
};

/** Canonical Huffman codes (JPEG Annex C) -> { [symbol]: [code, length] }. */
function huffCodes({ bits, vals }) {
  if (bits.reduce((a, b) => a + b, 0) !== vals.length) throw new Error('jpeg_table_invalid');
  const codes = {};
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) codes[vals[k++]] = [code++, len];
    code <<= 1;
  }
  return codes;
}
const CODES = Object.fromEntries(Object.entries(HUFF).map(([k, t]) => [k, huffCodes(t)]));

function scaledTable(base, quality) {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const f = q < 50 ? 5000 / q : 200 - 2 * q;
  return base.map((v) => Math.min(255, Math.max(1, Math.floor((v * f + 50) / 100))));
}

// cos((2x+1) u pi / 16) * C(u) / 2, so a separable pass gives the orthonormal DCT-II.
const DCT = (() => {
  const t = new Float64Array(64);
  for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) t[u * 8 + x] = (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  return t;
})();

class BitWriter {
  constructor(size) { this.buf = Buffer.alloc(size); this.pos = 0; this.acc = 0; this.n = 0; }
  ensure(extra) {
    if (this.pos + extra <= this.buf.length) return;
    const next = Buffer.alloc(Math.max(this.buf.length * 2, this.pos + extra));
    this.buf.copy(next, 0, 0, this.pos); this.buf = next;
  }
  bytes(arr) { this.ensure(arr.length); for (const b of arr) this.buf[this.pos++] = b; }
  bits(code, len) {
    this.acc = (this.acc << len) | code; this.n += len;
    while (this.n >= 8) {
      const byte = (this.acc >>> (this.n - 8)) & 0xff;
      this.ensure(2); this.buf[this.pos++] = byte; if (byte === 0xff) this.buf[this.pos++] = 0;
      this.n -= 8; this.acc &= (1 << this.n) - 1;
    }
  }
  flush() { if (this.n > 0) this.bits((1 << (8 - this.n)) - 1, 8 - this.n); }
  result() { return this.buf.subarray(0, this.pos); }
}

function u16(v) { return [(v >> 8) & 0xff, v & 0xff]; }

/** RGB bytes -> baseline JPEG Buffer. quality 1..100. */
export function encodeJpeg(rgb, width, height, quality = 85) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 65535 || height > 65535
    || rgb.length !== width * height * 3) throw new Error('invalid_capture_image');
  const qY = scaledTable(LUMA_Q, quality), qC = scaledTable(CHROMA_Q, quality);
  const w = new BitWriter(Math.max(4096, (width * height) >> 1));
  w.bytes([0xff, 0xd8]);
  w.bytes([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  for (const [id, table] of [[0, qY], [1, qC]]) w.bytes([0xff, 0xdb, 0, 67, id, ...ZIGZAG.map((i) => table[i])]);
  w.bytes([0xff, 0xc0, 0, 17, 8, ...u16(height), ...u16(width), 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  for (const [cls, key] of [[0x00, 'dcY'], [0x10, 'acY'], [0x01, 'dcC'], [0x11, 'acC']]) {
    const t = HUFF[key];
    w.bytes([0xff, 0xc4, ...u16(19 + t.vals.length), cls, ...t.bits, ...t.vals]);
  }
  w.bytes([0xff, 0xda, 0, 12, 3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);

  const comps = [new Float64Array(64), new Float64Array(64), new Float64Array(64)];
  const tmp = new Float64Array(64), coef = new Float64Array(64);
  const pred = [0, 0, 0];
  const tables = [[qY, CODES.dcY, CODES.acY], [qC, CODES.dcC, CODES.acC], [qC, CODES.dcC, CODES.acC]];
  const emit = (v) => {
    const a = Math.abs(v); let cat = 0; while ((1 << cat) <= a) cat++;
    return [cat, v < 0 ? v + (1 << cat) - 1 : v];
  };
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let y = 0; y < 8; y++) {
        const sy = Math.min(height - 1, by + y);
        for (let x = 0; x < 8; x++) {
          const i = (sy * width + Math.min(width - 1, bx + x)) * 3, r = rgb[i], g = rgb[i + 1], b = rgb[i + 2], k = y * 8 + x;
          comps[0][k] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          comps[1][k] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          comps[2][k] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
      }
      for (let c = 0; c < 3; c++) {
        const src = comps[c], [q, dc, ac] = tables[c];
        for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) {
          let s = 0; for (let x = 0; x < 8; x++) s += DCT[u * 8 + x] * src[y * 8 + x];
          tmp[y * 8 + u] = s;
        }
        for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) {
          let s = 0; for (let y = 0; y < 8; y++) s += DCT[v * 8 + y] * tmp[y * 8 + u];
          coef[v * 8 + u] = s;
        }
        const d = Math.round(coef[0] / q[0]) - pred[c];
        pred[c] += d;
        const [dcat, dbits] = emit(d);
        w.bits(...dc[dcat]); if (dcat) w.bits(dbits, dcat);
        let run = 0;
        for (let z = 1; z < 64; z++) {
          const n = ZIGZAG[z], v = Math.round(coef[n] / q[n]);
          if (!v) { run++; continue; }
          while (run > 15) { w.bits(...ac[0xf0]); run -= 16; }
          const [cat, bits] = emit(v);
          w.bits(...ac[(run << 4) | cat]); w.bits(bits, cat);
          run = 0;
        }
        if (run) w.bits(...ac[0x00]);
      }
    }
  }
  w.flush();
  w.bytes([0xff, 0xd9]);
  return Buffer.from(w.result());
}
