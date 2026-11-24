/* IFL Gamecast — logo thumbnails (zero dependencies).
 * Team logos are often 500-2500 px wide but shown at 120 px or less, so serving them as they are makes every
 * first page load download megabytes. This module decodes a PNG with Node's built-in zlib, shrinks it with an
 * alpha-aware box filter and re-encodes it. The originals in public/logos are never touched; thumbnails are
 * cached in the data folder. Anything unusual (interlaced, odd colour type, damaged file) returns null and the
 * caller serves the original instead.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const SIZES = [128, 256, 384, 512];       // the only widths the server will make
const MIN_SOURCE_SHRINK = 1.25;           // not worth shrinking an image that is barely larger than the target
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = buf => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// ---------------------------------------------------------------- decode: PNG file -> { w, h, rgba }
function decodePng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return null;
  let pos = 8, hdr = null, plte = null, trns = null; const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') hdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], color: data[9], interlace: data[12] };
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!hdr || !idat.length) return null;
  const { w, h, depth, color, interlace } = hdr;
  if (interlace || !w || !h || w * h > 40e6) return null;
  const chan = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  if (!chan || ![1, 2, 4, 8, 16].includes(depth)) return null;
  if ((color === 2 || color === 4 || color === 6) && depth < 8) return null;
  if (color === 3 && (!plte || depth === 16)) return null;
  if ((color === 0 || color === 2) && trns) return null; // single transparent colour: rare, serve the original
  const bpp = Math.max(1, (chan * depth) >> 3), stride = (w * chan * depth + 7) >> 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * h) return null;
  // undo the per-row filters in place
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride, up = dst - stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i], a = i >= bpp ? px[dst + i - bpp] : 0, b = y ? px[up + i] : 0, c = y && i >= bpp ? px[up + i - bpp] : 0;
      let v;
      switch (f) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
        default: return null;
      }
      px[dst + i] = v & 255;
    }
  }
  // expand everything to 8-bit RGBA
  const out = Buffer.alloc(w * h * 4);
  const sample = (y, i) => { // i-th sample of row y, scaled to 0-255 (palette index stays raw)
    const row = y * stride;
    if (depth === 8) return px[row + i];
    if (depth === 16) return px[row + i * 2];
    const per = 8 / depth, byte = px[row + Math.floor(i / per)], shift = 8 - depth * ((i % per) + 1), v = (byte >> shift) & ((1 << depth) - 1);
    return color === 3 ? v : Math.round(v * 255 / ((1 << depth) - 1));
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (color === 6) { for (let k = 0; k < 4; k++) out[o + k] = sample(y, x * 4 + k); }
      else if (color === 2) { for (let k = 0; k < 3; k++) out[o + k] = sample(y, x * 3 + k); out[o + 3] = 255; }
      else if (color === 4) { const g = sample(y, x * 2); out[o] = out[o + 1] = out[o + 2] = g; out[o + 3] = sample(y, x * 2 + 1); }
      else if (color === 0) { const g = sample(y, x); out[o] = out[o + 1] = out[o + 2] = g; out[o + 3] = 255; }
      else { const i = sample(y, x); out[o] = plte[i * 3] || 0; out[o + 1] = plte[i * 3 + 1] || 0; out[o + 2] = plte[i * 3 + 2] || 0; out[o + 3] = trns && i < trns.length ? trns[i] : 255; }
    }
  }
  return { w, h, rgba: out };
}

// ---------------------------------------------------------------- resize: alpha-weighted box filter
function resize(img, dw, dh) {
  const { w: sw, h: sh, rgba } = img;
  const axis = (sn, dn) => { // for every destination index: [first source index, weights...]
    const k = sn / dn, taps = [];
    for (let d = 0; d < dn; d++) {
      const a = d * k, b = (d + 1) * k, i0 = Math.floor(a), i1 = Math.min(sn - 1, Math.ceil(b) - 1), wts = [];
      for (let i = i0; i <= i1; i++) wts.push(Math.min(b, i + 1) - Math.max(a, i));
      taps.push({ i0, wts, sum: wts.reduce((p, q) => p + q, 0) });
    }
    return taps;
  };
  const tx = axis(sw, dw), ty = axis(sh, dh);
  const mid = new Float32Array(dw * sh * 4); // horizontal pass, premultiplied by alpha
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < dw; x++) {
      const t = tx[x]; let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < t.wts.length; j++) {
        const o = (y * sw + t.i0 + j) * 4, wt = t.wts[j] * rgba[o + 3];
        r += rgba[o] * wt; g += rgba[o + 1] * wt; b += rgba[o + 2] * wt; a += wt;
      }
      const m = (y * dw + x) * 4; mid[m] = r / t.sum; mid[m + 1] = g / t.sum; mid[m + 2] = b / t.sum; mid[m + 3] = a / t.sum;
    }
  }
  const out = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const t = ty[y];
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < t.wts.length; j++) { const m = ((t.i0 + j) * dw + x) * 4, wt = t.wts[j]; r += mid[m] * wt; g += mid[m + 1] * wt; b += mid[m + 2] * wt; a += mid[m + 3] * wt; }
      const o = (y * dw + x) * 4; r /= t.sum; g /= t.sum; b /= t.sum; a /= t.sum;      // a is alpha * 255 here
      if (a > 0.5) { out[o] = Math.min(255, Math.round(r / a)); out[o + 1] = Math.min(255, Math.round(g / a)); out[o + 2] = Math.min(255, Math.round(b / a)); out[o + 3] = Math.min(255, Math.round(a)); }
    }
  }
  return { w: dw, h: dh, rgba: out };
}

// ---------------------------------------------------------------- encode: RGBA -> PNG file (best filter chosen per row)
function encodePng({ w, h, rgba }) {
  const stride = w * 4, out = Buffer.alloc((stride + 1) * h), cand = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride));
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const row = y * stride, prev = row - stride;
    let best = 0, bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const c = cand[f]; let sum = 0;
      for (let i = 0; i < stride; i++) {
        const x = rgba[row + i], a = i >= 4 ? rgba[row + i - 4] : 0, b = y ? rgba[prev + i] : 0, cc = y && i >= 4 ? rgba[prev + i - 4] : 0;
        const v = (f === 0 ? x : f === 1 ? x - a : f === 2 ? x - b : f === 3 ? x - ((a + b) >> 1) : x - paeth(a, b, cc)) & 255;
        c[i] = v; sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    out[y * (stride + 1)] = best; cand[best].copy(out, y * (stride + 1) + 1);
  }
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(out, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Shrink a PNG so its longest side is `target` px. Returns a PNG Buffer, or null when it should be served as is.
function shrinkPng(buf, target) {
  try {
    const img = decodePng(buf);
    if (!img) return null;
    const longest = Math.max(img.w, img.h);
    if (longest < target * MIN_SOURCE_SHRINK) return null;
    const k = target / longest, dw = Math.max(1, Math.round(img.w * k)), dh = Math.max(1, Math.round(img.h * k));
    const png = encodePng(resize(img, dw, dh));
    return png.length < buf.length ? png : null;
  } catch (e) { return null; }
}

// ---------------------------------------------------------------- disk-cached thumbnails for the server
module.exports = function createThumbs(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const mem = new Map(); // cache file -> Buffer | false (false = serve the original)
  const keyOf = (file, st, size) => crypto.createHash('sha1').update(file + '|' + st.size + '|' + Math.round(st.mtimeMs) + '|' + size + '|t1').digest('hex').slice(0, 24);
  // Returns a Buffer of the thumbnail, or null if the original should be served.
  function get(file, size) {
    if (!SIZES.includes(size) || !/\.png$/i.test(file)) return null;
    let st; try { st = fs.statSync(file); } catch (e) { return null; }
    const key = keyOf(file, st, size), cached = path.join(dir, key + '.png'), none = path.join(dir, key + '.skip');
    if (mem.has(key)) return mem.get(key) || null;
    let out = null;
    try {
      if (fs.existsSync(cached)) out = fs.readFileSync(cached);
      else if (!fs.existsSync(none)) {
        out = shrinkPng(fs.readFileSync(file), size);
        if (out) fs.writeFileSync(cached, out); else fs.writeFileSync(none, '');
      }
    } catch (e) { out = null; }
    mem.set(key, out || false);
    return out;
  }
  return { get, SIZES };
};
module.exports.shrinkPng = shrinkPng;
