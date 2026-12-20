import {
  DOMAIN_CODES,
  EnvironmentRequestUnsent,
  isDaemonRpcError,
  LayoutService,
  StatusCode,
  type DaemonRpcClient,
  type LayoutEditSettled,
  type ReadLayoutResponse,
  type VersionedLayoutDocument,
} from "@sigo/daemon-protocol";
import type { z } from "zod";

import {
  layoutReceiptSchema,
  versionedLayoutSchema,
  type LayoutEdit,
  type VersionedLayout,
} from "../contract.ts";
import { encodeProtoLayoutIntent } from "./layout-intent-codec.ts";
import { parseLayoutView, type LayoutView } from "./layout-view.ts";

/** Longest wait for a layout answer; a write that gets none may still have been applied. */
const DEADLINE_MS = 10_000;
const MAX_CONFLICTS = 5;

export type LayoutReceipt = z.infer<typeof layoutReceiptSchema>;

/** Why the computer did not apply a layout edit. */
export type LayoutEditRefusal = "invalid" | "denied" | "not-found" | "unavailable";

/** The computer answered that it did not apply the edit, so sending it again is safe. */
export class LayoutEditRefused extends Error {
  readonly reason: LayoutEditRefusal;
  /** Stable code from the computer, for example `unsupported_intent` or `worktree_exists`. */
  readonly code: string;

  constructor(reason: LayoutEditRefusal, code: string) {
    super(`Layout edit refused: ${code}.`);
    this.name = "LayoutEditRefused";
    this.reason = reason;
    this.code = code;
  }
}

/** Other clients changed the layout on every attempt, so the edit was never applied. */
export class LayoutEditConflicted extends Error {
  constructor() {
    super("Layout kept changing.");
    this.name = "LayoutEditConflicted";
  }
}

export function decodeVersionedLayout(
  doc: Pick<VersionedLayoutDocument, "version" | "valueJson"> | undefined,
): VersionedLayout {
  if (!doc) {
    throw new Error("LayoutService response omitted snapshot.");
  }
  const parsedValue: unknown = doc.valueJson !== undefined ? JSON.parse(doc.valueJson) : null;
  return versionedLayoutSchema.parse({
    version: doc.version,
    value: parsedValue,
  });
}

function decodeRepositories(raw: Readonly<Record<string, string>>): Record<string, unknown> {
  const repositories: Record<string, unknown> = {};
  for (const [spaceId, projection] of Object.entries(raw)) {
    try {
      repositories[spaceId] = JSON.parse(projection);
    } catch {
      // A malformed entry only loses that Space's repository; the layout itself stays readable.
    }
  }
  return repositories;
}

/** Decode the layout and projections that `ReadLayout` and `WatchLayout` snapshots both carry. */
export function decodeLayoutView(
  resp: Pick<
    ReadLayoutResponse,
    "snapshot" | "places" | "home" | "pendingRepositories" | "repositoriesJson"
  >,
): LayoutView {
  const snapshot = decodeVersionedLayout(resp.snapshot);
  const repositories = decodeRepositories(resp.repositoriesJson);
  const hasPlaces = Object.keys(resp.places).length > 0;
  const hasRepos = Object.keys(repositories).length > 0;
  return parseLayoutView({
    ...snapshot,
    ...(hasRepos && { repositories }),
    ...(hasPlaces && { places: resp.places }),
    ...(resp.home !== undefined && { home: resp.home }),
    ...(resp.pendingRepositories.length > 0 && {
      pendingRepositories: resp.pendingRepositories,
    }),
  });
}

/** The edit was sent but no usable answer came back, so it may have been applied. Never send it again. */
export class LayoutEditUnconfirmed extends Error {
  constructor(cause: unknown) {
    super("The computer did not confirm the layout edit.", { cause });
    this.name = "LayoutEditUnconfirmed";
  }
}

function decodeReceipt(settled: LayoutEditSettled): LayoutReceipt {
  return layoutReceiptSchema.parse({
    snapshot: decodeVersionedLayout(settled.snapshot),
    obsolete: settled.obsolete,
    ...(settled.createdTabId !== undefined && { createdTabId: settled.createdTabId }),
    ...(settled.createdPaneId !== undefined && { createdPaneId: settled.createdPaneId }),
    ...(settled.focusedPaneId !== undefined && { focusedPaneId: settled.focusedPaneId }),
    ...(settled.needsConfirmation && { needsConfirmation: true }),
    ...(settled.restored && {
      restored: {
        spaceId: settled.restored.spaceId,
        tabId: settled.restored.tabId,
        paneId: settled.restored.paneId,
        moved: settled.restored.moved,
        alreadyOpen: settled.restored.alreadyOpen,
        exited: settled.restored.exited,
      },
    }),
    ...(settled.releaseFailures.length > 0 && {
      releaseFailures: settled.releaseFailures.map(({ terminalId, operation, reason }) => ({
        terminalId,
        operation,
        reason,
      })),
    }),
  });
}

