import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TempRepo } from './helpers.js';

const CLI = resolve(__dirname, '../src/cli.ts');
const TSX = resolve(__dirname, '../node_modules/.bin/tsx');
function cli(cwd: string, ...args: string[]) {
  return spawnSync(TSX, [CLI, ...args], { cwd, encoding: 'utf8' });
}

const RULES = `version: 1
rules:
  - id: no-red
    kind: forbid-added-pattern
    message: Use band-colors helpers
    source: AGENTS.md:3
    files: ['**/*.tsx']
    pattern: 'bg-red-\\d'
    tests:
      - expect: fail
        files: [{ path: a.tsx, add: ['bg-red-500'] }]
  - id: no-db
    kind: forbid-staged-path
    message: Do not commit databases
    source: AGENTS.md:5
    files: ['data/*.db']
    level: warn
`;
const DOC = '# Rules\n\n- Never use raw red classes.\n\n- Never commit data/*.db.\n\n- Always run the tests.\n';

let repo: TempRepo;
beforeEach(() => {
  repo = new TempRepo();
  repo.write('gatelocal.yml', RULES).write('AGENTS.md', DOC).commit('rules');
});
afterEach(() => repo.remove());

describe('check levels, range and formats', () => {
  it('a warn finding does not fail the check; an enforce finding does', () => {
    repo.write('data/x.db', 'db').stage();
    const warnOnly = cli(repo.dir, 'check');
    expect(warnOnly.status).toBe(0);
    expect(warnOnly.stdout).toContain('[no-db]  (warn)');
    repo.write('a.tsx', '<a className="bg-red-500" />\n').stage();
    expect(cli(repo.dir, 'check').status).toBe(1);
  });

  it('--base checks what the branch adds and prints GitHub annotations', () => {
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write('a.tsx', '<a className="bg-red-500" />\n').commit('one');
    repo.write('b.tsx', '<b />\n').commit('two');
    const out = cli(repo.dir, 'check', '--base', 'main', '--format', 'github');
    expect(out.status).toBe(1);
    expect(out.stdout.trim()).toBe('::error file=a.tsx,line=1,title=GateLocal no-red::Use band-colors helpers (AGENTS.md:3): <a className="bg-red-500" />');
    expect(cli(repo.dir, 'check', '--base', 'main', '--commit', 'HEAD').status).toBe(2);
    expect(cli(repo.dir, 'check', '--format', 'xml').status).toBe(2);
  });

  it('--baseline leaves out what already existed', () => {
    repo.write('a.tsx', '<a className="bg-red-500" />\n').commit('legacy red');
    const recorded = cli(repo.dir, 'baseline');
    expect(recorded.status).toBe(0);
    expect(JSON.parse(readFileSync(join(repo.dir, 'gatelocal.baseline.json'), 'utf8')).entries).toHaveLength(1);
    repo.write('a.tsx', '  <a className="bg-red-500" />\n').stage();
    expect(cli(repo.dir, 'check').status).toBe(1);
    const out = cli(repo.dir, 'check', '--baseline', 'gatelocal.baseline.json');
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('1 finding(s) already in the baseline, not shown.');
  });

  it('a failing rule test stops every command with exit 2', () => {
    repo.write('gatelocal.yml', RULES.replace("add: ['bg-red-500']", "add: ['bg-blue-500']")).stage();
    const out = cli(repo.dir, 'check');
    expect(out.status).toBe(2);
    expect(out.stderr).toContain('no-red tests[0]: expected a finding, got none');
    const test = cli(repo.dir, 'test');
    expect(test.status).toBe(1);
    expect(test.stdout).toContain('FAIL      no-red tests[0]');
    expect(test.stdout).toContain('no tests  no-db');
  });
});

describe('coverage and weaken', () => {
  it('coverage lists undecided instructions; --strict fails on them; --base reports drift', () => {
    const out = cli(repo.dir, 'coverage');
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('AGENTS.md: 3 instruction(s), 2 cited by a rule, 0 marked prose, 1 not decided');
    expect(out.stdout).toContain('  AGENTS.md:7  - Always run the tests.');
    expect(cli(repo.dir, 'coverage', '--strict').status).toBe(1);
    repo.write('AGENTS.md', `# Rules\n\nIntro.\n\n${DOC.slice(9)}`).commit('push lines down');
    const drift = cli(repo.dir, 'coverage', '--base', 'HEAD~1');
    expect(drift.status).toBe(1);
    expect(drift.stdout).toContain('rule no-red: cited text changed');
  });

  it('weaken fails on an undeclared weakening and passes once a reason is given', () => {
    repo.write('gatelocal.yml', RULES.replace('    level: warn\n', '    level: shadow\n')).commit('quieter');
    const out = cli(repo.dir, 'weaken', '--base', 'HEAD~1');
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('[no-db] level lowered from warn to shadow');
    repo.write('gatelocal.yml', RULES.replace('    level: warn\n', '    level: shadow\n    reason: Noisy on generated files\n')).commit('declared');
    expect(cli(repo.dir, 'weaken', '--base', 'HEAD~2').status).toBe(0);
    expect(cli(repo.dir, 'weaken').status).toBe(2);
  });
});
