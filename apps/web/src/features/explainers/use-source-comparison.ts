import { updateCachedSourceComparison } from "@sigo/explainers/client";
import {
  EXPLAINERS_PATH,
  explainerSourceComparisonResponseSchema,
  explainerSourceComparisonSchema,
  type ExplainerSourceComparison,
  type ExplainerVersion,
} from "@sigo/explainers/contract";
import { filesDiffHunkSchema, filesFileDiffMetaSchema } from "@sigo/files/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { environmentClient, type EnvironmentClient } from "../environment/environment-api.ts";
import { useLocalClient } from "../environment/use-local-environment.ts";
import { canUseWebLease, withWebSnapshotLock } from "../security/access-scopes.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { followUpDevice } from "./explainer-device-trust.ts";
import { COMPARE_SOURCES_PATH, READ_SOURCE_DIFF_PATH } from "./source-comparison-proto.ts";
import { useFollowUpComputers } from "./use-explainer-follow-ups.ts";

type Access = ReturnType<typeof useExplainerAccess>;
type Directory = ReturnType<typeof useFollowUpComputers>;

const FRESH_MS = 60_000;
const diffSchema = z.object({
  meta: filesFileDiffMetaSchema,
  hunks: z.array(filesDiffHunkSchema),
});
const failureSchema = z.object({ code: z.string() });
type Diff = z.infer<typeof diffSchema>;

type CompareResult = {
  comparison: ExplainerSourceComparison | undefined;
  checkedAt: number | undefined;
  checkedCommit: string | undefined;
  issue: string | undefined;
};

function requestPath(version: ExplainerVersion) {
  return `${EXPLAINERS_PATH}/${version.id}/versions/${version.version}/source-comparison`;
}

async function attemptOnComputer(
  client: EnvironmentClient,
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const release = client.retainRoute?.();
  try {
    const response = await client.api.post(path, {
      json: body,
      retry: 0,
      timeout: 11_000,
      signal,
      throwHttpErrors: false,
    });
    const value: unknown = await response.json();
    if (response.ok) return value;
    const failure = failureSchema.safeParse(value);
    throw new Error(failure.success ? failure.data.code : "source_unavailable");
  } finally {
    release?.();
  }
}

async function tryComputers<T>(
  access: Access,
  local: EnvironmentClient | undefined,
  directory: Directory,
  version: ExplainerVersion,
  run: (client: EnvironmentClient) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const { service, relay, computers } = directory;
  const { origin, accountId } = access;
  const original = version.origin?.environmentId;
  let reason: unknown;
  if (local) {
    try {
      return await run(local);
    } catch (error) {
      reason = error;
    }
  }
  if (service && relay && origin && accountId) {
    const candidates = computers
      .filter(({ id, online }) => online && id !== local?.target.environmentId)
      .toSorted(
        (left, right) =>
          Number(right.id === original) - Number(left.id === original) ||
          left.id.localeCompare(right.id),
      )
      .slice(0, 4);
    for (const computer of candidates) {
      signal.throwIfAborted();
      const client = environmentClient({
        via: "relay",
        service,
        account: relay,
        environmentId: computer.id,
      });
      const trusted = await followUpDevice(
        {
          origin,
          accountId,
          environmentId: computer.id,
          generation: computer.generation ?? computer.linkedAt.toISOString(),
        },
        true,
        client,
        signal,
      );
      if (!trusted) continue;
      try {
        return await run(client);
      } catch (error) {
        if (!(reason instanceof Error) || reason.message === "root_not_found") reason = error;
      }
    }
  }
  signal.throwIfAborted();
  throw reason instanceof Error ? reason : new Error("source_repository_unavailable");
}

function sourceIssue(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (code === "source_default_branch_unavailable")
    return "A Computer has the repository, but its locally known default branch is unavailable.";
  if (code === "not_found") return "The source commit is unavailable on this Computer.";
  if (code === "limit_exceeded") return "The source comparison exceeds the size limit.";
  return "None of your online Computers has an available checkout of this repository.";
}

