import {
  createDaemonRpcClient,
  isDaemonRpcError,
  SourceChangeKind,
  SourceComparisonService,
} from "@sigo/daemon-protocol";
import {
  explainerCommitSchema,
  explainerOriginSchema,
  explainerSourcePathSchema,
  type ExplainerSourceChange,
} from "@sigo/explainers/contract";
import { mapProtoDiffHunk, mapProtoFileDiffMeta } from "@sigo/files/proto";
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
  const parsed = requestSchema.safeParse(body);
  const repository = parsed.success && parsed.data.origin.repository;
  const sourceFiles = repository && repository.sourceFiles;
  if (!parsed.success || !repository || !sourceFiles) return json(400, {});
  const { path, targetCommit } = parsed.data;
  const origin = { ...repository, sourceFiles };
  const operationId = crypto.randomUUID();
  const options = { ...(signal && { signal }), deadlineMs: 11_000 };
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
    return json(503, { code: isDaemonRpcError(error) ? error.domainCode : "source_unavailable" });
  } finally {
    rpc.dispose();
  }
}
