import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { backtest, backtestTsv } from '../src/backtest.js';
import { parseConfig } from '../src/config.js';
import { TempRepo } from './helpers.js';

const CONFIG = `version: 1
rules:
  - id: no-red
    kind: forbid-added-pattern
    message: Use band-colors helpers
    source: AGENTS.md:20
    files: ['**/*.tsx']
    pattern: 'bg-red-\\d'
  - id: no-db
    kind: forbid-staged-path
    message: Do not commit databases
    source: CLAUDE.md:46
    files: ['data/*.db']
`;

const CLI = resolve(__dirname, '../src/cli.ts');
const TSX = resolve(__dirname, '../node_modules/.bin/tsx');
function cli(cwd: string, ...args: string[]) {
  return spawnSync(TSX, [CLI, ...args], { cwd, encoding: 'utf8' });
}

describe('backtest', () => {
  let repo: TempRepo;
  afterEach(() => repo.remove());

  it('replays history and tells fixed lines from lines still at HEAD', () => {
    repo = new TempRepo();
    repo.write('a.tsx', '<a className="bg-red-500" />\n<b className="bg-red-600" />\n');
    repo.commit('introduce two reds');
    repo.write('data/x.db', 'db');
    repo.commit('commit a database');
    repo.write('a.tsx', '<a className={band.alert} />\n<b className="bg-red-600" />\n');
    repo.commit('fix one red');
    const result = backtest(repo.dir, parseConfig(CONFIG), '2000-01-01');
    expect(result.commits).toBe(3);
    expect(result.errors).toEqual([]);
    expect(result.findings.map((f) => [f.subject, f.rule, f.line, f.fate])).toEqual([
      ['introduce two reds', 'no-red', 1, 'gone_at_head'],
      ['introduce two reds', 'no-red', 2, 'still_at_head'],
      ['commit a database', 'no-db', null, 'not_line_level'],
    ]);
    expect(backtestTsv(result).split('\n')[0]).toBe('commit\tdate\tsubject\trule\tpath\tline\tfate\tdetail');
  });
});

describe('cli', () => {
  let repo: TempRepo;
  afterEach(() => repo.remove());

  it('blocks staged findings, logs them, accepts a mark and prints stats', () => {
    repo = new TempRepo();
    repo.write('gatelocal.yml', CONFIG).commit('config');
    repo.write('a.tsx', '<a className="bg-red-500" />\n').stage();
    const blocked = cli(repo.dir, 'check');
    expect(blocked.status).toBe(1);
    expect(blocked.stdout).toContain('a.tsx:1  [no-red]');
    const id = /gatelocal mark ([0-9a-f]{8})/.exec(blocked.stdout)?.[1];
    expect(id).toBeDefined();
    expect(cli(repo.dir, 'check', '--report-only').status).toBe(0);
    expect(cli(repo.dir, 'mark', id!, 'hit').stdout).toContain(`Marked ${id} as hit`);
    const stats = cli(repo.dir, 'stats').stdout.trim().split('\n');
    expect(stats[0]).toBe('week\truns\tfindings\thit\tfalse\tunmarked');
    expect(stats[1].split('\t').slice(1)).toEqual(['2', '2', '1', '0', '1']);
  });

  it('checks a commit without logging and exits 2 on a broken config', () => {
    repo = new TempRepo();
    repo.write('gatelocal.yml', CONFIG).write('a.tsx', '<a className="bg-red-500" />\n');
    const sha = repo.commit('red');
    const res = cli(repo.dir, 'check', '--commit', sha, '--json');
    expect(res.status).toBe(1);
    expect(JSON.parse(res.stdout)).toMatchObject({ ref: sha, ids: null, findings: [{ rule: 'no-red', line: 1 }] });
    repo.write('gatelocal.yml', 'version: 1\nrules:\n  - {id: a, kind: magic, message: m, source: s}\n');
    const broken = cli(repo.dir, 'check');
    expect(broken.status).toBe(2);
    expect(broken.stderr).toContain('unknown kind "magic"');
  });

  it('writes a backtest TSV', () => {
    repo = new TempRepo();
    repo.write('gatelocal.yml', CONFIG).write('a.tsx', '<a className="bg-red-500" />\n').commit('red');
    const out = join(repo.dir, '..', `bt-${Date.now()}.tsv`);
    const res = cli(repo.dir, 'backtest', '--since', '2000-01-01', '--out', out);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('1 commit(s), 1 with findings, 1 finding(s), 0 error(s)');
    expect(readFileSync(out, 'utf8')).toContain('no-red');
    execFileSync('rm', ['-f', out]);
  });
});
