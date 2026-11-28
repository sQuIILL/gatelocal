import type { ForbidStagedPathRule } from '../config.js';
import { coveredFiles, violation, type RuleCheck } from './types.js';

/** Flags added or modified files whose path must not be committed. Deleting such a file is allowed. */
export const checkForbidStagedPath: RuleCheck<ForbidStagedPathRule> = (rule, changes) =>
  coveredFiles(rule, changes).map((file) => violation(rule, file.path, null, `${file.status} ${file.path}`));
