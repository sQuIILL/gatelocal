/**
 * Baseline: the line-level findings that already exist in a tree, so `check --baseline` reports
 * only new ones. An entry is a rule, a path and the finding's detail (the offending line or
 * import), with no line number, so moving or re-adding a known line elsewhere in the same file
 * does not count as new.
 *
 * Only line-level findings are recorded. A file-level rule (a forbidden path, a missing companion)
 * is about the change itself: a tracked `data/x.db` in the tree must not excuse staging it again.
 */
import { readFileSync } from 'node:fs';
import type { Config } from './config.js';
import { treeChanges } from './diff.js';
import { matcher } from './rules/types.js';
import { runRules, type Violation } from './rules/index.js';

export interface BaselineEntry {
  rule: string;
  path: string;
  detail: string;
}

export interface Baseline {
  version: 1;
  /** Commit the baseline was recorded at. */
  ref: string;
  entries: BaselineEntry[];
}

const key = (e: BaselineEntry) => `${e.rule}\0${e.path}\0${e.detail}`;

/** Line-level findings of every rule over the whole tree at `ref`. */
export function buildBaseline(repo: string, config: Config, ref = 'HEAD'): Baseline {
  const inAnyRule = matcher(config.rules.flatMap((r) => r.files));
  const changes = treeChanges(repo, ref, inAnyRule);
  const seen = new Map<string, BaselineEntry>();
  for (const v of runRules(config, changes)) {
    if (v.line === null) continue;
    const entry = { rule: v.rule, path: v.path, detail: v.detail };
    seen.set(key(entry), entry);
  }
  const entries = [...seen.values()].sort(
    (a, b) => a.rule.localeCompare(b.rule) || a.path.localeCompare(b.path) || a.detail.localeCompare(b.detail)
  );
  return { version: 1, ref: changes.ref, entries };
}

export function formatBaseline(baseline: Baseline): string {
  return `${JSON.stringify(baseline, null, 2)}\n`;
}

/** Reads a baseline file; anything but the expected shape throws. */
export function loadBaseline(path: string): Baseline {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${path}: not a readable baseline: ${(error as Error).message}`);
  }
  const bad = (problem: string): never => {
    throw new Error(`${path}: ${problem}`);
  };
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) bad('must be a JSON object');
  const d = doc as Record<string, unknown>;
  for (const k of Object.keys(d)) if (!['version', 'ref', 'entries'].includes(k)) bad(`unknown key "${k}"`);
  if (d.version !== 1) bad('"version" must be 1');
  if (typeof d.ref !== 'string') bad('"ref" must be a string');
  if (!Array.isArray(d.entries)) bad('"entries" must be a list');
  const entries = (d.entries as unknown[]).map((e, i) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) bad(`entries[${i}] must be an object`);
    const r = e as Record<string, unknown>;
    for (const k of Object.keys(r)) if (!['rule', 'path', 'detail'].includes(k)) bad(`entries[${i}]: unknown key "${k}"`);
    if (typeof r.rule !== 'string' || typeof r.path !== 'string' || typeof r.detail !== 'string') {
      bad(`entries[${i}] needs string "rule", "path" and "detail"`);
    }
    return { rule: r.rule as string, path: r.path as string, detail: r.detail as string };
  });
  return { version: 1, ref: d.ref as string, entries };
}

/** Splits findings into new ones and ones the baseline already lists. */
export function applyBaseline(findings: Violation[], baseline: Baseline): { kept: Violation[]; known: Violation[] } {
  const known = new Set(baseline.entries.map(key));
  const kept: Violation[] = [];
  const old: Violation[] = [];
  for (const v of findings) (v.line !== null && known.has(key(v)) ? old : kept).push(v);
  return { kept, known: old };
}
