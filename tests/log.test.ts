import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isoWeek, logPath, readLog, recordMark, recordRun, summarize, weeklyStats } from '../src/log.js';
import { formatReport, formatSummaries } from '../src/report.js';
import type { Violation } from '../src/rules/index.js';
import { TempRepo } from './helpers.js';

const v: Violation = {
  rule: 'r1', kind: 'forbid-added-pattern', path: 'a.ts', line: 3, message: 'Do not', source: 'AGENTS.md:1', detail: 'bad()', level: 'enforce',
};

describe('finding log', () => {
  let repo: TempRepo;
  afterEach(() => repo.remove());

  it('lives in the git dir, records runs and marks, and counts per week', () => {
    repo = new TempRepo();
    const path = logPath(repo.dir);
    expect(path).toMatch(/\.git\/gatelocal\/log\.jsonl$/);
    expect(existsSync(path)).toBe(false);
    const [a, b] = recordRun(path, 'staged', [v, { ...v, line: 9 }], new Date('2026-11-24T10:00:00Z'));
    recordRun(path, 'staged', [], new Date('2026-11-25T10:00:00Z'));
    recordMark(path, a.id, 'false');
    recordMark(path, a.id, 'hit'); // latest mark wins
    expect(a.id).not.toBe(b.id);
    expect(repo.git('status', '--porcelain')).toBe('');
    expect(weeklyStats(readLog(path))).toEqual([
      { week: '2026-W48', runs: 2, findings: 2, hit: 1, false: 0, unmarked: 1 },
    ]);
    expect(() => recordMark(path, 'deadbeef', 'hit')).toThrow(/No finding with id deadbeef/);
  });

  it('computes ISO weeks across a year boundary', () => {
    expect(isoWeek('2026-11-26T12:00:00Z')).toBe('2026-W48');
    expect(isoWeek('2027-01-01T12:00:00Z')).toBe('2026-W53');
    expect(isoWeek('2025-12-29T12:00:00Z')).toBe('2026-W01');
  });
});

describe('report', () => {
  it('prints location, rule, source and the mark command', () => {
    const text = formatReport('staged', [v, { ...v, line: null, detail: 'added data/x.db' }], ['abc12345', 'def67890']);
    expect(text).toContain('2 finding(s) in staged changes');
    expect(text).toContain('a.ts:3  [r1]  bad()');
    expect(text).toContain('Do not  (AGENTS.md:1)');
    expect(text).toContain('gatelocal mark abc12345 hit|false');
    expect(text).toContain('  a.ts  [r1]  added data/x.db');
    expect(formatReport('0123456789abcdef', [])).toBe('GateLocal: no findings in commit 0123456789ab.');
  });
});

describe('summary across runs and repositories', () => {
  let repos: TempRepo[] = [];
  afterEach(() => {
    repos.forEach((r) => r.remove());
    repos = [];
  });

  it('counts a finding logged by several runs once, and a mark on any of its ids marks it', () => {
    const repo = new TempRepo();
    repos.push(repo);
    const path = logPath(repo.dir);
    const [first] = recordRun(path, 'staged', [v], new Date('2026-11-24T10:00:00Z'));
    const [again, other] = recordRun(path, 'staged', [v, { ...v, path: 'b.ts' }], new Date('2026-11-25T10:00:00Z'));
    expect(again.id).not.toBe(first.id);
    let s = summarize(readLog(path));
    expect(s).toMatchObject({ runs: 2, findings: 2, hit: 0, false: 0, unmarked: 2 });
    expect(s.open.map((f) => f.id)).toEqual([again.id, other.id]);
    recordMark(path, first.id, 'false');
    recordMark(path, again.id, 'hit'); // latest mark in the group wins
    s = summarize(readLog(path));
    expect(s).toMatchObject({ findings: 2, hit: 1, false: 0, unmarked: 1 });
    expect(s.open.map((f) => f.id)).toEqual([other.id]);
    expect(summarize(readLog(path), new Date('2026-11-25'))).toMatchObject({ runs: 1, findings: 2, hit: 1, unmarked: 1 });
    expect(summarize([])).toEqual({ runs: 0, findings: 0, hit: 0, false: 0, unmarked: 0, open: [] });
  });

  it('prints totals per repository and the mark command with its --repo', () => {
    const repo = new TempRepo();
    repos.push(repo);
    const path = logPath(repo.dir);
    const [f] = recordRun(path, 'staged', [v], new Date('2026-11-24T10:00:00Z'));
    const text = formatSummaries([
      { repo: '/x/quiet', summary: summarize([]) },
      { repo: repo.dir, summary: summarize(readLog(path)) },
    ]);
    expect(text).toContain('repo\truns\tfindings\thit\tfalse\tunmarked\nquiet\t0\t0\t0\t0\t0\n');
    expect(text).toContain('Unmarked findings (1):');
    expect(text).toContain('2026-11-24  a.ts:3  [r1]  bad()');
    expect(text).toContain(`gatelocal mark ${f.id} hit|false --repo ${repo.dir}`);
    expect(formatSummaries([{ repo: '/x/quiet', summary: summarize([]) }])).not.toContain('Unmarked');
  });

  it('runs from the CLI and fails on a bad date or a folder that is not a repository', () => {
    const CLI = resolve(__dirname, '../src/cli.ts');
    const TSX = resolve(__dirname, '../node_modules/.bin/tsx');
    const run = (...args: string[]) => spawnSync(TSX, [CLI, ...args], { encoding: 'utf8' });
    const a = new TempRepo();
    const b = new TempRepo();
    repos.push(a, b);
    recordRun(logPath(a.dir), 'staged', [v]);
    const ok = run('report', a.dir, b.dir);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('Unmarked findings (1):');
    expect(ok.stdout.split('\n').filter((l) => /\t0\t0\t0\t0\t0$/.test(l))).toHaveLength(1);
    expect(run('report', a.dir, '--since', 'yesterday-ish').status).toBe(2);
    const plain = mkdtempSync(join(tmpdir(), 'gatelocal-plain-'));
    try {
      expect(run('report', plain).status).toBe(2);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
