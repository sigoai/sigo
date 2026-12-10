# Issue Tracker Mapping (Multica)

> **Maintainer-only**: External open-source contributors use **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](../../CONTRIBUTING.md)) and do not need Multica access.

Sigo's internal tickets live in the `Sigo` project on Multica (`SIGO-<n>`). Project lookup, status keys, label UUIDs, CLI commands, and read-only guardrails are defined in [multica.md](./multica.md); this document describes how planning and triage skills map onto it.

## Issue Language

For `/to-spec` parent issues and `/to-tickets` child issues, write the title and body prose in Simplified Chinese, including the acceptance criteria and the drafts under `.scratch`. Keep the template's Markdown headings, checkbox syntax, issue IDs, and tracker labels verbatim.

## Planning & Implementation Skill Flow

- This repository uses the Matt Pocock skill flow (`/grill-with-docs` -> `/prototype` | `/to-spec` -> `/to-tickets` | `/implement` -> `/retro`; `/ask-matt` to route). After `/grill-with-docs` empties the frontier and confirms shared understanding, direct the user to the next workflow command (`/prototype`, `/to-spec`, `/implement`, `/ship-ticket`, or `/ask-matt`) instead of offering to edit code directly.
- For `SIGO-<n>` tickets, always route implementation through `/ship-ticket` rather than standalone `/implement`.
- When `/implement` reaches its commit step (for non-ticket work), follow this repository's `commit` skill (`git add -- <paths>`, `scan-staged.sh`, Conventional Commits) and ask before committing if on `main` or when unrelated dirty files exist.

## Skill Mapping

- **Reading tickets**: `node tooling/ticket/cli.mjs show SIGO-<n>` (or `multica issue get SIGO-<n> --output json` with `MULTICA_WORKSPACE_ID` set), and `multica issue comment list <ID> --output json --compact` for comments.
- **`/to-spec`**: write the spec to `.scratch/<feature>/spec.md`, then create the **parent ticket**:

  ```sh
  multica issue create --project "$PROJECT" --title "<title>" \
    --description-file .scratch/<feature>/spec.md --status todo
  ```

  Add `feat` and `ready-for-agent` labels using their UUIDs.

- **`/to-tickets`**: create each child ticket with `--parent <parent-id> --stage <n>`. Multica has no native "blocked by" relation:
  - Child tickets in the same stage do not block each other and can run in parallel.
  - Cross-stage dependencies are enforced by the stage barrier and documented in the body under `## Blocked by` (e.g., `SIGO-x, SIGO-y`).
  - Write each child body to `.scratch/<feature>/issues/<n>.md` and pass relative `--description-file`.
- **`architecture-to-tickets`**: uses the same Multica parent and child creation commands and dependency format. Its own skill defines the body language.
- **`/triage` / `triage-batch`**: reads and updates Multica tickets using the label/status mapping in [triage-labels.md](./triage-labels.md).
- Always pass `--no-start` on status and description writes unless a maintainer explicitly requests immediate agent dispatch.

## Do Not

- Do not use `gh issue` for internal Multica tickets (external contributor issues live on GitHub, internal milestone tickets live on Multica).
- Do not hardcode workspace, project, or label UUIDs; query them per [multica.md](./multica.md).
