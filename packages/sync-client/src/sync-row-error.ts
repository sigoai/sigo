import type { z } from "zod";

// Contract violations found while reading synced data (ADR-0090). A row that fails validation is a
// protocol error, never a skipped row: skipping makes a contract mismatch look like missing data.

/** What a session reports when synced data does not match the contract this client was built with. */
export interface SyncProtocolError {
  /** Where the data came from: the live Service stream or the replica stored on this device. */
  readonly source: "service" | "replica";
  /** Null when the failing data is not a collection row, for example a malformed event. */
  readonly collection: string | null;
  readonly entityId: string | null;
  /** Path of the first failing field, for example `labelIds.0`. Empty when the whole value fails. */
  readonly path: string;
  /** Contract version this client reads, when the synced scope has one. */
  readonly contractVersion: number | null;
  /** The complete validation failure, for development logs. */
  readonly cause: z.ZodError;
}

/** Thrown while applying synced data. The session turns it into a `SyncProtocolError`. */
export class SyncRowError extends Error {
  readonly collection: string | null;
  readonly entityId: string | null;
  readonly path: string;
  override readonly cause: z.ZodError;

  constructor(collection: string | null, entityId: string | null, cause: z.ZodError) {
    const path = cause.issues[0]?.path.map(String).join(".") ?? "";
    super(`Invalid synced data in ${collection ?? "the sync stream"} at ${path || "the root"}.`);
    this.name = "SyncRowError";
    this.collection = collection;
    this.entityId = entityId;
    this.path = path;
    this.cause = cause;
  }
}

/**
 * Validates a stream event. An event type added after this client was built is ignored; a malformed
 * event of a known type is a protocol error.
 */
export function parseSyncStreamEvent<Event>(
  schema: z.ZodType<Event>,
  knownTypes: ReadonlySet<string>,
  raw: unknown,
): Event | undefined {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const type: unknown =
    raw !== null && typeof raw === "object" ? Reflect.get(raw, "type") : undefined;
  if (typeof type === "string" && !knownTypes.has(type)) return undefined;
  throw new SyncRowError(null, null, parsed.error);
}

/** Reads the entity id of a row that failed validation, without trusting the rest of it. */
export function readRowId(raw: unknown): string | null {
  const id: unknown = raw !== null && typeof raw === "object" ? Reflect.get(raw, "id") : undefined;
  return typeof id === "string" && id.length > 0 ? id : null;
}
