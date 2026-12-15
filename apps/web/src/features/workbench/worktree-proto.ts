import {
  createDaemonRpcClient,
  createProto,
  ScratchFileTargetSchema,
  ScratchSpaceTargetSchema,
  ScratchTerminalRefSchema,
  ScratchTerminalTargetSchema,
  WorktreeBranchChoiceSchema,
  WorktreeBranchPlanSchema,
  WorktreeOpenChoiceSchema,
  WorktreeService,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import {
  WORKTREE_CATALOG_PATH,
  WORKTREE_ENTER_PATH,
  worktreeCatalogRequestSchema,
  worktreeEnterRequestSchema,
} from "@sigo/environment/contract";
import {
  AGENT_AVAILABILITY_PATH,
  agentAvailabilityTargetSchema,
  type WorktreeReceipt,
} from "@sigo/layout/contract";
import {
  AGENT_LIMITS_PATH,
  agentLimitsRequestSchema,
  type AgentLimitsResponse,
} from "@sigo/model-access/contract";
import type { ChannelRead } from "@sigo/relay/channel-client";
import type { Session } from "@sigo/secure-channel";
import {
  SCRATCH_REMOVE_PATH,
  SCRATCH_SUMMON_PATH,
  scratchReferenceRequestSchema,
  scratchSummonRequestSchema,
  type ScratchRemoveReceipt,
  type ScratchSummonReceipt,
} from "@sigo/terminals/contract";

import {
  decodeAgentAvailability,
  decodeAgentLimitEntry,
  decodeVersionedSnapshot,
  decodeWorktreeCatalog,
  encodeBranchPlanKind,
  isAgentLimitAgent,
  mapWorktreeRpcError,
  type ProtoWorktreeHttpReply,
} from "./worktree-proto-codec.ts";

export { mapWorktreeRpcError, type ProtoWorktreeHttpReply } from "./worktree-proto-codec.ts";

export const PROTO_WORKTREE_PATHS: ReadonlySet<string> = new Set([
  WORKTREE_CATALOG_PATH,
  WORKTREE_ENTER_PATH,
  AGENT_AVAILABILITY_PATH,
  AGENT_LIMITS_PATH,
  SCRATCH_SUMMON_PATH,
  SCRATCH_REMOVE_PATH,
]);

export function isProtoWorktreePath(path: string): boolean {
  return PROTO_WORKTREE_PATHS.has(path);
}

/** Dispatch a SIGO-843 Worktree/Scratch/Agent-Availability/Agent-Limits route over `DaemonRpcClient`. */
export async function callProtoWorktreeRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ProtoWorktreeHttpReply | undefined> {
  if (!isProtoWorktreePath(path)) return undefined;
  const deadlineMs =
    path === WORKTREE_ENTER_PATH ? 90_000 : path === AGENT_LIMITS_PATH ? 40_000 : 15_000;
  const opts = { ...(signal && { signal }), deadlineMs };

  try {
    switch (path) {
      case WORKTREE_CATALOG_PATH: {
        const parsed = worktreeCatalogRequestSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          WorktreeService.method.getWorktreeCatalog,
          {
            coreId: parsed.data.coreId,
            spaceId: parsed.data.spaceId,
            ...(parsed.data.source && {
              source: {
                commonDir: parsed.data.source.commonDir,
                checkout: parsed.data.source.checkout,
              },
            }),
            ...(parsed.data.branch !== undefined && { branch: parsed.data.branch }),
          },
          opts,
        );
        return { status: 200, body: decodeWorktreeCatalog(reply) };
      }

      case WORKTREE_ENTER_PATH: {
        const parsed = worktreeEnterRequestSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const choice =
          parsed.data.choice.kind === "open"
            ? {
                case: "open" as const,
                value: createProto(WorktreeOpenChoiceSchema, { path: parsed.data.choice.path }),
              }
            : {
                case: "branch" as const,
                value: createProto(WorktreeBranchChoiceSchema, {
                  branch: parsed.data.choice.branch,
                  expected: createProto(WorktreeBranchPlanSchema, {
                    kind: encodeBranchPlanKind(parsed.data.choice.expected.kind),
                    path: parsed.data.choice.expected.path,
                  }),
                }),
              };
        const reply = await rpc.unary(
          WorktreeService.method.enterWorktree,
          {
            coreId: parsed.data.coreId,
            spaceId: parsed.data.spaceId,
            source: {
              commonDir: parsed.data.source.commonDir,
              checkout: parsed.data.source.checkout,
            },
            choice,
          },
          opts,
        );
        const receipt: WorktreeReceipt = {
          spaceId: reply.spaceId,
          checkout: reply.checkout,
          snapshot: decodeVersionedSnapshot(reply.snapshotVersion, reply.snapshotValueJson),
        };
        return { status: 200, body: receipt };
      }

      case AGENT_AVAILABILITY_PATH: {
        const parsed = agentAvailabilityTargetSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          WorktreeService.method.getAgentAvailability,
          { coreId: parsed.data.coreId },
          opts,
        );
        return { status: 200, body: decodeAgentAvailability(reply) };
      }

      case AGENT_LIMITS_PATH: {
        const parsed = agentLimitsRequestSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const reply = await rpc.unary(
          WorktreeService.method.getAgentLimits,
          {
            coreId: parsed.data.coreId,
            agents: parsed.data.agents ? [...parsed.data.agents] : [],
          },
          opts,
        );
        const limits: AgentLimitsResponse = {};
        for (const entry of reply.entries) {
          if (isAgentLimitAgent(entry.agent)) {
            limits[entry.agent] = decodeAgentLimitEntry(entry);
          }
        }
        return { status: 200, body: limits };
      }

      case SCRATCH_SUMMON_PATH: {
        const parsed = scratchSummonRequestSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        const target =
          "target" in parsed.data
            ? parsed.data.target
            : { kind: "terminal" as const, reference: parsed.data.reference };
        const protoTarget =
          target.kind === "terminal"
            ? {
                case: "terminal" as const,
                value: createProto(ScratchTerminalTargetSchema, {
                  reference: createProto(ScratchTerminalRefSchema, {
                    environmentId: target.reference.environmentId,
                    coreId: target.reference.coreId,
                    address: target.reference.address,
                  }),
                }),
              }
            : target.kind === "file"
              ? {
                  case: "file" as const,
                  value: createProto(ScratchFileTargetSchema, {
                    environmentId: target.environmentId,
                    coreId: target.coreId,
                    path: target.path,
                  }),
                }
              : {
                  case: "space" as const,
                  value: createProto(ScratchSpaceTargetSchema, {
                    environmentId: target.environmentId,
                    coreId: target.coreId,
                    spaceId: target.spaceId,
                  }),
                };
        const reply = await rpc.unary(
          WorktreeService.method.summonScratch,
          { target: protoTarget },
          opts,
        );
        if (!reply.reference) {
          return { status: 503, body: { error: "core_unavailable" } };
        }
        const receipt: ScratchSummonReceipt = {
          reference: {
            environmentId: reply.reference.environmentId,
            coreId: reply.reference.coreId,
            address: reply.reference.address,
          },
          root: reply.root,
          name: reply.name,
        };
        return { status: 200, body: receipt };
      }

      case SCRATCH_REMOVE_PATH: {
        const parsed = scratchReferenceRequestSchema.safeParse(body);
        if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
        await rpc.unary(
          WorktreeService.method.removeScratch,
          {
            reference: {
              environmentId: parsed.data.reference.environmentId,
              coreId: parsed.data.reference.coreId,
              address: parsed.data.reference.address,
            },
          },
          opts,
        );
        const receipt: ScratchRemoveReceipt = { removed: true };
        return { status: 200, body: receipt };
      }

      default:
        return undefined;
    }
  } catch (error) {
    return mapWorktreeRpcError(path, error);
  }
}

const encoder = new TextEncoder();

/**
 * Channel-worker adapter dispatching Worktree, Scratch, Agent availability, and local Agent limits
 * over an active mux `Session` (loopback, Desktop Unix port, or Relay Noise NK).
 */
export function openProtoWorktreeChannelRequest(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> | undefined {
  if (!isProtoWorktreePath(path)) return undefined;
  return (async () => {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const reply = (await callProtoWorktreeRoute(rpc, path, body, signal)) ?? {
        status: 404,
        body: { error: "not_found" },
      };
      const bytes = encoder.encode(JSON.stringify(reply.body ?? {}));
      return {
        head: {
          status: reply.status,
          headers: { "content-type": "application/json" },
        },
        body: {
          async *[Symbol.asyncIterator]() {
            yield bytes;
          },
        },
      };
    } finally {
      rpc.dispose();
    }
  })();
}
