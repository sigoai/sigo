import { fromBase64, toBase64 } from "lib0/buffer";
import * as Y from "yjs";

import type { DescriptionConversionReceipt } from "./room-description-conversion-storage.ts";
import type { CollabAdmissionResult } from "./room-support.ts";
import { COLLAB_SCHEMA_VERSION } from "./schema.ts";
import type { CollabRoomStorage } from "./server.ts";
import type {
  DescriptionConversionBatch,
  DescriptionConversionRequest,
  DescriptionConversionWriteAdmission,
  DescriptionConversionResponse,
} from "./task-description-conversion-contract.ts";
import {
  buildDescriptionConversion,
  buildDescriptionConversionUndo,
} from "./task-description-conversion.ts";

export interface DescriptionConversionRoomHost {
  readonly storage: CollabRoomStorage;
  readonly document: Y.Doc;
  readonly now: () => number;
  readonly isPurged: () => boolean;
  readonly maxStateBytes: () => number;
  readonly admit: (accountId: string) => Promise<CollabAdmissionResult>;
  readonly reserveReplacement: (
    accountId: string,
    operationId: string,
  ) => Promise<DescriptionConversionWriteAdmission>;
  readonly readBatch: (operationId: string) => Promise<DescriptionConversionBatch | null>;
  readonly undoBatch: (input: {
    readonly actorId: string;
    readonly operationId: string;
  }) => Promise<
    { readonly kind: "undone" } | { readonly kind: "rejected"; readonly message: string }
  >;
  readonly scheduleRecovery: () => Promise<void>;
  readonly scheduleSnapshot: (now: number) => Promise<void>;
}

function commit(
  host: DescriptionConversionRoomHost,
  operationId: string,
  receipt: DescriptionConversionReceipt,
  actorId: string,
  update: Uint8Array | null,
): void {
  if (update === null) {
    host.storage.descriptionConversions.save(operationId, receipt);
    return;
  }
  const now = host.now();
  host.storage.appendUpdate({
    update,
    actorAccountId: actorId,
    now,
    schemaVersion: COLLAB_SCHEMA_VERSION,
    descriptionConversion: { operationId, receipt },
  });
  Y.applyUpdate(host.document, update, "description-conversion");
  void host.scheduleSnapshot(now);
}

/** Replays a prepared inverse with ordinary room writes fenced until both stores agree. */
export async function resumeDescriptionConversionUndo(
  host: DescriptionConversionRoomHost,
): Promise<void> {
  const operationId = host.storage.descriptionConversions.preparedUndoId();
  if (!operationId) return;
  const receipt = host.storage.descriptionConversions.read(operationId);
  if (receipt?.kind !== "prepared") return;
  const batch = await host.readBatch(operationId);
  const result = batch?.undone
    ? { kind: "undone" as const }
    : await host.undoBatch({ actorId: receipt.actorId, operationId });
  if (result.kind === "rejected") {
    host.storage.descriptionConversions.save(operationId, {
      kind: "undo_rejected",
      prior: receipt.prior,
      message: result.message,
    });
    return;
  }
  commit(
    host,
    operationId,
    { kind: "undone" },
    receipt.actorId,
    receipt.update === null ? null : fromBase64(receipt.update),
  );
}

export async function changeDescriptionConversion(
  host: DescriptionConversionRoomHost,
  accountId: string,
  request: DescriptionConversionRequest,
): Promise<DescriptionConversionResponse> {
  await resumeDescriptionConversionUndo(host);
  const admission = await host.admit(accountId);
  if (!admission.allowed || admission.role === "guest") {
    return { kind: "rejected", message: "You need edit access to convert this description." };
  }
  const { operationId } = request;
  const batch = await host.readBatch(operationId);
  if (!batch) {
    return request.action === "replace"
      ? { kind: "source_conflict", canUndo: false }
      : { kind: "rejected", message: "This creation batch is no longer available." };
  }
  const canUndo = accountId === batch.actorId && batch.tasksLive;
  let receipt = host.storage.descriptionConversions.read(operationId);
  if (receipt?.kind === "undone" || batch.undone) return { kind: "undone" };

  if (request.action === "replace") {
    if (receipt?.kind === "replaced" || receipt?.kind === "source_conflict") {
      return { kind: receipt.kind, canUndo };
    }
    if (receipt?.kind === "undo_rejected") return { kind: receipt.prior.kind, canUndo: false };
    if (!batch.tasksLive) return { kind: "source_conflict", canUndo: false };
    const replacement = buildDescriptionConversion(
      host.document,
      batch.source.entries,
      batch.tasks,
      operationId,
    );
    if (!replacement || replacement.bytes > host.maxStateBytes()) {
      host.storage.descriptionConversions.save(operationId, { kind: "source_conflict" });
      return { kind: "source_conflict", canUndo };
    }
    // This is the final WorkspaceStore check before the room commits the patch.
    const write = await host.reserveReplacement(accountId, operationId);
    if (write === "source_conflict" || host.isPurged())
      return { kind: "source_conflict", canUndo: false };
    if (write === "read_only") {
      return { kind: "rejected", message: "You need edit access to convert this description." };
    }
    commit(
      host,
      operationId,
      { kind: "replaced", targets: [...replacement.targets] },
      accountId,
      replacement.update,
    );
    return { kind: "replaced", canUndo };
  }

  if (accountId !== batch.actorId) {
    return {
      kind: "rejected",
      message: "Only the person who created these Tasks can undo the conversion.",
    };
  }
  if (receipt?.kind === "undo_rejected") return { kind: "rejected", message: receipt.message };
  if (!batch.tasksLive) {
    return { kind: "rejected", message: "Could not undo. A created Task was deleted." };
  }
  if (!receipt) {
    // The source may still be intact if the original request never reached this room.
    receipt = { kind: "source_conflict" };
  }
  if (receipt.kind !== "replaced" && receipt.kind !== "source_conflict") {
    throw new Error("A description inverse is still being recovered.");
  }
  const inverse =
    receipt.kind === "replaced"
      ? buildDescriptionConversionUndo(host.document, receipt.targets, operationId)
      : null;
  if (receipt.kind === "replaced" && (!inverse || inverse.bytes > host.maxStateBytes())) {
    return { kind: "rejected", message: "Could not undo. The description mentions have changed." };
  }
  await host.scheduleRecovery();
  host.storage.descriptionConversions.save(operationId, {
    kind: "prepared",
    prior: receipt,
    actorId: accountId,
    update: inverse ? toBase64(inverse.update) : null,
  });
  await resumeDescriptionConversionUndo(host);
  const completed = host.storage.descriptionConversions.read(operationId);
  return completed?.kind === "undo_rejected"
    ? { kind: "rejected", message: completed.message }
    : { kind: "undone" };
}

/** Serializes room writes that wait for a WorkspaceStore guard. */
export class TaskRoomWriteQueue {
  #tail: Promise<unknown> = Promise.resolve();
  #pending = 0;

  get busy(): boolean {
    return this.#pending > 0;
  }

  enqueue<T>(action: () => Promise<T> | T): Promise<T> {
    this.#pending += 1;
    const result = this.#tail.then(action).finally(() => {
      this.#pending -= 1;
    });
    this.#tail = result.catch(() => undefined);
    return result;
  }
}
