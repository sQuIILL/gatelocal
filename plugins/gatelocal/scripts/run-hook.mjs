#!/usr/bin/env node
// Claude Code PreToolUse hook of the GateLocal plugin. The plugin is enabled for every project,
// so this decides whether the project the agent works in has GateLocal rules, and if it has,
// runs `gatelocal hook --mode shadow` on the tool call (findings are logged, nothing is blocked).
//
// - Not inside a git repository, or no gatelocal.yml at its root: nothing to check, exit 0.
// - gatelocal.yml exists: the project's own installed gatelocal runs it (the same version as its
//   pre-commit hook and CI), else the copy installed with the plugin. If neither exists, exit 2:
//   the project has rules that cannot be checked, and Claude Code blocks the call with the reason.
// - A broken rule file or bad input makes gatelocal exit 2, which also blocks (fail closed).
//
// Uses only Node.js built-ins; reads files and runs `git rev-parse` and `node`, nothing else.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function block(message) {
  process.stderr.write(`GateLocal plugin: ${message}\n`);
  process.exit(2);
}

const stdin = readFileSync(0, 'utf8');
let cwd;
try {
  cwd = JSON.parse(stdin).cwd;
} catch {
  // Let gatelocal report the malformed input; it exits 2.
}
if (typeof cwd !== 'string') cwd = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
if (top.error) block(`cannot run git in ${cwd}: ${top.error.message}`);
if (top.status !== 0) process.exit(0); // not a git repository
const root = top.stdout.trim();
if (!existsSync(join(root, 'gatelocal.yml'))) process.exit(0);

const candidates = [
  join(root, 'node_modules', 'gatelocal', 'bin', 'gatelocal.mjs'),
  join(pluginRoot, 'node_modules', 'gatelocal', 'bin', 'gatelocal.mjs'),
];
const bin = candidates.find((path) => existsSync(path));
if (!bin) {
  block(
    `${join(root, 'gatelocal.yml')} exists but gatelocal is not installed. ` +
      'Run `npm install --save-dev gatelocal` in the project, or reinstall the plugin so Claude Code installs its dependencies.',
  );
}

const run = spawnSync(process.execPath, [bin, 'hook', '--mode', 'shadow'], { input: stdin, stdio: ['pipe', 'inherit', 'inherit'] });
if (run.error) block(`cannot run ${bin}: ${run.error.message}`);
process.exit(run.status ?? 2);
