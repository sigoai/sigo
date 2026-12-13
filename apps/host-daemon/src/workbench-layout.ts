import { homedir } from "node:os";

import { isWriteOutcomeUnknown } from "@sigo/environment/server";
import { isUnsupportedIntent, layoutEditSchema, layoutTargetSchema } from "@sigo/layout/contract";
import { closingTerminals, createTerminal, editLayout, readLayout } from "@sigo/layout/server";

import { loginShell, withAgentChat } from "./workbench-agent-launch.ts";
import type { WorkbenchAccess, WorkbenchOptions, WorkbenchRequest } from "./workbench-contract.ts";
import { reject, send } from "./workbench-http.ts";
import { projectSpaceRepositories } from "./workbench-repositories.ts";
import { scratchCoordinator } from "./workbench-scratch.ts";
import { coreTerminalLauncher, CLOSE_TIMEOUT_MS } from "./workbench-terminal-launcher.ts";
import { releaseClosedTerminals } from "./workbench-terminals.ts";

/** Stable error codes for worktree rejections on terminal creation; 409 is reserved for layout version conflicts (clients reload snapshot and retry on 409). */
const WORKTREE_REJECTIONS = {
  worktree: [400, "invalid_worktree"],
  "worktree-name": [400, "invalid_worktree_name"],
  "worktree-branch": [400, "invalid_branch"],
  "worktree-exists": [422, "worktree_exists"],
  "worktree-failed": [503, "worktree_failed"],
} as const satisfies Record<string, [number, string]>;

export async function layout(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  const editing = request.path === "/api/layout/edit";
  const purpose = editing ? "layout-edit" : "layout-read";
  if (await access.authorize(purpose, body)) return reject(403, "invalid_proof");
  const edit = editing ? layoutEditSchema.safeParse(body) : undefined;
  const target = edit ?? layoutTargetSchema.safeParse(body);
  if (edit && !edit.success && isUnsupportedIntent(body)) return reject(400, "unsupported_intent");
  if (!target.success) return reject(400, "invalid_request");

  const controller = new AbortController();
  const unwatch = access.watch(controller);
  try {
    const core = await options.coreSessions.find(target.data.coreId, controller.signal);
    if (!core) return reject(404, "core_unavailable");
    const documents = core.documents(controller.signal);
    if (!edit?.success) {
      const snapshot = await readLayout(documents);
      const projected =
        options.repositories &&
        (await projectSpaceRepositories(
          options.repositories,
          core,
          snapshot.value,
          controller.signal,
        ));
      if (!access.active()) return reject(401, "session_required");
      return send(
        200,
        projected
          ? {
              ...snapshot,
              repositories: projected.repositories,
              places: projected.places,
              // Display names render home directory as `~`, matching Herdr App's `folder_name`.
              home: homedir(),
              // Always include (even when empty) so the client clears pending places left from the prior read.
              pendingRepositories: projected.pending,
            }
          : snapshot,
      );
    }
    const { intent } = edit.data;
    // Closing a Pane or Tab: `end` terminates the terminals inside, while `keep` (default) leaves them running and clears shared labels so other clients do not re-attach them via stale labels.
    const closing =
      intent.kind === "close-pane" || intent.kind === "close-tab"
        ? (intent.disposition ?? "keep")
        : undefined;
    // Intents that terminate processes require control permission, same as creating a terminal (ADR-0008: permission equals takeover).
    if ((intent.kind === "create-terminal" || closing === "end") && !access.mayControl())
      return reject(403, "control_denied");
    let closedTerminals: string[] = [];
    if (closing) {
      const before = await readLayout(documents);
      if (before.version !== edit.data.version) return send(409, before);
      closedTerminals = closingTerminals(before.value, intent);
    }
    const result =
      intent.kind === "create-terminal"
        ? await createTerminal(
            documents,
            withAgentChat(
              coreTerminalLauncher(core, options.repositories, core.coreId, controller.signal),
              options,
              core.machine,
            ),
            loginShell(),
            { ...edit.data, intent },
          )
        : await editLayout(documents, edit.data);
    if (result.kind === "rejected") {
      if (!access.active()) return reject(401, "session_required");
      const [status, code] = WORKTREE_REJECTIONS[result.reason];
      return reject(status, code);
    }
    if (result.kind === "conflict") {
      if (!access.active()) return reject(401, "session_required");
      return send(409, result.snapshot);
    }
    // Run cleanup even if the caller disconnected, but only when the write actually advanced the document version.
    const releaseFailures =
      closing &&
      closedTerminals.length &&
      !result.obsolete &&
      result.snapshot.version > edit.data.version
        ? await releaseClosedTerminals(
            core,
            closedTerminals,
            closing,
            () => readLayout(documents),
            result.snapshot,
          )
        : [];
    // Pinning a Scratch terminal into the layout promotes it to an ordinary terminal atomically before responding (Decision 0113, SIGO-611).
    if (
      intent.kind === "split-pane" &&
      !result.obsolete &&
      result.snapshot.version > edit.data.version
    ) {
      await scratchCoordinator(options)
        .clearScratchLabel(core, intent.terminal, AbortSignal.timeout(CLOSE_TIMEOUT_MS))
        .catch(() => {
          // Non-fatal cleanup: the terminal is already pinned in the committed layout, so failing to clear its label should not fail the split response.
        });
    }
    if (!access.active()) return reject(401, "session_required");
    if (!result.obsolete) options.layoutWatches?.notify(core.coreId, result.snapshot);
    return send(200, {
      snapshot: result.snapshot,
      obsolete: result.obsolete,
      ...(result.createdTabId && { createdTabId: result.createdTabId }),
      ...(result.createdPaneId && { createdPaneId: result.createdPaneId }),
      ...(result.focusedPaneId && { focusedPaneId: result.focusedPaneId }),
      ...(releaseFailures.length && { releaseFailures }),
    });
  } catch (error) {
    // Write was sent but receipt was lost: prefer reporting `outcome_unknown` explicitly over 401/503 so callers do not mistakenly replay.
    if (isWriteOutcomeUnknown(error)) {
      return send(504, { error: "outcome_unknown", outcomeUnknown: true });
    }
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "layout_unavailable");
  } finally {
    unwatch();
  }
}
