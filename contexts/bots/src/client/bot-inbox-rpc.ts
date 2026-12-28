import {
  BotsService,
  TasksService,
  LocalTaskWait as ProtoLocalTaskWait,
  type BotInboxChange as ProtoBotInboxChange,
  type DaemonRpcClient,
  type GetBotInboxResponse,
  type LocalTaskInbox as ProtoLocalTaskInbox,
  type UpdateBotPolicyResponse as ProtoUpdateBotPolicyResponse,
} from "@sigo/daemon-protocol";

import type {
  BotInboxResponse,
  LocalTaskInboxEntry,
  LocalTaskWait,
  UpdateBotPolicyRequest,
  UpdateBotPolicyResponse,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeBotSummary } from "./bots-codec.ts";

export function decodeUpdateBotPolicyResponse(
  proto: ProtoUpdateBotPolicyResponse,
): UpdateBotPolicyResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
  };
}

const WAITS: ReadonlyMap<ProtoLocalTaskWait, LocalTaskWait> = new Map([
  [ProtoLocalTaskWait.REVIEW, "review"],
  [ProtoLocalTaskWait.FAILURE, "failure"],
  [ProtoLocalTaskWait.KEPT_WORKTREE, "kept_worktree"],
  [ProtoLocalTaskWait.QUESTION, "question"],
  [ProtoLocalTaskWait.GUARDRAIL, "guardrail"],
]);

/** Leaves out what a newer Host daemon asks and this client has no card for. */
function decodeLocalTasks(proto: ProtoLocalTaskInbox): LocalTaskInboxEntry[] {
  return proto.entries.flatMap(({ taskId, botId, title, waitsFor, since }) => {
    const wait = WAITS.get(waitsFor);
    return wait ? [{ taskId, botId, title, waitsFor: wait, since }] : [];
  });
}

export function decodeGetBotInboxResponse(proto: GetBotInboxResponse): BotInboxResponse {
  return {
    environmentId: proto.environmentId,
    revision: proto.revision,
    localTasks: proto.localTasks ? decodeLocalTasks(proto.localTasks) : [],
  };
}

/** Every Local Task that waits, or `undefined` when an event of a `StreamBots` subscription did not change that. */
export function decodeBotInboxChange(
  proto: ProtoBotInboxChange,
): readonly LocalTaskInboxEntry[] | undefined {
  return proto.localTasks && decodeLocalTasks(proto.localTasks);
}

export async function updateBotPolicy(
  rpc: DaemonRpcClient,
  request: UpdateBotPolicyRequest,
  signal?: AbortSignal,
): Promise<UpdateBotPolicyResponse> {
  const reply = await rpc.unary(
    BotsService.method.updateBotPolicy,
    {
      botId: request.botId,
      autonomyLevel: request.autonomyLevel ?? "",
      hasGuardrails: request.guardrails !== undefined,
      guardrails: (request.guardrails ?? []).map((rule) => ({
        id: rule.id,
        label: rule.label,
        description: rule.description,
        enabled: rule.enabled,
        nonDelegable: rule.nonDelegable,
        pattern: rule.pattern ?? "",
      })),
    },
    signal && { signal },
  );
  return decodeUpdateBotPolicyResponse(reply);
}

export async function listBotInbox(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<BotInboxResponse> {
  const reply = await rpc.unary(TasksService.method.getBotInbox, {}, signal && { signal });
  return decodeGetBotInboxResponse(reply);
}
