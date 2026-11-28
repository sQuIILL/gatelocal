import type { ForbidAddedPatternRule } from '../config.js';
import { coveredFiles, violation, type RuleCheck } from './types.js';

/** Flags added lines that match a forbidden pattern. Existing lines are not re-reported. */
export const checkForbidAddedPattern: RuleCheck<ForbidAddedPatternRule> = (rule, changes) =>
  coveredFiles(rule, changes).flatMap((file) =>
    file.added
      .filter((l) => rule.pattern.test(l.text))
      .map((l) => violation(rule, file.path, l.line, l.text.trim()))
  );
