---
name: review-findings
description: Go through the GateLocal findings not marked yet, with the user, and mark each as a real problem or a false alarm, so the rules can be measured before they block. Use when the user asks what GateLocal caught, wants the weekly GateLocal report, or asks whether a rule is ready to enforce.
argument-hint: "[repository folders, default the current one] [--since DATE]"
---

# Review GateLocal findings

GateLocal logs every finding (from `check`, the pre-commit hook and the agent hook) to
`.git/gatelocal/log.jsonl`. `report` lists the findings nobody has marked yet. Marking them is
how the user learns whether a rule is right.

1. Run `npx gatelocal report $ARGUMENTS` (with no arguments it covers the current repository).
   If the project has no local install, use `gatelocal` from a global install; if neither
   exists, say so and stop.
2. For each unmarked finding, open the file at the reported line and the rule's `source` line.
   Say in one sentence whether the added line breaks what the document says, and why.
3. Ask the user to confirm your verdict for each finding, in batches of at most five. Never
   mark a finding without the user's answer: the verdict is theirs.
4. Run the `gatelocal mark <id> hit|false` command `report` printed for each confirmed verdict.
5. Run `npx gatelocal stats` and summarise per rule: findings, hits, false alarms.
6. Recommend per rule, without changing `gatelocal.yml` unless asked:
   - mostly hits and enough findings to judge: raise `level` (`shadow` to `warn` to `enforce`);
   - mostly false alarms: narrow `files` or the pattern, or move the instruction to `prose:`;
   - too few findings: keep it as is and look again next week.