/** Refusals the computer reports as an RPC status; anything else leaves the outcome unknown. */
function refusalOf(error: unknown): LayoutEditRefused | undefined {
  if (!isDaemonRpcError(error)) return undefined;
  const { status, domainCode } = error;
  if (domainCode === DOMAIN_CODES.UNSUPPORTED_INTENT || domainCode === DOMAIN_CODES.INVALID_REQUEST)
    return new LayoutEditRefused("invalid", domainCode);
  if (status === StatusCode.INVALID_ARGUMENT)
    return new LayoutEditRefused("invalid", domainCode || DOMAIN_CODES.INVALID_REQUEST);
  if (
    domainCode === DOMAIN_CODES.CONTROL_DENIED ||
    status === StatusCode.PERMISSION_DENIED ||
    status === StatusCode.UNAUTHENTICATED
  )
    return new LayoutEditRefused("denied", domainCode || DOMAIN_CODES.CONTROL_DENIED);
  if (domainCode === DOMAIN_CODES.CORE_UNAVAILABLE || status === StatusCode.NOT_FOUND)
    return new LayoutEditRefused("not-found", domainCode || DOMAIN_CODES.CORE_UNAVAILABLE);
  if (domainCode === DOMAIN_CODES.LAYOUT_UNAVAILABLE || status === StatusCode.UNAVAILABLE)
    return new LayoutEditRefused("unavailable", domainCode || DOMAIN_CODES.LAYOUT_UNAVAILABLE);
  return undefined;
}

/** Read the layout of one core with its repository projections. */
export async function readLayout(
  rpc: DaemonRpcClient,
  coreId: string,
  signal?: AbortSignal,
): Promise<LayoutView> {
  const reply = await rpc.unary(
    LayoutService.method.readLayout,
    { coreId },
    { deadlineMs: DEADLINE_MS, ...(signal && { signal }) },
  );
  return decodeLayoutView(reply);
}

async function sendLayoutEdit(
  rpc: DaemonRpcClient,
  edit: {
    readonly coreId: string;
    readonly version: number;
    readonly intent: ReturnType<typeof encodeProtoLayoutIntent>;
  },
): Promise<{ readonly receipt: LayoutReceipt } | { readonly conflict: VersionedLayout }> {
  try {
    const { result } = await rpc.unary(LayoutService.method.editLayout, edit, {
      deadlineMs: DEADLINE_MS,
    });
    switch (result.case) {
      case "settled":
        return { receipt: decodeReceipt(result.value) };
      case "terminalCreated":
        return {
          receipt: layoutReceiptSchema.parse({
            snapshot: decodeVersionedLayout(result.value.snapshot),
            obsolete: false,
            ...(result.value.tabCreated && { createdTabId: result.value.tabId }),
            createdPaneId: result.value.paneId,
          }),
        };
      case "conflict":
        return { conflict: decodeVersionedLayout(result.value.snapshot) };
      case "rejected": {
        const { code } = result.value;
        throw new LayoutEditRefused(code === "worktree_failed" ? "unavailable" : "invalid", code);
      }
      default:
        throw new Error("EditLayout returned no result.");
    }
  } catch (error) {
    if (error instanceof LayoutEditRefused || error instanceof EnvironmentRequestUnsent)
      throw error;
    throw refusalOf(error) ?? new LayoutEditUnconfirmed(error);
  }
}

/**
 * Apply one edit, sending it again on the newest version while other clients change the layout.
 * `onConflict` sees each newer version first and may throw to give up. Rejects with
 * `LayoutEditRefused` when the computer did not apply the edit, `EnvironmentRequestUnsent` when the
 * edit never left this client, `LayoutEditConflicted` when every attempt met a newer version, and
 * `LayoutEditUnconfirmed` when the outcome is unknown.
 */
export async function applyLayoutEdit(
  rpc: DaemonRpcClient,
  { coreId, version, intent }: LayoutEdit,
  onConflict?: (snapshot: VersionedLayout) => Promise<void> | void,
): Promise<LayoutReceipt> {
  const encoded = encodeProtoLayoutIntent(intent);
  let expected = version;
  for (let attempt = 0; attempt < MAX_CONFLICTS; attempt++) {
    const answer = await sendLayoutEdit(rpc, { coreId, version: expected, intent: encoded });
    if ("receipt" in answer) return answer.receipt;
    await onConflict?.(answer.conflict);
    expected = answer.conflict.version;
  }
  throw new LayoutEditConflicted();
}
