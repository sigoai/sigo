import { CoreRpcError, isWriteOutcomeUnknown } from "@sigo/environment/server";
import type { CoreSession } from "@sigo/environment/server";
import type { LayoutReleaseFailure, VersionedLayout } from "@sigo/layout/contract";
import {
  HERDR_SPACE_LABEL,
  HERDR_TAB_LABEL,
  layoutShowsTerminal,
  TERMINAL_NAME_LABEL,
} from "@sigo/layout/server";
import { topicRequestSchema } from "@sigo/relay/contract";
import {
  finishedTerminalScreenSchema,
  terminalPreviewsRequestSchema,
  terminalPreviewsResponseSchema,
  terminalReferenceSchema,
  type TerminalRerunReceipt,
} from "@sigo/terminals/contract";
import {
  listTerminals,
  readFinishedTerminalScreen,
  readTerminalPreviews,
  TerminalUnavailable,
} from "@sigo/terminals/server";

import {
  CLI_WORKBENCH_CATALOG_PATH,
  cliWorkbenchOperationSchema,
} from "./cli-workbench-contract.ts";
import { readCliWorkbench } from "./cli-workbench.ts";
import { streamTerminalPreviews } from "./terminal-preview-topic.ts";
import type { WorkbenchAccess, WorkbenchOptions, WorkbenchRequest } from "./workbench-contract.ts";
import { reject, send } from "./workbench-http.ts";
import { CLOSE_TIMEOUT_MS } from "./workbench-terminal-launcher.ts";

/** Terminal directory, CLI workbench, previews, finished screens, rerun, and closed-terminal cleanup. */
export async function cliWorkbench(
  request: WorkbenchRequest,
  { coreSessions, environmentId }: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  const catalog = request.path === CLI_WORKBENCH_CATALOG_PATH;
  if (await access.authorize(catalog ? "layout-read" : "observe", body))
    return reject(403, "invalid_proof");
  const operation = cliWorkbenchOperationSchema.safeParse(
    catalog
      ? { kind: "catalog" }
      : {
          kind: "screen",
          reference:
            typeof body === "object" && body && "reference" in body ? body.reference : undefined,
        },
  );
  if (!operation.success) return reject(400, "invalid_request");
  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(10_000),
    ...(request.signal ? [request.signal] : []),
  ]);
  try {
    const result = await readCliWorkbench(
      coreSessions,
      environmentId,
      operation.data,
      signal,
      false,
    );
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    return send(200, result);
  } catch {
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    return reject(503, "core_unavailable");
  } finally {
    unwatch();
  }
}

export async function finishedScreen(
  request: WorkbenchRequest,
  { coreSessions, environmentId }: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("observe", body)) return reject(403, "invalid_proof");
  const reference = terminalReferenceSchema.safeParse(
    typeof body === "object" && body && "reference" in body ? body.reference : undefined,
  );
  if (!reference.success) return reject(400, "invalid_request");
  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = request.signal
    ? AbortSignal.any([request.signal, controller.signal])
    : controller.signal;
  try {
    const text = await readFinishedTerminalScreen(
      coreSessions,
      environmentId,
      reference.data,
      signal,
    );
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    if (text === undefined) return reject(404, "terminal_unavailable");
    return send(200, finishedTerminalScreenSchema.parse({ text }));
  } catch (error) {
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    if (error instanceof CoreRpcError && error.kind === "not_found")
      return reject(404, "terminal_unavailable");
    return reject(503, "core_unavailable");
  } finally {
    unwatch();
  }
}

export async function terminalPreviews(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (access.authorize("observe", body)) return reject(403, "invalid_proof");
  const parsed = terminalPreviewsRequestSchema.safeParse(body);
  if (!parsed.success) return reject(400, "invalid_request");
  if (typeof body === "object" && body !== null && "subscription" in body) {
    const topic = topicRequestSchema.safeParse(body);
    if (!topic.success) return reject(400, "invalid_request");
    return streamTerminalPreviews(options, parsed.data, access, request.signal, topic.data.cursor);
  }
  const { coreSessions, environmentId } = options;
  const controller = new AbortController();
  const unwatch = access.watch(controller);
  const signal = request.signal
    ? AbortSignal.any([request.signal, controller.signal])
    : controller.signal;
  try {
    const previews = await readTerminalPreviews(
      coreSessions,
      environmentId,
      parsed.data.references,
      signal,
      parsed.data.lines,
    );
    if (!access.active() || controller.signal.aborted) return reject(401, "session_required");
    return send(200, terminalPreviewsResponseSchema.parse({ previews }));
  } finally {
    unwatch();
  }
}