export function useSourceComparison(access: Access, version: ExplainerVersion, offline: boolean) {
  const { transport, accountId, lease } = access;
  const hasSources = Boolean(version.origin?.repository?.sourceFiles?.length);
  const active = !offline && !!transport && !!accountId && !!lease && canUseWebLease(lease);
  const local = useLocalClient();
  const directory = useFollowUpComputers(active && hasSources);
  const result = useQuery({
    queryKey: queryKeys.service(
      access.origin ?? "",
      "explainer-source-comparison",
      accountId ?? "",
      version.id,
      version.version,
      hasSources ? (local?.target.environmentId ?? "") : "no-sources",
      ...(hasSources
        ? directory.computers
            .filter(({ online }) => online)
            .map(({ id }) => id)
            .sort()
        : []),
    ),
    enabled: active,
    retry: false,
    networkMode: "always",
    staleTime: FRESH_MS,
    refetchInterval: FRESH_MS,
    queryFn: async ({ signal }): Promise<CompareResult> => {
      if (!transport || !lease || !accountId || !canUseWebLease(lease))
        return {
          comparison: undefined,
          checkedAt: undefined,
          checkedCommit: undefined,
          issue: undefined,
        };
      const scope = { origin: transport.origin, accountId };
      const url = new URL(requestPath(version), transport.origin);
      const compareSignal = AbortSignal.any([signal, lease.signal, AbortSignal.timeout(24_000)]);
      let cached = version.sourceComparison;
      let checkedAt = version.checkedAt;
      let checkedCommit = version.checkedCommit;
      try {
        const response = await transport.fetch(new Request(url, { signal: compareSignal }));
        if (response.ok) {
          const parsed = explainerSourceComparisonResponseSchema.parse(await response.json());
          cached = parsed.comparison ?? cached;
          checkedAt = parsed.checkedAt ?? checkedAt;
          checkedCommit = parsed.checkedCommit ?? checkedCommit;
        }
      } catch {
        compareSignal.throwIfAborted();
        // The owner can still compare committed files using the Computer.
      }
      if (!hasSources) {
        return { comparison: undefined, checkedAt, checkedCommit, issue: undefined };
      }
      try {
        const repository = version.origin?.repository;
        if (!repository) throw new Error("source_repository_unavailable");
        const comparedAt = Date.now();
        const comparison = await tryComputers(
          access,
          local,
          directory,
          version,
          async (client) => {
            const data = await attemptOnComputer(
              client,
              COMPARE_SOURCES_PATH,
              { origin: version.origin },
              compareSignal,
            );
            return explainerSourceComparisonSchema.parse({
              ...(typeof data === "object" && data !== null ? data : {}),
              baselineCommit: repository.commit,
              comparedAt,
            });
          },
          compareSignal,
        );
        const saved = await transport
          .fetch(
            new Request(url, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(comparison),
              signal: compareSignal,
            }),
          )
          .catch(() => undefined);
        if (saved?.status === 401 || saved?.status === 404)
          return {
            comparison: undefined,
            checkedAt: undefined,
            checkedCommit: undefined,
            issue: undefined,
          };
        const savedBody = saved?.ok
          ? explainerSourceComparisonResponseSchema.parse(await saved.json())
          : undefined;
        const newest = savedBody?.comparison ?? comparison;
        checkedAt = savedBody?.checkedAt ?? checkedAt;
        checkedCommit = savedBody?.checkedCommit ?? checkedCommit;
        compareSignal.throwIfAborted();
        await withWebSnapshotLock(scope.origin, async () => {
          if (!compareSignal.aborted && canUseWebLease(lease))
            await updateCachedSourceComparison(scope, version, newest);
        }).catch(() => undefined);
        return { comparison: newest, checkedAt, checkedCommit, issue: undefined };
      } catch (error) {
        signal.throwIfAborted();
        lease.signal.throwIfAborted();
        return { comparison: cached, checkedAt, checkedCommit, issue: sourceIssue(error) };
      }
    },
  });

  async function loadDiff(
    path: string,
    comparison: ExplainerSourceComparison,
    signal: AbortSignal,
  ): Promise<Diff> {
    if (!active || !lease) throw new Error("source_unavailable");
    const requestSignal = AbortSignal.any([lease.signal, signal, AbortSignal.timeout(24_000)]);
    return tryComputers(
      access,
      local,
      directory,
      version,
      async (client) => {
        const value = await attemptOnComputer(
          client,
          READ_SOURCE_DIFF_PATH,
          {
            origin: version.origin,
            targetCommit: comparison.targetCommit,
            path,
          },
          requestSignal,
        );
        return diffSchema.parse(value);
      },
      requestSignal,
    );
  }

  const comparison = result.data?.comparison ?? version.sourceComparison;
  const checkedAt = result.data?.checkedAt ?? version.checkedAt;
  const checkedCommit = result.data?.checkedCommit ?? version.checkedCommit;
  return {
    comparison,
    checkedAt,
    checkedCommit,
    issue: offline
      ? comparison
        ? "Your last comparison is available while offline."
        : "No Computer is available while offline."
      : result.data?.issue,
    pending: result.isFetching && !result.data,
    loadDiff,
  };
}
