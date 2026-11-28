import { basename } from 'node:path';
import type { RepoSummary } from './log.js';
import type { Violation } from './rules/index.js';

/** Terminal report; `ids` (same order as findings) adds the mark command per finding. */
export function formatReport(ref: string, findings: Violation[], ids?: string[]): string {
  const where = ref === 'staged' ? 'staged changes' : `commit ${ref.slice(0, 12)}`;
  if (findings.length === 0) return `GateLocal: no findings in ${where}.`;
  const lines = [`GateLocal: ${findings.length} finding(s) in ${where}`];
  findings.forEach((v, i) => {
    const loc = v.line === null ? v.path : `${v.path}:${v.line}`;
    lines.push('', `  ${loc}  [${v.rule}]  ${v.detail}`, `      ${v.message}  (${v.source})`);
    if (ids) lines.push(`      id ${ids[i]} → gatelocal mark ${ids[i]} hit|false`);
  });
  return lines.join('\n');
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
