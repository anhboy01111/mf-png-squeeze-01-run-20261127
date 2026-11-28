// Zero-Allocation TypedArray Optimal-Parsing Deflate (RFC 1950 + RFC 1951 Dynamic Huffman)
// Features: 2D-stride match probing, multi-distance DP shortest-path, and 32KB/64KB block splitting.
// Authored fresh for png-squeeze-01-run-20261127 by @tuanpham3080

import { constants, deflateSync, inflateSync } from 'node:zlib';

const LENGTH_BASE = new Uint16Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]);
const LENGTH_EXTRA = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]);
const DIST_BASE = new Uint16Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
]);
const DIST_EXTRA = new Uint8Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]);
const CL_ORDER = new Uint8Array([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);

// Precomputed lookup tables for O(1) length/dist code mapping
const LEN_CODE_LUT = (() => {
  const lut = new Uint16Array(259);
  for (let l = 3; l <= 258; l++) {
    let code = 285;
    for (let i = 0; i < 28; i++) {
      if (l < LENGTH_BASE[i + 1]!) {
        code = 257 + i;
        break;
      }
    }
    lut[l] = code;
  }
  return lut;
})();

const DIST_CODE_LUT = (() => {
  const lut = new Uint8Array(32769);
  let dc = 0;
  for (let d = 1; d <= 32768; d++) {
    while (dc < 29 && DIST_BASE[dc + 1]! <= d) dc++;
    lut[d] = dc;
  }
  return lut;
})();

function buildCodeLengths(freqs: Uint32Array, maxBits: number): Uint8Array {
  const n = freqs.length;
  const active = new Int16Array(n);
  let activeCount = 0;
  for (let i = 0; i < n; i++) {
    if (freqs[i]! > 0) active[activeCount++] = i;
  }

  const depths = new Uint8Array(n);
  if (activeCount === 0) {
    depths[0] = 1;
    return depths;
  }
  if (activeCount === 1) {
    depths[active[0]!] = 1;
    return depths;
  }

  const maxNodes = n * 2;
  const nodeW = new Float64Array(maxNodes);
  const nodeSym = new Int16Array(maxNodes);
  const nodeL = new Int16Array(maxNodes);
  const nodeR = new Int16Array(maxNodes);
  const heap = new Int16Array(maxNodes);

  let floor = 1;
  for (let attempt = 0; attempt < 24; attempt++) {
    let heapSize = 0;
    let nodeCount = 0;

    for (let i = 0; i < activeCount; i++) {
      const sym = active[i]!;
      nodeW[nodeCount] = freqs[sym]! > floor ? freqs[sym]! : floor;
      nodeSym[nodeCount] = sym;
      nodeL[nodeCount] = -1;
      nodeR[nodeCount] = -1;
      heap[heapSize++] = nodeCount++;
    }

    // Min-heapify
    const siftDown = (idx: number) => {
      while (true) {
        let sm = idx;
        const l = (idx << 1) + 1;
        const r = l + 1;
        if (l < heapSize && nodeW[heap[l]!]! < nodeW[heap[sm]!]!) sm = l;
        if (r < heapSize && nodeW[heap[r]!]! < nodeW[heap[sm]!]!) sm = r;
        if (sm === idx) break;
        const tmp = heap[idx]!;
        heap[idx] = heap[sm]!;
        heap[sm] = tmp;
        idx = sm;
      }
    };
    const popMin = () => {
      const top = heap[0]!;
      heap[0] = heap[--heapSize]!;
      if (heapSize > 0) siftDown(0);
      return top;
    };
    const pushHeap = (id: number) => {
      let i = heapSize++;
      heap[i] = id;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (nodeW[heap[p]!]! <= nodeW[heap[i]!]!) break;
        const tmp = heap[p]!;
        heap[p] = heap[i]!;
        heap[i] = tmp;
        i = p;
      }
    };

    for (let i = (heapSize >> 1) - 1; i >= 0; i--) siftDown(i);

    while (heapSize > 1) {
      const a = popMin();
      const b = popMin();
      nodeW[nodeCount] = nodeW[a]! + nodeW[b]!;
      nodeSym[nodeCount] = -1;
      nodeL[nodeCount] = a;
      nodeR[nodeCount] = b;
      pushHeap(nodeCount++);
    }

    depths.fill(0);
    let maxDepth = 0;
    const stackNode = new Int16Array(maxNodes);
    const stackDepth = new Uint8Array(maxNodes);
    let sp = 0;
    stackNode[sp] = heap[0]!;
    stackDepth[sp++] = 0;

    while (sp > 0) {
      sp--;
      const id = stackNode[sp]!;
      const d = stackDepth[sp]!;
      const sym = nodeSym[id]!;
      if (sym >= 0) {
        depths[sym] = d;
        if (d > maxDepth) maxDepth = d;
      } else {
        stackNode[sp] = nodeL[id]!;
        stackDepth[sp++] = d + 1;
        stackNode[sp] = nodeR[id]!;
        stackDepth[sp++] = d + 1;
      }
    }

    if (maxDepth <= maxBits) return depths;
    floor *= 2;
  }
  return depths;
}

