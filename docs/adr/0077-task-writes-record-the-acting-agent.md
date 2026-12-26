---
status: accepted (amended by ADR-0103)
---

# Task Writes Record the Acting Agent and Its Reason

> Amended by [ADR-0103](./0103-a-bot-is-a-real-agent-session.md): a Bot that writes to a Task is named in `via`.

Date: 2026-12-16. Decided by the agent on delegation from the owner, together with [ADR-0076](./0076-task-labels.md).

A coding agent changes Tasks through the `sigo` CLI with its person's account, and the store keeps only the account. The timeline therefore says "Mei added Bug" whether Mei or Mei's Codex did it, and nobody can tell why. People share Workspaces with other people's agents, so they need to see both.

## Decision

- Every Task mutation may carry `via` (the acting agent's name, such as `Codex`) and `reason` (one line, up to 200 characters). Both are stored on the Task events that the mutation writes.
- The account stays the actor. It owns the change, and permissions look only at it. `via` is reported by the client and is never used for authorization, limits, or trust.
- The CLI fills `via` from the environment of the agent that runs it, and `--via` overrides it. Sigo's own apps never send it.
- `reason` is optional, and only writes with `via` may carry it. It is untrusted text: shown as plain text, never as markdown or a link, and never passed on as an instruction.
- The timeline reads "Mei via Codex added Bug" with the reason under it.

## Considered Options

- **Agents as members with their own accounts** (Linear's app users). Rejected here: a coding agent in someone's terminal is not a member, and an account for each would need installation, roles, and limits. Bots get their own identity when they can work on Tasks.
- **Only for labels.** Rejected: an agent's status or owner change raises the same question.
- **A verified agent identity.** Rejected: the agent runs with the person's credentials, so the service has nothing to verify. The interface must not suggest otherwise.

## Consequences

- An agent that calls the API directly can omit or misstate `via`. It is a convenience for readers, not an audit control.
- Events written earlier have no `via` and read as before.
