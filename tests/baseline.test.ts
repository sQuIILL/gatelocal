import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyBaseline, buildBaseline, loadBaseline } from '../src/baseline.js';
import { parseConfig } from '../src/config.js';
import { stagedChanges } from '../src/diff.js';
import { runRules } from '../src/rules/index.js';
import { TempRepo } from './helpers.js';

const config = parseConfig(`version: 1
rules:
  - id: plugins
    kind: forbid-import
    message: m
    source: CLAUDE.md:26
    files: ['src/plugins/*.ts']
    targets: ['src/plugins/*.ts']
  - id: no-db
    kind: forbid-staged-path
    message: m
    source: CLAUDE.md:75
    files: ['var/*.db']
`);

describe('baseline', () => {
  let repo: TempRepo;
  afterEach(() => repo.remove());

  it('records existing line-level findings only and lets a rewritten known import through', () => {
    repo = new TempRepo();
    repo.write('src/plugins/b.ts', 'export const b = 1;\nexport const b2 = 2;\n');
    repo.write('src/plugins/a.ts', "import { b } from './b.js';\nexport const a = b;\n");
    repo.write('var/x.db', 'binary\0data');
    repo.commit('existing violations');
    const baseline = buildBaseline(repo.dir, config);
    expect(baseline.entries).toEqual([{ rule: 'plugins', path: 'src/plugins/a.ts', detail: 'imports ./b.js → src/plugins/b.ts' }]);

    repo.write('src/plugins/c.ts', 'export const c = 1;\n');
    repo.write('src/plugins/a.ts', "import { b, b2 } from './b.js';\nimport { c } from './c.js';\nexport const a = b + b2 + c;\n");
    repo.write('var/x.db', 'changed\0data');
    repo.stage();
    const { kept, known } = applyBaseline(runRules(config, stagedChanges(repo.dir)), baseline);
    expect(known.map((v) => v.detail)).toEqual(['imports ./b.js → src/plugins/b.ts']);
    expect(kept.map((v) => v.detail)).toEqual(['imports ./c.js → src/plugins/c.ts', 'modified var/x.db']);
  });

  it('rejects a baseline file of the wrong shape', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gatelocal-'));
    try {
      const path = join(dir, 'b.json');
      writeFileSync(path, JSON.stringify({ version: 1, ref: 'x', entries: [{ rule: 'a', path: 'b' }] }));
      expect(() => loadBaseline(path)).toThrow(/entries\[0\] needs string "rule", "path" and "detail"/);
      writeFileSync(path, JSON.stringify({ version: 1, ref: 'x', entries: [], extra: 1 }));
      expect(() => loadBaseline(path)).toThrow(/unknown key "extra"/);
      writeFileSync(path, '{');
      expect(() => loadBaseline(path)).toThrow(/not a readable baseline/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
