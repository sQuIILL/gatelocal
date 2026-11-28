import { posix } from 'node:path';
import ts from 'typescript';
import type { ForbidImportRule } from '../config.js';
import type { ChangeSet } from '../diff.js';
import { coveredFiles, matcher, violation, type RuleCheck } from './types.js';

export interface ImportRef {
  specifier: string;
  firstLine: number;
  lastLine: number;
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
  const add = (node: ts.Node, spec: ts.Expression | undefined) => {
    if (!spec || !ts.isStringLiteralLike(spec)) return;
    out.push({
      specifier: spec.text,
      firstLine: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      lastLine: sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
    });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node, node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node, node.moduleReference.expression);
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

/** Flags imports on added lines that reach forbidden repo paths or module specifiers. */
export const checkForbidImport: RuleCheck<ForbidImportRule> = (rule, changes) => {
  const forbiddenTarget = matcher(rule.targets);
  const allowedTarget = matcher(rule.allow_targets);
  const forbiddenModule = matcher(rule.modules);
  return coveredFiles(rule, changes).flatMap((file) => {
    if (file.added.length === 0) return [];
    const content = changes.readFile(file.path);
    if (content === null) throw new Error(`${rule.id}: cannot read ${file.path} at ${changes.ref}`);
    const addedLines = new Set(file.added.map((l) => l.line));
    return listImports(file.path, content)
      .filter((imp) => {
        for (let n = imp.firstLine; n <= imp.lastLine; n++) if (addedLines.has(n)) return true;
        return false;
      })
      .flatMap((imp) => {
        if (imp.specifier.startsWith('.')) {
          const target = resolveRelative(file.path, imp.specifier, changes);
          if (target === file.path || !forbiddenTarget(target) || allowedTarget(target)) return [];
          return [violation(rule, file.path, imp.firstLine, `imports ${imp.specifier} → ${target}`)];
        }
        if (!forbiddenModule(imp.specifier)) return [];
        return [violation(rule, file.path, imp.firstLine, `imports ${imp.specifier}`)];
      });
  });
};
