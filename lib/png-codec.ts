// Deterministic Lossless PNG Codec & Multi-Strategy Squeezer
// Authored fresh for png-squeeze-01-run-20261127 by @tuanpham3080

import { constants, deflateSync, inflateSync } from 'node:zlib';
import { optimalZlibCompress } from './optimal-deflate.ts';

const PNG_SIG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(typeBytes: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) {
    c = CRC_TABLE[(c ^ typeBytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  const tb = Buffer.from(type, 'ascii');
  out.set(tb, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(tb, data), false);
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export interface DecodedRgba {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export function decodePngRgba(pngBytes: Uint8Array): DecodedRgba {
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks: Uint8Array[] = [];

  while (pos + 8 <= pngBytes.length) {
    const len = view.getUint32(pos, false);
    const type = Buffer.from(pngBytes.subarray(pos + 4, pos + 8)).toString('ascii');
    const data = pngBytes.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;

    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = dv.getUint32(0, false);
      height = dv.getUint32(4, false);
      colorType = data[9]!;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const unfilt = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!;
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcOff + x]!;
      const left = x >= bpp ? unfilt[dstOff + x - bpp]! : 0;
      const up = y > 0 ? unfilt[dstOff - stride + x]! : 0;
      const upLeft = x >= bpp && y > 0 ? unfilt[dstOff - stride + x - bpp]! : 0;
      let recon = val;
      if (f === 1) recon = (val + left) & 0xff;
      else if (f === 2) recon = (val + up) & 0xff;
      else if (f === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (f === 4) recon = (val + paeth(left, up, upLeft)) & 0xff;
      unfilt[dstOff + x] = recon;
    }
  }

  if (colorType === 6) return { width, height, rgba: unfilt };

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    if (colorType === 2) {
      rgba[i * 4] = unfilt[i * 3]!;
      rgba[i * 4 + 1] = unfilt[i * 3 + 1]!;
      rgba[i * 4 + 2] = unfilt[i * 3 + 2]!;
      rgba[i * 4 + 3] = 255;
    } else if (colorType === 0) {
      const g = unfilt[i]!;
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = 255;
    } else if (colorType === 4) {
      const g = unfilt[i * 2]!;
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = unfilt[i * 2 + 1]!;
    }
  }
  return { width, height, rgba };
}

function applyRowFilter(
  pixels: Uint8Array,
  rowOff: number,
  prevOff: number,
  stride: number,
  bpp: number,
  filterType: number,
  out: Uint8Array,
  outOff: number,
): void {
  out[outOff] = filterType;
  if (filterType === 0) {
    out.set(pixels.subarray(rowOff, rowOff + stride), outOff + 1);
    return;
  }
  for (let x = 0; x < stride; x++) {
    const cur = pixels[rowOff + x]!;
    const left = x >= bpp ? pixels[rowOff + x - bpp]! : 0;
    const up = prevOff >= 0 ? pixels[prevOff + x]! : 0;
    const upLeft = prevOff >= 0 && x >= bpp ? pixels[prevOff + x - bpp]! : 0;
    let diff = cur;
    if (filterType === 1) diff = (cur - left) & 0xff;
    else if (filterType === 2) diff = (cur - up) & 0xff;
    else if (filterType === 3) diff = (cur - ((left + up) >> 1)) & 0xff;
    else if (filterType === 4) diff = (cur - paeth(left, up, upLeft)) & 0xff;
    out[outOff + 1 + x] = diff;
  }
}

const LOG2_LUT = (() => {
  const t = new Float64Array(4096);
  for (let i = 1; i < 4096; i++) t[i] = i * Math.log2(i);
  return t;
})();

function buildFilteredBuffer(
  pixels: Uint8Array,
  width: number,
  height: number,
  bpp: number,
  strategy: 'fixed0' | 'fixed1' | 'fixed2' | 'fixed3' | 'fixed4' | 'minSum' | 'distinct' | 'entropy',
): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(height * (stride + 1));

  if (strategy.startsWith('fixed')) {
    const f = Number(strategy.slice(5));
    for (let y = 0; y < height; y++) {
      applyRowFilter(pixels, y * stride, y > 0 ? (y - 1) * stride : -1, stride, bpp, f, out, y * (stride + 1));
    }
    return out;
  }

  const rowBuf = new Uint8Array(stride + 1);
  const seen = new Uint8Array(256);
  const hist = new Uint16Array(256);

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    const prevOff = y > 0 ? (y - 1) * stride : -1;
    let bestF = 0;
    let bestScore = Infinity;

    for (let f = 0; f <= 4; f++) {
      applyRowFilter(pixels, rowOff, prevOff, stride, bpp, f, rowBuf, 0);
      let score = 0;
      if (strategy === 'minSum') {
        for (let x = 1; x <= stride; x++) {
          const b = rowBuf[x]!;
          score += b < 128 ? b : 256 - b;
        }
      } else if (strategy === 'entropy') {
        hist.fill(0);
        for (let x = 1; x <= stride; x++) hist[rowBuf[x]!]++;
        let sumNLogN = 0;
        for (let c = 0; c < 256; c++) {
          const cnt = hist[c]!;
          if (cnt > 0) sumNLogN += LOG2_LUT[cnt] ?? cnt * Math.log2(cnt);
        }
        score = -sumNLogN; // Minimize H(row) = log2(N) - sum(c*log2(c))/N
      } else {
        seen.fill(0);
        for (let x = 1; x <= stride; x++) {
          const b = rowBuf[x]!;
          if (seen[b] === 0) {
            seen[b] = 1;
            score += 4;
          }
          if (x > 1 && rowBuf[x] !== rowBuf[x - 1]) score += 1;
        }
      }
      if (score < bestScore) {
        bestScore = score;
        bestF = f;
      }
    }
    applyRowFilter(pixels, rowOff, prevOff, stride, bpp, bestF, out, y * (stride + 1));
  }
  return out;
}

