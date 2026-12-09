# GateLocal: instructions for coding agents

GateLocal checks staged git changes against rules a repository wrote down (usually in
`AGENTS.md` or `CLAUDE.md`), turned into a YAML rule file. TypeScript, Node.js 20.6+, run with
`tsx`; no build step.

## Commands

```bash
npm install
npm test                   # vitest, uses throwaway git repos in the OS temp folder
npm run typecheck          # tsc --noEmit
npm run gatelocal -- check --commit HEAD   # check the last commit against gatelocal.yml
npm run eval:packs         # replay packs/ at their pinned commits (clones from GitHub)
npm run eval:packs -- --drift
```

## Invariants

- The CLI (`src/cli.ts` and what it imports) makes no network calls. Never import `node:http`, `node:https`, `node:net`, `node:dgram` or an HTTP client in `src/`.
- Child processes are started only in `src/diff.ts`, through `git()` (`execFileSync`, no shell). The CLI runs only read-only git commands; `src/eval.ts`, used only by `scripts/eval-packs.ts`, is the one place allowed to clone, fetch or move `HEAD`.
- Fail closed: an unknown key, unknown rule kind, bad regex or duplicate id in a rule file throws a `ConfigError`. Never skip or default a rule that cannot be understood.
- Rules look only at lines a change adds. Every finding carries the rule's `source` (where the repository states the rule).
- `packs/` holds rule files for public repositories only. Never add rules, names or paths from private repositories.

## Adding a rule kind

1. Add the kind to `RULE_KINDS`, its keys to `KIND_KEYS`, its interface to `Rule` and its parsing to `parseRule` in `src/config.ts`.
2. Add `src/rules/<kind>.ts` exporting a `RuleCheck`, a case in `checkRule` in `src/rules/index.ts`, and decide whether the agent hook runs it (`LINE_KINDS` or `STAGING_KINDS` in `src/hook.ts`).
3. Add its list keys to `NARROWING_KEYS` or `WIDENING_KEYS`, its regex keys to `REGEX_KEYS` and its boolean keys to `LOOSER_WHEN_ON` or `LOOSER_WHEN_OFF` in `src/weaken.ts`, so `weaken` sees them loosened.
4. Add tests in `tests/rules.test.ts`, rejection cases in `tests/config.test.ts` and a weakening case in `tests/weaken.test.ts`.
5. Document it in the rule kind table in `README.md`.

## Changing a pack in packs/

- Every rule cites the line of the target's document it comes from.
- After changing rules or GateLocal's behaviour, run `npm run eval:packs -- --update`, read the diff of `packs/*.expected.tsv`, and commit it with the change that caused it.
- When `--drift` reports a changed document, re-read it, update the rules and `target.doc_commit`, then re-record.

## Integrations: Claude Code plugin, pre-commit, GitHub Action

- `plugins/gatelocal/` is the Claude Code plugin, listed by `.claude-plugin/marketplace.json`. Its launcher `plugins/gatelocal/scripts/run-hook.mjs` is a separate program, not part of the CLI: it uses only Node.js built-ins and may run `git rev-parse` and `node`.
- The plugin runs the gatelocal version pinned in `plugins/gatelocal/package.json`. On a release, publish the new version to npm first, then set the same version in `plugins/gatelocal/.claude-plugin/plugin.json` and that dependency, run `npm install --package-lock-only --ignore-scripts` in `plugins/gatelocal/`, and commit both with the version bump; `tests/plugin.test.ts` fails when they differ.
- `.pre-commit-hooks.yaml` and `action.yml` call the CLI from this repository; the `action` job in `.github/workflows/ci.yml` runs `action.yml` on every push.
