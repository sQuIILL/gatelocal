import type { RequireAlongsideRule } from '../config.js';
import { coveredFiles, violation, type RuleCheck } from './types.js';

/** When an added line matches `when`, the whole file after the change must match `require`. */
export const checkRequireAlongside: RuleCheck<RequireAlongsideRule> = (rule, changes) =>
  coveredFiles(rule, changes).flatMap((file) => {
    const trigger = file.added.find((l) => rule.when.test(l.text));
    if (!trigger) return [];
    const content = changes.readFile(file.path);
    if (content === null) throw new Error(`${rule.id}: cannot read ${file.path} at ${changes.ref}`);
    if (rule.require.test(content)) return [];
    return [violation(rule, file.path, trigger.line, `${trigger.text.trim()} — file has no match for /${rule.require.source}/`)];
  });
