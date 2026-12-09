import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { formatWeakenings, weakenings } from '../src/weaken.js';

const BASE = `version: 1
rules:
  - id: plugins
    kind: forbid-import
    message: m
    source: CLAUDE.md:26
    files: ['src/plugins/*.ts', 'src/legacy/*.ts']
    targets: ['src/plugins/*.ts']
    tests:
      - expect: fail
        files: [{ path: src/plugins/a.ts, add: ["import { b } from './b.js';"] }]
  - id: no-red
    kind: forbid-added-pattern
    message: m
    source: AGENTS.md:20
    files: ['**/*.tsx']
    pattern: 'bg-red-\\d'
  - id: no-db
    kind: forbid-staged-path
    message: m
    source: CLAUDE.md:75
    files: ['var/*.db']
`;

describe('weaken', () => {
  it('finds nothing when the rule file is unchanged or stricter', () => {
    const stricter = BASE.replace("files: ['var/*.db']", "files: ['var/*.db', 'var/*.db-wal']");
    expect(weakenings(parseConfig(BASE), parseConfig(stricter))).toEqual([]);
  });

  it('lists every kind of weakening', () => {
    const head = BASE.replace("files: ['src/plugins/*.ts', 'src/legacy/*.ts']", "files: ['src/plugins/*.ts']\n    allow: ['src/plugins/old.ts']\n    level: warn")
      .replace(/    tests:\n      - expect: fail\n.*\n/, '')
      .replace("pattern: 'bg-red-\\d'", "pattern: 'bg-red-[5-9]'")
      .replace(/  - id: no-db[\s\S]*$/, '');
    expect(weakenings(parseConfig(BASE), parseConfig(head)).map((w) => `${w.rule}: ${w.what}`)).toEqual([
      'plugins: level lowered from enforce to warn',
      'plugins: "files" lost src/legacy/*.ts',
      'plugins: "allow" gained src/plugins/old.ts',
      'plugins: "tests" has 1 fewer expect: fail case(s)',
      'no-red: "pattern" changed from /bg-red-\\d/ to /bg-red-[5-9]/ (review)',
      'no-db: rule removed',
    ]);
  });

  it('counts narrowing "on" as a weakening', () => {
    const head = BASE.replace("files: ['var/*.db']", "files: ['var/*.db']\n    on: [added]");
    expect(weakenings(parseConfig(BASE), parseConfig(head)).map((w) => w.what)).toEqual([
      '"on" lost modified, renamed, copied, type_changed',
    ]);
  });

  it('counts switching off transitive and switching on ignore_type_only as weakenings', () => {
    const base = BASE.replace("targets: ['src/plugins/*.ts']", "targets: ['src/plugins/*.ts']\n    transitive: true");
    const head = BASE.replace("targets: ['src/plugins/*.ts']", "targets: ['src/plugins/*.ts']\n    ignore_type_only: true");
    expect(weakenings(parseConfig(base), parseConfig(head)).map((w) => w.what)).toEqual([
      '"ignore_type_only" switched on',
      '"transitive" switched off',
    ]);
  });

  it('accepts a weakening declared by a new reason', () => {
    const base = parseConfig(BASE);
    const head = parseConfig(BASE.replace("files: ['var/*.db']", "files: ['var/*.db']\n    level: shadow\n    reason: Too noisy, measuring again"));
    const list = weakenings(base, head);
    expect(list).toEqual([{ rule: 'no-db', what: 'level lowered from enforce to shadow', declared: true }]);
    expect(formatWeakenings(list, 'main')).toContain('1 weakening(s) since main, 0 without a new reason');
  });
});
