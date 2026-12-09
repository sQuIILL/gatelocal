/**
 * Coverage of the documents a rule file cites: which instructions in them are checked by a rule,
 * which a person marked as prose (`prose:` in the rule file), and which nobody decided on yet.
 * Also reports citations that point at nothing, paths and npm scripts the documents name that do
 * not exist, and, against a base commit, rules whose cited text changed (the document was edited
 * or its lines moved without the rule following).
 *
 * Documents are split into blocks (a paragraph or one list item; headings, table rows, HTML
 * comment lines and fenced code are not blocks) and blocks into sentences. A sentence is an
 * instruction when it contains never, always, must, required, only, every, do not or don't.
 * Coverage is judged per sentence, so a rule citing one sentence of a paragraph does not cover
 * the paragraph's other instructions.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError, parseCitations, parseConfig, type Citation, type Config } from './config.js';

export const DIRECTIVE = /\b(?:never|always|must|required|only|every)\b|\bdo not\b|\bdon['’]t\b/i;

export interface Block {
  /** First and last line, 1-based. */
  from: number;
  to: number;
  text: string;
}

/** A sentence and the lines it spans. */
export type Sentence = Block;

export type InstructionStatus = 'cited' | 'prose' | 'uncovered';

export interface DocCoverage {
  doc: string;
  /** Instruction sentences only, in document order. */
  instructions: Array<Sentence & { status: InstructionStatus; rules: string[] }>;
}

export interface CoverageResult {
  docs: DocCoverage[];
  /** Citations that cannot be right: unparsable, missing document, line out of range or blank. */
  problems: string[];
  /** Paths and npm scripts a document names that do not exist (and are not git-ignored). */
  stale: string[];
  /** Citations worth a look: the cited sentences state no instruction word. */
  notes: string[];
  /** Rules whose cited text differs from the base commit's; empty without a base. */
  drift: string[];
}

/** What coverage may look at in the checked-out repository. */
export interface CoverageEnv {
  /** A document's text, or null when it does not exist. */
  readDoc(doc: string): string | null;
  /** Whether a repo-relative file or folder exists. */
  exists(path: string): boolean;
  /** Whether git ignores a repo-relative path (generated or local files). */
  isIgnored(path: string): boolean;
  /** Script names in the root package.json, or null when there is none. */
  scripts: Set<string> | null;
}

interface Part {
  line: number;
  text: string;
}

function splitParts(text: string): Part[][] {
  const lines = text.split('\n');
  const blocks: Part[][] = [];
  let current: Part[] | null = null;
  let inFence = false;
  const close = () => {
    if (current) blocks.push(current);
    current = null;
  };
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      close();
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    if (line.trim() === '' || /^\s{0,3}#{1,6}(\s|$)/.test(line) || /^\s*\|/.test(line) || /^\s*<!--.*-->\s*$/.test(line)) {
      close();
      return;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) close();
    if (!current) current = [];
    current.push({ line: i + 1, text: line.trim() });
  });
  close();
  return blocks;
}

/** Splits markdown into paragraph and list-item blocks. */
export function splitBlocks(text: string): Block[] {
  return splitParts(text).map((parts) => ({
    from: parts[0].line,
    to: parts[parts.length - 1].line,
    text: parts.map((p) => p.text).join(' '),
  }));
}

