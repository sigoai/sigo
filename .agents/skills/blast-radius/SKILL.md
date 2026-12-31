---
name: blast-radius
description: Find what a change breaks outside its own diff and prove the one fact its safety rests on by running real code. Use when a change touches persisted data, a protocol or sync contract, a trust boundary, a cross-context export, or shared terminal behavior, or when asked "what could this break".
---

# Blast Radius

Find the breakage a symbol search does not show, then **prove** the change is safe. A convincing writeup is not evidence.

Precedent: a renamed sync field with no version gate showed an empty Task list on installed Desktop 0.1.24 ([ADR-0090](../../../docs/adr/0090-versioned-workspace-sync-contract.md)). The reader that broke was already installed, so the diff could not show it.

## 1. State the change

Read the diff and write down what behaves differently now, including effects that the commit message or ticket omits.

## 2. Follow it past the diff

Check each reader below and record `affected`, `clear`, or `N/A` with evidence (`file:line`, or the search that found nothing):

- **Installed clients**: older Desktop, Mobile, and CLI builds against the new service, and new clients against an older Host daemon or `herdr-core`.
- **Persisted data**: rows, files, and keys written by earlier versions ([storage-dictionary.md](../../../docs/agents/storage-dictionary.md)).
- **Other languages**: Rust, TypeScript, and generated code that read the same bytes.
- **Other surfaces**: Web, Desktop, Mobile, CLI, relay, and Bots that share the module or terminal behavior.
- **Timing**: reconnect, retry, replay, unmount, and teardown order.
- **Dependencies**: the pinned version's real source, including local patches.

## 3. Prove the safety fact

Name the **safety fact**: the one fact that clears most of the risk if it holds, such as "installed clients ignore unknown fields". Take it as far up this ladder as is practical:

1. Asserted.
2. Cited: a `file:line` or the dependency's source.
3. Traced: the failure path walked step by step and shown unreachable.
4. Run: a test or script calls the real code and fails when the fact is false.
5. Reproduced in the running app against an isolated core ([acceptance.md](../../../docs/agents/acceptance.md)).

A contract change (persisted data, protocol, trust boundary) needs level 4 or 5, plus the migration or version bump that P4 requires. For level 4, break the fact once and watch the check go red.

## 4. Report

- **Change**: what behaves differently.
- **Safety fact**: the fact, level reached, command, and output. Write `UNPROVEN` when it stays below the level it needs.
- **Risks**: how each breaks, `file:line`, likelihood, cost, and the check that would catch it.
- **Cleared**: each reader checked and why it is fine.

`UNPROVEN` on a contract change blocks the commit: prove it, change the design, or ask the maintainer.

---

Adapted from `blast-radius` in [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT, Copyright (c) 2026 Lauren Tan).
