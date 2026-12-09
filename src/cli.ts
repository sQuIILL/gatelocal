#!/usr/bin/env -S npx tsx
/**
 * GateLocal CLI.
 *
 *   gatelocal check [--repo DIR] [--config FILE] [--commit SHA | --base REF] [--report-only]
 *                   [--format text|json|github|sarif] [--baseline FILE]
 *       Checks staged changes (default), one commit, or what HEAD adds on top of REF.
 *       Exit 1 on findings of enforce rules unless --report-only.
 *       Staged checks are logged to <git-common-dir>/gatelocal/log.jsonl.
 *   gatelocal test [--config FILE]
 *   gatelocal coverage [--repo DIR] [--config FILE] [--base REF] [--strict]
 *   gatelocal baseline [--repo DIR] [--config FILE] [--commit REF] [--out FILE]
 *   gatelocal weaken --base REF [--repo DIR] [--config FILE]
 *   gatelocal hook [--config FILE] [--mode shadow|rules]
 *       Reads a Claude Code PreToolUse event on stdin and checks the tool call.
 *   gatelocal mark <id> hit|false [--repo DIR]
 *   gatelocal stats [--repo DIR]
 *   gatelocal report [DIR...] [--since DATE]
 *       Totals for several repositories and every unmarked finding, with its mark command.
 *   gatelocal backtest --since DATE [--repo DIR] [--config FILE] [--out FILE]
 *
 * Exit 2 on a usage, config or git error. Nothing leaves the machine.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { backtest, backtestSummary, backtestTsv } from './backtest.js';
import { applyBaseline, buildBaseline, formatBaseline, loadBaseline } from './baseline.js';
import { loadConfig, type Config } from './config.js';
import { coverage, diskEnv, formatCoverage, hasUncovered, parseBaseConfig } from './coverage.js';
import { commitChanges, isIgnored, rangeChanges, repoRoot, showFile, stagedChanges } from './diff.js';
import { logPath, readLog, recordMark, recordRun, summarize, weeklyStats, type Verdict } from './log.js';
import { formatGithub, formatReport, formatSarif, formatSummaries } from './report.js';
import { runRules } from './rules/index.js';
import { loadCheckedConfig, runRuleTests } from './ruletests.js';
import { parseHookInput, runHook, type HookMode } from './hook.js';
import { formatWeakenings, weakenings } from './weaken.js';

const USAGE = `Usage:
  gatelocal check [--repo DIR] [--config FILE] [--commit SHA | --base REF] [--report-only]
                  [--format text|json|github|sarif] [--baseline FILE]
  gatelocal test [--config FILE]
  gatelocal coverage [--repo DIR] [--config FILE] [--base REF] [--strict]
  gatelocal baseline [--repo DIR] [--config FILE] [--commit REF] [--out FILE]
  gatelocal weaken --base REF [--repo DIR] [--config FILE]
  gatelocal hook [--config FILE] [--mode shadow|rules]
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
      base: { type: 'string' },
      'report-only': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      format: { type: 'string' },
      baseline: { type: 'string' },
      strict: { type: 'boolean', default: false },
      mode: { type: 'string', default: 'shadow' },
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
      if (values.commit && values.base) return usage('check: use --commit or --base, not both');
      if (values.json && values.format && values.format !== 'json') return usage('check: --json and --format disagree');
      const format = values.json ? 'json' : (values.format ?? 'text');
      if (!['text', 'json', 'github', 'sarif'].includes(format)) return usage(`check: unknown --format "${format}"`);
      const config = loadCheckedConfig(configPath);
      const changes = values.commit
        ? commitChanges(repo, values.commit)
        : values.base
          ? rangeChanges(repo, values.base)
          : stagedChanges(repo);
      const all = runRules(config, changes);
      const { kept: findings, known } = values.baseline
        ? applyBaseline(all, loadBaseline(resolve(values.baseline)))
        : { kept: all, known: [] };
      const logged = changes.ref === 'staged';
      const ids = logged ? recordRun(logPath(repo), changes.ref, findings).map((f) => f.id) : undefined;
      if (format === 'json') console.log(JSON.stringify({ ref: changes.ref, findings, ids: ids ?? null, known: known.length }, null, 2));
      else if (format === 'github') console.log(formatGithub(findings));
      else if (format === 'sarif') console.log(formatSarif(findings));
      else console.log(formatReport(changes.ref, findings, ids, known.length));
      const blocking = findings.some((f) => f.level === 'enforce');
      if (blocking && values['report-only'] && format === 'text') console.log('\n(report-only: commit not blocked)');
      return blocking && !values['report-only'] ? 1 : 0;
    }
    case 'test': {
      const config = loadConfig(configPath);
      let failed = 0;
      for (const rule of config.rules) {
        const result = runRuleTests(rule);
        failed += result.failures.length;
        if (result.cases === 0) console.log(`no tests  ${rule.id}`);
        else if (result.failures.length === 0) console.log(`ok        ${rule.id}  (${result.cases} case(s))`);
        else for (const f of result.failures) console.log(`FAIL      ${f}`);
      }
      return failed > 0 ? 1 : 0;
    }
    case 'coverage': {
      const config = loadCheckedConfig(configPath);
      const root = repoRoot(repo);
      let base: { config: Config; readDoc: (doc: string) => string | null } | undefined;
      if (values.base) {
        const ref = values.base;
        const rel = trackedPath(root, configPath);
        // A rule file kept outside the repository has no history there: compare documents only.
        const baseConfig = rel === null ? config : parseBaseConfig(showFile(root, ref, rel), `${ref}:${rel}`);
        if (baseConfig) base = { config: baseConfig, readDoc: (doc) => showFile(root, ref, doc) };
      }
      const result = coverage(config, diskEnv(root, (path) => isIgnored(root, path)), base);
      console.log(formatCoverage(result));
      const strictFail = values.strict && (hasUncovered(result) || result.stale.length > 0);
      return result.problems.length > 0 || result.drift.length > 0 || strictFail ? 1 : 0;
    }
    case 'baseline': {
      const config = loadCheckedConfig(configPath);
      const baseline = buildBaseline(repo, config, values.commit ?? 'HEAD');
      const out = resolve(values.out ?? resolve(repo, 'gatelocal.baseline.json'));
      writeFileSync(out, formatBaseline(baseline));
      console.log(`Recorded ${baseline.entries.length} existing line-level finding(s) at ${baseline.ref.slice(0, 12)} in ${out}`);
      return 0;
    }
    case 'hook': {
      const mode = values.mode as HookMode;
      if (mode !== 'shadow' && mode !== 'rules') return usage(`hook: --mode must be shadow or rules, not "${mode}"`);
      const input = parseHookInput(readFileSync(0, 'utf8'));
      // The rule file defaults to gatelocal.yml at the root of the repository the agent works in.
      const hookConfig = values.config ? configPath : resolve(repoRoot(input.cwd), 'gatelocal.yml');
      const result = runHook(loadCheckedConfig(hookConfig), input, mode);
      if (result.output) console.log(JSON.stringify(result.output));
      return 0;
    }
    case 'weaken': {
      if (!values.base) return usage('weaken needs --base REF (the commit to compare the rule file with)');
      const head = loadCheckedConfig(configPath);
      const root = repoRoot(repo);
      const rel = trackedPath(root, configPath);
      if (rel === null) {
        console.error(`weaken: ${configPath} is outside the repository, so it has no version at ${values.base}`);
        return 2;
      }
      const base = parseBaseConfig(showFile(root, values.base, rel), `${values.base}:${rel}`);
      if (!base) {
        console.log(`GateLocal: no ${rel} at ${values.base}; nothing to compare.`);
        return 0;
      }
      const list = weakenings(base, head);
      console.log(formatWeakenings(list, values.base));
      return list.some((w) => !w.declared) ? 1 : 0;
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
      const config = loadCheckedConfig(configPath);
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

function usage(problem: string): number {
  console.error(`${problem}\n${USAGE}`);
  return 2;
}

/** The rule file's path inside the repository, or null when it lives outside it. */
function trackedPath(root: string, file: string): string | null {
  const rel = relative(root, file);
  return rel.startsWith('..') || isAbsolute(rel) ? null : rel.split('\\').join('/');
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`gatelocal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
