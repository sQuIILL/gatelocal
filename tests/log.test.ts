import { afterEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { isoWeek, logPath, readLog, recordMark, recordRun, weeklyStats } from '../src/log.js';
import { formatReport } from '../src/report.js';
import type { Violation } from '../src/rules/index.js';
import { TempRepo } from './helpers.js';

const v: Violation = {
  rule: 'r1', kind: 'forbid-added-pattern', path: 'a.ts', line: 3, message: 'Do not', source: 'AGENTS.md:1', detail: 'bad()',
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