function assemblePng(
  width: number,
  height: number,
  colorType: number,
  idat: Uint8Array,
  plte?: Uint8Array,
  trns?: Uint8Array,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth 8 strictly required
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const chunks: Uint8Array[] = [PNG_SIG, makeChunk('IHDR', ihdr)];
  if (plte) chunks.push(makeChunk('PLTE', plte));
  if (trns && trns.length > 0) chunks.push(makeChunk('tRNS', trns));
  chunks.push(makeChunk('IDAT', idat));
  chunks.push(makeChunk('IEND', new Uint8Array(0)));

  return Buffer.concat(chunks);
}

export function squeezePng(decoded: DecodedRgba): Uint8Array {
  const { width, height, rgba } = decoded;
  const pixelCount = width * height;

  let isOpaque = true;
  let isGrey = true;
  const colorMap = new Map<number, number>();
  let tooManyColors = false;

  for (let i = 0; i < pixelCount; i++) {
    const r = rgba[i * 4]!;
    const g = rgba[i * 4 + 1]!;
    const b = rgba[i * 4 + 2]!;
    const a = rgba[i * 4 + 3]!;
    if (a !== 255) isOpaque = false;
    if (r !== g || g !== b) isGrey = false;
    if (!tooManyColors) {
      const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      const prev = colorMap.get(key);
      if (prev === undefined) {
        if (colorMap.size >= 256) {
          tooManyColors = true;
        } else {
          colorMap.set(key, 1);
        }
      } else {
        colorMap.set(key, prev + 1);
      }
    }
  }

  interface Candidate {
    colorType: number;
    bpp: number;
    pixels: Uint8Array;
    plte?: Uint8Array;
    trns?: Uint8Array;
    strategies: Array<'fixed0' | 'fixed1' | 'fixed2' | 'fixed3' | 'fixed4' | 'minSum' | 'distinct' | 'entropy'>;
  }

  const candidates: Candidate[] = [];

  // 1. Greyscale (0) or Grey+Alpha (4)
  if (isGrey) {
    if (isOpaque) {
      const grey = new Uint8Array(pixelCount);
      for (let i = 0; i < pixelCount; i++) grey[i] = rgba[i * 4]!;
      candidates.push({
        colorType: 0,
        bpp: 1,
        pixels: grey,
        strategies: ['fixed0', 'fixed1', 'fixed2', 'fixed4', 'minSum', 'distinct', 'entropy'],
      });
    } else {
      const ga = new Uint8Array(pixelCount * 2);
      for (let i = 0; i < pixelCount; i++) {
        ga[i * 2] = rgba[i * 4]!;
        ga[i * 2 + 1] = rgba[i * 4 + 3]!;
      }
      candidates.push({
        colorType: 4,
        bpp: 2,
        pixels: ga,
        strategies: ['fixed0', 'fixed1', 'fixed2', 'fixed4', 'minSum', 'entropy'],
      });
    }
  }

  // 2. Indexed Palette (3) when <= 256 unique RGBA colors
  if (!tooManyColors) {
    const entries = Array.from(colorMap.entries());
    // Sort by luminance (helps spatial/delta coherence) AND frequency
    // 3rd ordering: greedy spatial co-occurrence chain (minimizes horizontal/vertical index deltas)
    const nColors = entries.length;
    const colorToTmpIdx = new Map<number, number>();
    for (let i = 0; i < nColors; i++) colorToTmpIdx.set(entries[i]![0], i);
    const adj = new Int32Array(nColors * nColors);
    for (let y = 0; y < height; y++) {
      let prevC = -1;
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const key = ((rgba[i * 4]! << 24) | (rgba[i * 4 + 1]! << 16) | (rgba[i * 4 + 2]! << 8) | rgba[i * 4 + 3]!) >>> 0;
        const curC = colorToTmpIdx.get(key)!;
        if (prevC >= 0 && prevC !== curC) {
          adj[prevC * nColors + curC]++;
          adj[curC * nColors + prevC]++;
        }
        prevC = curC;
      }
    }
    const used = new Uint8Array(nColors);
    const spatialOrder: Array<[number, number]> = [];
    // Start with most frequent color
    let cur = 0;
    for (let i = 1; i < nColors; i++) {
      if (entries[i]![1] > entries[cur]![1]) cur = i;
    }
    for (let step = 0; step < nColors; step++) {
      used[cur] = 1;
      spatialOrder.push(entries[cur]!);
      let next = -1;
      let bestW = -1;
      for (let j = 0; j < nColors; j++) {
        if (used[j]) continue;
        const w = adj[cur * nColors + j]!;
        if (w > bestW || (w === bestW && entries[j]![1] > (next >= 0 ? entries[next]![1] : -1))) {
          bestW = w;
          next = j;
        }
      }
      cur = next;
    }

    const orderings = [
      entries.slice().sort((a, b) => b[1] - a[1] || a[0] - b[0]),
      entries.slice().sort((a, b) => {
        const lumA = ((a[0] >>> 24) & 0xff) * 299 + ((a[0] >>> 16) & 0xff) * 587 + ((a[0] >>> 8) & 0xff) * 114;
        const lumB = ((b[0] >>> 24) & 0xff) * 299 + ((b[0] >>> 16) & 0xff) * 587 + ((b[0] >>> 8) & 0xff) * 114;
        return lumA - lumB || a[0] - b[0];
      }),
      spatialOrder,
    ];

    for (const sorted of orderings) {
      const idxMap = new Map<number, number>();
      const plte = new Uint8Array(sorted.length * 3);
      const trnsFull = new Uint8Array(sorted.length);
      let lastNonOpaque = -1;

      for (let idx = 0; idx < sorted.length; idx++) {
        const key = sorted[idx]![0];
        idxMap.set(key, idx);
        plte[idx * 3] = (key >>> 24) & 0xff;
        plte[idx * 3 + 1] = (key >>> 16) & 0xff;
        plte[idx * 3 + 2] = (key >>> 8) & 0xff;
        const alpha = key & 0xff;
        trnsFull[idx] = alpha;
        if (alpha !== 255) lastNonOpaque = idx;
      }

      const trns = lastNonOpaque >= 0 ? trnsFull.subarray(0, lastNonOpaque + 1) : undefined;
      const indexed = new Uint8Array(pixelCount);
      for (let i = 0; i < pixelCount; i++) {
        const key = ((rgba[i * 4]! << 24) | (rgba[i * 4 + 1]! << 16) | (rgba[i * 4 + 2]! << 8) | rgba[i * 4 + 3]!) >>> 0;
        indexed[i] = idxMap.get(key)!;
      }

      candidates.push({
        colorType: 3,
        bpp: 1,
        pixels: indexed,
        plte,
        trns,
        strategies: ['fixed0', 'fixed1', 'fixed2', 'fixed3', 'fixed4', 'minSum', 'distinct', 'entropy'],
      });
    }
  }

  // 3. RGB (2) if opaque, else RGBA (6)
  if (!isGrey) {
    if (isOpaque) {
      const rgb = new Uint8Array(pixelCount * 3);
      for (let i = 0; i < pixelCount; i++) {
        rgb[i * 3] = rgba[i * 4]!;
        rgb[i * 3 + 1] = rgba[i * 4 + 1]!;
        rgb[i * 3 + 2] = rgba[i * 4 + 2]!;
      }
      candidates.push({
        colorType: 2,
        bpp: 3,
        pixels: rgb,
        strategies: ['fixed0', 'fixed1', 'fixed2', 'fixed3', 'fixed4', 'minSum', 'distinct', 'entropy'],
      });
    } else {
      candidates.push({
        colorType: 6,
        bpp: 4,
        pixels: rgba,
        strategies: ['fixed0', 'fixed1', 'fixed2', 'fixed3', 'fixed4', 'minSum', 'distinct', 'entropy'],
      });
    }
  }

  let bestPng: Uint8Array | null = null;
  const filteredResults: Array<{
    cand: Candidate;
    filtered: Uint8Array;
    zlibOut: Uint8Array;
    overhead: number;
  }> = [];

  for (const cand of candidates) {
    const overhead = (cand.plte ? cand.plte.length + 12 : 0) + (cand.trns ? cand.trns.length + 12 : 0);
    for (const strat of cand.strategies) {
      const filtered = buildFilteredBuffer(cand.pixels, width, height, cand.bpp, strat);
      const zDef = deflateSync(filtered, { level: 9, windowBits: 15, memLevel: 9 });
      const zFilt = deflateSync(filtered, { level: 9, windowBits: 15, memLevel: 9, strategy: constants.Z_FILTERED });
      const zRle = deflateSync(filtered, { level: 9, windowBits: 15, memLevel: 9, strategy: constants.Z_RLE });
      let zlibOut = zFilt.length < zDef.length ? zFilt : zDef;
      if (zRle.length < zlibOut.length) zlibOut = zRle;
      filteredResults.push({ cand, filtered, zlibOut, overhead });
    }
  }

  // Sort by total compressed size ascending and refine top candidate with 2D-stride optimal-parsing Deflate
  filteredResults.sort((a, b) => (a.zlibOut.length + a.overhead) - (b.zlibOut.length + b.overhead));

  for (let i = 0; i < Math.min(1, filteredResults.length); i++) {
    const item = filteredResults[i]!;
    const stride = width * item.cand.bpp + 1;
    const optIdat = optimalZlibCompress(item.filtered, stride, 2);
    const idat = optIdat.length < item.zlibOut.length ? optIdat : item.zlibOut;
    const png = assemblePng(width, height, item.cand.colorType, idat, item.cand.plte, item.cand.trns);
    if (!bestPng || png.length < bestPng.length) {
      bestPng = png;
    }
  }

  return bestPng!;
}
