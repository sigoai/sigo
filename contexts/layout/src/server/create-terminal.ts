import { isWriteOutcomeUnknown } from "@sigo/environment/server";
import { HERDR_SEEN_LABEL } from "@sigo/terminals/contract";

import {
  layoutIds,
  layoutVersionSchema,
  type LayoutEdit,
  type LayoutIntent,
  type LayoutSnapshot,
  type LayoutSpace,
  type VersionedLayout,
} from "../contract.ts";
import { findPane, placeTerminal, placementTarget } from "./intent-application.ts";
import { DOCUMENT, readLayout, type CoreDocuments, type EditResult } from "./layout-document.ts";
import {
  HERDR_SPACE_LABEL,
  HERDR_TAB_LABEL,
  TERMINAL_NAME_LABEL,
  terminalArgv,
  type TerminalLauncher,
  type WorktreeRejection,
} from "./terminal-launch.ts";
import { layoutShowsTerminal } from "./terminal-replacement.ts";

// Create a Terminal: start it through core first, then write the layout, reclaiming the new Terminal
// whenever the layout cannot be settled (ADR-0008).

type CreateTerminal = Extract<LayoutIntent, { kind: "create-terminal" }>;

type CreateResult =
  | EditResult
  | { kind: "rejected"; reason: "worktree" | `worktree-${WorktreeRejection}` };

/** Whether a new terminal with the same ID is already in the layout: new Space exists, or new Pane is already in a Tab. */
function alreadyPlaced(document: LayoutSnapshot, intent: CreateTerminal): boolean {
  const { spaceId, paneId } = layoutIds(intent);
  return document.spaces.some(
    ({ id, tabs }) =>
      id === spaceId || tabs.some(({ root }) => findPane(root, ({ id }) => id === paneId)),
  );
}

/** Maximum placement attempts (including the first) when layout writes hit version conflicts. */
const PLACE_ATTEMPTS = 3;

async function currentDirectory(
  launcher: TerminalLauncher,
  sourceTerminal: string | null | undefined,
  space: LayoutSpace | undefined,
) {
  const requested = sourceTerminal ? await launcher.terminalCwd?.(sourceTerminal) : undefined;
  const spaceFallback = !requested && space ? await launcher.spaceCwd?.(space) : undefined;
  const homeFallback = await (launcher.homeDirectory
    ? launcher.homeDirectory()
    : launcher.cwd(undefined, null));
  return { cwd: requested ?? spaceFallback ?? homeFallback, homeFallback };
}

/**
 * Atomically create a terminal (ADR-0008): verify version and placement target, resolve worktree (create new worktree first if requested),
 * start the terminal via core run, then write the layout. On version conflict, re-read the document and retry placement a bounded number of times
 * if the target still exists; if the target is gone (obsolete), the same ID was already placed concurrently, retries are exhausted, or the write fails,
 * kill the newly started terminal and leave the layout unchanged. Skip starting a terminal if the same ID is already placed.
 * A newly created worktree is not rolled back (worktree deletion is out of scope for ADR-0008) and will be reused by retries of the same request.
 */
