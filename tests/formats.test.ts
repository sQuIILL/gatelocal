import { describe, expect, it } from 'vitest';
import { formatGithub, formatReport, formatSarif } from '../src/report.js';
import type { Violation } from '../src/rules/index.js';

const v = (over: Partial<Violation>): Violation => ({
  rule: 'r1', kind: 'forbid-added-pattern', path: 'src/a.ts', line: 3, message: 'Do not', source: 'AGENTS.md:1', detail: 'bad()', level: 'enforce', ...over,
});

describe('report formats', () => {
  const findings = [v({}), v({ rule: 'r2', level: 'warn', line: null, path: 'data/x,y.db', detail: 'added data/x,y.db' }), v({ rule: 'r3', level: 'shadow' })];

  it('text: tags warn, hides shadow and counts what the baseline left out', () => {
    const text = formatReport('staged', findings, ['id1', 'id2', 'id3'], 4);
    expect(text).toContain('GateLocal: 2 finding(s) in staged changes');
    expect(text).toContain('  data/x,y.db  [r2]  (warn)  added data/x,y.db');
    expect(text).toContain('id id2 → gatelocal mark id2 hit|false');
    expect(text).not.toContain('[r3]');
    expect(text).toContain('1 finding(s) of shadow rules logged, not shown.');
    expect(text).toContain('4 finding(s) already in the baseline, not shown.');
    expect(formatReport('a'.repeat(40) + '..' + 'b'.repeat(40), [])).toBe(`GateLocal: no findings in changes ${'a'.repeat(12)}..${'b'.repeat(12)}.`);
  });

  it('github: error for enforce, warning for warn, escaped properties', () => {
    expect(formatGithub(findings).split('\n')).toEqual([
      '::error file=src/a.ts,line=3,title=GateLocal r1::Do not (AGENTS.md:1): bad()',
      '::warning file=data/x%2Cy.db,title=GateLocal r2::Do not (AGENTS.md:1): added data/x,y.db',
    ]);
  });

  it('sarif: one result per shown finding, region only with a line', () => {
    const log = JSON.parse(formatSarif(findings));
    expect(log.version).toBe('2.1.0');
    expect(log.runs[0].tool.driver.rules.map((r: { id: string }) => r.id)).toEqual(['r1', 'r2']);
    expect(log.runs[0].results).toEqual([
      expect.objectContaining({ ruleId: 'r1', level: 'error', locations: [{ physicalLocation: { artifactLocation: { uri: 'src/a.ts' }, region: { startLine: 3 } } }] }),
      expect.objectContaining({ ruleId: 'r2', level: 'warning', locations: [{ physicalLocation: { artifactLocation: { uri: 'data/x,y.db' } } }] }),
    ]);
  });
});
