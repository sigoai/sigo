import type {
  WorkspaceChangeRecord,
  WorkspaceMutateInput,
  WorkspaceMutateOutput,
  WorkspacePullOutput,
} from "../sync-contract.ts";

// Serves clients of older sync contract versions at the edge of `WorkspaceStore` (ADR-0090). Storage
// and modules know the current shapes only; a request goes up through the steps and an answer down.

type NonEmpty<T> = readonly [T, ...T[]];

export interface SyncCollectionStep {
  /** The collection that holds these rows in the older version, when it is another one. */
  readonly olderName?: string | undefined;
  /** The id of a row in the older version, when it is another one. A deletion carries only the id. */
  readonly entityIdToOlder?: ((entityId: string) => string) | undefined;
  /** The row as the older version reads it; null when that version cannot show it. */
  readonly toOlder: (row: unknown) => unknown;
  /** Rows of the newer version. `pnpm check:sync-contract` checks what `toOlder` makes of them. */
  readonly examples: NonEmpty<unknown>;
}

export interface SyncMutationStep {
  /** The mutation type that does this in the newer version, when it is another one. */
  readonly newerType?: string | undefined;
  /** Leaves a payload it cannot read as it is, so that the mutation refuses it by its own rules. */
  readonly toNewer: (payload: unknown) => unknown;
  /** The result as the older version reads it. */
  readonly resultToOlder: (result: unknown) => unknown;
  /** Payloads of the older version, each with a result of the newer one. */
  readonly examples: NonEmpty<{ readonly payload: unknown; readonly result: unknown }>;
}

/** A query result as the older version reads it. */
export interface SyncQueryStep {
  /** Required for queries exported in the older contract. */
  readonly examples?: NonEmpty<unknown>;
  readonly resultToOlder: (result: unknown) => unknown;
}

/** Everything that differs between contract version `from` and the next one. */
export interface SyncContractStep {
  readonly from: number;
  /** Keyed by the collection of the newer version. */
  readonly collections: Readonly<Record<string, SyncCollectionStep>>;
  /** Keyed by the mutation type that version `from` sends. */
  readonly mutations: Readonly<Record<string, SyncMutationStep>>;
  /** Keyed by the query type, which both versions share. */
  readonly queries?: Readonly<Record<string, SyncQueryStep>> | undefined;
}

export interface WorkspaceSyncAdapter {
  readonly version: number;
  readonly mutation: (input: WorkspaceMutateInput) => WorkspaceMutateInput;
  /** `type` is the mutation type that the client sent. */
  readonly mutationOutput: (type: string, output: WorkspaceMutateOutput) => WorkspaceMutateOutput;
  readonly queryResult: (type: string, result: unknown) => unknown;
  readonly change: (change: WorkspaceChangeRecord) => WorkspaceChangeRecord;
  readonly pullOutput: (output: WorkspacePullOutput) => WorkspacePullOutput;
}

function rowToOlder(path: readonly SyncCollectionStep[], row: unknown): unknown {
  let older = row;
  for (const { toOlder } of path) {
    older = toOlder(older);
    if (older === null) return null;
  }
  return older;
}

/** The adapter of a client that speaks `version`; `steps` lead from the oldest version to the current one. */
export function createWorkspaceSyncAdapter(
  version: number,
  steps: readonly SyncContractStep[],
): WorkspaceSyncAdapter {
  const up = steps.filter(({ from }) => from >= version);
  const down = up.toReversed();

  /** The conversions a mutation passes on its way up; its type can change at each. */
  const mutationSteps = (type: string) => {
    const path: { readonly type: string; readonly convert: SyncMutationStep }[] = [];
    let current = type;
    for (const step of up) {
      const convert = step.mutations[current];
      if (!convert) continue;
      current = convert.newerType ?? current;
      path.push({ type: current, convert });
    }
    return path;
  };

  /** The conversions a row of `collection` passes on its way down; its collection can change at each. */
  const collectionSteps = (collection: string) => {
    const path: SyncCollectionStep[] = [];
    let current = collection;
    for (const step of down) {
      const convert = step.collections[current];
      if (!convert) continue;
      current = convert.olderName ?? current;
      path.push(convert);
    }
    return { name: current, path };
  };

  const change = (record: WorkspaceChangeRecord): WorkspaceChangeRecord => {
    const { name: collection, path } = collectionSteps(record.collection);
    let { entityId } = record;
    for (const { entityIdToOlder } of path) entityId = entityIdToOlder?.(entityId) ?? entityId;
    const older = { ...record, collection, entityId };
    if (record.op === "delete") return older;
    const payload = rowToOlder(path, record.payload);
    // A deletion keeps the sequence whole, and removes a row that the client could show before.
    return payload === null ? { ...older, op: "delete", payload: null } : { ...older, payload };
  };

  return {
    version,
    change,
    mutation: (input) => {
      let { type, payload } = input;
      for (const step of mutationSteps(type)) {
        type = step.type;
        payload = step.convert.toNewer(payload);
      }
      return { ...input, type, payload };
    },
    mutationOutput: (type, output) => {
      let { result } = output;
      for (const { convert } of mutationSteps(type).toReversed()) {
        result = convert.resultToOlder(result);
      }
      return { ...output, result, changes: output.changes.map(change) };
    },
    queryResult: (type, result) => {
      let older = result;
      for (const step of down) older = step.queries?.[type]?.resultToOlder(older) ?? older;
      return older;
    },
    pullOutput: (output) =>
      output.mode === "delta"
        ? { ...output, changes: output.changes.map(change) }
        : {
            ...output,
            collections: output.collections.map((entry) => {
              const { name: collection, path } = collectionSteps(entry.collection);
              const items = entry.items
                .map((row) => rowToOlder(path, row))
                .filter((row) => row !== null);
              return { ...entry, collection, items };
            }),
          },
  };
}
