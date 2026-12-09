/**
 * Agent hook: checks a coding agent's tool call before it runs (Claude Code `PreToolUse`), with
 * the same rule file as `check`. The call is turned into a change set:
 *
 * - `Write`, `Edit` (and `MultiEdit`): the file after the edit; added lines are the lines the
 *   edit brings in. Line rules run (`forbid-import`, `forbid-added-pattern`, `require-alongside`).
 *   File-level rules do not: writing a file is not staging it, and one edit never carries
 *   its companions.
 * - `Bash` running `git add` or `git commit -a`: the files it would stage. Only
 *   `forbid-staged-path` runs, since nothing else about the change is known yet.
 *
 * Mode `shadow` (the default) only logs findings to the same log as `check`, so `report` and
 * `mark` measure them before anyone is blocked. Mode `rules` follows each rule's level:
 * `enforce` denies the call with the reason, `warn` lets it run and adds the reason to the
 * agent's context, `shadow` only logs.
 *
 * Fail closed: an unreadable rule file or hook input throws, and the CLI exits 2, which blocks
 * the call. Only reads files and runs read-only git commands, like the rest of the CLI.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Config, Rule } from './config.js';
import { git, repoRoot, type AddedLine, type ChangeSet, type ChangedFile } from './diff.js';
import { logPath, recordRun } from './log.js';
import { checkRule, type Violation } from './rules/index.js';

export type HookMode = 'shadow' | 'rules';

export interface HookInput {
  cwd: string;
  hook_event_name?: string;
  tool_name: string;
  tool_input: Record<string, unknown>;
}

export interface HookResult {
  findings: Violation[];
  /** JSON for the agent harness on stdout, or null to print nothing (the call runs). */
  output: object | null;
}

const LINE_KINDS: ReadonlyArray<Rule['kind']> = ['forbid-import', 'forbid-added-pattern', 'require-alongside'];
const STAGING_KINDS: ReadonlyArray<Rule['kind']> = ['forbid-staged-path'];

export function parseHookInput(text: string): HookInput {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`hook: stdin is not JSON: ${(error as Error).message}`);
  }
  const r = raw as Record<string, unknown>;
  if (!r || typeof r !== 'object' || typeof r.cwd !== 'string' || typeof r.tool_name !== 'string' || typeof r.tool_input !== 'object' || r.tool_input === null) {
    throw new Error('hook: stdin needs "cwd", "tool_name" and "tool_input" (a PreToolUse event)');
  }
  return r as unknown as HookInput;
}

function lines(text: string): string[] {
  if (text === '') return [];
  const out = text.split('\n');
  if (text.endsWith('\n')) out.pop();
  return out;
}

/**
 * Lines `after` brings in compared with `before`: the changed middle (after removing the common
 * first and last lines), minus lines that were already in the old middle. Line numbers are in
 * `after`. A line moved within the changed region is not counted as added.
 */
export function addedBetween(before: string | null, after: string): AddedLine[] {
  const o = before === null ? [] : lines(before);
  const n = lines(after);
  let p = 0;
  while (p < o.length && p < n.length && o[p] === n[p]) p++;
  let s = 0;
  while (s < o.length - p && s < n.length - p && o[o.length - 1 - s] === n[n.length - 1 - s]) s++;
  const old = new Map<string, number>();
  for (const line of o.slice(p, o.length - s)) old.set(line, (old.get(line) ?? 0) + 1);
  const out: AddedLine[] = [];
  n.slice(p, n.length - s).forEach((text, i) => {
    const left = old.get(text) ?? 0;
    if (left > 0) old.set(text, left - 1);
    else out.push({ line: p + i + 1, text });
  });
  return out;
}

function str(input: Record<string, unknown>, key: string): string {
  const v = input[key];
  if (typeof v !== 'string') throw new Error(`hook: tool_input.${key} must be a string`);
  return v;
}

function applyEdit(content: string, oldString: string, newString: string, all: boolean, path: string): string {
  if (!content.includes(oldString)) throw new Error(`hook: old_string not found in ${path}`);
  return all ? content.split(oldString).join(newString) : content.replace(oldString, () => newString);
}

/** `path` with symlinks resolved, also for a file that does not exist yet (its nearest existing folder). */
function canonical(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(canonical(parent), basename(path));
}

/** The file a Write/Edit/MultiEdit call targets and its content after the call. */
function editedFile(tool: string, input: Record<string, unknown>, root: string): { path: string; before: string | null; after: string } | null {
  const abs = str(input, 'file_path');
  const rel = relative(canonical(root), canonical(isAbsolute(abs) ? abs : resolve(root, abs)));
  if (rel.startsWith('..') || isAbsolute(rel)) return null; // outside the repository
  const full = join(root, rel);
  const before = existsSync(full) ? readFileSync(full, 'utf8') : null;
  const path = rel.split('\\').join('/');
  if (tool === 'Write') return { path, before, after: str(input, 'content') };
  if (before === null) return null; // the harness itself rejects an edit of a missing file
  if (tool === 'Edit') {
    return { path, before, after: applyEdit(before, str(input, 'old_string'), str(input, 'new_string'), input.replace_all === true, path) };
  }
  const edits = input.edits;
  if (!Array.isArray(edits)) throw new Error('hook: tool_input.edits must be a list');
  let after = before;
  for (const e of edits as Array<Record<string, unknown>>) {
    after = applyEdit(after, str(e, 'old_string'), str(e, 'new_string'), e.replace_all === true, path);
  }
  return { path, before, after };
}

