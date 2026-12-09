import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { addedBetween, runHook, stagedByCommand, type HookInput } from '../src/hook.js';
import { logPath, readLog } from '../src/log.js';
import { TempRepo } from './helpers.js';

const RULES = `version: 1
rules:
  - id: agents-isolated
    kind: forbid-import
    message: Agents never import other agents
    source: CLAUDE.md:22
    files: ['src/agents/*.ts']
    targets: ['src/agents/*.ts']
  - id: no-red
    kind: forbid-added-pattern
    message: Use band-colors helpers
    source: AGENTS.md:20
    files: ['**/*.tsx']
    pattern: 'bg-red-\\d'
    level: warn
  - id: no-db
    kind: forbid-staged-path
    message: Do not stage databases unless asked
    source: CLAUDE.md:46
    files: ['data/*.db']
  - id: contract
    kind: require-companion
    message: Change the API schema with its test
    source: AGENTS.md:14
    files: ['src/api/schema.ts']
    companions: ['tests/*.test.ts']
`;

let repo: TempRepo;
beforeEach(() => {
  repo = new TempRepo();
  repo.write('src/agents/b.ts', 'export const b = 1;\n').write('src/agents/a.ts', 'export const a = 1;\n');
  repo.write('data/x.db', 'db').write('src/api/schema.ts', 'export type C = 1;\n').write('gatelocal.yml', RULES);
  repo.commit('init');
});
afterEach(() => repo.remove());

const config = () => parseConfig(RULES);
const input = (tool_name: string, tool_input: Record<string, unknown>): HookInput => ({
  cwd: repo.dir,
  hook_event_name: 'PreToolUse',
  tool_name,
  tool_input,
});

describe('addedBetween', () => {
  it('finds the lines an edit brings in, with their line numbers after it', () => {
    expect(addedBetween('a\nb\nc\n', 'a\nB\nb\nc\n')).toEqual([{ line: 2, text: 'B' }]);
    expect(addedBetween(null, 'x\ny\n')).toEqual([
      { line: 1, text: 'x' },
      { line: 2, text: 'y' },
    ]);
    expect(addedBetween('a\nb\nc\nd\n', 'a\nc\nb\nd\n')).toEqual([]);
    expect(addedBetween('a\n', 'a\n')).toEqual([]);
  });
});

describe('hook', () => {
  it('shadow mode logs a finding of an Edit and prints nothing', () => {
    const result = runHook(config(), input('Edit', { file_path: join(repo.dir, 'src/agents/a.ts'), old_string: 'export const a = 1;', new_string: "import { b } from './b.js';\nexport const a = b;" }), 'shadow');
    expect(result.output).toBeNull();
    expect(result.findings).toEqual([expect.objectContaining({ rule: 'agents-isolated', line: 1, detail: 'imports ./b.js → src/agents/b.ts' })]);
    const logged = readLog(logPath(repo.dir)).filter((e) => e.type === 'finding');
    expect(logged).toEqual([expect.objectContaining({ ref: 'hook:Edit', rule: 'agents-isolated' })]);
  });

  it('rules mode denies on an enforce finding and adds context on a warn finding', () => {
    const deny = runHook(config(), input('Write', { file_path: join(repo.dir, 'src/agents/c.ts'), content: "import { b } from './b.js';\n" }), 'rules');
    expect(deny.output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('GateLocal [agents-isolated] src/agents/c.ts:1: Agents never import other agents (CLAUDE.md:22)'),
      },
    });
    const warn = runHook(config(), input('Write', { file_path: join(repo.dir, 'ui/a.tsx'), content: '<a className="bg-red-500" />\n' }), 'rules');
    expect(warn.output).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: expect.stringContaining('[no-red]') } });
  });

  it('does not run file-level rules on edits', () => {
    const result = runHook(config(), input('Edit', { file_path: join(repo.dir, 'src/api/schema.ts'), old_string: '= 1', new_string: '= 2' }), 'rules');
    expect(result.findings).toEqual([]);
  });

  it('checks what git add and git commit -a would stage', () => {
    repo.write('data/x.db', 'db2').write('data/new.db', 'n').write('notes.md', 'n\n');
    const staged = (cmd: string) => stagedByCommand(cmd, repo.dir, repo.dir)?.map((f) => `${f.status} ${f.path}`).sort() ?? null;
    expect(staged('npm test')).toBeNull();
    expect(staged('git add notes.md')).toEqual(['added notes.md']);
    expect(staged('git add src/agents/a.ts')).toEqual([]);
    expect(staged('npm test && git add -A && git commit -m x')).toEqual(['added data/new.db', 'added notes.md', 'modified data/x.db']);
    expect(staged('git commit -am "wip"')).toEqual(['modified data/x.db']);
    expect(staged('git -c core.x=y add data/x.db')).toEqual(['modified data/x.db']);
    const viaHook = runHook(config(), input('Bash', { command: 'git add data/x.db' }), 'shadow');
    expect(viaHook.findings.map((v) => v.detail)).toEqual(['modified data/x.db']);
    const result = runHook(config(), input('Bash', { command: 'git add .' }), 'rules');
    expect(result.findings.map((v) => v.detail).sort()).toEqual(['added data/new.db', 'modified data/x.db']);
    expect(result.output).toEqual(expect.objectContaining({ hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' }) }));
  });

  it('ignores other tools, other events and files outside the repository', () => {
    expect(runHook(config(), input('Read', { file_path: join(repo.dir, 'src/agents/a.ts') }), 'rules').output).toBeNull();
    expect(runHook(config(), { ...input('Write', { file_path: join(repo.dir, 'src/agents/c.ts'), content: "import { b } from './b.js';\n" }), hook_event_name: 'PostToolUse' }, 'rules').output).toBeNull();
    expect(runHook(config(), input('Write', { file_path: '/tmp/elsewhere/src/agents/c.ts', content: "import { b } from './b.js';\n" }), 'rules').output).toBeNull();
  });
});

describe('hook CLI', () => {
  const CLI = resolve(__dirname, '../src/cli.ts');
  const TSX = resolve(__dirname, '../node_modules/.bin/tsx');
  const run = (stdin: string, ...args: string[]) => spawnSync(TSX, [CLI, 'hook', ...args], { cwd: repo.dir, input: stdin, encoding: 'utf8' });

  it('prints the deny decision in rules mode and nothing in shadow mode', () => {
    const event = JSON.stringify(input('Write', { file_path: join(repo.dir, 'src/agents/c.ts'), content: "import { b } from './b.js';\n" }));
    const rules = run(event, '--mode', 'rules');
    expect(rules.status).toBe(0);
    expect(JSON.parse(rules.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    const shadow = run(event);
    expect(shadow.status).toBe(0);
    expect(shadow.stdout).toBe('');
  });

  it('fails closed with exit 2 on bad input or a broken rule file', () => {
    expect(run('not json').status).toBe(2);
    repo.write('gatelocal.yml', 'version: 1\nrules: []\n');
    const broken = run(JSON.stringify(input('Bash', { command: 'git add .' })));
    expect(broken.status).toBe(2);
    expect(broken.stderr).toContain('"rules" must be a non-empty list');
  });
});
