# GateLocal

Local pre-commit check of staged changes against the rules a repository already wrote down.

Many repositories now keep instructions for coding agents in `AGENTS.md` or `CLAUDE.md`:
"do not import X here", "never commit `.env`", "change the contract together with its test".
Those files are context for the agent, not enforcement, and nothing tells you when a commit
breaks them. GateLocal turns the rules that can be checked mechanically into a small YAML file
and checks every commit against it, on your machine.

- Checks only the lines a change adds, so existing code that breaks a rule is not re-reported.
- Every rule points back to the line of the document it comes from (`source: AGENTS.md:46`).
- Runs locally. It makes no network calls and only runs read-only `git` commands.
- Can replay a repository's history (`backtest`) to show what a rule would have caught before
  you turn it on.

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

## Requirements and setup

Node.js 20 or newer and `git`. GateLocal is not published to npm; run it from a clone:

```bash
git clone <this repository> gatelocal
cd gatelocal
npm install
npm run gatelocal -- --help
```

The examples below write `gatelocal` for `npx tsx /path/to/gatelocal/src/cli.ts`.

## Commands

```text
gatelocal check [--repo DIR] [--config FILE] [--commit SHA] [--report-only] [--json]
gatelocal mark <id> hit|false [--repo DIR]
gatelocal stats [--repo DIR]
gatelocal backtest --since DATE [--repo DIR] [--config FILE] [--out FILE]
```

- `check` checks the staged changes, or one commit against its first parent with `--commit`.
  It exits with 1 when there are findings, unless `--report-only` is given. The rule file
  defaults to `gatelocal.yml` in the repository root.
- `mark` records whether a finding was a real problem (`hit`) or a false alarm (`false`).
- `stats` prints runs, findings and verdicts per ISO week.
- `backtest` checks every first-parent commit since a date and writes a TSV with one row per
  finding.

Exit code 2 means a usage, rule-file or git error. A rule file with an unknown key, unknown
rule kind, invalid regex or duplicate id is rejected instead of being silently ignored.

## As a pre-commit hook

Put this in `.git/hooks/pre-commit` of the repository you want to check and make it executable
(`chmod +x`):

```sh
#!/bin/sh
exec npx --prefix /path/to/gatelocal tsx /path/to/gatelocal/src/cli.ts check --report-only
```

Start with `--report-only`: findings are shown but the commit goes through. Remove the flag
once the rules have proven themselves (see "Measuring a rule file"). `git commit --no-verify`
skips any pre-commit hook, so a hook is a safety net, not a guarantee.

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

## Measuring a rule file

A rule that fires too often gets the hook uninstalled, so measure before blocking:

1. Run `backtest --since <the date the rule was written down>`. Each line-level finding gets a
   fate: `still_at_head`, `gone_at_head` (the line was later removed, often a fix),
   `file_gone_at_head`, or `not_line_level`. A removed line is a hint, not proof: refactors
   remove lines too.
2. Install the hook with `--report-only` and mark each finding with `mark <id> hit|false`.
3. Read `stats` every week. Block commits only when false alarms are rare.

Findings and verdicts are appended to `<git-common-dir>/gatelocal/log.jsonl`, inside the
repository's `.git` directory, so the log is never committed. Runs with `--commit` are not
logged.

## Limits

- Rules are mechanical: an exception such as "only via this one constant in `index.ts`" cannot
  always be expressed with path globs, so a rule may be looser or stricter than the prose.
- A clean result means no written rule was broken, not that the change is correct.
- Only use rule files you trust. A rule file is code: a hostile regex can make a check hang.

## Development

```bash
npm test
npm run typecheck
```

## License

[MIT](LICENSE)
