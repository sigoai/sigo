import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { assertPrivateStateDirectory } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  MAX_CORE_SOCKET_PATH,
  type CoreCandidate,
  type CoreReport,
  type CoreSource,
} from "../contract.ts";
import { CoreSessions } from "./core-sessions.ts";
import {
  loadEnvironmentId,
  readCachedCoreSelection,
  writeCachedCoreSelection,
} from "./environment-identity.ts";
import { scanLocalCoreSockets } from "./local-core-sockets.ts";

// Core source: Local workbench, Desktop-managed Host daemon, and CLI Host daemon all resolve the core socket here.
// Order: explicit HC_SOCKET -> saved selection in state directory -> local scan. If a saved core is missing,
// do not fall back to scanning; let the caller report unreachable and allow the user to choose another.

/** Accept absolute Unix socket paths and local Windows named pipes. */
export const coreSocketPathSchema: z.ZodString = z
  .string()
  .min(1)
  .max(MAX_CORE_SOCKET_PATH)
  .refine((socket) => {
    if (process.platform !== "win32") return isAbsolute(socket);
    return /^\\\\\.\\pipe\\[^\\/]+$/i.test(socket) && !/\p{Cc}/u.test(socket);
  });

function assertSocketPath(socket: unknown, name: string): string {
  const parsed = coreSocketPathSchema.safeParse(socket);
  if (!parsed.success) throw new Error(`${name} must be an absolute socket path.`);
  return parsed.data;
}

const coreSelectionRowSchema = z.object({ socket: z.unknown() });

function openSelectionDatabase(directory: string): {
  database: DatabaseSync;
  environmentId: string;
} {
  const environmentId = loadEnvironmentId(directory);
  assertPrivateStateDirectory(directory);
  const database = new DatabaseSync(join(directory, "environment.sqlite"));
  database.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS core_selection (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      socket TEXT NOT NULL, selected_at INTEGER NOT NULL
    );
  `);
  return { database, environmentId };
}

/** Save the user's selected core ("Change" / "Switch socket" in Desktop); socket must be an absolute path. */
export function saveCoreSelection(directory: string, socket: string): void {
  const validated = assertSocketPath(socket, "The selected core");
  const { database, environmentId } = openSelectionDatabase(directory);
  try {
    database
      .prepare("INSERT OR REPLACE INTO core_selection VALUES (1, ?, ?)")
      .run(validated, Date.now());
  } finally {
    database.close();
  }
  writeCachedCoreSelection(directory, environmentId, validated);
}

/** Saved core socket; returns undefined if none has been selected. Read-back values are still validated as external input. */
export function loadCoreSelection(directory: string): string | undefined {
  const cached = readCachedCoreSelection(directory);
  if (cached?.hit) return cached.value;

  const { database, environmentId } = openSelectionDatabase(directory);
  let selected: string | undefined;
  try {
    const row = database.prepare("SELECT socket FROM core_selection WHERE singleton = 1").get();
    if (row !== undefined) {
      const parsed = coreSelectionRowSchema.safeParse(row);
      if (!parsed.success) throw new Error("Invalid core selection.");
      selected = assertSocketPath(parsed.data.socket, "The saved core selection");
    }
  } finally {
    database.close();
  }
  writeCachedCoreSelection(directory, environmentId, selected);
  return selected;
}

function readCoreSelection(directory: string): string | undefined {
  const cached = readCachedCoreSelection(directory);
  if (cached?.hit) return cached.value;

  const path = join(directory, "environment.sqlite");
  if (!existsSync(path)) return;
  using database = new DatabaseSync(path, { readOnly: true, timeout: 0 });
  const table = database
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'core_selection'")
    .get();
  if (!table) return;
  const row = database.prepare("SELECT socket FROM core_selection WHERE singleton = 1").get();
  if (row) return assertSocketPath(row.socket, "The saved core selection");
}

/** Resolve the current core source in order: HC_SOCKET -> saved selection -> local scan. */
export async function resolveCoreSource(
  directory: string,
  { readOnly = false }: { readOnly?: boolean } = {},
): Promise<CoreSource> {
  const explicit = process.env.HC_SOCKET;
  if (explicit) {
    return { kind: "explicit", sockets: [assertSocketPath(explicit, "HC_SOCKET")] };
  }
  const selected = readOnly ? readCoreSelection(directory) : loadCoreSelection(directory);
  if (selected) return { kind: "selected", sockets: [selected] };
  return { kind: "scanned", sockets: await scanLocalCoreSockets() };
}

/** Socket source for `CoreSessions`: re-resolves before each connect so a new selection takes effect on the next connection. */
export function coreSocketSource(directory: string): () => Promise<string[]> {
  return async () => (await resolveCoreSource(directory)).sockets;
}

/** Check whether cores in the source are reachable. Reports unreachable if none can be reached without falling back to other sources. */
export async function reportCores(source: CoreSource, signal?: AbortSignal): Promise<CoreReport> {
  try {
    const sessions = await new CoreSessions(source.sockets).list(signal);
    return { source, state: "reachable", coreIds: sessions.map(({ coreId }) => coreId) };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { source, state: "unreachable" };
  }
}

function countTerminals(directory: unknown): number {
  if (typeof directory !== "object" || directory === null || !("terminals" in directory)) return 0;
  return Array.isArray(directory.terminals) ? directory.terminals.length : 0;
}

/**
 * Candidates listed under "Change" / "Switch socket": locally scanned sockets probed for reachability.
 * Pass `scanned` when the caller just scanned (for example, a `scanned` source from `resolveCoreSource`) to avoid scanning twice.
 */
export async function listCoreCandidates(
  options: { scanned?: readonly string[]; signal?: AbortSignal } = {},
): Promise<CoreCandidate[]> {
  const { signal } = options;
  const sockets = options.scanned ?? (await scanLocalCoreSockets());
  return Promise.all(
    sockets.map(async (socket): Promise<CoreCandidate> => {
      try {
        const [session] = await new CoreSessions([socket]).list(signal);
        if (!session) return { socket, state: "unreachable" };
        return {
          socket,
          state: "reachable",
          coreId: session.coreId,
          terminals: countTerminals(session.directory),
        };
      } catch (error) {
        if (signal?.aborted) throw error;
        return { socket, state: "unreachable" };
      }
    }),
  );
}
