import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { stagedChanges } from '../src/diff.js';
import { runRules } from '../src/rules/index.js';
import { listImports } from '../src/rules/forbid-import.js';
import { TempRepo } from './helpers.js';

function check(repo: TempRepo, yaml: string) {
  return runRules(parseConfig(`version: 1\nrules:\n${yaml}`), stagedChanges(repo.dir));
}

let repo: TempRepo;
beforeEach(() => {
  repo = new TempRepo();
  repo.write('README.md', 'x\n');
  repo.commit('init');
});
afterEach(() => repo.remove());

describe('forbid-import', () => {
  const rule = `
  - id: agents-isolated
    kind: forbid-import
    message: Agents never import other agents
    source: CLAUDE.md:22
    files: ['src/agents/*.ts']
    targets: ['src/agents/*.ts']
    allow_targets: ['src/agents/*-schema.ts']
    modules: ['openai/legacy']
`;

  it('flags a new import of another agent, resolving .js to .ts', () => {
    repo.write('src/agents/b.ts', 'export const b = 1;\n').commit('b');
    repo.write('src/agents/a.ts', "import { b } from './b.js';\nexport const a = b;\n").stage();
    expect(check(repo, rule)).toEqual([
      expect.objectContaining({ rule: 'agents-isolated', path: 'src/agents/a.ts', line: 1, detail: 'imports ./b.js → src/agents/b.ts' }),
    ]);
  });

  it('allows schema files, utils and the file itself', () => {
    repo.write('src/agents/a-schema.ts', 'export const s = 1;\n').write('src/utils/u.ts', 'export const u = 1;\n').commit('deps');
    repo
      .write('src/agents/a.ts', "import { s } from './a-schema.js';\nimport { u } from '../utils/u.js';\nexport const a = s + u;\n")
      .stage();
    expect(check(repo, rule)).toEqual([]);
  });

  it('does not re-report an import that was already there', () => {
    repo.write('src/agents/b.ts', 'export const b = 1;\n');
    repo.write('src/agents/a.ts', "import { b } from './b.js';\nexport const a = b;\n").commit('legacy');
    repo.write('src/agents/a.ts', "import { b } from './b.js';\nexport const a = b + 1;\n").stage();
    expect(check(repo, rule)).toEqual([]);
  });

  it('catches multi-line imports, dynamic import, require and re-export of modules', () => {
    repo.write('src/agents/b.ts', 'export const b = 1;\n').commit('b');
    repo
      .write(
        'src/agents/a.ts',
        "import {\n  b,\n} from './b';\nexport * from 'openai/legacy';\nconst x = await import('./b.js');\nconst y = require('openai/legacy');\n// import './b.js'\n"
      )
      .stage();
    const found = check(repo, rule).map((v) => [v.line, v.detail]);
    expect(found).toEqual([
      [1, 'imports ./b → src/agents/b.ts'],
      [4, 'imports openai/legacy'],
      [5, 'imports ./b.js → src/agents/b.ts'],
      [6, 'imports openai/legacy'],
    ]);
  });

  it('lists imports with line spans', () => {
    expect(listImports('a.tsx', "import React from 'react';\nexport { x } from\n  './x';\n")).toEqual([
      { specifier: 'react', firstLine: 1, lastLine: 1, typeOnly: false },
      { specifier: './x', firstLine: 2, lastLine: 3, typeOnly: false },
    ]);
  });

  it('tells type-only imports from runtime ones', () => {
    const src = [
      "import type { A } from './a';",
      "import { type B, type C } from './b';",
      "import { type D, e } from './d';",
      "export type { F } from './f';",
      "import G, { type H } from './g';",
      "import './side-effect';",
    ].join('\n');
    expect(listImports('x.ts', src).map((i) => [i.specifier, i.typeOnly])).toEqual([
      ['./a', true],
      ['./b', true],
      ['./d', false],
      ['./f', true],
      ['./g', false],
      ['./side-effect', false],
    ]);
  });

  it('with ignore_type_only skips imports that vanish at runtime', () => {
    repo.write('src/agents/b.ts', 'export type B = 1;\nexport const b = 1;\n').commit('b');
    repo.write('src/agents/a.ts', "import type { B } from './b.js';\nimport { b } from './b.js';\n").stage();
    const lines = (yaml: string) => check(repo, yaml).map((v) => v.line);
    expect(lines(rule)).toEqual([1, 2]);
    expect(lines(`${rule}    ignore_type_only: true\n`)).toEqual([2]);
  });
});

