/**
 * Backtest: runs the rules over every first-parent commit since a date, as if the hook had been
 * installed then. For each line-level finding it checks whether the offending line is still in
 * the file at HEAD. "gone_at_head" is a signal that someone later removed it (often a fix),
 * not proof: a refactor removes lines too, so every finding still needs a human verdict.
 */
import type { Config } from './config.js';
import { commitChanges, git } from './diff.js';
import { runRules, type Violation } from './rules/index.js';

export type Fate = 'still_at_head' | 'gone_at_head' | 'file_gone_at_head' | 'not_line_level';

export interface BacktestFinding extends Violation {
  commit: string;
  date: string;
  subject: string;
  fate: Fate;
}

export interface BacktestError {
  commit: string;
  subject: string;
  error: string;
}

export interface BacktestResult {
  since: string;
  commits: number;
  findings: BacktestFinding[];
  errors: BacktestError[];
}

function headReader(repo: string): (path: string) => string | null {
  const cache = new Map<string, string | null>();
  return (path) => {
    if (!cache.has(path)) {
      let content: string | null = null;
      try {
        content = git(repo, ['cat-file', 'blob', `HEAD:${path}`]);
      } catch {
        content = null; // path absent at HEAD
      }
      cache.set(path, content);
    }
    return cache.get(path) ?? null;
  };
}

export function backtest(repo: string, config: Config, since: string): BacktestResult {
  const log = git(repo, ['log', '--first-parent', '--reverse', `--since=${since}`, '--format=%H%x09%cs%x09%s', 'HEAD']);
  const commits = log
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => {
      const [sha, date, ...subject] = l.split('\t');
      return { sha, date, subject: subject.join('\t') };
    });
  const atHead = headReader(repo);
  const findings: BacktestFinding[] = [];
  const errors: BacktestError[] = [];
  for (const c of commits) {
    try {
      const changes = commitChanges(repo, c.sha);
      for (const v of runRules(config, changes)) {
        let fate: Fate = 'not_line_level';
        const added = v.line === null ? undefined : changes.files.find((f) => f.path === v.path)?.added.find((l) => l.line === v.line);
        if (added && added.text.trim() !== '') {
          const head = atHead(v.path);
          if (head === null) fate = 'file_gone_at_head';
          else fate = head.split('\n').some((l) => l.trim() === added.text.trim()) ? 'still_at_head' : 'gone_at_head';
        }
        findings.push({ ...v, commit: c.sha, date: c.date, subject: c.subject, fate });
      }
    } catch (error) {
      errors.push({ commit: c.sha, subject: c.subject, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { since, commits: commits.length, findings, errors };
}

function cell(value: string | number | null): string {
  return value === null ? '' : String(value).replace(/[\t\r\n]+/g, ' ');
}

export function backtestTsv(result: BacktestResult): string {
  const header = ['commit', 'date', 'subject', 'rule', 'path', 'line', 'fate', 'detail'];
  const rows = result.findings.map((f) =>
    [f.commit.slice(0, 12), f.date, f.subject, f.rule, f.path, f.line, f.fate, f.detail].map(cell).join('\t')
  );
  const errors = result.errors.map((e) => [e.commit.slice(0, 12), '', e.subject, 'ERROR', '', '', '', e.error].map(cell).join('\t'));
  return `${[header.join('\t'), ...rows, ...errors].join('\n')}\n`;
}

export function backtestSummary(result: BacktestResult): string {
  const withFindings = new Set(result.findings.map((f) => f.commit)).size;
  const lines = [
    `Backtest since ${result.since}: ${result.commits} commit(s), ${withFindings} with findings, ${result.findings.length} finding(s), ${result.errors.length} error(s).`,
  ];
  const byRule = new Map<string, Record<Fate, number>>();
  for (const f of result.findings) {
    const counts = byRule.get(f.rule) ?? { still_at_head: 0, gone_at_head: 0, file_gone_at_head: 0, not_line_level: 0 };
    counts[f.fate] += 1;
    byRule.set(f.rule, counts);
  }
  if (byRule.size > 0) {
    lines.push('rule\tstill_at_head\tgone_at_head\tfile_gone_at_head\tnot_line_level');
    for (const [rule, c] of byRule) {
      lines.push([rule, c.still_at_head, c.gone_at_head, c.file_gone_at_head, c.not_line_level].join('\t'));
    }
  }
  for (const e of result.errors) lines.push(`ERROR ${e.commit.slice(0, 12)} ${e.subject}: ${e.error}`);
  return lines.join('\n');
}