function workingTreeReader(root: string, override: Map<string, string>): (path: string) => string | null {
  return (path) => {
    if (override.has(path)) return override.get(path) ?? null;
    const full = join(root, path);
    return existsSync(full) ? readFileSync(full, 'utf8') : null;
  };
}

/** Repo paths a `git add` / `git commit -a` in `command` would stage, or null when it stages nothing. */
export function stagedByCommand(command: string, root: string, cwd: string): ChangedFile[] | null {
  const segments = command.split(/&&|\|\||;|\||\n/).map((s) => s.trim().split(/\s+/).filter(Boolean));
  const listNul = (args: string[]) => git(root, args).split('\0').filter((p) => p !== '');
  const changedTracked = (): ChangedFile[] => {
    const parts = listNul(['diff', '--name-status', '--no-renames', '-z']);
    const out: ChangedFile[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      out.push({ path: parts[i + 1], status: parts[i] === 'D' ? 'deleted' : parts[i] === 'A' ? 'added' : 'modified', added: [] });
    }
    return out;
  };
  const untracked = (): ChangedFile[] => listNul(['ls-files', '--others', '--exclude-standard', '-z']).map((path) => ({ path, status: 'added' as const, added: [] }));
  const files = new Map<string, ChangedFile>();
  const addAll = (list: ChangedFile[]) => list.forEach((f) => files.set(f.path, f));
  let staging = false;
  for (const words of segments) {
    const gi = words.indexOf('git');
    if (gi === -1) continue;
    // `git -c key=value add ...`: drop the config pairs. `git -C dir` is not followed.
    const [sub, ...args] = words.slice(gi + 1).filter((w, i, all) => w !== '-c' && all[i - 1] !== '-c');
    if (sub === 'add') {
      staging = true;
      const paths = args.filter((a) => !a.startsWith('-'));
      if (args.some((a) => a === '-A' || a === '--all' || a === '-u' || a === '--update') || paths.includes('.')) {
        addAll(changedTracked());
        if (!args.includes('-u') && !args.includes('--update')) addAll(untracked());
        continue;
      }
      const tracked = new Map(changedTracked().map((f) => [f.path, f]));
      for (const p of paths) {
        if (/[*?[]/.test(p)) continue; // a glob the shell or git expands; not resolved here
        const rel = relative(canonical(root), canonical(resolve(cwd, p))).split('\\').join('/');
        if (rel.startsWith('..')) continue; // outside the repository
        const known = tracked.get(rel);
        if (known) files.set(rel, known);
        else if (existsSync(join(root, rel)) && listNul(['ls-files', '-z', '--', rel]).length === 0) {
          files.set(rel, { path: rel, status: 'added', added: [] }); // untracked: staging adds it
        } // tracked and unchanged files stage nothing
        else addAll([...tracked.values()].filter((f) => f.path.startsWith(`${rel}/`)));
      }
    } else if (sub === 'commit' && args.some((a) => a === '--all' || /^-[a-zA-Z]*a[a-zA-Z]*$/.test(a))) {
      staging = true;
      addAll(changedTracked());
    }
  }
  return staging ? [...files.values()] : null;
}

/** Runs the rules that apply to this tool call. */
export function checkToolCall(config: Config, input: HookInput): { ref: string; findings: Violation[] } | null {
  const root = repoRoot(input.cwd);
  const ref = `hook:${input.tool_name}`;
  let changes: ChangeSet;
  let kinds: ReadonlyArray<Rule['kind']>;
  if (input.tool_name === 'Write' || input.tool_name === 'Edit' || input.tool_name === 'MultiEdit') {
    const edited = editedFile(input.tool_name, input.tool_input, root);
    if (!edited) return null;
    changes = {
      ref,
      files: [{ path: edited.path, status: edited.before === null ? 'added' : 'modified', added: addedBetween(edited.before, edited.after) }],
      readFile: workingTreeReader(root, new Map([[edited.path, edited.after]])),
    };
    kinds = LINE_KINDS;
  } else if (input.tool_name === 'Bash') {
    const staged = stagedByCommand(str(input.tool_input, 'command'), root, input.cwd);
    if (!staged) return null;
    changes = { ref, files: staged, readFile: workingTreeReader(root, new Map()) };
    kinds = STAGING_KINDS;
  } else {
    return null;
  }
  const findings = config.rules.filter((r) => kinds.includes(r.kind)).flatMap((rule) => checkRule(rule, changes));
  return { ref, findings };
}

function reason(findings: Violation[]): string {
  return findings
    .map((v) => `GateLocal [${v.rule}] ${v.path}${v.line ? `:${v.line}` : ''}: ${v.message} (${v.source}). Found: ${v.detail}`)
    .join('\n');
}

/** Checks one tool call, logs its findings, and decides what to tell the harness. */
export function runHook(config: Config, input: HookInput, mode: HookMode, now = new Date()): HookResult {
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'PreToolUse') return { findings: [], output: null };
  const result = checkToolCall(config, input);
  if (!result || result.findings.length === 0) return { findings: [], output: null };
  recordRun(logPath(repoRoot(input.cwd)), result.ref, result.findings, now);
  if (mode === 'shadow') return { findings: result.findings, output: null };
  const enforce = result.findings.filter((v) => v.level === 'enforce');
  const warn = result.findings.filter((v) => v.level === 'warn');
  if (enforce.length > 0) {
    return {
      findings: result.findings,
      output: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason(enforce) } },
    };
  }
  if (warn.length > 0) {
    return { findings: result.findings, output: { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: reason(warn) } } };
  }
  return { findings: result.findings, output: null };
}
