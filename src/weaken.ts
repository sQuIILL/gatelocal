/**
 * Weakening check: compares the rule file at a base commit with the current one and lists every
 * change that lets more through. A rule that is removed, lowered, narrowed or given more
 * exemptions is a weakening. A changed regex or kind cannot be judged mechanically, so it is
 * listed for review. A weakening counts as declared when the rule's `reason` changed with it.
 */
import { LEVELS, type Config, type Rule } from './config.js';

export interface Weakening {
  rule: string;
  /** What changed, in one line. */
  what: string;
  /** True when the rule's `reason` is new or changed in the same edit. */
  declared: boolean;
}

/** Globs or statuses present in `before` and missing from `after`. */
function removed(before: readonly string[], after: readonly string[]): string[] {
  return before.filter((g) => !after.includes(g));
}

function listKey(rule: Rule, key: string): string[] {
  const value = (rule as unknown as Record<string, unknown>)[key];
  return Array.isArray(value) ? (value as string[]) : [];
}

function regexKey(rule: Rule, key: string): string | null {
  const value = (rule as unknown as Record<string, unknown>)[key];
  return value instanceof RegExp ? `/${value.source}/${value.flags}` : null;
}

/** Keys where removing an entry lets more through. */
const NARROWING_KEYS = ['files', 'targets', 'modules', 'companions', 'on'];
/** Keys where adding an entry lets more through. */
const WIDENING_KEYS = ['allow', 'allow_targets'];
const REGEX_KEYS = ['pattern', 'when', 'require'];
/** Boolean keys that let more through when switched on, and when switched off. */
const LOOSER_WHEN_ON = ['ignore_type_only'];
const LOOSER_WHEN_OFF = ['transitive'];

function boolKey(rule: Rule, key: string): boolean {
  return (rule as unknown as Record<string, unknown>)[key] === true;
}

function compareRule(before: Rule, after: Rule): string[] {
  if (before.kind !== after.kind) return [`kind changed from ${before.kind} to ${after.kind} (review)`];
  const out: string[] = [];
  if (LEVELS.indexOf(after.level) < LEVELS.indexOf(before.level)) out.push(`level lowered from ${before.level} to ${after.level}`);
  for (const key of NARROWING_KEYS) {
    const gone = removed(listKey(before, key), listKey(after, key));
    if (gone.length > 0) out.push(`"${key}" lost ${gone.join(', ')}`);
  }
  for (const key of WIDENING_KEYS) {
    const added = removed(listKey(after, key), listKey(before, key));
    if (added.length > 0) out.push(`"${key}" gained ${added.join(', ')}`);
  }
  for (const key of REGEX_KEYS) {
    const a = regexKey(before, key);
    const b = regexKey(after, key);
    if (a !== b) out.push(`"${key}" changed from ${a ?? 'none'} to ${b ?? 'none'} (review)`);
  }
  for (const key of LOOSER_WHEN_ON) if (!boolKey(before, key) && boolKey(after, key)) out.push(`"${key}" switched on`);
  for (const key of LOOSER_WHEN_OFF) if (boolKey(before, key) && !boolKey(after, key)) out.push(`"${key}" switched off`);
  const failing = (r: Rule) => r.tests.filter((t) => t.expect === 'fail').length;
  if (failing(after) < failing(before)) out.push(`"tests" has ${failing(before) - failing(after)} fewer expect: fail case(s)`);
  return out;
}

export function weakenings(base: Config, head: Config): Weakening[] {
  const out: Weakening[] = [];
  for (const before of base.rules) {
    const after = head.rules.find((r) => r.id === before.id);
    if (!after) {
      out.push({ rule: before.id, what: 'rule removed', declared: false });
      continue;
    }
    const declared = after.reason !== undefined && after.reason !== before.reason;
    for (const what of compareRule(before, after)) out.push({ rule: before.id, what, declared });
  }
  return out;
}

export function formatWeakenings(list: Weakening[], baseLabel: string): string {
  if (list.length === 0) return `GateLocal: no rule weakened since ${baseLabel}.`;
  const open = list.filter((w) => !w.declared);
  const lines = [`GateLocal: ${list.length} weakening(s) since ${baseLabel}, ${open.length} without a new reason`];
  for (const w of list) lines.push(`  [${w.rule}] ${w.what}${w.declared ? '  (declared in reason)' : ''}`);
  if (open.length > 0) lines.push('', 'To accept a weakening, change the rule\'s `reason:` in the same edit.');
  return lines.join('\n');
}
