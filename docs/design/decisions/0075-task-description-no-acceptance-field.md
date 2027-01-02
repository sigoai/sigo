# 0075 Task description replaces goal and acceptance criteria fields

> **Amended 2027-01-01 by [0273](./0273-the-task-page-answers-each-item-once.md).** An agent does not tick what it verified. Its verdict stands in the place of the checkbox, and a tick is always a person's.

> **Revised 2026-12-15 by [0145](./0145-sub-tasks.md)**: selected description items can be converted to sub-tasks and then leave the acceptance checklist.

> 2026-12-06, decided by the owner. Amends [0065](./0065-task-first-class.md) and [0066](./0066-task-detail.md).

## Background

New Task asked for a title, a goal, and a list of acceptance criteria. The goal repeated the title, and the criteria list made quick capture feel like filling in a form. Linear keeps one title and one description, and that is what people expect.

## Decision

- A Task has **Title** and **Description** (markdown). There is no separate goal field and no acceptance criteria field.
- Acceptance criteria are a `- [ ]` task list inside the description. The convention is a short "Done when:" list, but nothing enforces it.
- **New Task** shows Title, Description, then the property chips. The Workspace picker and `Import GitHub Issue` stay.
- **Delivery card**: its "Acceptance criteria" block is built from the description's checklist. When the description has none, the Bot proposes criteria from the title and description and marks them "Proposed by Ada" until a reviewer confirms or edits them. The Bot ticks an item in the description when it verifies it; the card keeps the evidence.
- **Task detail** shows the description with no heading, checklist included. The More actions menu has `Earlier versions`.

## Consequences

- No new field to migrate; Bot tasks read the checklist from the description text.
- Criteria are only as structured as markdown. If reviewers need per-criterion assignment or status later, that is a new decision.