describe('forbid-import, transitive', () => {
  const rule = `
  - id: agents-isolated
    kind: forbid-import
    message: Agents never import other agents
    source: CLAUDE.md:22
    files: ['src/agents/*.ts']
    targets: ['src/agents/*.ts']
    modules: ['old-sdk']
    transitive: true
`;

  it('flags an import of a helper that reaches another agent, with the chain', () => {
    repo.write('src/agents/b.ts', 'export const b = 1;\n');
    repo.write('src/utils/helpers.ts', "import { b } from '../agents/b.js';\nexport const p = b;\n");
    repo.write('src/utils/clean.ts', 'export const c = 1;\n').commit('deps');
    repo.write('src/agents/a.ts', "import { p } from '../utils/helpers.js';\nimport { c } from '../utils/clean.js';\n").stage();
    expect(check(repo, rule)).toEqual([
      expect.objectContaining({ line: 1, detail: 'imports ../utils/helpers.js → src/utils/helpers.ts → src/agents/b.ts' }),
    ]);
    expect(check(repo, rule.replace('    transitive: true\n', ''))).toEqual([]);
  });

  it('follows several hops, stops at cycles, and reaches forbidden modules', () => {
    repo.write('src/utils/x.ts', "import { y } from './y.js';\nexport const x = y;\n");
    repo.write('src/utils/y.ts', "import { x } from './x.js';\nimport legacy from 'old-sdk';\nexport const y = 1;\n");
    repo.write('src/utils/loop.ts', "import { a } from '../agents/a.js';\nexport const l = a;\n").commit('deps');
    repo.write('src/agents/a.ts', "import { x } from '../utils/x.js';\nimport { l } from '../utils/loop.js';\nexport const a = 1;\n").stage();
    expect(check(repo, rule).map((v) => v.detail)).toEqual(['imports ../utils/x.js → src/utils/x.ts → src/utils/y.ts → old-sdk']);
  });

  it('with ignore_type_only does not follow type-only links', () => {
    repo.write('src/agents/b.ts', 'export type B = 1;\n');
    repo.write('src/types/shared.ts', "import type { B } from '../agents/b.js';\nexport type I = B;\n").commit('deps');
    repo.write('src/agents/a.ts', "import { I } from '../types/shared.js';\n").stage();
    expect(check(repo, rule)).toHaveLength(1);
    expect(check(repo, `${rule}    ignore_type_only: true\n`)).toEqual([]);
  });
});

describe('forbid-added-pattern', () => {
  const rule = `
  - id: band-colors
    kind: forbid-added-pattern
    message: Use band-colors helpers
    source: AGENTS.md:20
    files: ['features/**/*.tsx']
    allow: ['**/*.test.tsx']
    pattern: '\\b(bg|text)-(emerald|red)-\\d'
`;

  it('flags only added lines in covered files', () => {
    repo.write('features/a.tsx', 'const ok = 1;\n').commit('a');
    repo
      .write('features/a.tsx', 'const ok = 1;\n<div className="bg-red-500" />\n')
      .write('features/a.test.tsx', '<div className="bg-red-500" />\n')
      .write('other/b.tsx', '<div className="text-emerald-600" />\n')
      .stage();
    expect(check(repo, rule)).toEqual([
      expect.objectContaining({ path: 'features/a.tsx', line: 2, detail: '<div className="bg-red-500" />' }),
    ]);
  });
});

describe('forbid-staged-path', () => {
  const rule = `
  - id: no-db
    kind: forbid-staged-path
    message: Do not stage databases unless asked
    source: CLAUDE.md:46
    files: ['data/*.db', '.env']
`;

  it('flags added and modified files but not deletions', () => {
    repo.write('data/old.db', 'a').commit('db');
    repo.write('data/new.db', 'b').write('.env', 'K=1\n').stage();
    repo.git('rm', '-q', 'data/old.db');
    expect(check(repo, rule).map((v) => v.detail)).toEqual(['added .env', 'added data/new.db']);
  });

  it('with "on" flags only the listed statuses, deletions included', () => {
    const migrations = `
  - id: migrations-append-only
    kind: forbid-staged-path
    message: Shipped migrations are never edited; add a new one
    source: AGENTS.md:9
    files: ['migrations/*.sql']
    on: [modified, deleted, renamed]
`;
    repo.write('migrations/001.sql', 'a;\n').write('migrations/002.sql', 'b;\n').commit('shipped');
    repo.write('migrations/001.sql', 'a2;\n').write('migrations/003.sql', 'c;\n').stage();
    repo.git('rm', '-q', 'migrations/002.sql');
    expect(check(repo, migrations).map((v) => v.detail)).toEqual(['modified migrations/001.sql', 'deleted migrations/002.sql']);
  });

  it('carries the rule level on each finding', () => {
    repo.write('data/new.db', 'b').stage();
    expect(check(repo, `${rule}    level: warn\n`)).toEqual([expect.objectContaining({ level: 'warn' })]);
  });
});

describe('require-companion', () => {
  const rule = `
  - id: agent-test
    kind: require-companion
    message: Change the contract together with the agent, its test and FLOWS.md
    source: CLAUDE.md:28
    files: ['src/agents/*.ts']
    companions: ['tests/{stem}*.test.ts', 'FLOWS.md']
`;

  it('reports each missing companion', () => {
    repo.write('src/agents/ranker.ts', 'x\n').stage();
    expect(check(repo, rule).map((v) => v.detail)).toEqual([
      'no change matching tests/ranker*.test.ts',
      'no change matching FLOWS.md',
    ]);
  });

  it('passes when companions changed too', () => {
    repo.write('src/agents/ranker.ts', 'x\n').write('tests/ranker-gate.test.ts', 't\n').write('FLOWS.md', 'f\n').stage();
    expect(check(repo, rule)).toEqual([]);
  });
});

describe('require-alongside', () => {
  const rule = `
  - id: strict-schema
    kind: require-alongside
    message: Every OpenAI call uses json_schema with strict true
    source: CLAUDE.md:31
    files: ['src/**/*.ts']
    when: 'chat\\.completions\\.create\\('
    require: 'strict:\\s*true'
`;

  it('flags a new call in a file without strict: true', () => {
    repo.write('src/a.ts', 'const x = 1;\nawait client.chat.completions.create({ model });\n').stage();
    expect(check(repo, rule)).toEqual([expect.objectContaining({ path: 'src/a.ts', line: 2 })]);
  });

  it('passes when the file has strict: true anywhere', () => {
    repo.write('src/a.ts', 'const s = { strict: true };\nawait client.chat.completions.create({ s });\n').stage();
    expect(check(repo, rule)).toEqual([]);
  });
});
