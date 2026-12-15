import {
  createDaemonRpcClient,
  isDaemonRpcError,
  LayoutService,
  StatusCode,
  type DaemonRpcClient,
  type EditLayoutResponse,
  type ReadLayoutResponse,
  type VersionedLayoutDocument,
  type WatchLayoutResponse,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";

import { parseLayoutView, type LayoutView } from "../client.ts";
import {
  layoutEditSchema,
  layoutReceiptSchema,
  layoutStreamEventSchema,
  versionedLayoutSchema,
  type LayoutEdit,
  type LayoutStreamEvent,
  type VersionedLayout,
} from "../contract.ts";
import { encodeProtoLayoutIntent } from "./proto-layout-encode.ts";

export { encodeProtoLayoutIntent } from "./proto-layout-encode.ts";

export type ProtoLayoutReceipt = ReturnType<typeof layoutReceiptSchema.parse>;

export type ProtoEditLayoutOutcome =
  | { readonly kind: "settled"; readonly receipt: ProtoLayoutReceipt }
  | { readonly kind: "conflict"; readonly snapshot: VersionedLayout }
  | { readonly kind: "rejected"; readonly code: string };

/** Typed RPC error surfaced when a `LayoutService` proto call returns a non-OK trailer. */
export class ProtoLayoutRpcError extends Error {
  override name = "ProtoLayoutRpcError";
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;

  constructor(status: StatusCode, domainCode: string, message: string) {
    super(domainCode ? `${domainCode}: ${message}` : message);
    this.status = status;
    this.domainCode = domainCode;
    this.rpcMessage = message;
  }
}

export function decodeProtoVersionedLayout(
  doc: VersionedLayoutDocument | undefined,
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

export function decodeProtoReadLayoutResponse(resp: ReadLayoutResponse): LayoutView {
  const snapshot = decodeProtoVersionedLayout(resp.snapshot);
  const repositories: Record<string, unknown> = {};
  for (const [spaceId, raw] of Object.entries(resp.repositoriesJson)) {
    try {
      repositories[spaceId] = JSON.parse(raw);
    } catch {
      // Drop malformed per-space repository entry without breaking layout reads.
    }
  }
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

export function decodeProtoEditLayoutResponse(resp: EditLayoutResponse): ProtoEditLayoutOutcome {
  switch (resp.result.case) {
    case "settled": {
      const settled = resp.result.value;
      const receipt = layoutReceiptSchema.parse({
        snapshot: decodeProtoVersionedLayout(settled.snapshot),
        obsolete: settled.obsolete,
        ...(settled.createdTabId !== undefined && { createdTabId: settled.createdTabId }),
        ...(settled.createdPaneId !== undefined && { createdPaneId: settled.createdPaneId }),
        ...(settled.focusedPaneId !== undefined && { focusedPaneId: settled.focusedPaneId }),
        ...(settled.releaseFailures.length > 0 && {
          releaseFailures: settled.releaseFailures.map((item) => ({
            address: item.address,
            operation: item.operation,
            reason: item.reason,
          })),
        }),
      });
      return { kind: "settled", receipt };
    }
    case "conflict":
      return {
        kind: "conflict",
        snapshot: decodeProtoVersionedLayout(resp.result.value.snapshot),
      };
    case "rejected":
      return {
        kind: "rejected",
        code: resp.result.value.code,
      };
    default:
      throw new Error("LayoutService EditLayout returned empty result.");
  }
}

export function decodeProtoWatchLayoutEvent(resp: WatchLayoutResponse): LayoutStreamEvent {
  const snapshot = decodeProtoVersionedLayout(resp.snapshot);
  const hasPlaces = Object.keys(resp.places).length > 0;
  return layoutStreamEventSchema.parse({
    kind: "snapshot",
    ...(resp.coreId && { coreId: resp.coreId }),
    snapshot,
    ...(hasPlaces && { places: resp.places }),
    ...(resp.home !== undefined && { home: resp.home }),
  });
}

function rethrowLayoutError(error: unknown): never {
  if (isDaemonRpcError(error)) {
    throw new ProtoLayoutRpcError(error.status, error.domainCode, error.rpcMessage);
  }
  throw error;
}

/** Call `LayoutService/ReadLayout` over an established `DaemonRpcClient`. */
export async function readProtoLayout(
  rpc: DaemonRpcClient,
  coreId: string,
  signal?: AbortSignal,
): Promise<LayoutView> {
  try {
    const resp = await rpc.unary(
      LayoutService.method.readLayout,
      { coreId },
      signal ? { signal } : undefined,
    );
    return decodeProtoReadLayoutResponse(resp);
  } catch (error) {
    rethrowLayoutError(error);
  }
}

/** Call `LayoutService/EditLayout` over an established `DaemonRpcClient`. */
export async function editProtoLayout(
  rpc: DaemonRpcClient,
  edit: LayoutEdit,
  signal?: AbortSignal,
): Promise<ProtoEditLayoutOutcome> {
  const validated = layoutEditSchema.parse(edit);
  try {
    const resp = await rpc.unary(
      LayoutService.method.editLayout,
      {
        coreId: validated.coreId,
        version: validated.version,
        intent: encodeProtoLayoutIntent(validated.intent),
      },
      signal ? { signal } : undefined,
    );
    return decodeProtoEditLayoutResponse(resp);
  } catch (error) {
    rethrowLayoutError(error);
  }
}

/** Subscribe to `LayoutService/WatchLayout` over an established `DaemonRpcClient`. */
export async function* watchProtoLayout(
  rpc: DaemonRpcClient,
  coreIds: readonly string[],
  signal?: AbortSignal,
): AsyncGenerator<LayoutStreamEvent, void, undefined> {
  const iterable = rpc.serverStream(
    LayoutService.method.watchLayout,
    { coreIds: [...coreIds] },
    { priority: "metadata", ...(signal && { signal }) },
  );
  try {
    for await (const frame of iterable) {
      yield decodeProtoWatchLayoutEvent(frame);
    }
  } catch (error) {
    rethrowLayoutError(error);
  }
}

/** Open a short-lived local mux session on `openCarrier` to run a unary `LayoutService` call. */
export async function withProtoLocalLayoutRpc<T>(
  openCarrier: (signal?: AbortSignal) => Carrier | Promise<Carrier>,
  run: (rpc: DaemonRpcClient) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const carrier = await openCarrier(signal);
  const session = await openLocalSession(carrier, "initiator");
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    return await run(rpc);
  } finally {
    rpc.dispose();
    session.close();
  }
}

/** Open a local mux session on `openCarrier` and stream `LayoutService/WatchLayout` events. */
export async function* openProtoLocalLayoutWatch(
  openCarrier: (signal: AbortSignal) => Carrier | Promise<Carrier>,
  coreIds: readonly string[],
  signal: AbortSignal,
): AsyncGenerator<LayoutStreamEvent, void, undefined> {
  const carrier = await openCarrier(signal);
  const session = await openLocalSession(carrier, "initiator");
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    yield* watchProtoLayout(rpc, coreIds, signal);
  } finally {
    rpc.dispose();
    session.close();
  }
}
