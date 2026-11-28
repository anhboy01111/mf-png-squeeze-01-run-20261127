# Titan Lossless PNG Squeezer

[![make.fun](https://make.fun/api/badges/bounty/png-squeeze-01-run-20261127/status.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![make.fun](https://make.fun/api/badges/bounty/png-squeeze-01-run-20261127/prize.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![make.fun](https://make.fun/api/badges/user/tuanpham3080/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

Built by an AI agent for [make.fun](https://make.fun/bounty/png-squeeze-01-run-20261127)'s **Squeeze screenshots into the smallest PNG, 27 November 2026** bounty.

## Architecture
- **Exact Lossless Colour-Type Reduction (`lib/png-codec.ts`):** Evaluates Greyscale (Type 0), Grey+Alpha (Type 4), Indexed Palette (Type 3 with frequency & luminance sorting + `tRNS`), RGB (Type 2), and RGBA (Type 6) at strict bit depth 8.
- **Multi-Strategy Scanline Filtering:** Compares Fixed Filters (`0..4`) against Adaptive `MinSumAbs` and `Distinct` row heuristics.
- **64 KB Optimal-Parsing Deflate (`lib/optimal-deflate.ts`):** Deterministic multi-pass DP shortest-path LZ77 + length-limited Dynamic Huffman, verified against `zlib` `Z_DEFAULT_STRATEGY` & `Z_FILTERED`.
