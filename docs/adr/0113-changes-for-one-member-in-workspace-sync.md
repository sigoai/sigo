---
status: accepted
---

# A Workspace Change Can Be for One Member Only

Date: 2026-12-27. Decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, no technical debt, sound architecture, no over-engineering". Builds on [ADR-0059](./0059-local-first-workspace-sync.md) and [ADR-0090](./0090-versioned-workspace-sync-contract.md). Needed by private Views ([Design Decision 0216](../design/decisions/0216-task-views.md)).

Everything in a Workspace has been visible to every member, so `WorkspaceStore` sends each change to every connected member and replays the whole change log to whoever catches up. A private View belongs to one person. Hiding it in the interface would still put its name and filters on every other member's device.

The change log is one sequence. The Rust replica treats a missing number as a gap and asks for a new snapshot, so changes cannot simply be left out for some members.

## Decision

- **A change has an optional audience.** `emitChange` takes `audienceAccountId`. Without it, a change is for every member, as before. `packages/sync-store` keeps it in the change log and in stored mutation receipts.
- **Everyone else receives a deletion with the same `seq`.** `syncChangeFor(change, accountId)` is the only way from a stored change to one that is sent. For an account outside the audience it returns `op: "delete"` for the same entity, without the payload and without the actor. The sequence has no gap, and no client needs to know that audiences exist.
- **A row that never was shared does not give its id either.** `neverShared` beside the audience replaces the collection and the id for everyone else with `withheld`. The id of an update is that of its Task, and even a random id would let others follow one row from the comment that caused it to the moment it was read. Without it, others get the id, because a row that was shared before has to leave their replicas.
- **All three ways out use it**: replayed deltas, live broadcasts, and the changes returned to the author of a mutation. Without an account, changes with an audience are withheld.
- **Snapshots are read for an account.** `readSnapshot` receives the account id, and a module returns only the rows that account may see.
- **One account, not a list.** Nothing needs a list of people yet.

Making a shared row private is then a single change. Its creator receives the row, and for everyone else the same change is the deletion that takes the row off their devices.

## Considered options

- **Leave the change out for others and send a "skipped" event for its number.** Older clients do not know the event, so the contract version would have to go up for the same result.
- **A second sync stream or Durable Object for each member.** It isolates private rows completely. It also doubles connections, replicas, outboxes and migrations, and moving a View between private and shared becomes a copy across two stores that can fail halfway.
- **Keep private Views on the device or in account preferences.** Private Views would then have a different owner, a different offline behavior and a different Undo than shared ones, and would not follow the person to another computer without another sync path.
- **Send private rows to everyone and hide them in the interface.** This breaks what `Only me` says.

## Consequences

- The contract version stays at 2: the collection is new, and the shape of a change is the same.
- Other members' clients can tell that some private row changed, and when. Of a private View they see the random id. They never receive its name, its contents or who changed it.
- `onBroadcastChanges` hands out stored changes. A caller that sends them without `syncChangeFor` leaks private rows, so the type says so and the tests check deltas, broadcasts and snapshots from another member's side.
- A module that writes a row for one member must also filter it in `readSnapshot` and answer other members' mutations on it with `NOT_FOUND`.
