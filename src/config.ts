/**
 * Rule file (`gatelocal.yml`) loading and strict validation.
 * Unknown keys, unknown rule kinds, bad regexes and duplicate ids throw: a rule that silently
 * does nothing would look like a passing check.
 */
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { ChangeStatus } from './diff.js';

export const RULE_KINDS = [
  'forbid-import',
  'forbid-added-pattern',
  'forbid-staged-path',
  'require-companion',
  'require-alongside',
] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/**
 * What a finding does. `enforce` fails `check` (unless --report-only), `warn` is shown but does
 * not fail it, `shadow` is only logged, to measure a rule before anyone sees it.
 * Ordered from weakest to strongest: `weaken` reports a move to the left.
 */
export const LEVELS = ['shadow', 'warn', 'enforce'] as const;
export type Level = (typeof LEVELS)[number];

export const CHANGE_STATUSES: readonly ChangeStatus[] = ['added', 'modified', 'deleted', 'renamed', 'copied', 'type_changed'];

/** One file of a rule test: the file after the change and the lines the change adds. */
export interface RuleTestFile {
  path: string;
  status: ChangeStatus;
  /** Lines the change adds, in order; their line numbers come from `content`. */
  add: string[];
  /** The whole file after the change. Defaults to the added lines. Null for a deleted file. */
  content: string | null;
}

/** A small change set the rule must flag (`fail`) or leave alone (`pass`). */
export interface RuleTest {
  expect: 'pass' | 'fail';
  files: RuleTestFile[];
}

/** A cited line range in a document, from `source` or `prose`: `AGENTS.md:12` or `AGENTS.md:12-14`. */
export interface Citation {
  doc: string;
  from: number;
  to: number;
}

interface RuleBase {
  id: string;
  message: string;
  /** Where the repository states this rule, e.g. `AGENTS.md:20`. */
  source: string;
  /** Files the rule applies to (globs, repo-relative). */
  files: string[];
  /** Files exempt from the rule (globs). */
  allow: string[];
  level: Level;
  /** Examples the rule must get right; checked every time the rule file is loaded. */
  tests: RuleTest[];
  /** Why the rule was last made weaker; `weaken` accepts a weakening when this changed with it. */
  reason?: string;
}

export interface ForbidImportRule extends RuleBase {
  kind: 'forbid-import';
  /** Repo paths that relative imports must not resolve to (globs). */
  targets: string[];
  /** Bare or aliased module specifiers that must not be imported (globs on the specifier). */
  modules: string[];
  /** Resolved targets that stay allowed even when `targets` matches. */
  allow_targets: string[];
  /** Skip `import type` / `export type` and imports whose names are all `type`: they vanish at runtime. */
  ignore_type_only: boolean;
  /**
   * Also flag an added import of an allowed module that itself reaches a forbidden target or
   * module through relative imports at the change's ref (e.g. feature → helper → other feature).
   */
  transitive: boolean;
}

export interface ForbidAddedPatternRule extends RuleBase {
  kind: 'forbid-added-pattern';
  pattern: RegExp;
}

export interface ForbidStagedPathRule extends RuleBase {
  kind: 'forbid-staged-path';
  /** Change statuses that count as a violation; by default every status except `deleted`. */
  on: ChangeStatus[];
}

export interface RequireCompanionRule extends RuleBase {
  kind: 'require-companion';
  /** Each glob must match at least one other changed file. `{stem}` = changed file name without extension. */
  companions: string[];
}

export interface RequireAlongsideRule extends RuleBase {
  kind: 'require-alongside';
  /** Applies when an added line matches this. */
  when: RegExp;
  /** The file after the change must then match this. */
  require: RegExp;
}

export type Rule =
  | ForbidImportRule
  | ForbidAddedPatternRule
  | ForbidStagedPathRule
  | RequireCompanionRule
  | RequireAlongsideRule;

/**
 * The public repository a rule pack was written for. Only pack evaluation uses it
 * (`scripts/eval-packs.ts`); `check` and `backtest` ignore it.
 */
export interface Target {
  /** GitHub `owner/name`. */
  repo: string;
  /** File the rules were written from, e.g. `AGENTS.md`. */
  doc: string;
  /** Last commit that changed `doc` when the rules were written (full hash). */
  doc_commit: string;
  /** First day the backtest covers (YYYY-MM-DD), usually the day the rules appeared in `doc`. */
  since: string;
  /** Commit the expected backtest results were recorded at (full hash). */
  pinned: string;
}

export interface Config {
  version: 1;
  rules: Rule[];
  /** Document lines a person decided to leave as prose; `coverage` does not list them as uncovered. */
  prose: Citation[];
  target?: Target;
}

const BASE_KEYS = ['id', 'kind', 'message', 'source', 'files', 'allow', 'level', 'tests', 'reason'];
const KIND_KEYS: Record<RuleKind, string[]> = {
  'forbid-import': ['targets', 'modules', 'allow_targets', 'ignore_type_only', 'transitive'],
  'forbid-added-pattern': ['pattern', 'flags'],
  'forbid-staged-path': ['on'],
  'require-companion': ['companions'],
  'require-alongside': ['when', 'require', 'flags'],
};

