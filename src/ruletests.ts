/**
 * Rule tests: every rule may carry small change sets it must flag (`expect: fail`) or leave alone
 * (`expect: pass`). They run whenever a rule file is loaded through `loadCheckedConfig`, so a rule
 * whose pattern or globs stopped matching what it was written for is rejected like a bad regex.
 */
import { ConfigError, loadConfig, type Config, type Rule, type RuleTest } from './config.js';
import type { ChangeSet } from './diff.js';
import { checkRule } from './rules/index.js';

export interface RuleTestResult {
  rule: string;
  cases: number;
  /** One line per case that did not give the expected result. */
  failures: string[];
}

/** The added lines of a test file with their line numbers in its content. */
function numberAddedLines(path: string, content: string, add: string[], where: string) {
  const lines = content.replace(/\n$/, '').split('\n');
  let from = 0;
  return add.map((text) => {
    const index = lines.indexOf(text, from);
    if (index === -1) throw new ConfigError(`${where}: added line "${text}" is not in the content of ${path} (after the previous one)`);
    from = index + 1;
    return { line: index + 1, text };
  });
}

/** The change set a rule test describes. Files not listed do not exist. */
export function testChangeSet(test: RuleTest, where: string): ChangeSet {
  const contents = new Map(test.files.map((f) => [f.path, f.content]));
  return {
    ref: where,
    files: test.files.map((f) => ({
      path: f.path,
      status: f.status,
      added: f.content === null ? [] : numberAddedLines(f.path, f.content, f.add, where),
    })),
    readFile: (path) => contents.get(path) ?? null,
  };
}

export function runRuleTests(rule: Rule): RuleTestResult {
  const failures = rule.tests.flatMap((test, i) => {
    const where = `${rule.id} tests[${i}]`;
    const found = checkRule(rule, testChangeSet(test, where));
    if (test.expect === 'fail' && found.length === 0) return [`${where}: expected a finding, got none`];
    if (test.expect === 'pass' && found.length > 0) {
      return [`${where}: expected no finding, got ${found.map((v) => `${v.path}${v.line ? `:${v.line}` : ''} ${v.detail}`).join('; ')}`];
    }
    return [];
  });
  return { rule: rule.id, cases: rule.tests.length, failures };
}

/** Loads a rule file and runs its rule tests; a failing test throws a ConfigError. */
export function loadCheckedConfig(path: string): Config {
  const config = loadConfig(path);
  const failures = config.rules.flatMap((rule) => runRuleTests(rule).failures);
  if (failures.length > 0) throw new ConfigError(`${path}: rule tests failed:\n  ${failures.join('\n  ')}`);
  return config;
}
