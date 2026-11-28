import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig, type Config, type Target } from '../src/config.js';
import { diffTsv, docDrift, pinnedBacktestTsv } from '../src/eval.js';
import { TempRepo } from './helpers.js';

describe('diffTsv', () => {
  const header = 'commit\tdate\tsubject\trule\tpath\tline\tfate\tdetail';

  it('ignores row order and reports missing and extra rows, counting duplicates', () => {
    const expected = `${header}\na\nb\nb\n`;
    const actual = `${header}\nb\nc\na\n`;
    expect(diffTsv(expected, actual)).toEqual({ missing: ['b'], extra: ['c'] });
  });

  it('is empty for identical rows', () => {
    expect(diffTsv(`${header}\na\n`, `${header}\na\n`)).toEqual({ missing: [], extra: [] });
  });
});

describe('pinned backtest and drift', () => {
  let upstream: TempRepo;
  let cloneParent: string;
  afterEach(() => {
    upstream.remove();
    rmSync(cloneParent, { recursive: true, force: true });
  });

  function setup() {
    upstream = new TempRepo();
    upstream.write('AGENTS.md', 'Never use bg-red.\n');
    const docCommit = upstream.commit('add AGENTS.md');
    upstream.write('a.tsx', '<a className="bg-red-500" />\n');
    const pinned = upstream.commit('add a red');
    upstream.write('b.tsx', '<b className="bg-red-600" />\n');
    upstream.commit('add another red after the pin');
    cloneParent = mkdtempSync(join(tmpdir(), 'gatelocal-clone-'));
    const dir = join(cloneParent, 'clone');
    execFileSync('git', ['clone', '-q', '--no-checkout', upstream.dir, dir]);
    const target: Target = { repo: 'owner/name', doc: 'AGENTS.md', doc_commit: docCommit, since: '2000-01-01', pinned };
    const config = parseConfig(`version: 1
rules:
  - id: no-red
    kind: forbid-added-pattern
    message: No red
    source: AGENTS.md:1
    files: ['**/*.tsx']
    pattern: 'bg-red-\\d'
`);
    return { dir, pack: { ...config, target } as Config & { target: Target } };
  }

  it('replays only the history up to the pinned commit', () => {
    const { dir, pack } = setup();
    const rows = pinnedBacktestTsv(pack, dir).trim().split('\n').slice(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('a.tsx');
    expect(rows[0]).toContain('still_at_head');
  });

  it('reports no drift while the document is unchanged, and drift once it changes', () => {
    const { dir, pack } = setup();
    expect(docDrift(pack.target, dir)).toBeNull();
    upstream.write('AGENTS.md', 'Never use bg-red or bg-rose.\n');
    const changed = upstream.commit('tighten the rule');
    execFileSync('git', ['fetch', '-q', 'origin'], { cwd: dir });
    expect(docDrift(pack.target, dir)).toEqual({
      latest: changed,
      compareUrl: `https://github.com/owner/name/compare/${pack.target.doc_commit}...${changed}`,
    });
  });

  it('reports a removed document', () => {
    const { dir, pack } = setup();
    upstream.git('rm', '-q', 'AGENTS.md');
    upstream.commit('drop AGENTS.md');
    execFileSync('git', ['fetch', '-q', 'origin'], { cwd: dir });
    expect(docDrift(pack.target, dir)).toEqual({ latest: null, compareUrl: null });
  });
});
