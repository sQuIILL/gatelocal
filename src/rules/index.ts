import type { Config, Rule } from '../config.js';
import type { ChangeSet } from '../diff.js';
import { checkForbidAddedPattern } from './forbid-added-pattern.js';
import { checkForbidImport } from './forbid-import.js';
import { checkForbidStagedPath } from './forbid-staged-path.js';
import { checkRequireAlongside } from './require-alongside.js';
import { checkRequireCompanion } from './require-companion.js';
import type { Violation } from './types.js';

export type { Violation } from './types.js';

/** Findings of one rule on one change set. */
export function checkRule(rule: Rule, changes: ChangeSet): Violation[] {
  switch (rule.kind) {
    case 'forbid-import':
      return checkForbidImport(rule, changes);
    case 'forbid-added-pattern':
      return checkForbidAddedPattern(rule, changes);
    case 'forbid-staged-path':
      return checkForbidStagedPath(rule, changes);
    case 'require-companion':
      return checkRequireCompanion(rule, changes);
    case 'require-alongside':
      return checkRequireAlongside(rule, changes);
  }
}

/** Runs every rule in config order; findings sorted by path, then line. */
export function runRules(config: Config, changes: ChangeSet): Violation[] {
  return config.rules
    .flatMap((rule) => checkRule(rule, changes))
    .sort((a, b) => a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0));
}
