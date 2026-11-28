// Deterministic Optimal-Parsing Deflate (RFC 1950 + RFC 1951 Dynamic Huffman)
// Authored fresh for png-squeeze-01-run-20261127 by @tuanpham3080

import { constants, deflateSync, inflateSync } from 'node:zlib';

const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function lengthToCode(len: number): number {
  for (let i = 0; i < 28; i++) {
    if (len < LENGTH_BASE[i + 1]!) return 257 + i;
  }
  return 285;
}

function distToCode(dist: number): number {
  let lo = 0;
  let hi = 29;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (DIST_BASE[mid]! <= dist) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Compute length-limited Huffman code lengths (maxBits <= 15) using
 * iterative frequency clamping so Kraft inequality is always satisfied.
 */
function buildCodeLengths(freqs: Uint32Array, maxBits: number): Uint8Array {
  const n = freqs.length;
  const active: number[] = [];
  for (let i = 0; i < n; i++) {
    if (freqs[i]! > 0) active.push(i);
  }
  const lengths = new Uint8Array(n);
  if (active.length === 0) {
    lengths[0] = 1;
    return lengths;
  }
  if (active.length === 1) {
    lengths[active[0]!] = 1;
    return lengths;
  }

  // Binary-tree Huffman with minimum-frequency floor bump if depth > maxBits
  let floor = 1;
  for (let attempt = 0; attempt < 24; attempt++) {
    const nodes: Array<{ w: number; sym: number; left: number; right: number }> = [];
    const queue: number[] = [];
    for (const sym of active) {
      const w = Math.max(freqs[sym]!, floor);
      nodes.push({ w, sym, left: -1, right: -1 });
      queue.push(nodes.length - 1);
    }
    queue.sort((a, b) => nodes[a]!.w - nodes[b]!.w || nodes[a]!.sym - nodes[b]!.sym);

    while (queue.length > 1) {
      const a = queue.shift()!;
      const b = queue.shift()!;
      const parent = { w: nodes[a]!.w + nodes[b]!.w, sym: -1, left: a, right: b };
      nodes.push(parent);
      const pid = nodes.length - 1;
      // Insert sorted
      let ins = queue.length;
      for (let i = 0; i < queue.length; i++) {
        if (nodes[queue[i]!]!.w > parent.w) {
          ins = i;
          break;
        }
      }
      queue.splice(ins, 0, pid);
    }

    const depths = new Uint8Array(n);
    let maxDepth = 0;
    const stack: Array<[number, number]> = [[queue[0]!, 0]];
    while (stack.length > 0) {
      const [id, d] = stack.pop()!;
      const node = nodes[id]!;
      if (node.sym >= 0) {
        depths[node.sym] = d;
        if (d > maxDepth) maxDepth = d;
      } else {
        stack.push([node.left, d + 1]);
        stack.push([node.right, d + 1]);
      }
    }

    if (maxDepth <= maxBits) return depths;
    floor *= 2;
  }
  return lengths;
}

function buildCanonicalCodes(lengths: Uint8Array): Uint16Array {
  const maxLen = 15;
  const blCount = new Uint16Array(maxLen + 1);
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i]! > 0) blCount[lengths[i]!]++;
  }
  const nextCode = new Uint16Array(maxLen + 1);
  let code = 0;
  for (let bits = 1; bits <= maxLen; bits++) {
    code = (code + blCount[bits - 1]!) << 1;
    nextCode[bits] = code;
  }
  const codes = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i]!;
    if (len > 0) {
      const c = nextCode[len]!;
      nextCode[len] = c + 1;
      // Bit-reverse for Deflate LSB-first stream
      let rev = 0;
      for (let b = 0; b < len; b++) {
        rev = (rev << 1) | ((c >> b) & 1);
      }
      codes[i] = rev;
    }
  }
  return codes;
}

class BitWriter {
  private buf: number[] = [];
  private acc = 0;
  private bits = 0;

