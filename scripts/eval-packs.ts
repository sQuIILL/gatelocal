#!/usr/bin/env -S npx tsx
/**
 * Evaluates the rule packs in packs/ against the public repositories they were written for.
 *
 *   tsx scripts/eval-packs.ts [--cache DIR] [--update] [--drift] [pack.yml ...]
 *
 * Default: replays each pack with HEAD pinned at `target.pinned` and compares the result with
 * packs/<name>.expected.tsv. A difference means GateLocal's behaviour changed. --update rewrites
 * the expected files instead (review the diff before committing it).
 * --drift: reports packs whose source document changed upstream since `target.doc_commit`,
 * meaning the rules need a human re-read.
 *
 * Unlike the gatelocal CLI this script uses the network: it clones or fetches each target
 * repository from GitHub into the cache directory. Nothing from a clone is checked out or run.
 * Exit 1 on a difference or drift, 2 on an error.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Config, Target } from '../src/config.js';
import { loadCheckedConfig } from '../src/ruletests.js';
import { diffTsv, docDrift, pinnedBacktestTsv, syncClone } from '../src/eval.js';

// git --since is read in the local time zone; pin it so local and CI runs give the same rows.
process.env.TZ = 'UTC';

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      cache: { type: 'string', default: '.eval-cache' },
      update: { type: 'boolean', default: false },
      drift: { type: 'boolean', default: false },
    },
  });
  const packDir = resolve('packs');
  const packs = positionals.length > 0
    ? positionals.map((p) => resolve(p))
    : readdirSync(packDir).filter((f) => f.endsWith('.yml')).sort().map((f) => join(packDir, f));
  let failed = false;
  for (const path of packs) {
    const name = basename(path, '.yml');
    const config = loadCheckedConfig(path);
    if (!config.target) {
      console.log(`${name}: no target, skipped`);
      continue;
    }
    const pack = config as Config & { target: Target };
    const dir = resolve(values.cache, pack.target.repo.replace('/', '__'));
    syncClone(pack.target, dir);
    if (values.drift) {
      const drift = docDrift(pack.target, dir);
      if (!drift) console.log(`${name}: ${pack.target.doc} unchanged since ${pack.target.doc_commit.slice(0, 7)}`);
      else {
        failed = true;
        console.log(drift.latest === null
          ? `${name}: DRIFT ${pack.target.doc} no longer exists upstream`
          : `${name}: DRIFT ${pack.target.doc} changed upstream, re-read the rules: ${drift.compareUrl}`);
      }
      continue;
    }
    const expectedPath = join(packDir, `${name}.expected.tsv`);
    const actual = pinnedBacktestTsv(pack, dir);
    if (values.update) {
      writeFileSync(expectedPath, actual);
      console.log(`${name}: wrote ${expectedPath}`);
      continue;
    }
    let expected: string;
    try {
      expected = readFileSync(expectedPath, 'utf8');
    } catch {
      throw new Error(`${name}: missing ${expectedPath}; record it with --update`);
    }
    const { missing, extra } = diffTsv(expected, actual);
    if (missing.length === 0 && extra.length === 0) {
      console.log(`${name}: matches expected (${actual.split('\n').length - 2} row(s))`);
      continue;
    }
    failed = true;
    console.log(`${name}: DIFFERS from expected`);
    for (const row of missing) console.log(`  - ${row}`);
    for (const row of extra) console.log(`  + ${row}`);
  }
  return failed ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`eval-packs: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
