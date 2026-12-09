/**
 * Reads a change set from git: the staged index, or one commit against its first parent.
 * Only read-only git commands are used.
 */
import { execFileSync } from 'node:child_process';

/** Hash of git's empty tree; the base for a root commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'type_changed';

export interface AddedLine {
  /** 1-based line number in the file after the change. */
  line: number;
  text: string;
}

export interface ChangedFile {
  path: string;
  status: ChangeStatus;
  /** Path before a rename or copy. */
  oldPath?: string;
  added: AddedLine[];
}

export interface ChangeSet {
  /** `staged` or the commit hash. */
  ref: string;
  files: ChangedFile[];
  /** Content of a file after the change; null when it does not exist there or is not a blob. */
  readFile(path: string): string | null;
}

export function git(repo: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const STATUS: Record<string, ChangeStatus> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'type_changed',
};

/** Parses `git diff --name-status -z` output. */
export function parseNameStatus(raw: string): Array<Omit<ChangedFile, 'added'>> {
  const parts = raw.split('\0').filter((p) => p !== '');
  const out: Array<Omit<ChangedFile, 'added'>> = [];
  for (let i = 0; i < parts.length; ) {
    const code = parts[i++];
    const status = STATUS[code[0]];
    if (!status) throw new Error(`Unknown git status "${code}"`);
    if (status === 'renamed' || status === 'copied') {
      out.push({ status, oldPath: parts[i], path: parts[i + 1] });
      i += 2;
    } else {
      out.push({ status, path: parts[i] });
      i += 1;
    }
  }
  return out;
}

/** Undoes git's C-style quoting of a path ("a\"b" → a"b). */
export function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const simple: Record<string, number> = { n: 10, t: 9, '"': 34, '\\': 92, a: 7, b: 8, f: 12, r: 13, v: 11 };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = body[i + 1];
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(simple[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * Parses `git diff -U0` output into added lines per new path.
 * `--- ` and `+++ ` are file headers only between `diff --git` and the first hunk; inside a hunk
 * they are a removed line starting with `-- ` or an added line starting with `++ `.
 */
export function parseAddedLines(patch: string): Map<string, AddedLine[]> {
  const result = new Map<string, AddedLine[]>();
  let current: AddedLine[] | null = null;
  let inHeader = false;
  let nextLine = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = null;
      inHeader = true;
      continue;
    }
    if (inHeader && line.startsWith('+++ ')) {
      const target = unquoteGitPath(line.slice(4));
      if (target === '/dev/null') {
        current = null;
      } else {
        const path = target.replace(/^b\//, '');
        current = [];
        result.set(path, current);
      }
      continue;
    }
    if (inHeader && line.startsWith('--- ')) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHeader = false;
      nextLine = Number(hunk[1]);
      continue;
    }
    if (current && line.startsWith('+')) {
      current.push({ line: nextLine, text: line.slice(1) });
      nextLine += 1;
    }
  }
  return result;
}

function buildChangeSet(
  repo: string,
  ref: string,
  diffArgs: string[],
  blobPrefix: string
): ChangeSet {
  const common = ['--no-color', '--no-ext-diff', '-M'];
  const names = parseNameStatus(git(repo, ['diff', ...common, '--name-status', '-z', ...diffArgs]));
  const added = parseAddedLines(git(repo, ['diff', ...common, '-U0', ...diffArgs]));
  const cache = new Map<string, string | null>();
  return {
    ref,
    files: names.map((f) => ({ ...f, added: f.status === 'deleted' ? [] : added.get(f.path) ?? [] })),
    readFile(path: string): string | null {
      if (cache.has(path)) return cache.get(path) ?? null;
      let content: string | null = null;
      try {
        const type = git(repo, ['cat-file', '-t', `${blobPrefix}${path}`]).trim();
        if (type === 'blob') content = git(repo, ['cat-file', 'blob', `${blobPrefix}${path}`]);
      } catch {
        content = null; // path absent at this ref
      }
      cache.set(path, content);
      return content;
    },
  };
}

/** Changes staged in the index of `repo`. */
export function stagedChanges(repo: string): ChangeSet {
  return buildChangeSet(repo, 'staged', ['--cached'], ':');
}

/** Changes introduced by `commit` relative to its first parent (empty tree for a root commit). */
export function commitChanges(repo: string, commit: string): ChangeSet {
  const sha = git(repo, ['rev-parse', '--verify', `${commit}^{commit}`]).trim();
  let base = EMPTY_TREE;
  try {
    base = git(repo, ['rev-parse', '--verify', '-q', `${sha}^1`]).trim();
  } catch {
    base = EMPTY_TREE; // root commit has no parent
  }
  return buildChangeSet(repo, sha, [base, sha], `${sha}:`);
}

/** Changes from the merge base of `base` and HEAD to HEAD: what a pull request adds. */
export function rangeChanges(repo: string, base: string): ChangeSet {
  const head = git(repo, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  const baseSha = git(repo, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
  const mergeBase = git(repo, ['merge-base', baseSha, head]).trim();
  return buildChangeSet(repo, `${mergeBase}..${head}`, [mergeBase, head], `${head}:`);
}

/** Content of `path` at `ref`; null when the path does not exist there or is not a blob. */
export function showFile(repo: string, ref: string, path: string): string | null {
  const spec = `${ref}:${path}`;
  try {
    if (git(repo, ['cat-file', '-t', spec]).trim() !== 'blob') return null;
  } catch {
    return null; // path absent at this ref
  }
  return git(repo, ['cat-file', 'blob', spec]);
}

/** Whether git ignores the repo-relative `path` (`git check-ignore`; exit 1 means it does not). */
export function isIgnored(repo: string, path: string): boolean {
  try {
    git(repo, ['check-ignore', '-q', '--no-index', '--', path]);
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
}

/** Path of the repository's top folder. */
export function repoRoot(repo: string): string {
  return git(repo, ['rev-parse', '--show-toplevel']).trim();
}

/**
 * Every file at `ref` that `include` accepts, as if one change had added all of it: each line is
 * an added line. Files with a NUL byte count as binary and get no added lines. Used to list the
 * findings that already exist in a tree (`baseline`).
 */
export function treeChanges(repo: string, ref: string, include: (path: string) => boolean): ChangeSet {
  const sha = git(repo, ['rev-parse', '--verify', `${ref}^{commit}`]).trim();
  const paths = git(repo, ['ls-tree', '-r', '-z', '--name-only', sha])
    .split('\0')
    .filter((p) => p !== '' && include(p));
  const cache = new Map<string, string | null>();
  const read = (path: string): string | null => {
    if (!cache.has(path)) cache.set(path, showFile(repo, sha, path));
    return cache.get(path) ?? null;
  };
  return {
    ref: sha,
    files: paths.map((path) => {
      const content = read(path) ?? '';
      const added =
        content === '' || content.includes('\0')
          ? []
          : content
              .replace(/\n$/, '')
              .split('\n')
              .map((text, i) => ({ line: i + 1, text }));
      return { path, status: 'added' as const, added };
    }),
    readFile: read,
  };
}
