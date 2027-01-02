---
name: ship-ticket
description: Maintainer-only skill. Work one SIGO Task from `sigo task start` to its checked report, with the verification and reviews that the change needs. Also what each subagent of `/implement-spec` follows.
disable-model-invocation: true
---

> **Maintainer-only**: needs the `SIGO` Workspace. External contributors use GitHub Issues and pull requests ([CONTRIBUTING.md](../../../CONTRIBUTING.md)).

You are the **implementer** of one Task: `/ship-ticket SIGO-<n>`. What the maintainer or orchestrator writes after it overrides the defaults here.

## 1. Start

```sh
pnpm harness status --json
sigo task view SIGO-<n>
```

Read the Task with its comments, where an orchestrator hands over, and check it against `HEAD` before you take it. Without an Acceptance checklist, or with a premise that no longer holds, stop and tell the maintainer.

```sh
sigo task start SIGO-<n>
```

- Run `sigo task start` in the checkout where you will work, because Sigo compares that directory at the report. For a Task of its own, create that checkout first with the [worktree](../worktree/SKILL.md) skill, unless the maintainer wants it in the current one.
- The command prints the requirements, feedback on an earlier result, and how to report. Follow it from here on. When it refuses, do what it says or stop and pass its message on.
- Read [docs/domain-model.md](../../../docs/domain-model.md) and [acceptance.md](../../../docs/agents/acceptance.md), and load `coding-standards` before code.
- For UI, find the boards in the [design index](../../../docs/design/README.md) and run `pnpm design:check <Board>...`. It fails when a spec is older than its board. Then render them with `pnpm design:render <Board>...`.

Done when every checklist item has a way to verify it, or is known to be unverifiable here, with the `remedy` from `harness status`.

## 2. Implement

- Work in red -> green slices through public seams, and run `pnpm check:affected` between them.
- Write the code yourself. Reviewers in step 4 may be subagents.
- Take the lock of a shared device or display with `--wait 1800` ([ownership](../../../docs/agents/acceptance.md#code--device-ownership)).
- A temporary workaround names the Task that removes it, a sibling that exists. Without one, remove it now.

## 3. Verify

Choose by the diff, the checklist, and what `harness status` offers:

| The change touches            | Run                                                                              |
| ----------------------------- | -------------------------------------------------------------------------------- |
| Anything                      | `pnpm check:affected`                                                            |
| Web, mobile or desktop        | the affected Playwright specs, and [verify](../verify/SKILL.md) on each platform |
| A design board or a component | [design-review](../design-review/SKILL.md)                                       |
| Terminal protocol or the core | an isolated core ([acceptance.md](../../../docs/agents/acceptance.md))           |

CI runs the full matrix. What cannot run here is `not verified` in the report, with the remedy as its note.

## 4. Review

Review the whole working diff before the commit:

1. **Standards**: `coding-standards`, `GLOSSARY.md`, design decisions.
2. **Spec**: each requirement and checklist item against the diff and its tests. Nothing outside of the Task.
3. **[Blast radius](../blast-radius/SKILL.md)**: when the diff touches persisted data, a protocol or sync contract, a trust boundary, a cross-context export, or shared terminal behavior. `UNPROVEN` on a contract stops the commit.
4. **[Interrogate](../interrogate/SKILL.md)**: when the diff changes runtime behavior. Skip it as a subagent of `/implement-spec`, whose orchestrator runs it over the whole.

Fix each confirmed finding with its repro as the red test, then rerun the checks of step 3.

## 5. Commit and Hand Over

- Commit with the [commit](../commit/SKILL.md) skill, with `(SIGO-<n>)` at the end of the subject.
- Work lands through a pull request. As a subagent of `/implement-spec`, leave the push and the pull request to the orchestrator. Otherwise ask once whether to push and open one, unless the maintainer has said so, and use the [push](../push/SKILL.md) skill.
- A changed design board is published to the canvas after the merge ([design-board](../design-board/SKILL.md)).
- Stop what you started, then run `bash .agents/skills/worktree/worktree-manager.sh processes` in a linked worktree until it lists nothing that you started.

## 6. Report

Send the report that step 1 printed:

- Its checks are the commands of step 3 and each review of step 4, with the reason for a skipped one in the summary.
- Its summary names deviations, temporary workarounds with the Task that removes them, and what a person still has to check.
- Its files are the pictures or recordings that show a visible change.

The report ends your work. `Accept`, `Request changes` and merging are a person's decisions. After `Request changes`, start again at step 1.

## Stop and Ask

- An irreversible action, or a real credential, device or external service.
- A design board or product decision that has to change.
- The same check fails twice. Write down the premise that both fixes shared and test it. When the evidence disproves it, make one more fix from the corrected premise. Otherwise, or when that fix fails, stop with the premise and the evidence.

Ask while you keep the Task. When the session ends without an answer, give up with the report command, or the Task stays yours and nobody else can take it. When a decision, a device or a credential is missing, also say in a comment what is needed from whom, and set the status:

```sh
sigo task comment SIGO-<n> --body-file <file>
sigo task edit SIGO-<n> --status Blocked --reason '<what is missing>'
```
