import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../src/config.js';

const ok = `
version: 1
rules:
  - id: no-db
    kind: forbid-staged-path
    message: Do not commit databases
    source: CLAUDE.md:40
    files: ['data/*.db']
  - id: colors
    kind: forbid-added-pattern
    message: Use band-colors helpers
    source: AGENTS.md:20
    files: ['features/**/*.tsx']
    allow: ['**/*.test.tsx']
    pattern: '(bg|text)-(emerald|red)-\\d'
    flags: i
`;

describe('config', () => {
  it('parses valid rules with defaults', () => {
    const cfg = parseConfig(ok);
    expect(cfg.rules).toHaveLength(2);
    expect(cfg.rules[0]).toMatchObject({ id: 'no-db', allow: [], files: ['data/*.db'] });
    const colors = cfg.rules[1];
    if (colors.kind !== 'forbid-added-pattern') throw new Error('wrong kind');
    expect(colors.pattern.test('BG-RED-500')).toBe(true);
  });

  const broken: Array<[string, string, RegExp]> = [
    ['unknown kind', 'version: 1\nrules:\n  - {id: a, kind: magic, message: m, source: s}', /unknown kind "magic"/],
    ['unknown key', "version: 1\nrules:\n  - {id: a, kind: forbid-staged-path, message: m, source: s, files: [x], pattren: y}", /unknown key "pattren"/],
    ['bad regex', "version: 1\nrules:\n  - {id: a, kind: forbid-added-pattern, message: m, source: s, files: [x], pattern: '('}", /not a valid regex/],
    ['global flag', "version: 1\nrules:\n  - {id: a, kind: forbid-added-pattern, message: m, source: s, files: [x], pattern: a, flags: g}", /must not contain g/],
    ['missing files', 'version: 1\nrules:\n  - {id: a, kind: forbid-staged-path, message: m, source: s}', /"files" is required/],
    ['missing source', 'version: 1\nrules:\n  - {id: a, kind: forbid-staged-path, message: m, files: [x]}', /"source"/],
    ['import without targets', 'version: 1\nrules:\n  - {id: a, kind: forbid-import, message: m, source: s, files: [x]}', /needs "targets" or "modules"/],
    ['duplicate id', "version: 1\nrules:\n  - {id: a, kind: forbid-staged-path, message: m, source: s, files: [x]}\n  - {id: a, kind: forbid-staged-path, message: m, source: s, files: [y]}", /duplicate rule id/],
    ['wrong version', 'version: 2\nrules: []', /"version" must be 1/],
    ['empty rules', 'version: 1\nrules: []', /non-empty list/],
    ['top-level typo', 'version: 1\nrule: []', /unknown top-level key/],
    ['invalid yaml', 'version: [1', /invalid YAML/],
  ];
  it.each(broken)('throws on %s', (_name, text, message) => {
    expect(() => parseConfig(text)).toThrow(ConfigError);
    expect(() => parseConfig(text)).toThrow(message);
  });

  const sha = 'a'.repeat(40);
  const target = (fields: string) => `${ok}target:\n${fields}`;
  const fullTarget = `  repo: owner/name\n  doc: AGENTS.md\n  doc_commit: ${sha}\n  since: 2026-04-26\n  pinned: ${sha}\n`;

  it('has no target unless one is given', () => {
    expect(parseConfig(ok).target).toBeUndefined();
  });

  it('parses a target block', () => {
    expect(parseConfig(target(fullTarget)).target).toEqual({
      repo: 'owner/name',
      doc: 'AGENTS.md',
      doc_commit: sha,
      since: '2026-04-26',
      pinned: sha,
    });
  });

  const brokenTargets: Array<[string, string, RegExp]> = [
    ['missing pinned', fullTarget.replace(/  pinned:.*\n/, ''), /"pinned" must be a full 40-character commit hash/],
    ['short hash', fullTarget.replace(`doc_commit: ${sha}`, 'doc_commit: abc123'), /"doc_commit" must be a full/],
    ['repo without owner', fullTarget.replace('owner/name', 'name'), /"repo" must be GitHub owner\/name/],
    ['bad date', fullTarget.replace('2026-04-26', 'April 2026'), /"since" must be a YYYY-MM-DD date/],
    ['unknown key', `${fullTarget}  branch: main\n`, /unknown key "branch"/],
  ];
  it.each(brokenTargets)('throws on target with %s', (_name, fields, message) => {
    expect(() => parseConfig(target(fields))).toThrow(ConfigError);
    expect(() => parseConfig(target(fields))).toThrow(message);
  });
});
