import { afterEach, describe, expect, it } from 'vitest';
import { commitChanges, parseAddedLines, parseNameStatus, stagedChanges, unquoteGitPath } from '../src/diff.js';
import { TempRepo } from './helpers.js';

describe('diff parsing', () => {
  it('parses name-status with renames', () => {
    expect(parseNameStatus('M\0a.ts\0R087\0old.ts\0new.ts\0D\0gone.ts\0')).toEqual([
      { status: 'modified', path: 'a.ts' },
      { status: 'renamed', oldPath: 'old.ts', path: 'new.ts' },
      { status: 'deleted', path: 'gone.ts' },
    ]);
  });

  it('throws on an unknown status letter', () => {
    expect(() => parseNameStatus('X\0a.ts\0')).toThrow(/Unknown git status/);
  });

  it('reads added lines with their new line numbers', () => {
    const patch = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -2,0 +3,2 @@',
      '+one',
      '+two',
      '@@ -9 +11 @@',
      '-old',
      '+new',
    ].join('\n');
    expect(parseAddedLines(patch).get('a.ts')).toEqual([
      { line: 3, text: 'one' },
      { line: 4, text: 'two' },
      { line: 11, text: 'new' },
    ]);
  });

  it('keeps added and removed lines that look like file headers', () => {
    const patch = [
      'diff --git a/a.md b/a.md',
      '--- a/a.md',
      '+++ b/a.md',
      '@@ -1 +1,3 @@',
      '--- removed',
      '+++ added',
      '+after',
      '+--- also added',
    ].join('\n');
    expect(parseAddedLines(patch).get('a.md')).toEqual([
      { line: 1, text: '++ added' },
      { line: 2, text: 'after' },
      { line: 3, text: '--- also added' },
    ]);
  });

  it('unquotes git C-style paths', () => {
    expect(unquoteGitPath('"b/a\\"b\\tc"')).toBe('b/a"b\tc');
    expect(unquoteGitPath('"b/\\305\\274"')).toBe('b/ż');
    expect(unquoteGitPath('b/plain')).toBe('b/plain');
  });
});

describe('change sets from a real repository', () => {
  let repo: TempRepo;
  afterEach(() => repo.remove());

  it('reads staged changes and post-change content', () => {
    repo = new TempRepo();
    repo.write('a.ts', 'x\n');
    repo.commit('init');
    repo.write('a.ts', 'x\ny\n').write('b.ts', 'b\n').write('unstaged.ts', 'u\n');
    repo.stage('a.ts', 'b.ts');
    const set = stagedChanges(repo.dir);
    expect(set.files).toEqual([
      { status: 'modified', path: 'a.ts', added: [{ line: 2, text: 'y' }] },
      { status: 'added', path: 'b.ts', added: [{ line: 1, text: 'b' }] },
    ]);
    expect(set.readFile('a.ts')).toBe('x\ny\n');
    expect(set.readFile('unstaged.ts')).toBeNull();
  });

  it('reads a root commit and a later commit against its parent', () => {
    repo = new TempRepo();
    repo.write('a.ts', 'one\n');
    const root = repo.commit('root');
    repo.write('a.ts', 'one\ntwo\n');
    const second = repo.commit('second');
    expect(commitChanges(repo.dir, root).files).toEqual([
      { status: 'added', path: 'a.ts', added: [{ line: 1, text: 'one' }] },
    ]);
    const later = commitChanges(repo.dir, second);
    expect(later.files).toEqual([
      { status: 'modified', path: 'a.ts', added: [{ line: 2, text: 'two' }] },
    ]);
    expect(later.readFile('a.ts')).toBe('one\ntwo\n');
    expect(commitChanges(repo.dir, root).readFile('a.ts')).toBe('one\n');
  });

  it('keeps reading added lines after one that starts with "++ "', () => {
    repo = new TempRepo();
    repo.write('a.md', 'a\n');
    repo.commit('root');
    repo.write('a.md', 'a\n++ x\nafter\n').stage('a.md');
    expect(stagedChanges(repo.dir).files).toEqual([
      {
        status: 'modified',
        path: 'a.md',
        added: [
          { line: 2, text: '++ x' },
          { line: 3, text: 'after' },
        ],
      },
    ]);
  });

  it('reports deletions without added lines', () => {
    repo = new TempRepo();
    repo.write('a.ts', 'one\n');
    repo.commit('root');
    repo.git('rm', '-q', 'a.ts');
    const set = stagedChanges(repo.dir);
    expect(set.files).toEqual([{ status: 'deleted', path: 'a.ts', added: [] }]);
    expect(set.readFile('a.ts')).toBeNull();
  });
});
