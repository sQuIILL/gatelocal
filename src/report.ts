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
