/**
 * Rule file (`gatelocal.yml`) loading and strict validation.
 * Unknown keys, unknown rule kinds, bad regexes and duplicate ids throw: a rule that silently
 * does nothing would look like a passing check.
 */
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export const RULE_KINDS = [
  'forbid-import',
  'forbid-added-pattern',
  'forbid-staged-path',
  'require-companion',
  'require-alongside',
] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

interface RuleBase {
  id: string;
  message: string;
  /** Where the repository states this rule, e.g. `AGENTS.md:20`. */
  source: string;
  /** Files the rule applies to (globs, repo-relative). */
  files: string[];
  /** Files exempt from the rule (globs). */
  allow: string[];
}

export interface ForbidImportRule extends RuleBase {
  kind: 'forbid-import';
  /** Repo paths that relative imports must not resolve to (globs). */
  targets: string[];
  /** Bare or aliased module specifiers that must not be imported (globs on the specifier). */
  modules: string[];
  /** Resolved targets that stay allowed even when `targets` matches. */
  allow_targets: string[];
}

export interface ForbidAddedPatternRule extends RuleBase {
  kind: 'forbid-added-pattern';
  pattern: RegExp;
}

export interface ForbidStagedPathRule extends RuleBase {
  kind: 'forbid-staged-path';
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
  target?: Target;
}

const BASE_KEYS = ['id', 'kind', 'message', 'source', 'files', 'allow'];
const KIND_KEYS: Record<RuleKind, string[]> = {
  'forbid-import': ['targets', 'modules', 'allow_targets'],
  'forbid-added-pattern': ['pattern', 'flags'],
  'forbid-staged-path': [],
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
  const base = {
    id,
    message: str(r, 'message', at),
    source: str(r, 'source', at),
    allow: globs(r, 'allow', at, []),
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
      };
    }
    case 'forbid-added-pattern':
      return { ...base, kind, files: globs(r, 'files', at, null), pattern: regex(r, 'pattern', at) };
    case 'forbid-staged-path':
      return { ...base, kind, files: globs(r, 'files', at, null) };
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
    if (key !== 'version' && key !== 'rules' && key !== 'target') fail(origin, `unknown top-level key "${key}"`);
  }
  if (d.version !== 1) fail(origin, '"version" must be 1');
  if (!Array.isArray(d.rules) || d.rules.length === 0) fail(origin, '"rules" must be a non-empty list');
  const rules = d.rules.map((r, i) => parseRule(r, i));
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.id)) fail(origin, `duplicate rule id "${rule.id}"`);
    seen.add(rule.id);
  }
  return d.target === undefined ? { version: 1, rules } : { version: 1, rules, target: parseTarget(d.target, origin) };
}

export function loadConfig(path: string): Config {
  return parseConfig(readFileSync(path, 'utf8'), path);
}