/** A sentence ends at . ! or ? followed by space and a capital, a backtick, a quote or a bracket. */
const SENTENCE_END = /[.!?](?=\s+[A-Z`"'(\[*])/g;

/** Splits every block into sentences, each with the lines it spans. */
export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  for (const parts of splitParts(text)) {
    let joined = '';
    const starts: Array<{ offset: number; line: number }> = [];
    for (const p of parts) {
      if (joined !== '') joined += ' ';
      starts.push({ offset: joined.length, line: p.line });
      joined += p.text;
    }
    const lineAt = (offset: number) => {
      let line = starts[0].line;
      for (const s of starts) if (s.offset <= offset) line = s.line;
      return line;
    };
    let from = 0;
    const cuts = [...joined.matchAll(SENTENCE_END)].map((m) => (m.index ?? 0) + 1);
    for (const end of [...cuts, joined.length]) {
      const raw = joined.slice(from, end);
      const lead = raw.length - raw.trimStart().length;
      const sentence = raw.trim();
      if (sentence !== '') {
        out.push({ from: lineAt(from + lead), to: lineAt(from + lead + sentence.length - 1), text: sentence });
      }
      from = end;
    }
  }
  return out;
}

function overlaps(span: Block, c: Citation): boolean {
  return c.from <= span.to && c.to >= span.from;
}

interface Cited {
  rule: string;
  citation: Citation;
}

/** Every parsable citation of every rule; unparsable sources are added to `problems`. */
function ruleCitations(config: Config, problems: string[]): Cited[] {
  return config.rules.flatMap((rule) => {
    try {
      return parseCitations(rule.source, `rule ${rule.id}: source`).map((citation) => ({ rule: rule.id, citation }));
    } catch (error) {
      problems.push((error as Error).message);
      return [];
    }
  });
}

function citedText(lines: string[], c: Citation): string {
  return lines.slice(c.from - 1, c.to).join('\n');
}

/** Characters that make a backticked token a pattern or placeholder rather than a path. */
const NOT_A_PATH = /[\s*?<>{}|$()[\]=,;'"]/;

/**
 * Paths and npm scripts a document names that do not exist. A path is a backticked token with a
 * `/` in it, outside fenced code, that is not a URL or a pattern; it may be relative to the
 * repository root or to the document's folder. A script is `npm run <name>` or `npm test`.
 */
export function staleReferences(doc: string, text: string, env: CoverageEnv): string[] {
  const out: string[] = [];
  const docDir = doc.includes('/') ? doc.slice(0, doc.lastIndexOf('/')) : '';
  let inFence = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const where = `${doc}:${i + 1}`;
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      const token = m[1].replace(/:\d+(-\d+)?$/, '').replace(/[.,]$/, '');
      if (!token.includes('/') || NOT_A_PATH.test(token) || /^[a-z]+:\/\//i.test(token) || token.startsWith('-')) continue;
      const path = token.replace(/^\.\//, '').replace(/\/$/, '');
      if (path === '' || path.startsWith('/') || path.startsWith('~') || path.startsWith('@')) continue;
      const candidates = docDir === '' ? [path] : [path, `${docDir}/${path}`];
      if (candidates.some((c) => env.exists(c) || env.isIgnored(c))) continue;
      out.push(`${where}: \`${token}\` does not exist`);
    }
    if (env.scripts) {
      for (const m of line.matchAll(/\bnpm (?:run(?:-script)? ([\w:.@/-]+)|(test)\b)/g)) {
        const name = (m[1] ?? m[2]).replace(/[.,:]$/, '');
        if (!env.scripts.has(name)) out.push(`${where}: npm script "${name}" is not in package.json`);
      }
    }
  });
  return out;
}

/**
 * Coverage of the documents cited by `config` in the checked-out repository.
 * `base`, when given, is the rule file and a reader for the documents at a base commit, for drift.
 */
export function coverage(
  config: Config,
  env: CoverageEnv,
  base?: { config: Config; readDoc: (doc: string) => string | null }
): CoverageResult {
  const problems: string[] = [];
  const notes: string[] = [];
  const stale: string[] = [];
  const cited = ruleCitations(config, problems);
  const docNames = [...new Set([...cited.map((c) => c.citation.doc), ...config.prose.map((p) => p.doc)])].sort();
  const docs: DocCoverage[] = [];
  for (const doc of docNames) {
    const text = env.readDoc(doc);
    const users = cited.filter((c) => c.citation.doc === doc);
    if (text === null) {
      problems.push(`${doc}: cited by ${[...new Set(users.map((u) => u.rule))].join(', ') || 'prose'} but not found`);
      continue;
    }
    const lines = text.split('\n');
    const lineCount = text.endsWith('\n') ? lines.length - 1 : lines.length;
    const sentences = splitSentences(text);
    const checkCitation = (who: string, c: Citation) => {
      const label = `${c.doc}:${c.from}${c.to === c.from ? '' : `-${c.to}`}`;
      if (c.to > lineCount) {
        problems.push(`${who}: ${label} is past the end of ${doc} (${lineCount} lines)`);
        return;
      }
      if (citedText(lines, c).trim() === '') {
        problems.push(`${who}: ${label} is blank`);
        return;
      }
      const hit = sentences.filter((s) => overlaps(s, c));
      if (hit.length > 0 && !hit.some((s) => DIRECTIVE.test(s.text))) {
        notes.push(`${who}: ${label} states no never/always/must/required/only/every/do not; check it still states the rule`);
      }
    };
    for (const u of users) checkCitation(`rule ${u.rule}`, u.citation);
    for (const p of config.prose.filter((c) => c.doc === doc)) checkCitation('prose', p);
    stale.push(...staleReferences(doc, text, env));
    docs.push({
      doc,
      instructions: sentences
        .filter((s) => DIRECTIVE.test(s.text))
        .map((s) => {
          const rules = [...new Set(users.filter((u) => overlaps(s, u.citation)).map((u) => u.rule))];
          const prose = config.prose.some((p) => p.doc === doc && overlaps(s, p));
          const status: InstructionStatus = rules.length > 0 ? 'cited' : prose ? 'prose' : 'uncovered';
          return { ...s, status, rules };
        }),
    });
  }
  return { docs, problems, stale, notes, drift: base ? drift(config, env.readDoc, base.config, base.readDoc) : [] };
}

