import picomatch from 'picomatch';
import type { ChangeSet, ChangedFile } from '../diff.js';
import type { Level, Rule } from '../config.js';

export interface Violation {
  rule: string;
  kind: Rule['kind'];
  path: string;
  /** 1-based line in the file after the change; null for file-level findings. */
  line: number | null;
  message: string;
  source: string;
  /** What exactly was found, e.g. the offending line or the missing companion. */
  detail: string;
  /** The rule's level when the finding was made. */
  level: Level;
}

export type RuleCheck<R extends Rule> = (rule: R, changes: ChangeSet) => Violation[];

export function matcher(globs: string[]): (path: string) => boolean {
  if (globs.length === 0) return () => false;
  return picomatch(globs, { dot: true });
}

/** Changed files (not deleted) that the rule covers: in `files`, not in `allow`. */
export function coveredFiles(rule: Rule, changes: ChangeSet): ChangedFile[] {
  const inScope = matcher(rule.files);
  const exempt = matcher(rule.allow);
  return changes.files.filter((f) => f.status !== 'deleted' && inScope(f.path) && !exempt(f.path));
}

export function violation(rule: Rule, path: string, line: number | null, detail: string): Violation {
  return { rule: rule.id, kind: rule.kind, path, line, message: rule.message, source: rule.source, detail, level: rule.level };
}
