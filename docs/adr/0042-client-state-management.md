# ADR-0042: Client state management

**Status** Accepted

## Context

Web, Desktop, and Mobile share client behavior, but their hand-written stores and query caches
vary in subscription, lifetime, error handling, and persistence. High-frequency terminal metadata
updates need to notify only subscribers to the affected terminal. Device preferences must be
available before first paint.

## Decision

Client stores use Zustand vanilla through `@sigo/state`. Use `createStore` for scoped reactive
state, `createKeyedStore` for entity projections, and `createPersistedStore` for schema-validated
synchronous preferences. Scope workbench, session, and Environment stores to the instance that
owns them. The owner is responsible for disposing of listeners, streams, and retained data. Device preferences that intentionally survive Account sign-out and hardware capability observations
such as keyboard layout and physical Option state may register as device-wide singletons.

Subscribe in Web, Mobile, and context headless modules via `@sigo/state/react`. Pass a selector
and use `useShallow` when it returns a shallow composite. Read current state from the store when
handling synchronous writes and terminal interactions. Keep terminal byte streams, VT workers,
shared buffers, renderer geometry, and per-frame animation callbacks on their existing hot paths
([ADR-0028](./0028-local-terminal-presentation.md)).

The same React entry creates the TanStack Query client. HTTP request/response state belongs in
Query and live projections belong in their stores. Stream code can invalidate or update a query
explicitly. For data supplied by a ready stream or an immutable revision, set
`refetchOnWindowFocus: false` and `staleTime: Infinity`. Ordinary reads are fresh for 30 seconds
and garbage-collected five minutes after losing their observers. Retry only known transient
network failures and HTTP 502, 503, and 504, at most twice. Mutations neither retry nor defer
dispatch until the device reconnects. Callers surface an unconfirmed write outcome.

Query keys use one of the prefixes `["service", serviceOrigin]`,
`["environment", environmentKey]`, or `["host"]`. Use the access scope coordinator for remote cleanup. Its Environment keys encode the Service and
Environment identity, so Query cleanup can match the correct scope even after observers unmount. On Account sign-out clear the Service scope and its linked Environment
scopes. On access revocation clear the affected Environment scope, stop its streams, and erase
its offline data. Cleanup of one Computer must preserve access to other trusted Computers.

Persist Web and Desktop preferences in `localStorage`. Keep the initial theme script and
cross-window storage notifications compatible with the persisted format. Persist Mobile
non-secret preferences in `expo-sqlite/kv-store`. Migrate an existing preference from secure
storage only after validation and remove its old key once the replacement is durable. Account
sessions, device keys, push and Live Activity keys, and offline snapshot keys remain in their
secure platform storage. Document every new persisted key in the
[storage data dictionary](../agents/storage-dictionary.md).

Contract, server, Worker, Companion, and Desktop main code cannot import the client state
stack, directly or through their build closure. Client modules without React can only use the
vanilla state entry. `@sigo/state/testing` is reserved for tests and setup. The quality gate checks
imports, client-state anti-patterns, and server artifact closure. Shared Vitest setup replaces
runtime-provided `localStorage` with memory storage and resets registered stores after each test.

## Alternatives considered

- Continuing with hand-written listeners duplicates selector caching and cleanup and leaves
  cross-client behavior to drift.
- Keeping every entity in one store makes unrelated subscribers evaluate on each entity change.
- Storing remote queries in reactive projections duplicates ownership and invalidation.
- Using async secure storage for ordinary Mobile preferences delays startup and imposes limits
  intended for credentials.
