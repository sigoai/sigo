# Tasks of This Repository

> **Maintainer-only**: External contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../CONTRIBUTING.md)) and need no Sigo Workspace.

Maintainers plan and track Sigo in Sigo itself, as Tasks of the Workspace `SIGO` (`SIGO-<n>`), through the `sigo` CLI ([docs/cli.md](../cli.md#workspaces-and-tasks)). Order, results and reviews live on the Task, and nothing in this repository keeps a copy ([ADR-0132](../adr/0132-sigo-is-built-with-sigo-tasks.md)). `pnpm harness status` says whether the CLI can reach them. Nothing here needs a Task: when Sigo itself is broken, fix it on a branch with a pull request alone.

Select the Workspace once with `sigo workspace use SIGO`.

## Status and Role Label

A Task has a status and, from the Matt Pocock skills, one label for its triage role. The status says where the Task stands, and Sigo orders and starts work by it. The label shows on the board what triage decided ([ADR-0132](../adr/0132-sigo-is-built-with-sigo-tasks.md#amended-2027-01-01-the-role-labels-stay)).

| Role label        | Status              | Meaning here                                                                                                                    |
| ----------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `needs-triage`    | `Backlog`           | Nobody has checked it, or the Sub-tasks of a spec are not written                                                               |
| `needs-info`      | `Backlog`           | Triage waits for an answer, a decision or a credential. A comment says what, and from whom. The answer brings it back to triage |
| `ready-for-human` | `Backlog`           | Checked and ready, but a person has to do it. A comment says who does what                                                      |
| `ready-for-agent` | `Todo`              | An agent can do it alone: it has an Acceptance checklist, its decisions are made, and its blockers are relations                |
| `ready-for-agent` | The ones in between | Sigo moves them when an agent starts, delivers or is asked for changes. The label stays, also when it is `Done`                 |
| `ready-for-agent` | `Blocked`           | Work had started, and something outside of the Task stopped it. A comment says what, and from whom                              |
| `wontfix`         | `Canceled`          | It will not be done. A comment says why                                                                                         |
| The one it had    | `Duplicate`         | Set by `--duplicate-of SIGO-<n>`                                                                                                |

- **Only `Todo` is offered to agents.** So work for a person stays in `Backlog`, where the label sets it apart: `sigo task list --label ready-for-human`.
- **Change both in one command**, and take the old role away, so that they never disagree:

  ```sh
  sigo task edit SIGO-<n> --status Todo --add-label ready-for-agent --remove-label needs-triage --reason '<why>'
  ```

- **Exactly one role label.** When the label and the status disagree, do not start the Task: ask the maintainer. `sigo task list --ready` reads the status only.
- **One category label as well:** `feat` for an `enhancement`, `bug` for a bug.
- **Waiting for another Task is a relation**, never a status or a label.

## How the Matt Pocock Skills Map to This

- **"Apply the `ready-for-agent` label"** means the label and its status from the table. The same holds for each role.
- **Do not run `/setup-matt-pocock-skills` again.** This file and [domain.md](./domain.md) are its result for this repository. Its `triage-labels.md` is the table above.
- **`Todo` says that an agent can do it alone, not that it can start now.** `sigo task list --ready` and `sigo task next` also leave out what waits on a blocker or has somebody at work.
- **"Unlabeled, never triaged"** is a Task without a role label. A `Backlog` parent whose Sub-tasks are not written is not in that queue.
- **Issues and pull requests of external contributors are on GitHub** and are no Tasks. `/triage` of Tasks leaves them alone.
- **"Resolve the ticket"** is the report that `sigo task start` prints. It moves the Task to `In review`, and only a person accepts it. On a parent with Sub-tasks, `/implement-spec` takes the parent with `sigo task start` before the first Sub-task and reports it last, with one pull request for the whole ([implement-spec.md](./implement-spec.md)). Meanwhile nobody is asked about a Sub-task, and accepting the parent accepts them too.

### Wayfinder

A map and its tickets are questions and no work for `/ship-ticket`, so they stay in `Backlog`, where `--ready` never offers them.

- The labels `wayfinder:map`, `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling` and `wayfinder:task` say what kind a ticket is. They take the place of a role label.
- **Order** is `blockedBy`. **What can be taken**: the open Sub-tasks of the map in `sigo task list --parent SIGO-<map> --json` with no `assignee` and an empty `waitingOn`.
- **Claim**: `sigo task edit SIGO-<n> --assignee me`, before any work.
- **Resolve**: the answer as a comment, then `sigo task done SIGO-<n>`, then a line under the decisions of the map.

## Writing a Task

- **Assignee**: assign every new Task, parent and Sub-task alike, to the person who asks for it: `--assignee me`, or `"assignee": "me"` in a file. Sigo asks the Assignee to review what an agent delivers, and asks nobody while there is none. It does not keep an agent of that person from taking the Task. Wayfinder tickets are the exception: there an Assignee means a claim.
- **Language**: for a `/to-spec` parent and its `/to-tickets` Sub-tasks, write titles and prose in Simplified Chinese, including the Acceptance checklist and the drafts under `.scratch`. Keep the Markdown headings of the template, checkbox syntax, Task numbers and label names verbatim.
- **Acceptance checklist**: `- [ ]` items in the description, each one thing that a command or a look can prove. The agent answers them word for word in its report, so no two read the same.
- **Order** is `blockedBy`, never prose: `sigo task next` and every start read the relation.

## Planning Skills

- This repository uses the Matt Pocock skill flow (`/grill-with-docs` -> `/prototype` | `/to-spec` -> `/to-tickets` | `/implement` -> `/retro`; `/ask-matt` to route). After `/grill-with-docs` empties the frontier and confirms shared understanding, name the next command (`/prototype`, `/to-spec`, `/implement`, `/ship-ticket`, or `/ask-matt`) instead of offering to edit code.
- `/implement` of a `SIGO-<n>` goes through `/ship-ticket`. For other work it follows the `commit` skill, and asks before a commit on `main` or beside unrelated changes.
- **`/to-spec`**: write `.scratch/<feature>/spec.md`, then create the parent. It stays in `Backlog` until it has its Sub-tasks:

  ```sh
  sigo task create "<title>" --description-file .scratch/<feature>/spec.md --status Backlog --assignee me --add-label feat --add-label needs-triage --json
  ```

- **`/to-tickets`**: write all Sub-tasks with their order to `.scratch/<feature>/sub-tasks.json` ([format](../cli.md#relations-and-order)), then create them at once:

  ```sh
  sigo task create --from .scratch/<feature>/sub-tasks.json --parent SIGO-<p> --json
  sigo task next SIGO-<p>
  sigo task edit SIGO-<p> --status Todo --add-label ready-for-agent --remove-label needs-triage
  ```

  Give each Sub-task `"assignee": "me"` and `"labels": ["ready-for-agent", "feat"]`, or `bug` in place of `feat`. New Sub-tasks are in `Todo`, so an agent can take them at once. The second command shows the order as agents will see it. `/implement-spec` takes the parent from `Todo`.

- **`/triage`** of one Task, and `triage-batch` for many: the table above.

## When You Develop These Skills

Write to an isolated Workspace (`pnpm dev:workspace --isolated`), never to `SIGO`. Reading `SIGO` is fine.
