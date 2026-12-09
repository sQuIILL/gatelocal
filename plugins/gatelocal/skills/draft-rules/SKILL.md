---
name: draft-rules
description: Draft or extend gatelocal.yml from the rules a repository wrote in AGENTS.md or CLAUDE.md, so commits and agent edits are checked against them. Use when the user wants to enforce their AGENTS.md or CLAUDE.md, set up GateLocal, or add a rule to gatelocal.yml.
argument-hint: "[document, default AGENTS.md or CLAUDE.md]"
---

# Draft GateLocal rules from the repository's own instructions

GateLocal checks the lines a change adds against rules in `gatelocal.yml`. Each rule cites the
line of the document that states it. You draft the rules; the user decides which ones become
checks and how strict they are. Never mark a rule `enforce` on your own.

Reference for rule kinds and keys: https://github.com/sQuIILL/gatelocal#rule-file

## 1. Prepare

1. Find the document: `$ARGUMENTS` if given, else `AGENTS.md`, else `CLAUDE.md` at the repository
   root. If none exists, say so and stop.
2. Check that GateLocal is installed in the project (`node_modules/.bin/gatelocal`). If not,
   ask the user before running `npm install --save-dev gatelocal` (a non-Node project can use
   `npm install -g gatelocal` instead). Run it as `npx gatelocal ...` from here on.
3. If `gatelocal.yml` already exists, read it and run `npx gatelocal coverage` to see which
   instructions no rule covers yet. Work only on those.

## 2. Sort the instructions

Read the document with line numbers. For every instruction (never, always, must, only, do not):

- **Mechanical**: a machine can decide it from a diff. Map it to one kind:
  - `forbid-import`: "do not import X from Y", layering, package boundaries (TypeScript/JavaScript).
  - `forbid-added-pattern`: forbidden text in added lines (`console.log`, `process.stderr.write`, a raw color).
  - `forbid-staged-path`: files that must never be committed (`.env`, databases), or append-only files (`on: [modified, deleted, renamed]`).
  - `require-companion`: files that must change together (a schema and its test).
  - `require-alongside`: an added line that requires something else in the same file.
- **Prose**: needs judgement ("keep functions small", "write clear names"). It stays in the
  document. List its line under `prose:` only after the user agrees.

Show the user the sorted list as a short table: line, instruction, kind or "prose". Ask which
mechanical ones to keep before writing anything.

## 3. Write the rules

For each kept instruction, add a rule:

```yaml
- id: kebab-case-id            # unique
  kind: forbid-added-pattern
  message: One sentence a developer or agent can act on.
  source: AGENTS.md:15         # the exact line(s); several as AGENTS.md:15, AGENTS.md:18
  files: ['src/**/*.ts']       # as narrow as the document says
  pattern: 'process\.stderr\.write'
  level: shadow                # new rules start in shadow; see step 5
  tests:
    - expect: fail
      files: [{ path: src/a.ts, add: ["process.stderr.write('x');"] }]
    - expect: pass
      files: [{ path: src/a.ts, add: ["logger.error('x');"] }]
```

- Cite the line that states the rule, not a heading. If the document's wording is looser or
  stricter than what a glob or regex can express, say so to the user instead of guessing.
- Every rule gets at least one `expect: fail` and one `expect: pass` example taken from the
  document's own wording or from the repository's code.
- Start the file with `version: 1`. Unknown keys are rejected, so use only documented keys.

## 4. Verify

Run these and fix what fails before showing the result:

```bash
npx gatelocal test          # every rule's examples pass
npx gatelocal coverage      # what is still undecided
npx gatelocal backtest --since <date the document was added, from git log>
```

Read the backtest TSV. For each rule, report how many findings it had and two or three
examples. A rule with many findings that are not real problems is too wide: narrow `files` or
the pattern, or move the instruction to `prose:`.

## 5. Hand over

Tell the user, in this order:

1. Which rules were written and which instructions stayed prose, each with its line.
2. What the backtest found per rule.
3. How to switch it on: the GateLocal plugin already logs agent edits in shadow mode; for
   commits, add a pre-commit hook with `--report-only` (see the README) and run
   `/gatelocal:review-findings` weekly. Raise a rule to `warn` or `enforce` only when its
   findings were mostly real.

Do not commit `gatelocal.yml` unless the user asks.
