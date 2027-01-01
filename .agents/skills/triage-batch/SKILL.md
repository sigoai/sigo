---
name: triage-batch
description: Maintainer-only skill. Triage many SIGO Tasks at once - check the premises of each against `HEAD`, then give it its role label and status, or mark it as a duplicate, with the reason in a comment. Writes no code.
---

> **Maintainer-only**: needs the `SIGO` Workspace. External contributors use GitHub Issues and pull requests ([CONTRIBUTING.md](../../../CONTRIBUTING.md)).

You are the **orchestrator**: take the queue, check each Task against the code, move it, and report. Change Tasks only.

[issue-tracker.md](../../../docs/agents/issue-tracker.md) says what each status and role label means. Leave Assignees and all other labels as they are.

## 1. Take the Queue

Everything in `Backlog` and `Blocked` but `ready-for-human`, or the list that the maintainer gives:

```sh
RUN=".scratch/triage-batch/$(date +%Y%m%d-%H%M)"
mkdir -p "$RUN"
for status in Backlog Blocked; do
  sigo task list --status "$status" --json | jq -r --arg status "$status" '.tasks[] | select(any(.labels[]; .name == "ready-for-human") | not) | [.identifier, $status, .title] | @tsv'
done | tee "$RUN/queue.txt"
```

Show the queue and wait for the go-ahead before you change a Task.

## 2. Triage Each Task

**Read** it with its comments, parent and relations: `sigo task view <ID>`, and `sigo task list --parent <ID>` when it has Sub-tasks. Read each Task that it waits on.

**Check the premises** against `HEAD`: does the problem still exist, is it solved, does an ADR decide otherwise?

```sh
git grep -n '<symbol-or-copy>'
git log --oneline -S'<symbol>' -- <path>
```

Each conclusion names a `file:line`, a commit or a section of an ADR. Run a cheap repro where one exists. A device or credential that is missing is a reason for `needs-info`, or for `Blocked` when work had started.

**Decide**:

| Verdict           | When                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `Todo`            | An agent can do it alone. Close small gaps in the description when there is only one way to read them. |
| `needs-info`      | In `Backlog`: it needs an answer, a decision, a device or a credential. Say what, and from whom        |
| `ready-for-human` | In `Backlog`: a person has to do it. Say who does what                                                 |
| `Blocked`         | Work had started and something outside stopped it. Say what, and from whom                             |
| `Canceled`        | It is done already (name the commit), or an ADR replaced it                                            |
| `Duplicate`       | Another Task covers it                                                                                 |

Waiting for another Task is no verdict. Add the relation and decide the rest as if that Task were done.

**Write** the comment first, then the move:

```sh
sigo task comment <ID> --body-file "$RUN/<ID>.md"
sigo task edit <ID> --description-file "$RUN/<ID>-description.md" --reason '<what changed>'  # only when needed
sigo task edit <ID> --blocked-by SIGO-<n> --reason '<why>'                                   # only when needed
sigo task edit <ID> --status Todo --add-label ready-for-agent --remove-label <old role> --reason '<one line>'
# or Backlog with needs-info or ready-for-human, Blocked with ready-for-agent, Canceled with wontfix
sigo task edit <ID> --duplicate-of SIGO-<n> --reason '<one line>'
```

```md
## Triage: Todo | needs-info | ready-for-human | Blocked | Canceled | Duplicate

Evidence:

- <file:line, commit, or output>

Needs: <what, and from whom; only for needs-info, ready-for-human and Blocked>

Also seen: <outside of this Task, or leave out>
```

Each write prints the Task as it is now. Add `<ID>\t<verdict>\t<reason>` to `$RUN/results.txt`. Done when every line of the queue has one.

## 3. Report

Give the count of each verdict, the `Todo` Tasks that can start in the order of `sigo task list --ready`, the others with what each waits on, what each `needs-info`, `ready-for-human` and `Blocked` one needs and from whom, the commit or Task behind each `Canceled` and `Duplicate`, what you saw besides, and what you could not check.

Try changes to this skill on an isolated Workspace, never on `SIGO`.