  writeBits(val: number, count: number): void {
    this.acc |= val << this.bits;
    this.bits += count;
    while (this.bits >= 8) {
      this.buf.push(this.acc & 0xff);
      this.acc >>>= 8;
      this.bits -= 8;
    }
  }

  appendFrom(other: BitWriter): void {
    // Not used; we pass shared BitWriter directly to encodeOptimalBlock
  }

  finish(): Uint8Array {
    if (this.bits > 0) {
      this.buf.push(this.acc & 0xff);
      this.acc = 0;
      this.bits = 0;
    }
    return Uint8Array.from(this.buf);
  }
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

interface Token {
  lit: number;
  len: number;
  dist: number;
}

/**
 * Optimal-parsing Deflate for a single block (up to 64 KB) using
 * 2-pass dynamic programming over hash-chain LZ77 matches.
 */
function encodeOptimalBlock(
  data: Uint8Array,
  start: number,
  end: number,
  isFinal: boolean,
  iterations: number,
  bw: BitWriter,
): void {
  const blockLen = end - start;
  const head = new Int32Array(32768).fill(-1);
  const prev = new Int32Array(end).fill(-1);

  // Pre-seed hash chain from window before `start`
  const winStart = Math.max(0, start - 32768);
  for (let i = winStart; i + 2 < end; i++) {
    const h = ((data[i]! << 10) ^ (data[i + 1]! << 5) ^ data[i + 2]!) & 0x7fff;
    prev[i] = head[h]!;
    head[h] = i;
  }

  // Precompute best matches per position (greedy/DP candidates)
  const maxDists = new Int32Array(blockLen);
  const maxLens = new Uint16Array(blockLen);

  for (let p = 0; p < blockLen; p++) {
    const pos = start + p;
    if (pos + 2 >= end) continue;
    const h = ((data[pos]! << 10) ^ (data[pos + 1]! << 5) ^ data[pos + 2]!) & 0x7fff;
    let cur = prev[pos]!;
    let bestLen = 0;
    let bestDist = 0;
    let chain = 0;
    const maxMatch = Math.min(258, end - pos);

    while (cur >= 0 && pos - cur <= 32768 && chain < 16) {
      if (data[cur + bestLen]! === data[pos + bestLen]! && data[cur]! === data[pos]! && data[cur + 1]! === data[pos + 1]!) {
        let len = 2;
        while (len < maxMatch && data[cur + len]! === data[pos + len]!) len++;
        if (len >= 3 && len > bestLen) {
          bestLen = len;
          bestDist = pos - cur;
          if (len === maxMatch) break;
        }
      }
      cur = prev[cur]!;
      chain++;
    }
    maxLens[p] = bestLen;
    maxDists[p] = bestDist;
  }

  // Initial uniform/greedy cost model
  let llLengths = new Uint8Array(286).fill(8);
  let dLengths = new Uint8Array(30).fill(5);
  let bestTokens: Token[] = [];

  for (let iter = 0; iter < iterations; iter++) {
    const cost = new Float64Array(blockLen + 1).fill(1e15);
    const choiceLen = new Uint16Array(blockLen + 1);
    const choiceDist = new Uint16Array(blockLen + 1);
    cost[0] = 0;

    for (let p = 0; p < blockLen; p++) {
      const c0 = cost[p]!;
      if (c0 >= 1e14) continue;

      // Literal step
      const litCost = c0 + (llLengths[data[start + p]!]! || 8);
      if (litCost < cost[p + 1]!) {
        cost[p + 1] = litCost;
        choiceLen[p + 1] = 1;
        choiceDist[p + 1] = 0;
      }

      // Match step (test key lengths: 3, 4, ..., bestLen)
      const ml = maxLens[p]!;
      const md = maxDists[p]!;
      if (ml >= 3 && md >= 1) {
        const dc = distToCode(md);
        const dBits = (dLengths[dc]! || 5) + DIST_EXTRA[dc]!;
        const step = ml > 32 ? 2 : 1;
        for (let l = 3; l <= ml; l += step) {
          const lc = lengthToCode(l);
          const mCost = c0 + (llLengths[lc]! || 8) + LENGTH_EXTRA[lc - 257]! + dBits;
          if (mCost < cost[p + l]!) {
            cost[p + l] = mCost;
            choiceLen[p + l] = l;
            choiceDist[p + l] = md;
          }
        }
        if (ml > 32 && (ml - 3) % step !== 0) {
          const lc = lengthToCode(ml);
          const mCost = c0 + (llLengths[lc]! || 8) + LENGTH_EXTRA[lc - 257]! + dBits;
          if (mCost < cost[p + ml]!) {
            cost[p + ml] = mCost;
            choiceLen[p + ml] = ml;
            choiceDist[p + ml] = md;
          }
        }
      }
    }

    // Reconstruct tokens backwards
    const tokens: Token[] = [];
    let cur = blockLen;
    while (cur > 0) {
      const l = choiceLen[cur]!;
      const d = choiceDist[cur]!;
      if (d === 0) {
        tokens.push({ lit: data[start + cur - 1]!, len: 1, dist: 0 });
        cur -= 1;
      } else {
        tokens.push({ lit: 0, len: l, dist: d });
        cur -= l;
      }
    }
    tokens.reverse();
    bestTokens = tokens;

    // Update symbol frequencies for next DP pass
    const llFreq = new Uint32Array(286);
    const dFreq = new Uint32Array(30);
    for (const t of tokens) {
      if (t.dist === 0) {
        llFreq[t.lit]++;
      } else {
        llFreq[lengthToCode(t.len)]++;
        dFreq[distToCode(t.dist)]++;
      }
    }
    llFreq[256] = 1; // End of block
    let anyDist = false;
    for (let i = 0; i < 30; i++) if (dFreq[i]! > 0) anyDist = true;
    if (!anyDist) dFreq[0] = 1;

    llLengths = buildCodeLengths(llFreq, 15);
    dLengths = buildCodeLengths(dFreq, 15);
  }

  // Emit RFC 1951 Dynamic Huffman block
  const llCodes = buildCanonicalCodes(llLengths);
  const dCodes = buildCanonicalCodes(dLengths);

  let hlit = 286;
  while (hlit > 257 && llLengths[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && dLengths[hdist - 1] === 0) hdist--;

  const combinedLen = new Uint8Array(hlit + hdist);
  combinedLen.set(llLengths.subarray(0, hlit), 0);
  combinedLen.set(dLengths.subarray(0, hdist), hlit);

  // RLE encode code lengths
  const clSyms: number[] = [];
  const clExtra: number[] = [];
  const clExtraBits: number[] = [];
  const clFreq = new Uint32Array(19);

  for (let i = 0; i < combinedLen.length; ) {
    const val = combinedLen[i]!;
    let run = 1;
    while (i + run < combinedLen.length && combinedLen[i + run] === val) run++;

    if (val === 0) {
      while (run > 0) {
        if (run >= 11) {
          const take = Math.min(138, run);
          clSyms.push(18);
          clExtra.push(take - 11);
          clExtraBits.push(7);
          clFreq[18]++;
          run -= take;
        } else if (run >= 3) {
          const take = Math.min(10, run);
          clSyms.push(17);
          clExtra.push(take - 3);
          clExtraBits.push(3);
          clFreq[17]++;
          run -= take;
        } else {
          clSyms.push(0);
          clExtra.push(0);
          clExtraBits.push(0);
          clFreq[0]++;
          run--;
        }
      }
      i += combinedLen.length - i > 0 ? 1 : 0;
      // advance i by original run
      let adv = 1;
      while (i - 1 + adv < combinedLen.length && combinedLen[i - 1 + adv] === 0) adv++;
      i = i - 1 + adv;
    } else {
      clSyms.push(val);
      clExtra.push(0);
      clExtraBits.push(0);
      clFreq[val]++;
      run--;
      let consumed = 1;
      while (run >= 3) {
        const take = Math.min(6, run);
        clSyms.push(16);
        clExtra.push(take - 3);
        clExtraBits.push(2);
        clFreq[16]++;
        run -= take;
        consumed += take;
      }
      while (run > 0) {
        clSyms.push(val);
        clExtra.push(0);
        clExtraBits.push(0);
        clFreq[val]++;
        run--;
        consumed++;
      }
      i += consumed;
    }
  }

  const clLengths = buildCodeLengths(clFreq, 7);
  const clCodes = buildCanonicalCodes(clLengths);
  let hclen = 19;
  while (hclen > 4 && clLengths[CL_ORDER[hclen - 1]!] === 0) hclen--;

  bw.writeBits(isFinal ? 1 : 0, 1);
  bw.writeBits(2, 2); // Dynamic Huffman
  bw.writeBits(hlit - 257, 5);
  bw.writeBits(hdist - 1, 5);
  bw.writeBits(hclen - 4, 4);

  for (let i = 0; i < hclen; i++) {
    bw.writeBits(clLengths[CL_ORDER[i]!]!, 3);
  }
  for (let i = 0; i < clSyms.length; i++) {
    const s = clSyms[i]!;
    bw.writeBits(clCodes[s]!, clLengths[s]!);
    if (clExtraBits[i]! > 0) {
      bw.writeBits(clExtra[i]!, clExtraBits[i]!);
    }
  }

  for (const t of bestTokens) {
    if (t.dist === 0) {
      bw.writeBits(llCodes[t.lit]!, llLengths[t.lit]!);
    } else {
      const lc = lengthToCode(t.len);
      bw.writeBits(llCodes[lc]!, llLengths[lc]!);
      const lExt = LENGTH_EXTRA[lc - 257]!;
      if (lExt > 0) bw.writeBits(t.len - LENGTH_BASE[lc - 257]!, lExt);

      const dc = distToCode(t.dist);
      bw.writeBits(dCodes[dc]!, dLengths[dc]!);
      const dExt = DIST_EXTRA[dc]!;
      if (dExt > 0) bw.writeBits(t.dist - DIST_BASE[dc]!, dExt);
    }
  }
  bw.writeBits(llCodes[256]!, llLengths[256]!);
}

/**
 * Compress a filtered PNG payload using multi-block 64 KB optimal-parsing Deflate,
 * comparing against zlib level 9 (both Z_DEFAULT_STRATEGY and Z_FILTERED) and picking the smallest.
 */
export function optimalZlibCompress(rawFiltered: Uint8Array, iterations = 2): Uint8Array {
  const zlibDefault = deflateSync(rawFiltered, { level: 9, windowBits: 15, memLevel: 9 });
  const zlibFiltered = deflateSync(rawFiltered, {
    level: 9,
    windowBits: 15,
    memLevel: 9,
    strategy: constants.Z_FILTERED,
  });
  const zlibBest = zlibFiltered.length < zlibDefault.length ? zlibFiltered : zlibDefault;

  // Run multi-block optimal-parsing Deflate up to 950 KB with safe speed margin under 60s
  if (rawFiltered.length > 950_000) {
    return zlibBest;
  }
  const iters = rawFiltered.length > 400_000 ? 1 : iterations;

  try {
    const bw = new BitWriter();
    const blockSize = 65_536;
    for (let start = 0; start < rawFiltered.length; start += blockSize) {
      const end = Math.min(rawFiltered.length, start + blockSize);
      const isFinal = end === rawFiltered.length;
      encodeOptimalBlock(rawFiltered, start, end, isFinal, iters, bw);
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
    // Safe fallback to zlibBest
  }
  return zlibBest;
}
