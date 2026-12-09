import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { coverage, formatCoverage, splitBlocks } from '../src/coverage.js';

const DOC = `# Project

Intro paragraph without rules.

- One agent = one stage. Agents never call
  each other.
- Keep functions small; you must not
  hide errors.
- Prefer short names.

\`\`\`sh
never-run-this
\`\`\`

| Rule | Never in a table |

Always run the tests.
`;

const config = (sources: string[], prose = '') =>
  parseConfig(
    `version: 1\n${prose}rules:\n${sources
      .map((s, i) => `  - {id: r${i}, kind: forbid-staged-path, message: m, source: '${s}', files: [x]}`)
      .join('\n')}`
  );

const read = (docs: Record<string, string>) => (doc: string) => docs[doc] ?? null;

describe('splitBlocks', () => {
  it('splits paragraphs and list items and skips headings, tables and fenced code', () => {
    expect(splitBlocks(DOC).map((b) => [b.from, b.to])).toEqual([
      [3, 3],
      [5, 6],
      [7, 8],
      [9, 9],
      [17, 17],
    ]);
    expect(splitBlocks(DOC)[1].text).toBe('- One agent = one stage. Agents never call each other.');
  });
});

describe('coverage', () => {
  it('sorts instructions into cited, prose and not decided', () => {
    const result = coverage(config(['CLAUDE.md:6'], "prose: ['CLAUDE.md:17']\n"), read({ 'CLAUDE.md': DOC }));
    expect(result.problems).toEqual([]);
    expect(result.docs[0].blocks.map((b) => [b.from, b.status, b.rules])).toEqual([
      [5, 'cited', ['r0']],
      [7, 'uncovered', []],
      [17, 'prose', []],
    ]);
    expect(formatCoverage(result)).toContain('CLAUDE.md: 3 instruction(s), 1 cited by a rule, 1 marked prose, 1 not decided');
    expect(formatCoverage(result)).toContain('  CLAUDE.md:7-8  - Keep functions small; you must not hide errors.');
  });

  it('reports citations that point at nothing', () => {
    const result = coverage(config(['CLAUDE.md:400', 'CLAUDE.md:2', 'AGENTS.md:1', 'see CLAUDE.md']), read({ 'CLAUDE.md': DOC }));
    expect(result.problems).toEqual([
      expect.stringMatching(/^rule r3: .*"see CLAUDE.md" is not a citation/),
      'AGENTS.md: cited by r2 but not found',
      'rule r0: CLAUDE.md:400 is past the end of CLAUDE.md (17 lines)',
      'rule r1: CLAUDE.md:2 is blank',
    ]);
  });

  it('notes a citation of a block that states no absolute', () => {
    const result = coverage(config(['CLAUDE.md:9']), read({ 'CLAUDE.md': DOC }));
    expect(result.notes).toEqual([expect.stringContaining('rule r0: CLAUDE.md:9 states no never/always/must')]);
  });

  it('reports drift when the cited text differs from the base', () => {
    const before = DOC;
    const after = DOC.replace('Intro paragraph without rules.', 'Intro.\n\nA new line pushes everything down.');
    const result = coverage(config(['CLAUDE.md:6']), read({ 'CLAUDE.md': after }), {
      config: config(['CLAUDE.md:6']),
      readDoc: read({ 'CLAUDE.md': before }),
    });
    expect(result.drift).toEqual([expect.stringContaining('rule r0: cited text changed')]);
    const unchanged = coverage(config(['CLAUDE.md:8']), read({ 'CLAUDE.md': after }), {
      config: config(['CLAUDE.md:6']),
      readDoc: read({ 'CLAUDE.md': before }),
    });
    expect(unchanged.drift).toEqual([]);
  });
});
