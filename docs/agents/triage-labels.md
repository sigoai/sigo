# Triage Labels

> **Maintainer-only**: This document defines label and status mappings for Sigo's internal Multica tracker. External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../CONTRIBUTING.md)).

Single source of truth for Multica labels and their paired statuses. Aside from the five triage labels below, `feat` is the only type label currently defined (there is no `bug` label—do not create new labels). Verify live labels via `multica label list --output json`.

Engineering triage skills use five standard roles. Multica uses identical label names; always update the label and its paired status together.

| Standard Triage Role | Multica Label     | Paired Multica Status Key             | Meaning                                                     |
| -------------------- | ----------------- | ------------------------------------- | ----------------------------------------------------------- |
| `needs-triage`       | `needs-triage`    | `backlog`                             | Needs maintainer assessment                                 |
| `needs-info`         | `needs-info`      | `blocked`                             | Waiting for reporter to supply missing details              |
| `ready-for-agent`    | `ready-for-agent` | `todo`                                | Fully specified; an agent can implement independently       |
| `ready-for-human`    | `ready-for-human` | `blocked` (`in_review` during review) | Requires human implementation, decision, or manual sign-off |
| `wontfix`            | `wontfix`         | `cancelled`                           | Will not implement; cancel duplicates via `--duplicate-of`  |

When a skill refers to marking a ticket AFK-ready, apply `ready-for-agent` and move it to `todo`. Look up label UUIDs dynamically per [multica.md](./multica.md).
