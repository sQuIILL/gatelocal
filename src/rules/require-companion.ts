import { basename, extname } from 'node:path';
import type { RequireCompanionRule } from '../config.js';
import { coveredFiles, matcher, violation, type RuleCheck } from './types.js';

/** A covered change needs at least one other changed file matching each companion glob. */
export const checkRequireCompanion: RuleCheck<RequireCompanionRule> = (rule, changes) =>
  coveredFiles(rule, changes).flatMap((file) => {
    const stem = basename(file.path, extname(file.path));
    const others = changes.files.filter((f) => f.path !== file.path).map((f) => f.path);
    return rule.companions
      .map((glob) => glob.replaceAll('{stem}', stem))
      .filter((glob) => !others.some(matcher([glob])))
      .map((glob) => violation(rule, file.path, null, `no change matching ${glob}`));
  });