export class ConfigError extends Error {}

type Raw = Record<string, unknown>;

function fail(where: string, problem: string): never {
  throw new ConfigError(`${where}: ${problem}`);
}

function str(raw: Raw, key: string, where: string): string {
  const v = raw[key];
  if (typeof v !== 'string' || v.trim() === '') fail(where, `"${key}" must be a non-empty string`);
  return v;
}

function globs(raw: Raw, key: string, where: string, fallback: string[] | null): string[] {
  const v = raw[key];
  if (v === undefined) {
    if (fallback === null) fail(where, `"${key}" is required`);
    return fallback;
  }
  if (!Array.isArray(v) || v.some((g) => typeof g !== 'string' || g.trim() === '')) {
    fail(where, `"${key}" must be a list of non-empty strings`);
  }
  return v as string[];
}

function regex(raw: Raw, key: string, where: string): RegExp {
  const source = str(raw, key, where);
  const flags = raw.flags === undefined ? '' : str(raw, 'flags', where);
  if (/g|y/.test(flags)) fail(where, '"flags" must not contain g or y');
  try {
    return new RegExp(source, flags);
  } catch (error) {
    return fail(where, `"${key}" is not a valid regex: ${(error as Error).message}`);
  }
}

function bool(raw: Raw, key: string, where: string): boolean {
  const v = raw[key];
  if (v === undefined) return false;
  if (typeof v !== 'boolean') fail(where, `"${key}" must be true or false`);
  return v;
}

function oneOf<T extends string>(raw: Raw, key: string, where: string, values: readonly T[], fallback: T): T {
  const v = raw[key];
  if (v === undefined) return fallback;
  if (typeof v !== 'string' || !values.includes(v as T)) fail(where, `"${key}" must be one of ${values.join(', ')}`);
  return v as T;
}

/** `doc:line` or `doc:from-to`; several separated by commas. Throws on anything else. */
export function parseCitations(text: string, where: string): Citation[] {
  return text.split(',').map((part) => {
    const m = /^\s*(\S(?:.*\S)?):(\d+)(?:-(\d+))?\s*$/.exec(part);
    if (!m) fail(where, `"${part.trim()}" is not a citation like AGENTS.md:12 or AGENTS.md:12-14`);
    const from = Number(m[2]);
    const to = m[3] === undefined ? from : Number(m[3]);
    if (from < 1 || to < from) fail(where, `"${part.trim()}" has an empty or reversed line range`);
    return { doc: m[1], from, to };
  });
}

const TEST_KEYS = ['expect', 'files'];
const TEST_FILE_KEYS = ['path', 'status', 'add', 'content'];

function parseTestFile(raw: unknown, where: string): RuleTestFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(where, 'must be a mapping');
  const r = raw as Raw;
  for (const key of Object.keys(r)) if (!TEST_FILE_KEYS.includes(key)) fail(where, `unknown key "${key}"`);
  const path = str(r, 'path', where);
  const status = oneOf(r, 'status', where, CHANGE_STATUSES, 'added');
  const add = r.add === undefined ? [] : r.add;
  if (!Array.isArray(add) || add.some((l) => typeof l !== 'string')) fail(where, '"add" must be a list of strings');
  if (status === 'deleted') {
    if (add.length > 0 || r.content !== undefined) fail(where, 'a deleted file has no "add" or "content"');
    return { path, status, add: [], content: null };
  }
  if (r.content !== undefined && typeof r.content !== 'string') fail(where, '"content" must be a string');
  const content = typeof r.content === 'string' ? r.content : add.map((l) => `${l}\n`).join('');
  return { path, status, add: add as string[], content };
}

