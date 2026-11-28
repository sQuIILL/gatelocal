#!/usr/bin/env -S npx tsx
/**
 * GateLocal CLI.
 *
 *   gatelocal check [--repo DIR] [--config FILE] [--commit SHA] [--report-only] [--json]
 *       Checks staged changes (default) or one commit. Exit 1 on findings unless --report-only.
 *       Staged checks are logged to <git-common-dir>/gatelocal/log.jsonl.
 *   gatelocal mark <id> hit|false [--repo DIR]
 *   gatelocal stats [--repo DIR]
 *   gatelocal report [DIR...] [--since DATE]
 *       Totals for several repositories and every unmarked finding, with its mark command.
 *   gatelocal backtest --since DATE [--repo DIR] [--config FILE] [--out FILE]
 *
 * Exit 2 on a usage, config or git error. Nothing leaves the machine.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { backtest, backtestSummary, backtestTsv } from './backtest.js';
import { loadConfig } from './config.js';
import { commitChanges, stagedChanges } from './diff.js';
import { logPath, readLog, recordMark, recordRun, summarize, weeklyStats, type Verdict } from './log.js';
import { formatReport, formatSummaries } from './report.js';
import { runRules } from './rules/index.js';

const USAGE = `Usage:
  gatelocal check [--repo DIR] [--config FILE] [--commit SHA] [--report-only] [--json]
  gatelocal mark <id> hit|false [--repo DIR]
  gatelocal stats [--repo DIR]
  gatelocal report [DIR...] [--since DATE]
  gatelocal backtest --since DATE [--repo DIR] [--config FILE] [--out FILE]`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: 'string', default: '.' },
      config: { type: 'string' },
      commit: { type: 'string' },
      'report-only': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      since: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const repo = resolve(values.repo);
  const configPath = resolve(values.config ?? resolve(repo, 'gatelocal.yml'));

  switch (command) {
    case 'check': {
      const config = loadConfig(configPath);
      const changes = values.commit ? commitChanges(repo, values.commit) : stagedChanges(repo);
      const findings = runRules(config, changes);
      const ids = values.commit ? undefined : recordRun(logPath(repo), changes.ref, findings).map((f) => f.id);
      if (values.json) console.log(JSON.stringify({ ref: changes.ref, findings, ids: ids ?? null }, null, 2));
      else console.log(formatReport(changes.ref, findings, ids));
      if (findings.length > 0 && values['report-only']) console.log('\n(report-only: commit not blocked)');
      return findings.length > 0 && !values['report-only'] ? 1 : 0;
    }
    case 'mark': {
      const [id, verdict] = rest;
      if (!id || (verdict !== 'hit' && verdict !== 'false')) {
        console.error(USAGE);
        return 2;
      }
      const finding = recordMark(logPath(repo), id, verdict as Verdict);
      console.log(`Marked ${id} as ${verdict}: ${finding.path}${finding.line ? `:${finding.line}` : ''} [${finding.rule}]`);
      return 0;
    }
    case 'stats': {
      const path = logPath(repo);
      const weeks = weeklyStats(readLog(path));
      if (weeks.length === 0) {
        console.log(`No runs logged yet in ${path}.`);
        return 0;
      }
      console.log('week\truns\tfindings\thit\tfalse\tunmarked');
      for (const w of weeks) console.log([w.week, w.runs, w.findings, w.hit, w.false, w.unmarked].join('\t'));
      return 0;
    }
    case 'report': {
      let since: Date | undefined;
      if (values.since !== undefined) {
        since = new Date(values.since);
        if (Number.isNaN(since.getTime())) {
          console.error(`report: --since "${values.since}" is not a date (use e.g. 2026-11-23)`);
          return 2;
        }
      }
      const repos = (rest.length > 0 ? rest : ['.']).map((dir) => resolve(dir));
      const rows = repos.map((dir) => ({ repo: dir, summary: summarize(readLog(logPath(dir)), since) }));
      console.log(formatSummaries(rows));
      return 0;
    }
    case 'backtest': {
      if (!values.since) {
        console.error('backtest needs --since (a date git understands, e.g. 2026-08-28)');
        return 2;
      }
      const config = loadConfig(configPath);
      const result = backtest(repo, config, values.since);
      const out = resolve(values.out ?? 'backtest.tsv');
      writeFileSync(out, backtestTsv(result));
      console.log(backtestSummary(result));
      console.log(`Details: ${out}`);
      return 0;
    }
    default:
      console.error(`Unknown command "${command}"\n${USAGE}`);
      return 2;
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`gatelocal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