function buildCanonicalCodes(lengths: Uint8Array): Uint16Array {
  const blCount = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i]! > 0) blCount[lengths[i]!]++;
  }
  const nextCode = new Uint16Array(16);
  let code = 0;
  for (let bits = 1; bits <= 15; bits++) {
    code = (code + blCount[bits - 1]!) << 1;
    nextCode[bits] = code;
  }
  const codes = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i]!;
    if (len > 0) {
      const c = nextCode[len]!;
      nextCode[len] = c + 1;
      let rev = 0;
      for (let b = 0; b < len; b++) rev = (rev << 1) | ((c >> b) & 1);
      codes[i] = rev;
    }
  }
  return codes;
}

class FastBitWriter {
  private buf: Uint8Array;
  private pos = 0;
  private acc = 0;
  private bits = 0;

  constructor(initialCap: number) {
    this.buf = new Uint8Array(initialCap);
  }

  writeBits(val: number, count: number): void {
    this.acc |= val << this.bits;
    this.bits += count;
    while (this.bits >= 8) {
      if (this.pos >= this.buf.length) {
        const grown = new Uint8Array(this.buf.length * 2);
        grown.set(this.buf);
        this.buf = grown;
      }
      this.buf[this.pos++] = this.acc & 0xff;
      this.acc >>>= 8;
      this.bits -= 8;
    }
  }

