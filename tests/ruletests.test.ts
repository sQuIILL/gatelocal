import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../src/config.js';
import { loadCheckedConfig, runRuleTests } from '../src/ruletests.js';

const rules = (yaml: string) => parseConfig(`version: 1\nrules:\n${yaml}`).rules;

describe('rule tests', () => {
  it('passes when a forbid-import rule flags the bad import and allows the schema', () => {
    const [rule] = rules(`
  - id: agents-isolated
    kind: forbid-import
    message: m
    source: CLAUDE.md:26
    files: ['src/agents/*.ts']
    targets: ['src/agents/*.ts']
    allow_targets: ['src/agents/*-schema.ts']
    tests:
      - expect: fail
        files: [{ path: src/agents/a.ts, add: ["import { b } from './b.js';"] }]
      - expect: pass
        files: [{ path: src/agents/a.ts, add: ["import { s } from './a-schema.js';"] }]
      - expect: pass
        files:
          - path: src/agents/a.ts
            content: "import { b } from './b.js';\\nexport const a = b;\\n"
            add: ['export const a = b;']
`);
    expect(runRuleTests(rule)).toEqual({ rule: 'agents-isolated', cases: 3, failures: [] });
  });

  it('sees every file of a case, for companion rules', () => {
    const [rule] = rules(`
  - id: contract
    kind: require-companion
    message: m
    source: CLAUDE.md:29
    files: ['src/types/flow-contracts.ts']
    companions: ['tests/*.test.ts']
    tests:
      - expect: fail
        files: [{ path: src/types/flow-contracts.ts, status: modified, add: ['x'] }]
      - expect: pass
        files: [{ path: src/types/flow-contracts.ts, status: modified, add: ['x'] }, { path: tests/a.test.ts, status: modified }]
`);
    expect(runRuleTests(rule).failures).toEqual([]);
  });

  it('reports each case that gives the wrong result', () => {
    const [rule] = rules(`
  - id: no-red
    kind: forbid-added-pattern
    message: m
    source: AGENTS.md:20
    files: ['**/*.tsx']
    pattern: 'bg-red-\\d'
    tests:
      - expect: fail
        files: [{ path: a.tsx, add: ['bg-blue-500'] }]
      - expect: pass
        files: [{ path: a.tsx, add: ['bg-red-500'] }]
`);
    expect(runRuleTests(rule).failures).toEqual([
      'no-red tests[0]: expected a finding, got none',
      'no-red tests[1]: expected no finding, got a.tsx:1 bg-red-500',
    ]);
  });

  it('rejects an added line that is not in the file content', () => {
    const [rule] = rules(`
  - id: no-red
    kind: forbid-added-pattern
    message: m
    source: AGENTS.md:20
    files: ['**/*.tsx']
    pattern: 'bg-red-\\d'
    tests:
      - expect: fail
        files: [{ path: a.tsx, content: "x\\n", add: ['bg-red-500'] }]
`);
    expect(() => runRuleTests(rule)).toThrow(/added line "bg-red-500" is not in the content of a.tsx/);
  });

  it('makes loading a rule file with a failing test a ConfigError', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gatelocal-'));
    try {
      const path = join(dir, 'gatelocal.yml');
      writeFileSync(
        path,
        `version: 1\nrules:\n  - id: no-db\n    kind: forbid-staged-path\n    message: m\n    source: CLAUDE.md:1\n    files: ['data/*.db']\n    tests:\n      - expect: fail\n        files: [{ path: data/a.db, status: deleted }]\n`
      );
      expect(() => loadCheckedConfig(path)).toThrow(ConfigError);
      expect(() => loadCheckedConfig(path)).toThrow(/no-db tests\[0\]: expected a finding, got none/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
