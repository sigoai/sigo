import {
  isWriteOutcomeUnknown,
  type CoreSession,
  type CoreSessions,
} from "@sigo/environment/server";
import { layoutShowsTerminal, readLayout, replaceTerminal } from "@sigo/layout/server";
import type { TerminalReference } from "@sigo/terminals/contract";
import { rerunTerminal, TerminalUnavailable } from "@sigo/terminals/server";

/** Timeout waiting on core for a single rerun (spawning terminal, swapping layout, cleaning old record); independent of caller request lifetime. */
const RERUN_TIMEOUT_MS = 15_000;
/** Timeout waiting on core when reclaiming or cleaning up a single terminal. */
const CLEANUP_TIMEOUT_MS = 10_000;

/**
 * Reruns an exited program (SIGO-110): spawns a new terminal only if the old terminal is still in the
 * layout, and swaps its Pane to display the new terminal. Reclaims the new terminal if the layout swap
 * fails or the old terminal is already gone (closed or replaced by another rerun); once swapped, removes
 * the old exited terminal from the core directory to prevent stale entries from accumulating. Concurrent
 * requests for the same old terminal coalesce into one operation and receive the same new address.
 * Runs to completion once started instead of aborting with a single caller, avoiding orphaned terminals.
 */
export class TerminalReruns {
  readonly #pending = new Map<string, Promise<string>>();
  readonly #coreSessions: CoreSessions;
  readonly #environmentId: string;

  constructor(coreSessions: CoreSessions, environmentId: string) {
    this.#coreSessions = coreSessions;
    this.#environmentId = environmentId;
  }

  /** Address of the new terminal; throws `TerminalUnavailable` if the old terminal is missing, still running, or no longer in layout. */
  rerun(reference: TerminalReference): Promise<string> {
    const key = JSON.stringify([reference.environmentId, reference.coreId, reference.address]);
    const pending = this.#pending.get(key);
    if (pending) return pending;
    const started = rerunInLayout(this.#coreSessions, this.#environmentId, reference).finally(() =>
      this.#pending.delete(key),
    );
    this.#pending.set(key, started);
    return started;
  }
}

async function rerunInLayout(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
): Promise<string> {
  const signal = AbortSignal.timeout(RERUN_TIMEOUT_MS);
  const { core, address } = await rerunTerminal(
    coreSessions,
    environmentId,
    reference,
    signal,
    async (core) =>
      layoutShowsTerminal((await readLayout(core.documents(signal))).value, reference.address),
  );
  let replaced;
  try {
    replaced = await replaceTerminal(core.documents(signal), reference.address, address);
  } catch (error) {
    if (!isWriteOutcomeUnknown(error)) await removeTerminal(core, address);
    throw error;
  }
  if (!replaced) {
    await removeTerminal(core, address);
    throw new TerminalUnavailable();
  }
  // No Pane displays the old terminal anymore: remove it from the directory so reruns do not accumulate exited records.
  await removeTerminal(core, reference.address);
  return address;
}

/** Kill and remove from directory; best-effort so failures do not mask the caller's result. */
async function removeTerminal(core: CoreSession, address: string) {
  try {
    await core.kill(address, AbortSignal.timeout(CLEANUP_TIMEOUT_MS));
  } catch {
    // When core disconnects, the terminal becomes unreachable anyway; the caller still gets the original result or error.
  }
}
