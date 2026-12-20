---
status: accepted
---

# Five Engineering Principles Guide Every Decision, With Contract Safety First

Date: 2026-12-20. Decided by the owner. Generalizes the brief that earlier ADRs cite ("no legacy constraints, no technical debt, large changes are fine, follow best practice"), for example [ADR-0090](./0090-versioned-workspace-sync-contract.md).

Sigo decisions so far have been made against a four-point brief: the best possible user experience, no historical burden or technical debt, best practice for React, Rust and nsh, and a sound architecture and domain model. The brief says what to value but not how to decide when values conflict, and "no historical burden" read literally conflicts with data and protocol that live on users' devices. ADR-0090 records the cost: a renamed sync field with no version gate showed an empty Task list on installed Desktop 0.1.24.

## Decision

Sigo has five principles. Each has a question that turns it into a check during design and review.

1. **P1 Experience first, measured.** Does the user wait, lose work, make a decision the product could make, or meet something that does not feel native to the platform? Experience targets are numeric budgets (key-to-pixel latency, cold start, reconnect recovery, time to an interactive terminal), and a regression past a budget is a bug. Network loss, sleep, device switch and core restart are normal paths, designed as carefully as the happy path. Every user-facing error names the next action.
2. **P2 Model before code.** Who owns this state, and can the types reject illegal combinations? Each piece of state has exactly one owning bounded context; other surfaces hold projections of it. Rust enums and newtypes and TypeScript discriminated unions encode states. Input is parsed once at the boundary (transport, storage, IPC) and trusted inside.
3. **P3 Simple and deep.** Is this the fewest concepts that solve the problem, and can the interface shrink? Modules have narrow interfaces over deep implementations. Abstractions wait for a third real use. Code follows React, Rust and nsh best practice.
4. **P4 No legacy in code; strict contracts.** Code is rewritten freely: no compatibility shims, aliases or dual paths inside the codebase. Contracts are one-way doors: persisted user data, cross-device and client-service protocols, and trust and security boundaries. A contract change ships with a migration or a version bump with handshake (ADR-0090), and a security change gets explicit review.
5. **P5 Mechanisms and evidence.** Can this rule be a type, a lint rule or a gate, and is "done" backed by reproducible evidence? A rule that lives only in prose is a candidate for a check or for deletion. Done means tests, screenshots, PTY probes or benchmark results that another agent can rerun.

When principles conflict, the order is: **contract safety (the contract half of P4) > P1 > P2 > P3 > P5**. Losing user data or locking out an installed client is the worst experience, so contract safety ranks above P1; the code half of P4 ("rewrite freely") ranks with P3.

## Considered options

- **Keep the four-point brief.** It states values without a conflict order, and its "no historical burden" clause invites exactly the protocol break ADR-0090 fixed.
- **A longer list (11 principles).** Drafted first, it overlapped heavily (performance budgets, recovery paths, default-correctness and platform-native feel are all P1) and was too long to apply in review or to keep in `AGENTS.md`.
- **Principles in `AGENTS.md` only.** Without an ADR the rationale and the conflict order have no durable home, and later ADRs cannot cite them.

## Consequences

- `AGENTS.md` carries the five principles and the conflict order; this ADR holds the rationale. ADRs and reviews cite principles by id (`P1`..`P5`).
- Existing checks already enforce parts of the principles: P1 through `tooling/bench` (for example `key-to-pixel`) and design conformance; P2 through `sigo/*` lint rules such as `state-rule`, `boundaries` and `derive-from-schema-rule`, plus `persisted-store-inventory`; P3 through the file-length test and `cargo-machete`; P4 through `proto:breaking`, `post-cutover-guard` and the sync contract check from ADR-0090; P5 through `terms:check`, `sigo/english-comments` and the acceptance evidence rules.
- Follow-up harness work, each item its own ticket:
  - A principle registry (`tooling/harness/principles.ts`) that maps every check to a principle id, so `pnpm harness status` reports per principle and failures cite the principle and the fix. The `AGENTS.md` section is then generated from the registry and checked for drift.
  - Diff classification into code and contract paths, with migration or version-bump requirements on contract paths and a lint in code paths against compatibility shims and against TODOs or feature flags that lack a ticket and an expiry date.
  - A machine-readable domain model that generates the boundary and state-ownership lint configuration.
  - Committed experience budgets enforced in CI, and a fault-injection end-to-end suite (network drop, sleep, core restart, concurrent takeover).
  - A check that every "must" or "never" rule in agent docs links to an enforcing check.