function parseTests(raw: unknown, where: string): RuleTest[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(where, '"tests" must be a list');
  return raw.map((t, i) => {
    const at = `${where} tests[${i}]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) fail(at, 'must be a mapping');
    const r = t as Raw;
    for (const key of Object.keys(r)) if (!TEST_KEYS.includes(key)) fail(at, `unknown key "${key}"`);
    const expect = oneOf(r, 'expect', at, ['pass', 'fail'] as const, 'fail');
    if (r.expect === undefined) fail(at, '"expect" is required (pass or fail)');
    if (!Array.isArray(r.files) || r.files.length === 0) fail(at, '"files" must be a non-empty list');
    const files = r.files.map((f, j) => parseTestFile(f, `${at} files[${j}]`));
    return { expect, files };
  });
}

function parseRule(raw: unknown, index: number): Rule {
  const where = `rules[${index}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(where, 'must be a mapping');
  const r = raw as Raw;
  const kind = str(r, 'kind', where) as RuleKind;
  if (!RULE_KINDS.includes(kind)) fail(where, `unknown kind "${kind}" (known: ${RULE_KINDS.join(', ')})`);
  const id = str(r, 'id', where);
  const at = `${where} (${id})`;
  const allowed = new Set([...BASE_KEYS, ...KIND_KEYS[kind]]);
  for (const key of Object.keys(r)) {
    if (!allowed.has(key)) fail(at, `unknown key "${key}" for kind ${kind}`);
  }
  const source = str(r, 'source', at);
  const base = {
    id,
    message: str(r, 'message', at),
    source,
    allow: globs(r, 'allow', at, []),
    level: oneOf(r, 'level', at, LEVELS, 'enforce'),
    tests: parseTests(r.tests, at),
    ...(r.reason === undefined ? {} : { reason: str(r, 'reason', at) }),
  };
  switch (kind) {
    case 'forbid-import': {
      const targets = globs(r, 'targets', at, []);
      const modules = globs(r, 'modules', at, []);
      if (targets.length === 0 && modules.length === 0) fail(at, 'needs "targets" or "modules"');
      return {
        ...base,
        kind,
        files: globs(r, 'files', at, null),
        targets,
        modules,
        allow_targets: globs(r, 'allow_targets', at, []),
        ignore_type_only: bool(r, 'ignore_type_only', at),
        transitive: bool(r, 'transitive', at),
      };
    }
    case 'forbid-added-pattern':
      return { ...base, kind, files: globs(r, 'files', at, null), pattern: regex(r, 'pattern', at) };
    case 'forbid-staged-path': {
      const on = r.on === undefined ? CHANGE_STATUSES.filter((st) => st !== 'deleted') : globs(r, 'on', at, null);
      const unknown = on.filter((st) => !CHANGE_STATUSES.includes(st as ChangeStatus));
      if (unknown.length > 0) fail(at, `"on" has unknown status ${unknown.join(', ')} (known: ${CHANGE_STATUSES.join(', ')})`);
      if (on.length === 0) fail(at, '"on" must not be empty');
      return { ...base, kind, files: globs(r, 'files', at, null), on: on as ChangeStatus[] };
    }
    case 'require-companion':
      return { ...base, kind, files: globs(r, 'files', at, null), companions: globs(r, 'companions', at, null) };
    case 'require-alongside':
      return {
        ...base,
        kind,
        files: globs(r, 'files', at, null),
        when: regex(r, 'when', at),
        require: regex(r, 'require', at),
      };
  }
}

const TARGET_FORMATS: Record<keyof Target, [RegExp, string]> = {
  repo: [/^[\w.-]+\/[\w.-]+$/, 'GitHub owner/name'],
  doc: [/^[^\s].*$/, 'a repo-relative path'],
  doc_commit: [/^[0-9a-f]{40}$/, 'a full 40-character commit hash'],
  since: [/^\d{4}-\d{2}-\d{2}$/, 'a YYYY-MM-DD date'],
  pinned: [/^[0-9a-f]{40}$/, 'a full 40-character commit hash'],
};

function parseTarget(raw: unknown, origin: string): Target {
  const where = `${origin}: target`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(where, 'must be a mapping');
  const r = raw as Raw;
  const keys = Object.keys(TARGET_FORMATS) as Array<keyof Target>;
  for (const key of Object.keys(r)) {
    if (!keys.includes(key as keyof Target)) fail(where, `unknown key "${key}"`);
  }
  const out = {} as Target;
  for (const key of keys) {
    const value = r[key];
    const [format, expected] = TARGET_FORMATS[key];
    if (typeof value !== 'string' || !format.test(value)) fail(where, `"${key}" must be ${expected}`);
    out[key] = value;
  }
  return out;
}

export function parseConfig(text: string, origin = 'gatelocal.yml'): Config {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (error) {
    throw new ConfigError(`${origin}: invalid YAML: ${(error as Error).message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) fail(origin, 'must be a mapping');
  const d = doc as Raw;
  for (const key of Object.keys(d)) {
    if (!['version', 'rules', 'target', 'prose'].includes(key)) fail(origin, `unknown top-level key "${key}"`);
  }
  if (d.version !== 1) fail(origin, '"version" must be 1');
  if (!Array.isArray(d.rules) || d.rules.length === 0) fail(origin, '"rules" must be a non-empty list');
  const rules = d.rules.map((r, i) => parseRule(r, i));
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.id)) fail(origin, `duplicate rule id "${rule.id}"`);
    seen.add(rule.id);
  }
  let prose: Citation[] = [];
  if (d.prose !== undefined) {
    if (!Array.isArray(d.prose) || d.prose.some((p) => typeof p !== 'string')) fail(origin, '"prose" must be a list of citations');
    prose = (d.prose as string[]).flatMap((p) => parseCitations(p, `${origin}: prose`));
  }
  const config: Config = { version: 1, rules, prose };
  return d.target === undefined ? config : { ...config, target: parseTarget(d.target, origin) };
}

export function loadConfig(path: string): Config {
  return parseConfig(readFileSync(path, 'utf8'), path);
}
