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

/** Everything that differs between contract version `from` and the next one. */
export interface SyncContractStep {
  readonly from: number;
  readonly collections: Readonly<Record<string, SyncCollectionStep>>;
  /** Keyed by the mutation type that version `from` sends. */
  readonly mutations: Readonly<Record<string, SyncMutationStep>>;
}

export interface WorkspaceSyncAdapter {
  readonly mutation: (input: WorkspaceMutateInput) => WorkspaceMutateInput;
  /** `type` is the mutation type that the client sent. */
  readonly mutationOutput: (type: string, output: WorkspaceMutateOutput) => WorkspaceMutateOutput;
  readonly change: (change: WorkspaceChangeRecord) => WorkspaceChangeRecord;
  readonly pullOutput: (output: WorkspacePullOutput) => WorkspacePullOutput;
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

  const rowToOlder = (collection: string, row: unknown): unknown => {
    let older = row;
    for (const step of down) {
      const convert = step.collections[collection];
      if (!convert) continue;
      older = convert.toOlder(older);
      if (older === null) return null;
    }
    return older;
  };

  const change = (record: WorkspaceChangeRecord): WorkspaceChangeRecord => {
    if (record.op === "delete") return record;
    const payload = rowToOlder(record.collection, record.payload);
    // A deletion keeps the sequence whole, and removes a row that the client could show before.
    return payload === null ? { ...record, op: "delete", payload: null } : { ...record, payload };
  };

  return {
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
    pullOutput: (output) =>
      output.mode === "delta"
        ? { ...output, changes: output.changes.map(change) }
        : {
            ...output,
            collections: output.collections.map((entry) => ({
              ...entry,
              items: entry.items
                .map((row) => rowToOlder(entry.collection, row))
                .filter((row) => row !== null),
            })),
          },
  };
}
