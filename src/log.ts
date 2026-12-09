/**
 * Append-only finding log kept inside the repository's git directory
 * (`<git-common-dir>/gatelocal/log.jsonl`), so it is never tracked and needs no .gitignore entry.
 * Verdicts are separate `mark` events; nothing is rewritten.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { git } from './diff.js';
import type { Violation } from './rules/index.js';

export type Verdict = 'hit' | 'false';

export interface RunEvent {
  type: 'run';
  at: string;
  ref: string;
  findings: number;
}
/** A logged finding. Logs written before rule levels existed have no `level`. */
export interface FindingEvent extends Omit<Violation, 'level'> {
  level?: Violation['level'];
  type: 'finding';
  id: string;
  at: string;
  ref: string;
}
export interface MarkEvent {
  type: 'mark';
  id: string;
  verdict: Verdict;
  at: string;
}
export type LogEvent = RunEvent | FindingEvent | MarkEvent;

export function logPath(repo: string): string {
  const dir = git(repo, ['rev-parse', '--git-common-dir']).trim();
  return join(isAbsolute(dir) ? dir : join(repo, dir), 'gatelocal', 'log.jsonl');
}

export function readLog(path: string): LogEvent[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l, i) => {
      try {
        return JSON.parse(l) as LogEvent;
      } catch {
        throw new Error(`${path}:${i + 1}: not valid JSON`);
      }
    });
}

function append(path: string, events: LogEvent[]): void {
  mkdirSync(join(path, '..'), { recursive: true });
  appendFileSync(path, events.map((e) => `${JSON.stringify(e)}\n`).join(''));
}

export function findingId(v: Violation, at: string): string {
  return createHash('sha256').update(`${at}\0${v.rule}\0${v.path}\0${v.line}\0${v.detail}`).digest('hex').slice(0, 8);
}

/** Records one check run and its findings; returns the findings with their ids. */
export function recordRun(path: string, ref: string, findings: Violation[], now = new Date()): FindingEvent[] {
  const at = now.toISOString();
  const events = findings.map((v): FindingEvent => ({ type: 'finding', id: findingId(v, at), at, ref, ...v }));
  append(path, [{ type: 'run', at, ref, findings: findings.length }, ...events]);
  return events;
}

export function recordMark(path: string, id: string, verdict: Verdict, now = new Date()): FindingEvent {
  const finding = readLog(path).find((e): e is FindingEvent => e.type === 'finding' && e.id === id);
  if (!finding) throw new Error(`No finding with id ${id} in ${path}`);
  append(path, [{ type: 'mark', id, verdict, at: now.toISOString() }]);
  return finding;
}

export interface WeekStats {
  week: string;
  runs: number;
  findings: number;
  hit: number;
  false: number;
  unmarked: number;
}

/** ISO week label (e.g. 2026-W48) of a timestamp, in UTC. */
export function isoWeek(at: string): string {
  const d = new Date(at);
  const day = (d.getUTCDay() + 6) % 7;
  const thursday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((thursday.getTime() - yearStart.getTime()) / 86400000 - 3 + ((yearStart.getUTCDay() + 6) % 7)) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Counts per ISO week; the latest mark of a finding wins. */
export function weeklyStats(events: LogEvent[]): WeekStats[] {
  const verdicts = new Map<string, Verdict>();
  for (const e of events) if (e.type === 'mark') verdicts.set(e.id, e.verdict);
  const weeks = new Map<string, WeekStats>();
  const bucket = (at: string) => {
    const week = isoWeek(at);
    let s = weeks.get(week);
    if (!s) weeks.set(week, (s = { week, runs: 0, findings: 0, hit: 0, false: 0, unmarked: 0 }));
    return s;
  };
  for (const e of events) {
    if (e.type === 'run') bucket(e.at).runs += 1;
    if (e.type === 'finding') {
      const s = bucket(e.at);
      s.findings += 1;
      const v = verdicts.get(e.id);
      if (v === 'hit') s.hit += 1;
      else if (v === 'false') s.false += 1;
      else s.unmarked += 1;
    }
  }
  return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week));
}

export interface RepoSummary {
  runs: number;
  findings: number;
  hit: number;
  false: number;
  unmarked: number;
  /** Newest finding of each unmarked group, newest first. */
  open: FindingEvent[];
}

/**
 * One repository's totals, optionally only events at or after `since`. Every check that stages the
 * same problem logs it again (a retried commit, a manual run of the hook), so findings are grouped by
 * rule, path, line and detail: a group counts once, and the latest mark on any of its ids marks it.
 */
export function summarize(events: LogEvent[], since?: Date): RepoSummary {
  const marks = new Map<string, { verdict: Verdict; order: number }>();
  events.forEach((e, order) => {
    if (e.type === 'mark') marks.set(e.id, { verdict: e.verdict, order });
  });
  const inRange = (at: string) => since === undefined || new Date(at) >= since;
  const groups = new Map<string, { newest: FindingEvent; verdict?: Verdict; order: number }>();
  let runs = 0;
  for (const e of events) {
    if (!inRange(e.at)) continue;
    if (e.type === 'run') runs += 1;
    if (e.type !== 'finding') continue;
    const key = `${e.rule}\0${e.path}\0${e.line}\0${e.detail}`;
    const group = groups.get(key) ?? { newest: e, order: -1 };
    if (e.at >= group.newest.at) group.newest = e;
    const mark = marks.get(e.id);
    if (mark && mark.order > group.order) Object.assign(group, { verdict: mark.verdict, order: mark.order });
    groups.set(key, group);
  }
  const all = [...groups.values()];
  const open = all.filter((g) => g.verdict === undefined).map((g) => g.newest);
  return {
    runs,
    findings: all.length,
    hit: all.filter((g) => g.verdict === 'hit').length,
    false: all.filter((g) => g.verdict === 'false').length,
    unmarked: open.length,
    open: open.sort((a, b) => b.at.localeCompare(a.at)),
  };
}
