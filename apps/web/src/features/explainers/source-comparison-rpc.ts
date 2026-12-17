import {
  FollowUpResponderKind,
  isDaemonRpcError,
  SourceChangeKind,
  SourceComparisonService,
  StatusCode,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import {
  followUpAuthorizationResponseSchema,
  followUpResponderProbeResponseSchema,
  type ExplainerOrigin,
  type ExplainerSourceChange,
  type FollowUpAuthorizationRequest,
  type FollowUpAuthorizationResponse,
  type FollowUpResponderProbeRequest,
  type FollowUpResponderProbeResponse,
} from "@sigo/explainers/contract";
import { mapProtoDiffHunk, mapProtoFileDiffMeta } from "@sigo/files/client";
import type { FilesDiffHunk, FilesFileDiffMeta } from "@sigo/files/contract";

const SOURCE_RPC_DEADLINE_MS = 11_000;

const changeKinds: Partial<Record<SourceChangeKind, ExplainerSourceChange["kind"]>> = {
  [SourceChangeKind.MODIFIED]: "modified",
  [SourceChangeKind.RENAMED]: "renamed",
  [SourceChangeKind.DELETED]: "deleted",
  [SourceChangeKind.TYPE_CHANGED]: "typeChanged",
};

export interface SourceComparisonPayload {
  readonly targetCommit: string;
  readonly branch: string | undefined;
  readonly total: number;
  readonly changes: readonly {
    readonly path: string;
    readonly newPath: string | null;
    readonly kind: ExplainerSourceChange["kind"] | undefined;
    readonly added: number | null;
    readonly removed: number | null;
  }[];
}

export interface SourceDiffPayload {
  readonly meta: FilesFileDiffMeta;
  readonly hunks: readonly FilesDiffHunk[];
}

export class FollowUpAuthorizationError extends Error {
  readonly code: string | undefined;

  constructor(code: string | undefined) {
    super(code ?? "follow_up_authorization_unavailable");
    this.name = "FollowUpAuthorizationError";
    this.code = code;
  }
}

function sourceRepository(origin: ExplainerOrigin | undefined) {
  const repository = origin?.repository;
  const sourceFiles = repository?.sourceFiles;
  if (!repository || !sourceFiles) throw new Error("source_unavailable");
  return { ...repository, sourceFiles };
}

function sourceErrorCode(error: unknown): Error {
  if (isDaemonRpcError(error)) return new Error(error.domainCode || "source_unavailable");
  return error instanceof Error ? error : new Error("source_unavailable");
}

export async function compareExplainerSources(
  rpc: DaemonRpcClient,
  origin: ExplainerOrigin | undefined,
  signal?: AbortSignal,
): Promise<SourceComparisonPayload> {
  const repository = sourceRepository(origin);
  try {
    const result = await rpc.unary(
      SourceComparisonService.method.compareSources,
      { origin: repository, operationId: crypto.randomUUID() },
      { ...(signal && { signal }), deadlineMs: SOURCE_RPC_DEADLINE_MS },
    );
    return {
      targetCommit: result.targetCommit,
      branch: result.branch,
      total: result.total,
      changes: result.changes.map(({ path, newPath, kind, added, removed }) => ({
        path,
        newPath: newPath ?? null,
        kind: changeKinds[kind],
        added: added ?? null,
        removed: removed ?? null,
      })),
    };
  } catch (error) {
    signal?.throwIfAborted();
    throw sourceErrorCode(error);
  }
}

export async function readExplainerSourceDiff(
  rpc: DaemonRpcClient,
  input: {
    readonly origin: ExplainerOrigin | undefined;
    readonly targetCommit: string;
    readonly path: string;
  },
  signal?: AbortSignal,
): Promise<SourceDiffPayload> {
  const repository = sourceRepository(input.origin);
  try {
    const result = await rpc.unary(
      SourceComparisonService.method.readSourceDiff,
      {
        origin: repository,
        path: input.path,
        targetCommit: input.targetCommit,
        operationId: crypto.randomUUID(),
      },
      { ...(signal && { signal }), deadlineMs: SOURCE_RPC_DEADLINE_MS },
    );
    return {
      meta: mapProtoFileDiffMeta(result.meta),
      hunks: result.hunks.map(mapProtoDiffHunk),
    };
  } catch (error) {
    signal?.throwIfAborted();
    throw sourceErrorCode(error);
  }
}

export async function authorizeExplainerFollowUp(
  rpc: DaemonRpcClient,
  input: FollowUpAuthorizationRequest,
  signal?: AbortSignal,
): Promise<FollowUpAuthorizationResponse> {
  try {
    const result = await rpc.unary(
      SourceComparisonService.method.authorizeFollowUp,
      { operationId: crypto.randomUUID(), ...input },
      { ...(signal && { signal }), deadlineMs: SOURCE_RPC_DEADLINE_MS },
    );
    return followUpAuthorizationResponseSchema.parse({ capability: result.capability });
  } catch (error) {
    signal?.throwIfAborted();
    if (isDaemonRpcError(error)) {
      const fallback =
        error.status === StatusCode.PERMISSION_DENIED ? "permission_denied" : undefined;
      throw new FollowUpAuthorizationError(error.domainCode || fallback);
    }
    throw error;
  }
}

export async function probeExplainerFollowUpResponder(
  rpc: DaemonRpcClient,
  input: FollowUpResponderProbeRequest,
  signal?: AbortSignal,
): Promise<FollowUpResponderProbeResponse | null> {
  try {
    const result = await rpc.unary(
      SourceComparisonService.method.probeFollowUpResponder,
      {
        operationId: crypto.randomUUID(),
        coreId: input.coreId,
        terminalId: input.terminalAddress,
        agent: input.agent,
        conversationId: input.conversationId,
      },
      { ...(signal && { signal }), deadlineMs: 6_000 },
    );
    const parsed = followUpResponderProbeResponseSchema.safeParse({
      responder:
        result.responder === FollowUpResponderKind.ORIGINAL_CONVERSATION
          ? "original-conversation"
          : "new-agent",
      busy: result.busy,
    });
    return parsed.success ? parsed.data : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
