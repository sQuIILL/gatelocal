import { basename } from 'node:path';
import type { RepoSummary } from './log.js';
import type { Violation } from './rules/index.js';

function describeRef(ref: string): string {
  if (ref === 'staged') return 'staged changes';
  const range = /^([0-9a-f]+)\.\.([0-9a-f]+)$/.exec(ref);
  if (range) return `changes ${range[1].slice(0, 12)}..${range[2].slice(0, 12)}`;
  return `commit ${ref.slice(0, 12)}`;
}

/**
 * Terminal report; `ids` (same order as findings) adds the mark command per finding.
 * Findings of `shadow` rules are only counted; `known` is how many the baseline left out.
 */
export function formatReport(ref: string, findings: Violation[], ids?: string[], known = 0): string {
  const where = describeRef(ref);
  const shown = findings.map((v, i) => ({ v, id: ids?.[i] })).filter(({ v }) => v.level !== 'shadow');
  const shadow = findings.length - shown.length;
  const tail: string[] = [];
  if (shadow > 0) tail.push(`${shadow} finding(s) of shadow rules logged, not shown.`);
  if (known > 0) tail.push(`${known} finding(s) already in the baseline, not shown.`);
  const lines = shown.length === 0 ? [`GateLocal: no findings in ${where}.`] : [`GateLocal: ${shown.length} finding(s) in ${where}`];
  for (const { v, id } of shown) {
    const loc = v.line === null ? v.path : `${v.path}:${v.line}`;
    const level = v.level === 'warn' ? '  (warn)' : '';
    lines.push('', `  ${loc}  [${v.rule}]${level}  ${v.detail}`, `      ${v.message}  (${v.source})`);
    if (id) lines.push(`      id ${id} → gatelocal mark ${id} hit|false`);
  }
  if (tail.length > 0) lines.push('', ...tail);
  return lines.join('\n');
}

/** GitHub Actions workflow commands: `::error` for enforce, `::warning` for warn; shadow is left out. */
export function formatGithub(findings: Violation[]): string {
  const data = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const prop = (s: string) => data(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
  return findings
    .filter((v) => v.level !== 'shadow')
    .map((v) => {
      const props = [`file=${prop(v.path)}`, ...(v.line === null ? [] : [`line=${v.line}`]), `title=${prop(`GateLocal ${v.rule}`)}`];
      return `::${v.level === 'enforce' ? 'error' : 'warning'} ${props.join(',')}::${data(`${v.message} (${v.source}): ${v.detail}`)}`;
    })
    .join('\n');
}

const SARIF_LEVEL = { enforce: 'error', warn: 'warning', shadow: 'note' } as const;

/** SARIF 2.1.0 for code scanning; shadow findings are left out. */
export function formatSarif(findings: Violation[]): string {
  const shown = findings.filter((v) => v.level !== 'shadow');
  const rules = [...new Map(shown.map((v) => [v.rule, v])).values()].map((v) => ({
    id: v.rule,
    shortDescription: { text: v.message },
    properties: { source: v.source },
  }));
  const results = shown.map((v) => ({
    ruleId: v.rule,
    level: SARIF_LEVEL[v.level],
    message: { text: `${v.message} (${v.source}): ${v.detail}` },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: v.path },
          ...(v.line === null ? {} : { region: { startLine: v.line } }),
        },
      },
    ],
  }));
  const log = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'GateLocal', informationUri: 'https://github.com/sQuIILL/gatelocal', rules } }, results }],
  };
  return JSON.stringify(log, null, 2);
}

/** Totals per repository, then every unmarked finding with the command that marks it. */
export function formatSummaries(rows: { repo: string; summary: RepoSummary }[]): string {
  const lines = ['repo\truns\tfindings\thit\tfalse\tunmarked'];
  for (const { repo, summary: s } of rows) {
    lines.push([basename(repo), s.runs, s.findings, s.hit, s.false, s.unmarked].join('\t'));
  }
  const open = rows.flatMap(({ repo, summary }) => summary.open.map((f) => ({ repo, f })));
  if (open.length === 0) return lines.join('\n');
  lines.push('', `Unmarked findings (${open.length}):`);
  for (const { repo, f } of open) {
    const loc = f.line === null ? f.path : `${f.path}:${f.line}`;
    lines.push(
      '',
      `  ${basename(repo)}  ${f.at.slice(0, 10)}  ${loc}  [${f.rule}]  ${f.detail}`,
      `      ${f.message}  (${f.source})`,
      `      gatelocal mark ${f.id} hit|false --repo ${repo}`,
    );
  }
  return lines.join('\n');
}
