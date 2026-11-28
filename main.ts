// Titan Lossless PNG Squeezer Entrypoint (Node 22, zero dependencies)
// Authored fresh for png-squeeze-01-run-20261127 by @tuanpham3080

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePngRgba, squeezePng } from './lib/png-codec.ts';

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputRoot = arg('input', process.env.MAKEFUN_INPUT_DIR ?? '/input');
const outputRoot = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

if (!existsSync(inputRoot)) {
  process.stderr.write(`missing input directory: ${inputRoot}\n`);
  process.exit(1);
}

mkdirSync(outputRoot, { recursive: true });

const instances = readdirSync(inputRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

for (const id of instances) {
  const srcPath = join(inputRoot, id, 'image.png');
  if (!existsSync(srcPath)) continue;

  const rawPng = readFileSync(srcPath);
  const decoded = decodePngRgba(rawPng);
  const squeezed = squeezePng(decoded);

  const outDir = join(outputRoot, id);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'image.png'), squeezed);
}
