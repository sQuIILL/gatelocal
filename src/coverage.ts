/**
 * Coverage of the documents a rule file cites: which instructions in them are checked by a rule,
 * which a person marked as prose (`prose:` in the rule file), and which nobody decided on yet.
 * Also reports citations that point at nothing, and, against a base commit, rules whose cited
 * text changed (the document was edited or its lines moved without the rule following).
 *
 * Documents are split into blocks: a paragraph or one list item. Headings, table rows, HTML
 * comment lines and fenced code are not blocks. A block is an instruction when it contains an
 * absolute: never, always, must, required, do not or don't.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError, parseCitations, parseConfig, type Citation, type Config } from './config.js';

export const DIRECTIVE = /\b(?:never|always|must|required)\b|\bdo not\b|\bdon['’]t\b/i;

export interface Block {
  /** First and last line, 1-based. */
  from: number;
  to: number;
  text: string;
}

export type BlockStatus = 'cited' | 'prose' | 'uncovered';

export interface DocCoverage {
  doc: string;
  /** Instruction blocks only, in document order. */
  blocks: Array<Block & { status: BlockStatus; rules: string[] }>;
}

export interface CoverageResult {
  docs: DocCoverage[];
  /** Citations that cannot be right: unparsable, missing document, line out of range or blank. */
  problems: string[];
  /** Citations worth a look: the cited block states no absolute. */
  notes: string[];
  /** Rules whose cited text differs from the base commit's; empty without a base. */
  drift: string[];
}

/** Splits markdown into paragraph and list-item blocks. */
export function splitBlocks(text: string): Block[] {
  const lines = text.split('\n');
  const blocks: Block[] = [];
  let current: { from: number; parts: string[] } | null = null;
  let inFence = false;
  const close = (lastLine: number) => {
    if (current) blocks.push({ from: current.from, to: lastLine, text: current.parts.join(' ') });
    current = null;
  };
  lines.forEach((line, i) => {
    const n = i + 1;
    if (/^\s*(```|~~~)/.test(line)) {
      close(n - 1);
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    if (line.trim() === '' || /^\s{0,3}#{1,6}(\s|$)/.test(line) || /^\s*\|/.test(line) || /^\s*<!--.*-->\s*$/.test(line)) {
      close(n - 1);
      return;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) close(n - 1);
    if (!current) current = { from: n, parts: [] };
    current.parts.push(line.trim());
  });
  close(lines.length);
  return blocks;
}

function overlaps(block: Block, c: Citation): boolean {
  return c.from <= block.to && c.to >= block.from;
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

/**
 * Coverage of the documents cited by `config`; `readDoc` returns a document's text or null.
 * `base`, when given, is the rule file and a reader for the documents at a base commit, for drift.
 */
export function coverage(
  config: Config,
  readDoc: (doc: string) => string | null,
  base?: { config: Config; readDoc: (doc: string) => string | null }
): CoverageResult {
  const problems: string[] = [];
  const notes: string[] = [];
  const cited = ruleCitations(config, problems);
  const docNames = [...new Set([...cited.map((c) => c.citation.doc), ...config.prose.map((p) => p.doc)])].sort();
  const docs: DocCoverage[] = [];
  for (const doc of docNames) {
    const text = readDoc(doc);
    const users = cited.filter((c) => c.citation.doc === doc);
    if (text === null) {
      problems.push(`${doc}: cited by ${[...new Set(users.map((u) => u.rule))].join(', ') || 'prose'} but not found`);
      continue;
    }
    const lines = text.split('\n');
    const lineCount = text.endsWith('\n') ? lines.length - 1 : lines.length;
    const blocks = splitBlocks(text);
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
      const hit = blocks.filter((b) => overlaps(b, c));
      if (hit.length > 0 && !hit.some((b) => DIRECTIVE.test(b.text))) {
        notes.push(`${who}: ${label} states no never/always/must/required/do not; check it still states the rule`);
      }
    };
    for (const u of users) checkCitation(`rule ${u.rule}`, u.citation);
    for (const p of config.prose.filter((c) => c.doc === doc)) checkCitation('prose', p);
    docs.push({
      doc,
      blocks: blocks
        .filter((b) => DIRECTIVE.test(b.text))
        .map((b) => {
          const rules = [...new Set(users.filter((u) => overlaps(b, u.citation)).map((u) => u.rule))];
          const prose = config.prose.some((p) => p.doc === doc && overlaps(b, p));
          const status: BlockStatus = rules.length > 0 ? 'cited' : prose ? 'prose' : 'uncovered';
          return { ...b, status, rules };
        }),
    });
  }
  return { docs, problems, notes, drift: base ? drift(config, readDoc, base.config, base.readDoc) : [] };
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

/** Reads documents from a folder on disk, relative to it. */
export function diskReader(dir: string): (doc: string) => string | null {
  return (doc) => {
    const path = join(dir, doc);
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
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

export function formatCoverage(result: CoverageResult): string {
  const out: string[] = [];
  for (const d of result.docs) {
    const count = (s: BlockStatus) => d.blocks.filter((b) => b.status === s).length;
    out.push(
      `${d.doc}: ${d.blocks.length} instruction(s), ${count('cited')} cited by a rule, ${count('prose')} marked prose, ${count('uncovered')} not decided`
    );
    for (const b of d.blocks.filter((x) => x.status === 'uncovered')) {
      const where = b.from === b.to ? `${b.from}` : `${b.from}-${b.to}`;
      const text = b.text.length > 110 ? `${b.text.slice(0, 107)}...` : b.text;
      out.push(`  ${d.doc}:${where}  ${text}`);
    }
  }
  if (result.problems.length > 0) out.push('', `Broken citations (${result.problems.length}):`, ...result.problems.map((p) => `  ${p}`));
  if (result.drift.length > 0) out.push('', `Cited text changed since the base (${result.drift.length}):`, ...result.drift.map((p) => `  ${p}`));
  if (result.notes.length > 0) out.push('', `Notes (${result.notes.length}):`, ...result.notes.map((p) => `  ${p}`));
  if (result.docs.some((d) => d.blocks.some((b) => b.status === 'uncovered'))) {
    out.push('', 'Not decided: add a rule citing the line, or list it under `prose:` in the rule file.');
  }
  return out.join('\n');
}
