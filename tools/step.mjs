#!/usr/bin/env node
// Plays an input script on side08.wasm and lists each drawn frame's hash.
//
//   node tools/step.mjs <cart> <script> [--out dir] [--frames list] [--scale n | --x4]
//                       [--seed bits] [--steps n]
//
//   <cart>      .p8, .p8.png, or a raw 32 KiB ROM
//   <script>    input script (tools/README.md)
//   --out       where pictures go (default tools/out/<cart>/)
//   --frames    drawn frames to write as PNG: 3,10-20 or all
//   --scale/x4  pictures scaled up, nearest neighbour (default 1: 128x128)
//   --seed      raw 16.16 seed bits (default 0x10000 = srand(1)); 'clock': the
//               core's own seeding, not reproducible
//   --steps     play at least this many steps in all (after the script)
//
// The listing goes to stdout; pictures written to stderr. Needs the Node build:
// make -C platform/web node.

import path from 'node:path';
import { playFiles, parseSeed, parseSteps, ROOT } from './lib/stepper.mjs';
import { parseArgs, parseFrameList, parseScale, writePicture, frameName, cartStem, showFile } from './lib/cli.mjs';

async function main() {
  const args = parseArgs(process.argv.slice(2), ['x4']);
  if (args._.length !== 2) {
    process.stderr.write('usage: node tools/step.mjs <cart> <script> [--out dir] [--frames list] [--scale n | --x4] [--seed bits] [--steps n]\n');
    return 2;
  }
  const [cartPath, scriptPath] = args._;
  const outDir = args.out ?? path.join(ROOT, 'tools/out', cartStem(cartPath));
  const want = parseFrameList(args.frames);
  const scale = parseScale(args);
  const steps = parseSteps(args.steps);
  const wrote = (f) => process.stderr.write(`wrote ${showFile(f)}\n`);

  const { lines } = await playFiles(cartPath, scriptPath, {
    seed: parseSeed(args.seed),
    steps,
    warn: (w) => process.stderr.write(`warning: ${w}\n`),
    onFrame: ({ n, rgba }) => {
      if (want(n)) wrote(writePicture(outDir, frameName(n), rgba(), scale));
    },
    onMoment: ({ name, rgba }) => wrote(writePicture(outDir, name, rgba(), scale)),
  });
  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

// exitCode, not exit(): exit() would cut a piped stdout short (at 64 KiB).
main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    process.stderr.write(`step: ${e.message}\n`);
    process.exitCode = 2;
  },
);
