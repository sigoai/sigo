import {
  createDaemonRpcClient,
  FollowUpResponderKind,
  isDaemonRpcError,
  SourceChangeKind,
  SourceComparisonService,
  StatusCode,
} from "@sigo/daemon-protocol";
import {
  explainerCommitSchema,
  explainerOriginSchema,
  explainerSourcePathSchema,
  followUpAuthorizationPath,
  followUpAuthorizationRequestSchema,
  followUpResponderProbePath,
  followUpResponderProbeRequestSchema,
  type ExplainerSourceChange,
} from "@sigo/explainers/contract";
import { mapProtoDiffHunk, mapProtoFileDiffMeta } from "@sigo/files/client";
import type { ChannelRead } from "@sigo/relay/channel-client";
import type { Session } from "@sigo/secure-channel";
import { z } from "zod";

export const COMPARE_SOURCES_PATH = "/api/explainers/compare-sources";
export const READ_SOURCE_DIFF_PATH = "/api/explainers/read-source-diff";

const requestSchema = z.strictObject({
  origin: explainerOriginSchema,
  targetCommit: explainerCommitSchema.optional(),
  path: explainerSourcePathSchema.optional(),
});

const changeKinds: Partial<Record<SourceChangeKind, ExplainerSourceChange["kind"]>> = {
  [SourceChangeKind.MODIFIED]: "modified",
  [SourceChangeKind.RENAMED]: "renamed",
  [SourceChangeKind.DELETED]: "deleted",
  [SourceChangeKind.TYPE_CHANGED]: "typeChanged",
};

function json(status: number, value: unknown): ChannelRead {
  const data = new TextEncoder().encode(JSON.stringify(value));
  return {
    head: { status, headers: { "content-type": "application/json" } },
    body: {
      async *[Symbol.asyncIterator]() {
        yield data;
      },
    },
  };
}

export async function openSourceComparisonChannelRequest(
  session: Session,
  route: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> {
  const operationId = crypto.randomUUID();
  const options = { ...(signal && { signal }), deadlineMs: 11_000 };
  if (route === followUpAuthorizationPath) {
    const parsed = followUpAuthorizationRequestSchema.safeParse(body);
    if (!parsed.success) return json(400, { code: "invalid_request" });
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const result = await rpc.unary(
        SourceComparisonService.method.authorizeFollowUp,
        { operationId, ...parsed.data },
        options,
      );
      return json(200, { capability: result.capability });
    } catch (error) {
      if (isDaemonRpcError(error)) {
        const status =
          error.status === StatusCode.UNAUTHENTICATED
            ? 401
            : error.status === StatusCode.PERMISSION_DENIED
              ? 403
              : error.status === StatusCode.NOT_FOUND
                ? 404
                : error.status === StatusCode.INVALID_ARGUMENT
                  ? 400
                  : 503;
        return json(status, { code: error.domainCode || "follow_up_authorization_unavailable" });
      }
      return json(503, { code: "follow_up_authorization_unavailable" });
    } finally {
      rpc.dispose();
    }
  }
  if (route === followUpResponderProbePath) {
    const parsed = followUpResponderProbeRequestSchema.safeParse(body);
    if (!parsed.success) return json(400, { code: "invalid_request" });
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const result = await rpc.unary(
        SourceComparisonService.method.probeFollowUpResponder,
        { operationId, ...parsed.data },
        options,
      );
      return json(200, {
        responder:
          result.responder === FollowUpResponderKind.ORIGINAL_CONVERSATION
            ? "original-conversation"
            : "new-agent",
        busy: result.busy,
      });
    } catch (error) {
      if (isDaemonRpcError(error)) {
        const status =
          error.status === StatusCode.UNAUTHENTICATED
            ? 401
            : error.status === StatusCode.PERMISSION_DENIED
              ? 403
              : error.status === StatusCode.INVALID_ARGUMENT
                ? 400
                : 503;
        return json(status, { code: error.domainCode || "follow_up_probe_unavailable" });
      }
      return json(503, { code: "follow_up_probe_unavailable" });
    } finally {
      rpc.dispose();
    }
  }
  const parsed = requestSchema.safeParse(body);
  const repository = parsed.success && parsed.data.origin.repository;
  const sourceFiles = repository && repository.sourceFiles;
  if (!parsed.success || !repository || !sourceFiles) return json(400, {});
  const { path, targetCommit } = parsed.data;
  const origin = { ...repository, sourceFiles };
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    if (route === READ_SOURCE_DIFF_PATH) {
      if (!path || !targetCommit) return json(400, {});
      const result = await rpc.unary(
        SourceComparisonService.method.readSourceDiff,
        { origin, path, targetCommit, operationId },
        options,
      );
      return json(200, {
        meta: mapProtoFileDiffMeta(result.meta),
        hunks: result.hunks.map(mapProtoDiffHunk),
      });
    }
    const result = await rpc.unary(
      SourceComparisonService.method.compareSources,
      { origin, operationId },
      options,
    );
    return json(200, {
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
    });
  } catch (error) {
    return json(503, {
      code: (isDaemonRpcError(error) && error.domainCode) || "source_unavailable",
    });
  } finally {
    rpc.dispose();
  }
}
