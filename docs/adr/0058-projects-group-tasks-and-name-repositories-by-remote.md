# Projects Group Tasks and Name Repositories by Remote

Date: 2026-12-11. Decided by the owner. Revises [ADR-0033](./0033-personal-accounts-and-boards.md) ("There are no Projects") and fills the name [ADR-0056](./0056-workspace-space-document-terminology.md) reserved.

A Workspace with several goals in flight had no way to say which Tasks serve which goal, and a Bot delegated a Task had no way to know which repository to work in: without a `cwd` it starts in the home directory. We add the **Project**: a goal on one Workspace that a set of Tasks delivers, with a lead, a target date, a status, a brief that Bots read as context, and the repositories its Tasks work in.

> Amended 2027-01-02 by [ADR-0131](./0131-a-bot-moves-a-project-forward.md) (accepted, not built): a Project holds a goal, outcomes with their evidence, Tasks and decisions. The brief goes away, and a Bot reads the Project itself. Progress counts outcomes. Until ADR-0131 is built, this ADR says what the code does.

## Decision

- A Project belongs to one Workspace. A Task belongs to at most one Project, and a sub-task always follows its parent's Project. Documents and Designs may also belong to at most one Project, which only makes them easy to find; Bots read only the Project brief automatically.
- A Project is a goal with an end, not a long-lived area. Its status is one of a fixed set: `Planned`, `In progress`, `Paused`, `Completed`, `Canceled`. It moves to `In progress` by itself when its first Task starts; it is never completed by itself, because the Tasks filed so far are not proof that the goal is met.
- The lead is a Workspace member, never a Bot: a Bot executes Tasks, a person answers for the goal.
- Every Workspace member sees every Project. The Workspace stays the only permission boundary.
- **Project repositories are named by their Git remote, never by a path on a computer.** When a Bot works one of the Project's Tasks, its owner's environment resolves the remote to a local checkout and the run works in an isolated worktree of it. When no checkout exists, the attempt says so and asks the Bot's owner to clone it or pick a folder, and that choice is kept on the owner's environment, not on the Project.

## Considered Options

- **Bind a Project to a folder on a specific computer** (Multica's local-directory resource). Rejected: a Workspace is shared and environments are personal, so a path would leak one member's machine layout to everyone and would mean nothing on another member's computer.
- **Let a Task belong to several Projects.** Rejected: progress, lead, and the brief a Bot reads would each become ambiguous. Labels cover cross-cutting tags.
- **Private Projects.** Rejected: a second permission layer inside the Workspace for little gain; a separate Workspace already isolates work.
- **Allow a Bot as lead.** Rejected for the reason above; Bots stay delegates on Tasks.

## Consequences

- ADR-0033's "no Projects" line and Design Decisions 0065, 0066, and 0072 ("Projects stay out", "minus the Project property") are revised: Tasks carry an optional Project again. Cycles and estimates stay out.
- The Workspace top bar gains a `Projects` tab after `Tasks` ([Design Decision 0123](../design/decisions/0123-projects.md)).
- Bot delegation gains a repository step: the Task's Project default repository, or one the delegator picks for a Task without a Project. A Workspace still has no GitHub App or Issue sync; a remote is only a name.
- Space stays herdr-core's local unit. A Space is never bound to a Project; any link between them is derived by matching the Space repository's remote.
