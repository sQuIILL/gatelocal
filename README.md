# GateLocal

[![ci](https://github.com/sQuIILL/gatelocal/actions/workflows/ci.yml/badge.svg)](https://github.com/sQuIILL/gatelocal/actions/workflows/ci.yml)
[![packs](https://github.com/sQuIILL/gatelocal/actions/workflows/packs.yml/badge.svg)](https://github.com/sQuIILL/gatelocal/actions/workflows/packs.yml)

**Enforce the rules in your `AGENTS.md` or `CLAUDE.md` on every commit, locally.**
A pre-commit check of staged changes against the rules a repository already wrote down, for code
written by people and by coding agents (Claude Code, Codex, Cursor, Copilot or any other).

Many repositories keep instructions for coding agents in `AGENTS.md` or `CLAUDE.md`: "do not
import X here", "never commit `.env`", "change the contract together with its test". Those files
are context for the agent, not enforcement, and nothing tells you when a commit breaks them.
In one study, an agent with an `AGENTS.md` in context left violations of it in 99 of 300
SWE-bench Lite patches (33%). When checks generated from the instructions reported violations
back to the agent and it could revise its patch up to five times, 35 patches (12%) still had
violations ([ContextCov, arXiv 2603.00822](https://arxiv.org/abs/2603.00822)). The study's
author wrote the instruction files and scored the patches with those same checks, on 12 mostly
Python repositories; GateLocal checks at commit time and was not part of that study.

GateLocal turns the rules that can be checked mechanically into a small YAML file and checks
every commit against it, on your machine:

- **Only new code.** It checks the lines a change adds, so existing code that breaks a rule is
  not re-reported.
- **Traceable.** Every rule points to the line of the document it comes from (`source: AGENTS.md:46`).
- **Local and model-free.** No network calls, no LLM; only read-only `git` commands.
- **Measured before it blocks.** `backtest` replays a repository's history to show what a rule
  would have caught; `mark` and `stats` track how many findings were real.

Status: early (0.1.0).

## Example

A finding from replaying [lgazo/drawio-mcp-server](https://github.com/lgazo/drawio-mcp-server)
against the "Logging discipline" section of its `AGENTS.md`
(rules in [`packs/drawio-mcp-server.yml`](packs/drawio-mcp-server.yml)):

```text
$ gatelocal check --commit cddce603250f --repo ../drawio-mcp-server --config packs/drawio-mcp-server.yml
GateLocal: 1 finding(s) in commit cddce603250f

  packages/drawio-mcp-server/src/install/index.ts:136  [server-no-raw-console]  process.stderr.write(`skip ${id}: not installed\n`);
      Only the allowlisted files may call console.* or write to process.stdout/stderr; use the injected logger.  (AGENTS.md:7, AGENTS.md:9, AGENTS.md:17)
```

## Quick start

Requires Node.js 20.6 or newer and `git`.

```bash
npm install --save-dev gatelocal   # in the repository you want to check
npx gatelocal check
```

or install it once for all repositories with `npm install -g gatelocal`. The package ships its
TypeScript sources and runs them with `tsx`; there is no build step.

Then, in the repository you want to check:

1. Pick rules from its `AGENTS.md` or `CLAUDE.md` that a machine can check: forbidden imports,
   forbidden text patterns, paths that must not be committed, files that must change together.
2. Write them to `gatelocal.yml` in the repository root (see [Rule file](#rule-file)).
3. See what they would have caught: `gatelocal backtest --since <the date the rule was written>`.
4. Install the pre-commit hook in report-only mode (see [As a pre-commit hook](#as-a-pre-commit-hook)).

## Commands

```text
gatelocal check [--repo DIR] [--config FILE] [--commit SHA] [--report-only] [--json]
gatelocal mark <id> hit|false [--repo DIR]
gatelocal stats [--repo DIR]
gatelocal report [DIR...] [--since DATE]
gatelocal backtest --since DATE [--repo DIR] [--config FILE] [--out FILE]
```

- `check` checks the staged changes, or one commit against its first parent with `--commit`.
  It exits with 1 when there are findings, unless `--report-only` is given. The rule file
  defaults to `gatelocal.yml` in the repository root. `--json` prints machine-readable output.
- `mark` records whether a finding was a real problem (`hit`) or a false alarm (`false`).
- `stats` prints runs, findings and verdicts per ISO week.
- `report` prints totals for one or more repositories (the current one by default) and lists
  every finding not marked yet, each with the `mark` command that marks it. A problem logged
  by several runs, such as a retried commit, counts once, and marking any of its ids marks it.
- `backtest` checks every first-parent commit since a date and writes a TSV with one row per
  finding.

Exit code 2 means a usage, rule-file or git error. A rule file with an unknown key, unknown
rule kind, invalid regex or duplicate id is rejected instead of being silently ignored.

## As a pre-commit hook

Put this in `.git/hooks/pre-commit` of the repository you want to check and make it executable
(`chmod +x`):

```sh
#!/bin/sh
exec ./node_modules/.bin/gatelocal check --report-only
```

This calls the copy installed in the repository directly, so the hook never reaches the npm
registry. With a global install, use `exec gatelocal check --report-only`.

Start with `--report-only`: findings are shown but the commit goes through. Remove the flag
once the rules have proven themselves (see [Measuring a rule file](#measuring-a-rule-file)).

## In CI

`git commit --no-verify` skips any pre-commit hook, so check pushed commits as well. In a CI job
that has GateLocal installed:

```sh
gatelocal check --commit "$COMMIT_SHA"
```

This repository checks itself that way against its own [`gatelocal.yml`](gatelocal.yml).

## Rule file

```yaml
version: 1
rules:
  - id: mongodb-only-in-core-modules
    kind: forbid-import
    message: Do not import @unchainedshop/mongodb outside core-* and infrastructure packages.
    source: AGENTS.md:46
    files: ['packages/api/**', 'packages/platform/**', 'packages/core/**']
    modules: ['@unchainedshop/mongodb', '@unchainedshop/mongodb/**']
```

Every rule has `id`, `kind`, `message`, `source` (where the repository states the rule),
`files` (globs the rule applies to) and optionally `allow` (globs exempt from it).

| Kind | Flags | Extra keys |
| --- | --- | --- |
| `forbid-import` | An added import, re-export, `import()` or `require()` that resolves to a forbidden repo path or module | `targets` (repo path globs), `modules` (specifier globs), `allow_targets` |
| `forbid-added-pattern` | An added line matching a regex | `pattern`, `flags` |
| `forbid-staged-path` | An added or modified file at a forbidden path (deleting it is allowed) | none |
| `require-companion` | A changed file without a matching change in each companion glob; `{stem}` is the file name without extension | `companions` |
| `require-alongside` | An added line matching `when` in a file that, after the change, does not match `require` | `when`, `require`, `flags` |

Imports are read with the TypeScript parser, so an import inside a string or comment is not
reported.

## Measuring a rule file

A rule that fires too often gets the hook uninstalled, so measure before blocking:

1. Run `backtest --since <the date the rule was written down>`. Each line-level finding gets a
   fate: `still_at_head`, `gone_at_head` (the line was later removed, often a fix),
   `file_gone_at_head`, or `not_line_level`. A removed line is a hint, not proof: refactors
   remove lines too.
2. Install the hook with `--report-only` and mark each finding with `mark <id> hit|false`.
3. Read `stats` every week. Block commits only when false alarms are rare.

When coding agents make most commits, the hook's output goes to the agent and you may never see
it. Once a week, run `report` over every repository that has the hook and mark what it lists:

```sh
gatelocal report ~/dev/app ~/dev/api --since 2026-11-23
```

Findings and verdicts are appended to `<git-common-dir>/gatelocal/log.jsonl`, inside the
repository's `.git` directory, so the log is never committed. Runs with `--commit` are not
logged.

## Rule packs for public repositories

`packs/` has rule files for three public repositories, written from their `AGENTS.md`. Each
one has a `target` block that `check` and `backtest` ignore:

```yaml
target:
  repo: lgazo/drawio-mcp-server   # GitHub owner/name
  doc: AGENTS.md                  # where the rules come from
  doc_commit: e7ddb4a0e097…       # last commit that changed doc when the rules were written
  since: '2026-04-26'             # first day the backtest covers
  pinned: a8be08f1b645…           # commit the expected results were recorded at
```

`npm run eval:packs` replays every pack at its pinned commit and compares the result with
`packs/<name>.expected.tsv`; a difference means GateLocal's behaviour changed.
`npm run eval:packs -- --drift` reports packs whose document changed upstream since
`doc_commit`, which means the rules need a human re-read. `--update` re-records the expected
files. Unlike the CLI, this script uses the network: it clones the target repositories into
`.eval-cache/` (nothing from them is checked out or run). Both checks run weekly in GitHub
Actions (`.github/workflows/packs.yml`).

## FAQ

### How do I enforce the rules in AGENTS.md or CLAUDE.md automatically?

Copy the rules that a machine can check into `gatelocal.yml`, each with a `source` pointing to
its line, and run `gatelocal check` as a pre-commit hook and in CI. Rules that need judgement
("keep functions small") stay in the document for the agent and for code review.

### Does GateLocal use an LLM or send my code anywhere?

No. It parses diffs and TypeScript locally and runs only read-only `git` commands. Only the
optional `npm run eval:packs` script clones public repositories from GitHub.

### Which coding agents does it work with?

All of them, because it checks git commits, not the agent. It does not matter whether a change
came from Claude Code, Codex, Cursor, Copilot or a person.

### How is it different from ESLint or another linter?

A linter checks code against its own rule set. GateLocal checks a change against the rules your
repository wrote in prose, and links each finding to that line. It also has rules a linter does
not express well: paths that must never be committed and files that must change together. If a
linter rule already covers a check, use the linter; GateLocal is for what is left.

### Can it generate the rule file from AGENTS.md?

No, by design. A person decides which rules are mechanical and how strict they are. An agent can
draft `gatelocal.yml`, but review it and run `backtest` before trusting it.

### Will false alarms block my commits?

Not if you start with `--report-only`. Mark findings with `mark <id> hit|false`, read `stats`,
and remove the flag once false alarms are rare.

### Can an agent bypass the hook?

Yes: `git commit --no-verify` skips pre-commit hooks. Run `gatelocal check --commit` in CI too,
so pushed commits are checked whatever happened locally.

### Which languages does it support?

`forbid-import` understands TypeScript and JavaScript imports. The other rule kinds work on any
text file or path.

### How do I see what my rules would have caught in the past?

`gatelocal backtest --since 2026-01-01` checks every first-parent commit since that date and
writes a TSV that says, for each finding, whether the offending line is still in the code.

### Is it fast enough for a pre-commit hook?

On our machine, checking one commit of drawio-mcp-server (5 files, 282 added lines) took about
0.7 s, most of it starting Node.js and `tsx`.

## Limits

- Rules are mechanical: an exception such as "only via this one constant in `index.ts`" cannot
  always be expressed with path globs, so a rule may be looser or stricter than the prose.
- A clean result means no written rule was broken, not that the change is correct.
- Only use rule files you trust. A rule file is code: a hostile regex can make a check hang.

## Contributing

Issues and pull requests are welcome. [`AGENTS.md`](AGENTS.md) describes the commands, the
invariants and how to add a rule kind, for people and coding agents alike.

```bash
npm test
npm run typecheck
```

## License

[MIT](LICENSE)
