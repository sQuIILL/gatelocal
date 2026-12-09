import type { ForbidStagedPathRule } from '../config.js';
import { matcher, violation, type RuleCheck } from './types.js';

/**
 * Flags files at a forbidden path whose change status is in `on`. By default that is every
 * status except `deleted`, so removing such a file is allowed.
 */
export const checkForbidStagedPath: RuleCheck<ForbidStagedPathRule> = (rule, changes) => {
  const inScope = matcher(rule.files);
  const exempt = matcher(rule.allow);
  return changes.files
    .filter((f) => rule.on.includes(f.status) && inScope(f.path) && !exempt(f.path))
    .map((file) => violation(rule, file.path, null, `${file.status} ${file.path}`));
};