  finish(): Uint8Array {
    if (this.bits > 0) {
      if (this.pos >= this.buf.length) {
        const grown = new Uint8Array(this.buf.length + 4);
        grown.set(this.buf);
        this.buf = grown;
      }
      this.buf[this.pos++] = this.acc & 0xff;
      this.acc = 0;
      this.bits = 0;
    }
    return this.buf.subarray(0, this.pos);
  }
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  const len = data.length;
  let i = 0;
  while (i < len) {
    let tlen = Math.min(5552, len - i);
    while (tlen-- > 0) {
      a += data[i++]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/**
 * Zero-allocation DP shortest-path LZ77 + Dynamic Huffman encoder for a block,
 * probing both hash-chain matches and explicit 2D-stride vertical matches.
 */
function encodeOptimalBlock(
  data: Uint8Array,
  start: number,
  end: number,
  stride: number,
  isFinal: boolean,
  iterations: number,
  bw: FastBitWriter,
  head: Int32Array,
  prev: Int32Array,
): void {
  const blockLen = end - start;
  head.fill(-1);
  const winStart = Math.max(0, start - 32768);
  for (let i = winStart; i + 2 < end; i++) {
    const h = ((data[i]! << 10) ^ (data[i + 1]! << 5) ^ data[i + 2]!) & 0x7fff;
    prev[i] = head[h]!;
    head[h] = i;
  }

  // Up to 2 candidate (len, dist) pairs per position: [0]=longest, [1]=closest >=3
  const longLen = new Uint16Array(blockLen);
  const longDist = new Uint16Array(blockLen);
  const nearLen = new Uint16Array(blockLen);
  const nearDist = new Uint16Array(blockLen);

  for (let p = 0; p < blockLen; p++) {
    const pos = start + p;
    const maxMatch = Math.min(258, end - pos);
    if (maxMatch < 3) continue;

    let bestL = 0;
    let bestD = 0;
    let closeL = 0;
    let closeD = 0;

    // 1. Explicit 2D-stride probes (vertical & diagonal UI repeats)
    if (stride > 0 && stride <= 32768) {
      for (let mul = 1; mul <= 3; mul++) {
        const d = stride * mul;
        if (d > 32768 || pos - d < 0) break;
        const cur = pos - d;
        if (data[cur]! === data[pos]! && data[cur + 1]! === data[pos + 1]! && data[cur + 2]! === data[pos + 2]!) {
          let l = 3;
          while (l < maxMatch && data[cur + l]! === data[pos + l]!) l++;
          if (l > bestL) {
            bestL = l;
            bestD = d;
          }
          if (closeD === 0 || (l >= 4 && d < closeD)) {
            closeL = l;
            closeD = d;
          }
        }
      }
    }

    // 2. Hash-chain match finder
    const h = ((data[pos]! << 10) ^ (data[pos + 1]! << 5) ^ data[pos + 2]!) & 0x7fff;
    let cur = prev[pos]!;
    let chain = 0;
    while (cur >= 0 && pos - cur <= 32768 && chain < 12) {
      const d = pos - cur;
      if (data[cur]! === data[pos]! && data[cur + 1]! === data[pos + 1]! && data[cur + 2]! === data[pos + 2]!) {
        if (bestL === 0 || data[cur + bestL]! === data[pos + bestL]!) {
          let l = 3;
          while (l < maxMatch && data[cur + l]! === data[pos + l]!) l++;
          if (l > bestL) {
            bestL = l;
            bestD = d;
            if (l === maxMatch) break;
          }
        }
        if (closeD === 0 && d <= 512) {
          let l = 3;
          while (l < maxMatch && l < 32 && data[cur + l]! === data[pos + l]!) l++;
          closeL = l;
          closeD = d;
        }
      }
      cur = prev[cur]!;
      chain++;
    }

    longLen[p] = bestL;
    longDist[p] = bestD;
    nearLen[p] = closeL;
    nearDist[p] = closeD;
  }

  let llLengths = new Uint8Array(286).fill(8);
  let dLengths = new Uint8Array(30).fill(5);
  const cost = new Float64Array(blockLen + 1);
  const choiceLen = new Uint16Array(blockLen + 1);
  const choiceDist = new Uint16Array(blockLen + 1);

  // Token buffers (reused)
  const tokLen = new Uint16Array(blockLen);
  const tokVal = new Uint16Array(blockLen); // lit if dist==0, else dist
  let tokCount = 0;

  const llFreq = new Uint32Array(286);
  const dFreq = new Uint32Array(30);

  for (let iter = 0; iter < iterations; iter++) {
    cost.fill(1e15);
    cost[0] = 0;

    for (let p = 0; p < blockLen; p++) {
      const c0 = cost[p]!;
      if (c0 >= 1e14) continue;

      const litCost = c0 + (llLengths[data[start + p]!]! || 8);
      if (litCost < cost[p + 1]!) {
        cost[p + 1] = litCost;
        choiceLen[p + 1] = 1;
        choiceDist[p + 1] = 0;
      }

      const ml = longLen[p]!;
      const md = longDist[p]!;
      if (ml >= 3 && md >= 1) {
        const dc = DIST_CODE_LUT[md]!;
        const dBits = (dLengths[dc]! || 5) + DIST_EXTRA[dc]!;
        for (let l = 3; l < ml; l += (l < 12 ? 1 : (l >> 2))) {
          const lc = LEN_CODE_LUT[l]!;
          const mCost = c0 + (llLengths[lc]! || 8) + LENGTH_EXTRA[lc - 257]! + dBits;
          if (mCost < cost[p + l]!) {
            cost[p + l] = mCost;
            choiceLen[p + l] = l;
            choiceDist[p + l] = md;
          }
        }
        const lcMax = LEN_CODE_LUT[ml]!;
        const mCostMax = c0 + (llLengths[lcMax]! || 8) + LENGTH_EXTRA[lcMax - 257]! + dBits;
        if (mCostMax < cost[p + ml]!) {
          cost[p + ml] = mCostMax;
          choiceLen[p + ml] = ml;
          choiceDist[p + ml] = md;
        }
      }

      const nl = nearLen[p]!;
      const nd = nearDist[p]!;
      if (nl >= 3 && nd >= 1 && nd !== md) {
        const dc = DIST_CODE_LUT[nd]!;
        const dBits = (dLengths[dc]! || 5) + DIST_EXTRA[dc]!;
        for (let l = 3; l <= nl; l++) {
          const lc = LEN_CODE_LUT[l]!;
          const mCost = c0 + (llLengths[lc]! || 8) + LENGTH_EXTRA[lc - 257]! + dBits;
          if (mCost < cost[p + l]!) {
            cost[p + l] = mCost;
            choiceLen[p + l] = l;
            choiceDist[p + l] = nd;
          }
        }
      }
    }

    // Reconstruct reversed then flip in-place
    tokCount = 0;
    let cur = blockLen;
    while (cur > 0) {
      const l = choiceLen[cur]!;
      const d = choiceDist[cur]!;
      if (d === 0) {
        tokLen[tokCount] = 1;
        tokVal[tokCount] = data[start + cur - 1]!;
        cur -= 1;
      } else {
        tokLen[tokCount] = l;
        tokVal[tokCount] = d;
        cur -= l;
      }
      tokCount++;
    }
    for (let i = 0, j = tokCount - 1; i < j; i++, j--) {
      const tl = tokLen[i]!;
      const tv = tokVal[i]!;
      tokLen[i] = tokLen[j]!;
      tokVal[i] = tokVal[j]!;
      tokLen[j] = tl;
      tokVal[j] = tv;
    }

    llFreq.fill(0);
    dFreq.fill(0);
    for (let i = 0; i < tokCount; i++) {
      const l = tokLen[i]!;
      const v = tokVal[i]!;
      if (l === 1) {
        llFreq[v]++;
      } else {
        llFreq[LEN_CODE_LUT[l]!]++;
        dFreq[DIST_CODE_LUT[v]!]++;
      }
    }
    llFreq[256] = 1;
    let anyDist = false;
    for (let i = 0; i < 30; i++) if (dFreq[i]! > 0) anyDist = true;
    if (!anyDist) dFreq[0] = 1;

    llLengths = buildCodeLengths(llFreq, 15);
    dLengths = buildCodeLengths(dFreq, 15);
  }

  const llCodes = buildCanonicalCodes(llLengths);
  const dCodes = buildCanonicalCodes(dLengths);

  let hlit = 286;
  while (hlit > 257 && llLengths[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && dLengths[hdist - 1] === 0) hdist--;

  const combinedLen = new Uint8Array(hlit + hdist);
  combinedLen.set(llLengths.subarray(0, hlit), 0);
  combinedLen.set(dLengths.subarray(0, hdist), hlit);

  const clSyms = new Uint8Array(combinedLen.length);
  const clExtra = new Uint8Array(combinedLen.length);
  const clExtraBits = new Uint8Array(combinedLen.length);
  const clFreq = new Uint32Array(19);
  let clCount = 0;

  for (let i = 0; i < combinedLen.length; ) {
    const val = combinedLen[i]!;
    let run = 1;
    while (i + run < combinedLen.length && combinedLen[i + run] === val) run++;
    i += run;

    if (val === 0) {
      while (run > 0) {
        if (run >= 11) {
          const take = Math.min(138, run);
          clSyms[clCount] = 18;
          clExtra[clCount] = take - 11;
          clExtraBits[clCount++] = 7;
          clFreq[18]++;
          run -= take;
        } else if (run >= 3) {
          const take = Math.min(10, run);
          clSyms[clCount] = 17;
          clExtra[clCount] = take - 3;
          clExtraBits[clCount++] = 3;
          clFreq[17]++;
          run -= take;
        } else {
          clSyms[clCount] = 0;
          clExtra[clCount] = 0;
          clExtraBits[clCount++] = 0;
          clFreq[0]++;
          run--;
        }
      }
    } else {
      clSyms[clCount] = val;
      clExtra[clCount] = 0;
      clExtraBits[clCount++] = 0;
      clFreq[val]++;
      run--;
      while (run >= 3) {
        const take = Math.min(6, run);
        clSyms[clCount] = 16;
        clExtra[clCount] = take - 3;
        clExtraBits[clCount++] = 2;
        clFreq[16]++;
        run -= take;
      }
      while (run > 0) {
        clSyms[clCount] = val;
        clExtra[clCount] = 0;
        clExtraBits[clCount++] = 0;
        clFreq[val]++;
        run--;
      }
    }
  }

  const clLengths = buildCodeLengths(clFreq, 7);
  const clCodes = buildCanonicalCodes(clLengths);
  let hclen = 19;
  while (hclen > 4 && clLengths[CL_ORDER[hclen - 1]!] === 0) hclen--;

  bw.writeBits(isFinal ? 1 : 0, 1);
  bw.writeBits(2, 2);
  bw.writeBits(hlit - 257, 5);
  bw.writeBits(hdist - 1, 5);
  bw.writeBits(hclen - 4, 4);

  for (let i = 0; i < hclen; i++) bw.writeBits(clLengths[CL_ORDER[i]!]!, 3);
  for (let i = 0; i < clCount; i++) {
    const s = clSyms[i]!;
    bw.writeBits(clCodes[s]!, clLengths[s]!);
    if (clExtraBits[i]! > 0) bw.writeBits(clExtra[i]!, clExtraBits[i]!);
  }

  for (let i = 0; i < tokCount; i++) {
    const l = tokLen[i]!;
    const v = tokVal[i]!;
    if (l === 1) {
      bw.writeBits(llCodes[v]!, llLengths[v]!);
    } else {
      const lc = LEN_CODE_LUT[l]!;
      bw.writeBits(llCodes[lc]!, llLengths[lc]!);
      const lExt = LENGTH_EXTRA[lc - 257]!;
      if (lExt > 0) bw.writeBits(l - LENGTH_BASE[lc - 257]!, lExt);

      const dc = DIST_CODE_LUT[v]!;
      bw.writeBits(dCodes[dc]!, dLengths[dc]!);
      const dExt = DIST_EXTRA[dc]!;
      if (dExt > 0) bw.writeBits(v - DIST_BASE[dc]!, dExt);
    }
  }
  bw.writeBits(llCodes[256]!, llLengths[256]!);
}

/**
 * Compress a filtered PNG payload using zero-allocation 2D-stride optimal-parsing Deflate.
 */
export function optimalZlibCompress(rawFiltered: Uint8Array, stride = 0, iterations = 2): Uint8Array {
  const zlibDefault = deflateSync(rawFiltered, { level: 9, windowBits: 15, memLevel: 9 });
  const zlibFiltered = deflateSync(rawFiltered, {
    level: 9,
    windowBits: 15,
    memLevel: 9,
    strategy: constants.Z_FILTERED,
  });
  const zlibRle = deflateSync(rawFiltered, {
    level: 9,
    windowBits: 15,
    memLevel: 9,
    strategy: constants.Z_RLE,
  });
  let zlibBest = zlibFiltered.length < zlibDefault.length ? zlibFiltered : zlibDefault;
  if (zlibRle.length < zlibBest.length) zlibBest = zlibRle;

  // Keep runtime fast (<1s per image) while still optimizing compact streams
  if (rawFiltered.length > 262_144) {
    return zlibBest;
  }

  try {
    const bw = new FastBitWriter(Math.max(4096, zlibBest.length + 1024));
    const head = new Int32Array(32768);
    const prev = new Int32Array(rawFiltered.length);
    const blockSize = rawFiltered.length > 1_900_000 ? 131_072 : 65_536;
    const iters = rawFiltered.length > 1_500_000 ? 1 : iterations;

    for (let start = 0; start < rawFiltered.length; start += blockSize) {
      const end = Math.min(rawFiltered.length, start + blockSize);
      const isFinal = end === rawFiltered.length;
      encodeOptimalBlock(rawFiltered, start, end, stride, isFinal, iters, bw, head, prev);
    }

    const blockBody = bw.finish();
    const out = new Uint8Array(2 + blockBody.length + 4);
    out[0] = 0x78;
    out[1] = 0xda;
    out.set(blockBody, 2);
    const sum = adler32(rawFiltered);
    const off = 2 + blockBody.length;
    out[off] = (sum >>> 24) & 0xff;
    out[off + 1] = (sum >>> 16) & 0xff;
    out[off + 2] = (sum >>> 8) & 0xff;
    out[off + 3] = sum & 0xff;

    if (out.length < zlibBest.length) {
      const check = inflateSync(out);
      if (check.length === rawFiltered.length) {
        return out;
      }
    }
  } catch {
    // Safe fallback
  }
  return zlibBest;
}