export async function listDirectory(
  request: WorkbenchRequest,
  { coreSessions, environmentId, onDirectoryRead }: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("directory", body)) return reject(403, "invalid_proof");
  const refresh =
    typeof body === "object" && body !== null && "refresh" in body && body.refresh === true;
  let directory: Awaited<ReturnType<typeof listTerminals>>;
  try {
    directory = await listTerminals(coreSessions, environmentId, request.signal, {
      ...(refresh && { refresh: true }),
    });
  } catch (error: unknown) {
    onDirectoryRead?.({ error });
    return reject(503, "core_unavailable");
  }
  // Directory includes exited terminals (Panes display exit codes); connection logs count live ones only.
  onDirectoryRead?.({
    live: directory.cores.reduce(
      (sum, core) => sum + core.terminals.filter(({ state }) => state === "live").length,
      0,
    ),
  });
  if (!access.active()) return reject(401, "session_required");
  return send(200, directory);
}

/**
 * Terminals from a closed Pane or Tab: `keep` clears shared labels (terminals keep running without re-attaching
 * via `herdr.*`), while `end` terminates the processes. The layout write has already succeeded; report cleanup
 * failures per terminal rather than misreporting a layout rollback.
 */
export async function releaseClosedTerminals(
  core: Pick<CoreSession, "kill" | "label">,
  terminals: readonly string[],
  disposition: "keep" | "end",
  readLatest: () => Promise<VersionedLayout>,
  committed: VersionedLayout,
): Promise<LayoutReleaseFailure[]> {
  // Re-read the shared document before cleanup to protect terminals just restored by another client. `end` may only be sent if the re-read succeeds.
  const latest = await readLatest().catch(() => undefined);
  const operation = disposition === "end" ? "end" : "label";
  const results = await Promise.all(
    terminals.map(async (address): Promise<LayoutReleaseFailure | undefined> => {
      if (!latest && operation === "end") return { address, operation, reason: "unconfirmed" };
      if (layoutShowsTerminal((latest ?? committed).value, address))
        return operation === "end" ? { address, operation, reason: "still_in_layout" } : undefined;

      try {
        const signal = AbortSignal.timeout(CLOSE_TIMEOUT_MS);
        if (operation === "end") await core.kill(address, signal);
        else
          await core.label(
            address,
            { [HERDR_SPACE_LABEL]: "", [HERDR_TAB_LABEL]: "", [TERMINAL_NAME_LABEL]: "" },
            signal,
          );
        return undefined;
      } catch {
        return { address, operation, reason: "unconfirmed" };
      }
    }),
  );
  return results.filter((failure) => failure !== undefined);
}

/** Rerun an exited program: spawns a new terminal and updates layout Panes showing the old one; counts as a layout edit and requires `layout-edit` proof. */
export async function rerun(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("layout-edit", body)) return reject(403, "invalid_proof");
  const reference = terminalReferenceSchema.safeParse(
    typeof body === "object" && body && "reference" in body ? body.reference : undefined,
  );
  if (!reference.success) return reject(400, "invalid_request");
  // Rerunning starts a new process and requires control permission, same as creating a terminal (ADR-0008: permission equals takeover).
  if (!access.mayControl()) return reject(403, "control_denied");
  try {
    const address = await options.reruns.rerun(reference.data);
    if (!access.active()) return reject(401, "session_required");
    return send(200, { address } satisfies TerminalRerunReceipt);
  } catch (error) {
    if (isWriteOutcomeUnknown(error)) {
      return send(504, { error: "outcome_unknown", outcomeUnknown: true });
    }
    if (!access.active()) return reject(401, "session_required");
    if (error instanceof TerminalUnavailable) return reject(404, "terminal_unavailable");
    return reject(503, "core_unavailable");
  }
}
