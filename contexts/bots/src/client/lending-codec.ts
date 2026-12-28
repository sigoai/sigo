import {
  AgentPermissionMode as ProtoMode,
  CannotLendReason as ProtoReason,
  LendProposalState,
  RequirementsGiving as ProtoGiving,
  type CheckLendableResponse,
  type LendProposal as ProtoProposal,
  type LentTerminalRef,
  type LentWork as ProtoLentWork,
} from "@sigo/daemon-protocol";

import { botAvatarSchema } from "../contract/core-schemas.ts";
import type {
  LendProposal,
  LentTerminal,
  LentWork,
  RequirementsGiving,
  TerminalLendable,
} from "../contract/lending.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";

const GIVING: ReadonlyMap<ProtoGiving, RequirementsGiving> = new Map([
  [ProtoGiving.DRAFTING, "drafting"],
  [ProtoGiving.WAITS_FOR_AGENT, "waits_for_agent"],
  [ProtoGiving.WAITS_FOR_FIELD, "waits_for_field"],
  [ProtoGiving.GIVEN, "given"],
]);

const MODES: ReadonlyMap<ProtoMode, TerminalLendable["permissionMode"]> = new Map([
  [ProtoMode.ASKS, "asks"],
  [ProtoMode.MAY_ACT_WITHOUT_ASKING, "mayActWithoutAsking"],
  [ProtoMode.DOES_NOT_ASK, "doesNotAsk"],
]);

const REASONS: ReadonlyMap<ProtoReason, NonNullable<TerminalLendable["reason"]>> = new Map([
  [ProtoReason.NO_CONVERSATION, "noConversation"],
  [ProtoReason.CONVERSATION_UNKNOWN, "conversationUnknown"],
  [ProtoReason.AGENT_TOO_NEW, "agentTooNew"],
  [ProtoReason.REMOTE_MACHINE, "remoteMachine"],
  [ProtoReason.NO_BOT_HERE, "noBotHere"],
  [ProtoReason.ALREADY_LENT, "alreadyLent"],
  [ProtoReason.STARTED_BY_BOT, "startedByBot"],
  [ProtoReason.NO_AGENT, "noAgent"],
]);

function terminalOf(proto: LentTerminalRef | undefined): LentTerminal {
  if (!proto?.coreId || !proto.terminalId) throw new BotConversationError("invalid_response");
  return { coreId: proto.coreId, terminalId: proto.terminalId };
}

/** What this client does not know may be an agent that acts without asking. */
const modeOf = (mode: ProtoMode) => MODES.get(mode) ?? "unknown";

export function decodeLentWork(proto: ProtoLentWork): LentWork {
  const giving = GIVING.get(proto.giving);
  if (!giving) throw new BotConversationError("invalid_response");
  return {
    terminal: terminalOf(proto.terminal),
    terminalTitle: proto.terminalTitle,
    inUse: proto.inUse,
    lentAt: proto.lentAt,
    lentOn: proto.lentOn,
    giving,
    ...(proto.givenAt !== undefined && { givenAt: proto.givenAt }),
  };
}

export function decodeLendable(proto: CheckLendableResponse): TerminalLendable {
  const assignee = proto.loan?.assignee?.target;
  if (proto.loan && (assignee?.case !== "bot" || !assignee.value.id)) {
    throw new BotConversationError("invalid_response");
  }
  return {
    reason: proto.reason === undefined ? null : (REASONS.get(proto.reason) ?? "other"),
    agentName: proto.agentName,
    machineName: proto.machineName,
    permissionMode: modeOf(proto.permissionMode),
    bots: proto.bots.map(({ avatar, botId, modelReady, name }) => ({
      botId,
      name,
      modelReady,
      avatar: botAvatarSchema.parse({ seed: avatar?.seed, tone: avatar?.tone }),
    })),
    loan:
      proto.loan && assignee?.case === "bot"
        ? { botName: assignee.value.name, since: proto.loan.since, lentOn: proto.loan.lentOn }
        : null,
  };
}

/** Undefined for a proposal that has nothing to show. */
export function decodeProposal(proto: ProtoProposal): LendProposal | undefined {
  const lent = proto.state === LendProposalState.LENT;
  if (!lent && proto.state !== LendProposalState.OPEN) return undefined;
  return {
    id: proto.id,
    state: lent ? "lent" : "open",
    candidates: proto.candidates.map((candidate) => ({
      terminal: terminalOf(candidate.terminal),
      title: candidate.title,
      agentName: candidate.agentName,
      directory: candidate.directory,
      permissionMode: modeOf(candidate.permissionMode),
    })),
    remote: proto.remote.map(({ machineName, title }) => ({ machineName, title })),
    ...(proto.taskId && { taskId: proto.taskId }),
    createdAt: proto.createdAt,
  };
}
