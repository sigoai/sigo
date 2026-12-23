import {
  type AgentAvailabilityVm,
  type InboxTargetVm,
  type OperationApprovalSliceVm,
  SigoInbox,
  SigoLayout,
  SigoShell,
} from "sigo-native";

import {
  ASK_FOR_ANOTHER_REQUEST,
  DECISION_NOT_CONFIRMED,
  type OperationApprovalDecision,
} from "../inbox/index.ts";
import { isInFront, spaceIntent, type SpaceRef } from "../shell/space-ref.ts";
import { nativeSidebarActions } from "../sidebar/sidebar-actions.ts";
import type { AgentPreset } from "./agent-presets.ts";
import { type HomeAnswer, type HomeCard, type HomeCardSource, targetOf } from "./home-stack.ts";
import { ANSWERED_ELSEWHERE, type HomeSendResult, REQUEST_EXPIRED } from "./home-store.ts";

export interface HomeStartRequest {
  readonly agent: AgentPreset;
  readonly space: SpaceRef;
  /** The Space is not the one in front, so it must be gone to first. */
  readonly elsewhere: boolean;
  readonly text: string;
}

export interface HomeActions {
  readonly send: (card: HomeCard, answer: HomeAnswer) => Promise<HomeSendResult>;
  readonly start: (request: HomeStartRequest) => Promise<void>;
  readonly openTarget: (target: InboxTargetVm) => void;
  readonly open: (source: HomeCardSource) => void;
  readonly availability: () => Promise<AgentAvailabilityVm>;
  readonly choosePaths: () => Promise<readonly string[]>;
}

const SENT: HomeSendResult = { status: "sent" };
const over = (text: string): HomeSendResult => ({ status: "over", text });
const ELSEWHERE = over(ANSWERED_ELSEWHERE);
const problem = (text: string): HomeSendResult => ({ status: "problem", text });

/** Says what became of a reply, in the words of the Host. Only `Sent` pressed a key. */
function replyResult(status: string): HomeSendResult {
  switch (status) {
    case "Sent":
      return SENT;
    case "Handled":
    case "Superseded":
      return ELSEWHERE;
    case "TerminalUnavailable":
      return problem("Not sent. The terminal did not reply.");
    case "Unverifiable":
      return problem("Not sent. Open it to answer in the terminal.");
    default:
      return problem("This may not have arrived. Open it to check before you answer again.");
  }
}

/**
 * What a decision came to, from the state the Host reports. The first decision counts, so the
 * state can be the opposite of the one given here.
 */
export function decisionResult(state: string, decision: OperationApprovalDecision): HomeSendResult {
  switch (state) {
    case "approved":
    case "executing":
      return decision === "approve" ? SENT : ELSEWHERE;
    case "declined":
      return decision === "decline" ? SENT : ELSEWHERE;
    case "expired":
      return over(REQUEST_EXPIRED);
    case "unavailable":
      return over(`Unavailable. ${ASK_FOR_ANOTHER_REQUEST}`);
    default:
      return problem(DECISION_NOT_CONFIRMED);
  }
}

async function decide(
  { environmentId, id }: OperationApprovalSliceVm,
  decision: OperationApprovalDecision,
): Promise<HomeSendResult> {
  try {
    const state = await SigoInbox.decideOperationApproval(environmentId, id, decision);
    return decisionResult(state, decision);
  } catch {
    // It may have arrived before the connection was lost, so nothing sends it again.
    return problem(DECISION_NOT_CONFIRMED);
  }
}

async function deliver({ source }: HomeCard, { send }: HomeAnswer): Promise<HomeSendResult> {
  if (send.kind === "keys") {
    if (source.kind !== "agent" || !source.entry.request) return ELSEWHERE;
    const { coreId, terminalId, createdAt, turn, blockedAt } = source.entry.request;
    return replyResult(
      await SigoInbox.reply(
        coreId,
        terminalId,
        createdAt,
        turn,
        blockedAt,
        JSON.stringify(send.keys),
      ),
    );
  }
  if (source.kind === "operation") return decide(source.approval, send.decision);
  if (source.kind !== "device") return ELSEWHERE;
  const { environmentId, deviceId, code, expiresAtMs } = source.request;
  return (await SigoInbox.approveDevice(environmentId, deviceId, code, expiresAtMs))
    ? SENT
    : problem("Could not approve. Check the device and match the latest code.");
}

/** What Home does, through the native controllers. */
export const nativeHomeActions: HomeActions = {
  send: (card, answer) =>
    deliver(card, answer).catch(() => problem("Not sent. This computer did not reply.")),
  start: async ({ agent, space, elsewhere, text }) => {
    if (elsewhere) {
      const layout = await SigoLayout.dispatch(
        JSON.stringify({ type: "selectSpace", ...spaceIntent(space) }),
      );
      if (!isInFront(layout, space)) {
        throw new Error("The Space did not open.");
      }
    }
    await SigoLayout.dispatch(
      JSON.stringify({
        type: "createAgentTab",
        spaceId: space.spaceId,
        preset: agent.preset,
        prompt: text,
      }),
    );
  },
  openTarget: nativeSidebarActions.openTarget,
  open: (source) => {
    const target = targetOf(source);
    if (target) nativeSidebarActions.openTarget(target);
    else nativeSidebarActions.openSettings("devices");
  },
  availability: () => SigoLayout.agentAvailability(),
  choosePaths: () => SigoShell.choosePaths(),
};
