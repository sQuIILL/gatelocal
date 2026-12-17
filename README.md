# GateLocal

[![ci](https://github.com/sQuIILL/gatelocal/actions/workflows/ci.yml/badge.svg)](https://github.com/sQuIILL/gatelocal/actions/workflows/ci.yml)
[![packs](https://github.com/sQuIILL/gatelocal/actions/workflows/packs.yml/badge.svg)](https://github.com/sQuIILL/gatelocal/actions/workflows/packs.yml)

**Find out which rules in your `AGENTS.md` or `CLAUDE.md` catch real problems, then check every
commit against them.**
GateLocal replays your git history against each rule, records which findings were real, and
blocks a commit only when you decide a rule has earned it. No LLM, no network calls, only
read-only git.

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
- **Rules a text pattern cannot express.** Files that must change together, a call that needs a
  companion line, relative imports resolved to the file they point at.
- **Traceable.** Every rule points to the line of the document it comes from (`source: AGENTS.md:46`).
- **Local and model-free.** No network calls, no LLM; only read-only `git` commands.
- **Measured before it blocks.** `backtest` replays a repository's history to show what a rule
  would have caught; `mark` and `stats` track how many findings were real.
- **Rules that test themselves.** Each rule can carry examples it must flag or allow; a rule file
  whose examples fail is rejected. `coverage` lists the instructions no rule checks yet.
- **Also before the agent acts.** `hook` checks a Claude Code tool call (an edit, a `git add`)
  with the same rules, first only logging what it would have blocked.

Status: early (0.4.0).

## Example

A finding from replaying [lgazo/drawio-mcp-server](https://github.com/lgazo/drawio-mcp-server)
against the "Logging discipline" section of its `AGENTS.md`
(rules in [`packs/drawio-mcp-server.yml`](packs/drawio-mcp-server.yml)):

```text
$ gatelocal check --commit cddce603250f --repo ../drawio-mcp-server --config packs/drawio-mcp-server.yml
GateLocal: 1 finding(s) in commit cddce603250f

  packages/drawio-mcp-server/src/install/index.ts:136  [install-no-raw-stderr]  process.stderr.write(`skip ${id}: not installed\n`);
      The install CLI sends diagnostics through mcp_console_logger; no process.stderr.write.  (AGENTS.md:15, AGENTS.md:18)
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

With Claude Code, the plugin does steps 1 to 3 with you: `/gatelocal:draft-rules` (see
[As a Claude Code plugin](#as-a-claude-code-plugin)).

## Commands

```text
gatelocal check [--repo DIR] [--config FILE] [--commit SHA | --base REF] [--report-only]
                [--format text|json|github|sarif] [--baseline FILE]
gatelocal test [--config FILE]
gatelocal coverage [--repo DIR] [--config FILE] [--base REF] [--strict]
gatelocal baseline [--repo DIR] [--config FILE] [--commit REF] [--out FILE]
gatelocal weaken --base REF [--repo DIR] [--config FILE]
gatelocal hook [--config FILE] [--mode shadow|rules]
gatelocal mark <id> hit|false [--repo DIR]
gatelocal stats [--repo DIR]
gatelocal report [DIR...] [--since DATE]
gatelocal backtest --since DATE [--repo DIR] [--config FILE] [--out FILE]
```

- `check` checks the staged changes, one commit against its first parent with `--commit`, or
  everything the current branch adds on top of `REF` with `--base` (from their merge base).
  It exits with 1 when a rule with level `enforce` has findings, unless `--report-only` is
  given. The rule file defaults to `gatelocal.yml` in the repository root. `--format json`
  (or `--json`) prints machine-readable output, `github` prints GitHub Actions annotations and
  `sarif` prints SARIF 2.1.0 for code scanning. `--baseline FILE` leaves out findings the
  baseline already lists.
- `test` runs the examples (`tests:`) of every rule and lists rules that have none. Every other
  command runs them too and stops with exit code 2 when one fails.
- `coverage` reads the documents the rules cite, splits them into sentences and lists the
  instructions (sentences with never, always, must, required, only, every, do not or don't) that
  no rule cites and that are not listed under `prose:`. A rule citing one sentence of a
  paragraph does not cover the paragraph's other sentences. It also lists backticked paths with a
  `/` and `npm run` scripts the documents name that do not exist (git-ignored paths and patterns
  are skipped). It exits with 1 on a citation that points at nothing (missing file, line past the
  end, blank line), with `--base REF` also when a rule's cited text differs from REF's (the
  document changed or its lines moved), and with `--strict` also on any instruction not decided
  yet or any missing path or script. A rule file kept outside the repository is compared with
  REF's documents only.
- `baseline` records the line-level findings that already exist in the tree at `--commit`
  (default `HEAD`) in `gatelocal.baseline.json` (or `--out`). Only line-level findings are
  recorded: a tracked file at a forbidden path does not excuse staging it again.
- `hook` checks a coding agent's tool call before it runs; see
  [As an agent hook](#as-an-agent-hook-claude-code).
- `weaken` compares the rule file with its version at `REF` and exits with 1 when a rule was
  removed, got a lower `level`, lost globs from `files`, `targets`, `modules`, `companions` or
  `on`, gained exemptions in `allow` or `allow_targets`, or lost `expect: fail` examples. A
  changed regex or kind is listed for review. A weakening is accepted when the rule's `reason`
  changed in the same edit.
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

With the [pre-commit](https://pre-commit.com) framework, add to `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: https://github.com/sQuIILL/gatelocal
    rev: v0.4.0          # a tag or commit of this repository (0.4.0 or later)
    hooks:
      - id: gatelocal
        args: [--report-only]
```

pre-commit installs GateLocal with npm on first use. On our machine, pre-commit 4.7.0 with
npm 11.12.1 failed at that install (npm error `EALLOWGIT`, before GateLocal runs); with npm
10.9 it worked.

## As a Claude Code plugin

The plugin bundles the agent hook below and two skills. Install it once for all projects:

```text
/plugin marketplace add sQuIILL/gatelocal
/plugin install gatelocal@gatelocal
```

- `/gatelocal:draft-rules` reads the project's `AGENTS.md` or `CLAUDE.md`, sorts its
  instructions into checkable ones and prose, and writes `gatelocal.yml` with you: each rule
  with its `source` line, examples, and `level: shadow`. It runs `test`, `coverage` and
  `backtest` before handing over. You decide which rules stay and how strict they are.
- `/gatelocal:review-findings` goes through `report` with you and runs `mark` on the verdicts
  you confirm, then recommends per rule whether to raise its level or narrow it.
- The hook runs `gatelocal hook --mode shadow` before each `Write`, `Edit`, `MultiEdit` and
  `Bash` call in a project that has `gatelocal.yml` at its git root: findings are logged,
  nothing is blocked. Projects without `gatelocal.yml`, and folders outside git, are skipped.
  It uses the project's own `node_modules/gatelocal` when installed, else the copy Claude Code
  installed with the plugin. If neither exists, or the rule file is broken, the call is blocked
  with the reason (fail closed).

To block calls (`--mode rules`), register the hook in the project instead, as in the next
section, and disable the plugin's hook for that project so calls are not logged twice.

## As an agent hook (Claude Code)

A pre-commit hook sees a change only when it is committed. `gatelocal hook` sees it when the
agent makes it: Claude Code runs it before each `Write`, `Edit` or `Bash` call and passes the call
on stdin. Register it in the repository's `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit|Bash",
        "hooks": [
          {
            "type": "command",
            "command": "./node_modules/.bin/gatelocal hook --mode shadow",
            "timeout": 30,
            "onFailure": "block"
          }
        ]
      }
    ]
  }
}
```

- An edit or a written file is checked with the line rules (`forbid-import`,
  `forbid-added-pattern`, `require-alongside`) on the lines it brings in. File-level rules do not
  run: writing a file is not committing it, and one edit never carries its companions.
- A `Bash` call with `git add` (paths, `.`, `-A`, `-u`) or `git commit -a` is checked with
  `forbid-staged-path` on the files it would stage. `git -C DIR` and globs are not followed.
- `--mode shadow` (the default) only logs findings, to the same log as `check`, so `report` and
  `mark` show how often the hook would have been right before it blocks anything.
- `--mode rules` follows each rule's level: `enforce` denies the call and tells the agent why,
  `warn` lets it run and adds the reason to the agent's context, `shadow` only logs.
- A broken rule file or unreadable input exits with 2, which Claude Code treats as a block;
  `onFailure: "block"` (Claude Code 2.1.295 or later) does the same for a crash or a timeout.
  Each call starts Node.js and
  `tsx`, about 0.5 s on an M-series Mac.
- The rule file defaults to `gatelocal.yml` at the root of the repository the agent works in.

## In CI

`git commit --no-verify` skips any pre-commit hook, so check pushed commits as well. In a CI job
that has GateLocal installed:

```sh
gatelocal check --commit "$COMMIT_SHA"                  # one commit
gatelocal check --base origin/main --format github      # everything a pull request adds
gatelocal weaken --base origin/main                     # no rule loosened without a reason
gatelocal coverage --strict --base origin/main          # no instruction undecided, no citation drifted
```

The job needs the base commit: with `actions/checkout`, set `fetch-depth` so that it is fetched.

Or use the action from this repository, which installs GateLocal itself and needs Node.js on
the runner (GitHub's hosted runners have it):

```yaml
on: [pull_request, push]
jobs:
  gatelocal:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: sQuIILL/gatelocal@v0.4.0   # a tag or commit of this repository (0.4.0 or later)
        with:
          weaken: ${{ github.event_name == 'pull_request' }}
          coverage: ${{ github.event_name == 'pull_request' }}
```

On a pull request it checks everything the branch adds on top of its base, on a push the
pushed commit against its parent. Inputs: `base` (another ref to compare with), `config`,
`report-only`, `weaken`, `coverage`. Findings appear as annotations on the changed lines.
This repository checks itself that way against its own [`gatelocal.yml`](gatelocal.yml) (see
`.github/workflows/ci.yml`).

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

Every rule has `id`, `kind`, `message`, `source` (where the repository states the rule, as
`AGENTS.md:46`, `AGENTS.md:46-48` or several separated by commas), `files` (globs the rule
applies to) and these optional keys:

- `allow`: globs exempt from the rule.
- `level`: `enforce` (default) fails `check`, `warn` is shown but does not fail it, `shadow` is
  only logged (and counted in the report), to measure a rule before anyone sees it.
- `tests`: examples the rule must get right, each a small change set:

  ```yaml
  tests:
    - expect: fail
      files: [{ path: src/plugins/a.ts, add: ["import { b } from './b.js';"] }]
    - expect: pass
      files:
        - path: src/plugins/a.ts
          content: "import { s } from './a-types.js';\n"   # the file after the change
          add: ["import { s } from './a-types.js';"]        # lines the change adds
  ```

  A file's `status` is `added` unless given (`modified`, `deleted`, `renamed`, `copied`,
  `type_changed`); `content` defaults to the added lines. Files not listed do not exist.
- `reason`: why the rule was last made weaker; `weaken` accepts a weakening when it changes.

At the top level, `prose:` lists document lines a person decided to leave as prose because no
rule can check them, so `coverage` stops listing them:

```yaml
prose:
  - AGENTS.md:24   # "never add names from private repositories": needs a person
```

| Kind | Flags | Extra keys |
| --- | --- | --- |
| `forbid-import` | An added import, re-export, `import()` or `require()` that resolves to a forbidden repo path or module | `targets` (repo path globs), `modules` (specifier globs), `allow_targets`, `ignore_type_only` (skip `import type` and imports of only types, which vanish at runtime), `transitive` (also flag an import of an allowed repo module that reaches a forbidden one through its own relative imports; the finding shows the chain) |
| `forbid-added-pattern` | An added line matching a regex | `pattern`, `flags` |
| `forbid-staged-path` | A file at a forbidden path whose change status is in `on`; by default every status except `deleted`, so deleting it is allowed | `on` (`added`, `modified`, `deleted`, `renamed`, `copied`, `type_changed`), e.g. `[modified, deleted, renamed]` for append-only migrations |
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
2. Install the hook with `--report-only` (or give new rules `level: shadow` or `warn`) and mark
   each finding with `mark <id> hit|false`.
3. Read `stats` every week. Block commits only when false alarms are rare.
4. If the code already breaks a rule in many places, record them with `baseline` and check with
   `--baseline gatelocal.baseline.json`, so the rule can block new violations from day one.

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

### How is it different from Ratchet?

[Ratchet](https://github.com/itsthecsguy/ratchet) also turns `AGENTS.md` and `CLAUDE.md` rules
into checks, lints those files for instructions no rule covers, and checks added lines at commit
time. Its strength is the other end: it blocks shell commands, file writes and MCP calls inside
nine coding agents before they run. If that is what you need, use Ratchet.

GateLocal stays at the commit and is built around two things Ratchet's README and guide do not
describe (as of December 2026; they list an AST engine as not built): rules about how files
relate, such as files that must change together and relative imports resolved to the file they
point at, and a verdict on every single finding
(`mark` it real or false, `report` the totals per rule), so a rule blocks only once its record
shows it catches real problems.

### Can it generate the rule file from AGENTS.md?

No, by design. A person decides which rules are mechanical and how strict they are. An agent can
draft `gatelocal.yml`, but review it and run `backtest` before trusting it. `coverage` shows
which instructions of the document are not decided yet, so nothing is skipped silently.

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
- `forbid-import` resolves relative imports only; `tsconfig` path aliases are not followed, also
  not by `transitive`.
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