/** Rules present at both ends whose cited text is not the same. */
function drift(
  head: Config,
  readHead: (doc: string) => string | null,
  base: Config,
  readBase: (doc: string) => string | null
): string[] {
  const text = (config: Config, read: (doc: string) => string | null, id: string): string | null => {
    const rule = config.rules.find((r) => r.id === id);
    if (!rule) return null;
    let citations: Citation[];
    try {
      citations = parseCitations(rule.source, id);
    } catch {
      return null; // reported as a problem for the head side
    }
    return citations
      .map((c) => {
        const doc = read(c.doc);
        return doc === null ? `<${c.doc} missing>` : citedText(doc.split('\n'), c).trim();
      })
      .join('\n');
  };
  const out: string[] = [];
  for (const rule of head.rules) {
    const before = text(base, readBase, rule.id);
    const now = text(head, readHead, rule.id);
    if (before === null || now === null || before === now) continue;
    out.push(`rule ${rule.id}: cited text changed\n      was: ${before.replace(/\n/g, ' / ')}\n      now: ${now.replace(/\n/g, ' / ')}`);
  }
  return out;
}

/** Reads documents, existence and package.json scripts from a folder on disk. */
export function diskEnv(dir: string, isIgnored: (path: string) => boolean): CoverageEnv {
  const pkgPath = join(dir, 'package.json');
  let scripts: Set<string> | null = null;
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
    scripts = new Set(Object.keys(pkg.scripts ?? {}));
  }
  return {
    readDoc: (doc) => {
      const path = join(dir, doc);
      return existsSync(path) ? readFileSync(path, 'utf8') : null;
    },
    exists: (path) => existsSync(join(dir, path)),
    isIgnored,
    scripts,
  };
}

/** Parses a rule file read from a base commit; its rule tests are not run. */
export function parseBaseConfig(text: string | null, origin: string): Config | null {
  if (text === null) return null;
  try {
    return parseConfig(text, origin);
  } catch (error) {
    throw new ConfigError(`${origin}: the rule file at the base cannot be read by this version: ${(error as Error).message}`);
  }
}

export function hasUncovered(result: CoverageResult): boolean {
  return result.docs.some((d) => d.instructions.some((s) => s.status === 'uncovered'));
}

export function formatCoverage(result: CoverageResult): string {
  const out: string[] = [];
  for (const d of result.docs) {
    const count = (s: InstructionStatus) => d.instructions.filter((x) => x.status === s).length;
    out.push(
      `${d.doc}: ${d.instructions.length} instruction(s), ${count('cited')} cited by a rule, ${count('prose')} marked prose, ${count('uncovered')} not decided`
    );
    for (const s of d.instructions.filter((x) => x.status === 'uncovered')) {
      const where = s.from === s.to ? `${s.from}` : `${s.from}-${s.to}`;
      const text = s.text.length > 110 ? `${s.text.slice(0, 107)}...` : s.text;
      out.push(`  ${d.doc}:${where}  ${text}`);
    }
  }
  if (result.problems.length > 0) out.push('', `Broken citations (${result.problems.length}):`, ...result.problems.map((p) => `  ${p}`));
  if (result.drift.length > 0) out.push('', `Cited text changed since the base (${result.drift.length}):`, ...result.drift.map((p) => `  ${p}`));
  if (result.stale.length > 0) out.push('', `Paths and scripts that do not exist (${result.stale.length}):`, ...result.stale.map((p) => `  ${p}`));
  if (result.notes.length > 0) out.push('', `Notes (${result.notes.length}):`, ...result.notes.map((p) => `  ${p}`));
  if (hasUncovered(result)) out.push('', 'Not decided: add a rule citing the line, or list it under `prose:` in the rule file.');
  return out.join('\n');
}
