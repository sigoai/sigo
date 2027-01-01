# Tasks of This Repository

> **Maintainer-only**: External contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../CONTRIBUTING.md)) and need no Sigo Workspace.

Maintainers plan and track Sigo in Sigo itself, as Tasks of the Workspace `SIGO` (`SIGO-<n>`), through the `sigo` CLI ([docs/cli.md](../cli.md#workspaces-and-tasks)). Order, results and reviews live on the Task, and nothing in this repository keeps a copy ([ADR-0132](../adr/0132-sigo-is-built-with-sigo-tasks.md)). `pnpm harness status` says whether the CLI can reach them. Nothing here needs a Task: when Sigo itself is broken, fix it on a branch with a pull request alone.

Select the Workspace once with `sigo workspace use SIGO`.

## What a Status Says

| Status              | Meaning here                                                                                                                   | Role in `/triage`               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| `Backlog`           | Not ready: nobody has checked it, or the Sub-tasks of a spec are not written                                                   | `needs-triage`                  |
| `Todo`              | An agent can do it alone: it has an Acceptance checklist, its decisions are made, and its blockers are relations               | `ready-for-agent`               |
| `Blocked`           | It needs a decision, a device, a credential or an answer. A comment says what, and from whom. Waiting for a Task is a relation | `needs-info`, `ready-for-human` |
| `Canceled`          | It will not be done. A comment says why                                                                                        | `wontfix`                       |
| `Duplicate`         | Set by `--duplicate-of SIGO-<n>`                                                                                               |                                 |
| The ones in between | Sigo moves them when an agent starts, delivers or is asked for changes                                                         |                                 |

Labels describe a Task (`feat`) and never say where it stands. Use the ones that exist.

## Writing a Task

- **Language**: for a `/to-spec` parent and its `/to-tickets` Sub-tasks, write titles and prose in Simplified Chinese, including the Acceptance checklist and the drafts under `.scratch`. Keep the Markdown headings of the template, checkbox syntax, Task numbers and label names verbatim.
- **Acceptance checklist**: `- [ ]` items in the description, each one thing that a command or a look can prove. The agent answers them word for word in its report, so no two read the same.
- **Order** is `blockedBy`, never prose: `sigo task next` and every start read the relation.

## Planning Skills

- This repository uses the Matt Pocock skill flow (`/grill-with-docs` -> `/prototype` | `/to-spec` -> `/to-tickets` | `/implement` -> `/retro`; `/ask-matt` to route). After `/grill-with-docs` empties the frontier and confirms shared understanding, name the next command (`/prototype`, `/to-spec`, `/implement`, `/ship-ticket`, or `/ask-matt`) instead of offering to edit code.
- `/implement` of a `SIGO-<n>` goes through `/ship-ticket`. For other work it follows the `commit` skill, and asks before a commit on `main` or beside unrelated changes.
- **`/to-spec`**: write `.scratch/<feature>/spec.md`, then create the parent. It stays in `Backlog` until it has its Sub-tasks:

  ```sh
  sigo task create "<title>" --description-file .scratch/<feature>/spec.md --status Backlog --add-label feat --json
  ```

- **`/to-tickets`**: write all Sub-tasks with their order to `.scratch/<feature>/sub-tasks.json` ([format](../cli.md#relations-and-order)), then create them at once:

  ```sh
  sigo task create --from .scratch/<feature>/sub-tasks.json --parent SIGO-<p> --json
  sigo task next SIGO-<p>
  sigo task edit SIGO-<p> --status Todo
  ```

  New Sub-tasks are in `Todo`, so an agent can take them at once. The second command shows the order as agents will see it. `/ticket-pipeline` takes the parent from `Todo`.

- **`/triage`** of one Task, and `triage-batch` for many: the table above.

## When You Develop These Skills

Write to an isolated Workspace (`pnpm dev:workspace --isolated`), never to `SIGO`. Reading `SIGO` is fine.
