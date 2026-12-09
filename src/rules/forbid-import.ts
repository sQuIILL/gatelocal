import { posix } from 'node:path';
import ts from 'typescript';
import type { ForbidImportRule } from '../config.js';
import type { ChangeSet } from '../diff.js';
import { coveredFiles, matcher, violation, type RuleCheck } from './types.js';

export interface ImportRef {
  specifier: string;
  firstLine: number;
  lastLine: number;
  /** `import type`, `export type`, or every imported name marked `type`: erased at runtime. */
  typeOnly: boolean;
}

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Every static import, re-export, `import()` and `require()` with a string literal, with its line span. */
export function listImports(path: string, content: string): ImportRef[] {
  const sf = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, scriptKind(path));
  const out: ImportRef[] = [];
  const add = (node: ts.Node, spec: ts.Expression | undefined, typeOnly = false) => {
    if (!spec || !ts.isStringLiteralLike(spec)) return;
    out.push({
      specifier: spec.text,
      firstLine: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      lastLine: sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
      typeOnly,
    });
  };
  const allTypes = (elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) =>
    elements.length > 0 && elements.every((e) => e.isTypeOnly);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly || (clause.name === undefined && named !== undefined && ts.isNamedImports(named) && allTypes(named.elements)));
      add(node, node.moduleSpecifier, typeOnly);
    } else if (ts.isExportDeclaration(node)) {
      const typeOnly = node.isTypeOnly || (node.exportClause !== undefined && ts.isNamedExports(node.exportClause) && allTypes(node.exportClause.elements));
      add(node, node.moduleSpecifier, typeOnly);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node, node.moduleReference.expression, node.isTypeOnly);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if ((isDynamicImport || isRequire) && node.arguments.length > 0) add(node, node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Repo path a relative specifier points to, preferring candidates that exist at the change's ref. */
export function resolveRelative(fromFile: string, specifier: string, changes: ChangeSet): string {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const jsExt = /\.(m|c)?jsx?$/.exec(base);
  let candidates: string[];
  if (jsExt) {
    const stem = base.slice(0, -jsExt[0].length);
    const tsExt = jsExt[0].replace('js', 'ts');
    candidates = [stem + tsExt, `${stem}.tsx`, base];
  } else if (/\.(m|c)?tsx?$/.test(base)) {
    candidates = [base];
  } else {
    candidates = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, base];
  }
  return candidates.find((c) => changes.readFile(c) !== null) ?? candidates[0];
}

const SOURCE_FILE = /\.(m|c)?[jt]sx?$/;

/**
 * Flags imports on added lines that reach forbidden repo paths or module specifiers. With
 * `transitive`, an import of an allowed repo module is followed through that module's relative
 * imports (at the change's ref) and flagged with the chain when it reaches a forbidden one.
 */
export const checkForbidImport: RuleCheck<ForbidImportRule> = (rule, changes) => {
  const forbiddenTarget = matcher(rule.targets);
  const allowedTarget = matcher(rule.allow_targets);
  const forbiddenModule = matcher(rule.modules);
  const parsed = new Map<string, ImportRef[]>();
  const importsOf = (path: string): ImportRef[] => {
    if (!parsed.has(path)) {
      const content = SOURCE_FILE.test(path) ? changes.readFile(path) : null;
      parsed.set(path, content === null ? [] : listImports(path, content));
    }
    return (parsed.get(path) ?? []).filter((imp) => !(rule.ignore_type_only && imp.typeOnly));
  };
  /** Shortest chain from `start` (allowed) to a forbidden target or module, never back to `origin`. */
  const reach = (origin: string, start: string): string[] | null => {
    const queue: string[][] = [[start]];
    const seen = new Set([origin, start]);
    while (queue.length > 0) {
      const chain = queue.shift() as string[];
      const here = chain[chain.length - 1];
      for (const imp of importsOf(here)) {
        if (!imp.specifier.startsWith('.')) {
          if (forbiddenModule(imp.specifier)) return [...chain, imp.specifier];
          continue;
        }
        const next = resolveRelative(here, imp.specifier, changes);
        if (seen.has(next)) continue;
        seen.add(next);
        if (forbiddenTarget(next) && !allowedTarget(next)) return [...chain, next];
        queue.push([...chain, next]);
      }
    }
    return null;
  };
  return coveredFiles(rule, changes).flatMap((file) => {
    if (file.added.length === 0) return [];
    const content = changes.readFile(file.path);
    if (content === null) throw new Error(`${rule.id}: cannot read ${file.path} at ${changes.ref}`);
    const addedLines = new Set(file.added.map((l) => l.line));
    return listImports(file.path, content)
      .filter((imp) => !(rule.ignore_type_only && imp.typeOnly))
      .filter((imp) => {
        for (let n = imp.firstLine; n <= imp.lastLine; n++) if (addedLines.has(n)) return true;
        return false;
      })
      .flatMap((imp) => {
        if (imp.specifier.startsWith('.')) {
          const target = resolveRelative(file.path, imp.specifier, changes);
          if (target === file.path) return [];
          if (forbiddenTarget(target) && !allowedTarget(target)) {
            return [violation(rule, file.path, imp.firstLine, `imports ${imp.specifier} → ${target}`)];
          }
          if (!rule.transitive) return [];
          const chain = reach(file.path, target);
          return chain ? [violation(rule, file.path, imp.firstLine, `imports ${imp.specifier} → ${chain.join(' → ')}`)] : [];
        }
        if (!forbiddenModule(imp.specifier)) return [];
        return [violation(rule, file.path, imp.firstLine, `imports ${imp.specifier}`)];
      });
  });
};
