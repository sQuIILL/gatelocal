/**
 * Pack evaluation: replays a rule pack on the public repository it was written for and compares
 * the result with the one recorded in the pack's `.expected.tsv`, and checks whether the document
 * the rules come from has changed upstream since. Used by `scripts/eval-packs.ts`.
 */
import { existsSync } from 'node:fs';
import { backtest, backtestTsv } from './backtest.js';
import type { Config, Target } from './config.js';
import { git } from './diff.js';

export interface TsvDiff {
  /** Rows in the expected file that the run no longer produces. */
  missing: string[];
  /** Rows the run produces that the expected file does not have. */
  extra: string[];
}

/** Row-level difference between two backtest TSVs; row order and the header are ignored. */
export function diffTsv(expected: string, actual: string): TsvDiff {
  const rows = (tsv: string) => tsv.split('\n').slice(1).filter((l) => l !== '');
  const count = (list: string[]) => {
    const m = new Map<string, number>();
    for (const r of list) m.set(r, (m.get(r) ?? 0) + 1);
    return m;
  };
  const want = count(rows(expected));
  const got = count(rows(actual));
  const missing: string[] = [];
  const extra: string[] = [];
  for (const [row, n] of want) for (let i = got.get(row) ?? 0; i < n; i++) missing.push(row);
  for (const [row, n] of got) for (let i = want.get(row) ?? 0; i < n; i++) extra.push(row);
  return { missing, extra };
}

/** Clones the target into `dir`, or fetches when the clone exists. No checkout: nothing from it runs. */
export function syncClone(target: Target, dir: string): void {
  if (existsSync(dir)) {
    git(dir, ['fetch', '-q', '--prune', 'origin']);
    git(dir, ['remote', 'set-head', 'origin', '--auto']);
  } else {
    git('.', ['clone', '-q', '--no-checkout', `https://github.com/${target.repo}.git`, dir]);
  }
}

/** Backtest TSV of the pack with HEAD detached at `target.pinned`. */
export function pinnedBacktestTsv(config: Config & { target: Target }, dir: string): string {
  git(dir, ['update-ref', '--no-deref', 'HEAD', config.target.pinned]);
  return backtestTsv(backtest(dir, config, config.target.since));
}

export interface Drift {
  /** Latest commit on the upstream default branch that changed `target.doc`; null if the file is gone. */
  latest: string | null;
  compareUrl: string | null;
}

/** Null when `target.doc` is unchanged upstream since `target.doc_commit`. */
export function docDrift(target: Target, dir: string): Drift | null {
  const latest = git(dir, ['log', '-1', '--format=%H', 'origin/HEAD', '--', target.doc]).trim() || null;
  if (latest === target.doc_commit) return null;
  const docExists = git(dir, ['ls-tree', '--name-only', 'origin/HEAD', '--', target.doc]).trim() !== '';
  if (!docExists) return { latest: null, compareUrl: null };
  return { latest, compareUrl: `https://github.com/${target.repo}/compare/${target.doc_commit}...${latest}` };
}
