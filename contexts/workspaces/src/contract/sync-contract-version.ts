// The only source of the Workspace sync contract version (ADR-0090). `pnpm check:sync-contract`
// generates the Rust constants and `contexts/workspaces/sync-contract/v<N>.json` from it.

/**
 * Covers every Workspace sync collection, sync event, mutation input and result, exported query result, and replica row
 * shape. Raise it for a breaking change: a removed, renamed, retyped or newly required field, or
 * tighter validation. Optional fields, collections and event types that clients ignore keep it. Raise it too
 * when clients begin to keep a collection: a replica from before has a cursor past its first rows, and
 * only a new snapshot brings them.
 */
export const WORKSPACE_SYNC_CONTRACT_VERSION = 8;

/**
 * The oldest version the Service still serves. Every version from here to the current one has a step in
 * `apps/server/src/workspace-sync-steps.ts`. It may rise once the published Desktop and all supported Mobile builds speak a newer one.
 */
export const WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION = 4;