export async function createTerminal(
  documents: CoreDocuments,
  launcher: TerminalLauncher,
  shell: string,
  { version, intent }: LayoutEdit & { intent: CreateTerminal },
): Promise<CreateResult> {
  const snapshot = await readLayout(documents);
  if (snapshot.version !== version) return { kind: "conflict", snapshot };
  const document = snapshot.value ?? { spaces: [] };
  if (alreadyPlaced(document, intent)) return { kind: "settled", snapshot, obsolete: false };
  const target = placementTarget(document, intent.placement);
  if (!target) return { kind: "settled", snapshot, obsolete: true };
  const { placement } = intent;
  const inherit =
    placement.kind === "split-current-directory" || placement.kind === "tab-current-directory";
  if (inherit && (intent.worktree !== null || intent.newWorktree))
    return { kind: "rejected", reason: "worktree" };
  const requested =
    placement.kind === "space" && placement.folder
      ? await launcher.folder?.(placement.folder)
      : undefined;
  const directory = inherit
    ? await currentDirectory(
        launcher,
        target.sourceTerminal,
        placement.kind === "tab-current-directory" ? target.space : undefined,
      )
    : undefined;
  let cwd = directory
    ? directory.cwd
    : (requested ?? (await launcher.cwd(target.space, intent.worktree)));
  const homeFallback = directory?.homeFallback;
  if (cwd === undefined) {
    if (inherit) throw new Error("Unable to read the remote machine's home directory.");
    return { kind: "rejected", reason: "worktree" };
  }
  if (intent.newWorktree) {
    // A new worktree can only be created inside the Space's repository: reject if there is no repo (worktree is null and cwd is home).
    if (intent.worktree === null || cwd === null) return { kind: "rejected", reason: "worktree" };
    const added = await launcher.addWorktree(cwd, intent.newWorktree);
    if ("rejected" in added) return { kind: "rejected", reason: `worktree-${added.rejected}` };
    cwd = added.cwd;
  }

  const { spaceId, tabId } = layoutIds(intent);
  const targetSpaceId = intent.placement.kind === "space" ? spaceId : intent.placement.spaceId;
  const targetTabId =
    placement.kind === "space" ||
    placement.kind === "tab" ||
    placement.kind === "tab-current-directory"
      ? tabId
      : placement.tabId;
  const agent =
    intent.run.kind === "agent-preset"
      ? await launcher.agentLaunch?.(intent.run.preset, cwd)
      : undefined;
  const started = await launcher.run({
    argv: terminalArgv(shell, intent.run, agent),
    cwd,
    ...(intent.run.kind !== "agent-preset" &&
      homeFallback !== undefined &&
      homeFallback !== cwd && { fallbackCwd: homeFallback }),
    ...((inherit || placement.kind === "space") &&
      intent.run.kind === "shell" && { targetLoginShell: true }),
    labels: {
      // Herdr App / rodeo recognize these shared labels: place into the matching herdr.tab, or create a new Tab in that Space if missing.
      [HERDR_SPACE_LABEL]: targetSpaceId,
      [HERDR_TAB_LABEL]: targetTabId,
      [HERDR_SEEN_LABEL]: "0",
      ...(intent.name && { [TERMINAL_NAME_LABEL]: intent.name }),
      ...agent?.labels,
    },
  });
  let placed: { result: EditResult; placed: boolean };
  try {
    placed = await placeWithRetry(documents, intent, started.address, started.cwd, snapshot);
  } catch (error) {
    // If the layout write (doc.set) was sent but its ack was lost, the layout may already be persisted; do not mistakenly kill the new terminal.
    if (!isWriteOutcomeUnknown(error)) await reclaim(launcher, started.address);
    throw error;
  }
  if (!placed.placed) await reclaim(launcher, started.address);
  return placed.result;
}

/** Persist an already-started terminal into the layout, retrying placement on version conflicts. When `placed` is false, the caller reclaims the terminal. */
async function placeWithRetry(
  documents: CoreDocuments,
  intent: CreateTerminal,
  address: string,
  cwd: string | null,
  initial: VersionedLayout,
): Promise<{ result: EditResult; placed: boolean }> {
  let current = initial;
  for (let attempt = 1; ; attempt++) {
    const value = placeTerminal(current.value ?? { spaces: [] }, intent, address, cwd);
    // The placement target was deleted during the conflict: treat as obsolete just as if it were missing initially.
    if (!value)
      return { result: { kind: "settled", snapshot: current, obsolete: true }, placed: false };
    const result = await documents.write(DOCUMENT, current.version, value);
    if (result.kind === "result")
      return {
        result: {
          kind: "settled",
          snapshot: { ...layoutVersionSchema.parse(result.value), value },
          obsolete: false,
        },
        placed: true,
      };
    const latest = await readLayout(documents);
    // An external client (Herdr App, rodeo) already mounted this terminal into the shared layout via herdr.* labels:
    // it is already placed, so do not reclaim it and do not append a duplicate (SIGO-197).
    if (layoutShowsTerminal(latest.value, address)) {
      const { placement } = intent;
      const space =
        placement.kind === "split-current-directory" || placement.kind === "tab-current-directory"
          ? latest.value?.spaces.find(({ id }) => id === placement.spaceId)
          : undefined;
      const tab =
        placement.kind === "split-current-directory"
          ? space?.tabs.find(({ id }) => id === placement.tabId)
          : placement.kind === "tab-current-directory"
            ? space?.tabs.find(({ root }) =>
                findPane(root, ({ content }) => content?.terminal === address),
              )
            : undefined;
      const pane = tab && findPane(tab.root, ({ content }) => content?.terminal === address);
      return {
        result: {
          kind: "settled",
          snapshot: latest,
          obsolete: false,
          ...(placement.kind === "tab-current-directory" && tab && { createdTabId: tab.id }),
          ...(pane && { createdPaneId: pane.id }),
        },
        placed: true,
      };
    }
    // The same ID was already placed by a concurrent copy of this request: match that response and treat this started terminal as redundant.
    if (alreadyPlaced(latest.value ?? { spaces: [] }, intent))
      return { result: { kind: "settled", snapshot: latest, obsolete: false }, placed: false };
    if (attempt >= PLACE_ATTEMPTS)
      return { result: { kind: "conflict", snapshot: latest }, placed: false };
    current = latest;
  }
}

/** Reclaim a terminal that was not placed into the layout; reclaim failure must not mask the original error. */
async function reclaim(launcher: TerminalLauncher, address: string) {
  try {
    await launcher.kill(address);
  } catch {
    // Reclaim is best-effort: when the core disconnects, the terminal becomes unreachable anyway and the caller still receives the layout write failure.
  }
}
