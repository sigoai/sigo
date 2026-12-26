// What an agent asks and what its Bot answered (BotDecisionCard board, `kind` agent*).
import type { AgentRequestView } from "@sigo/bots/contract";

import { AgentRequestCard, DelegatedAnswers, type DecisionCardPlace } from "../../../ui/index.ts";
import {
  answered,
  CORRECTED,
  DELEGATED,
  LONG_COMMAND,
  REQUEST_STATES,
  REQUESTS,
} from "../agent-request-fixtures.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const CHAT: DecisionCardPlace = { kind: "chat", onOpenTerminal: noop };
const HOME: DecisionCardPlace = {
  kind: "home",
  bot: { name: "Iris", avatar: { seed: 1, tone: 1 } },
  computer: { kind: "cloud" },
  onOpenChat: noop,
  onLater: noop,
};

function asks(
  kind: keyof typeof REQUESTS,
  state: string,
  part: Partial<AgentRequestView> = {},
  place = CHAT,
) {
  return {
    label: `platform=ios, kind=${kind}, state=${state}`,
    render: () => (
      <AgentRequestCard request={{ ...REQUESTS[kind], ...part }} place={place} onAnswer={noop} />
    ),
  };
}

const CHOSEN = {
  agentQuestion: "Only Safari",
  agentPermission: "Yes",
  agentGuardrail: "Approved",
} as const;

export const agentRequestGalleryEntries: readonly GalleryEntry[] = [
  {
    component: "AgentRequestCard",
    states: [
      asks("agentQuestion", "open"),
      asks("agentSeveral", "first"),
      asks("agentPermission", "open"),
      asks("agentGuardrail", "open"),
      asks("agentTerminal", "open"),
      asks("agentGuardrail", "longText", { command: LONG_COMMAND }),
      ...(["agentQuestion", "agentPermission", "agentGuardrail"] as const).flatMap((kind) => [
        asks(kind, "notSent", { state: REQUEST_STATES.notSent }),
        asks(kind, "offline", { state: REQUEST_STATES.offline }),
        asks(kind, "resolved", { state: answered(CHOSEN[kind]) }),
        asks(kind, "resolvedElsewhere", { state: answered(CHOSEN[kind], true) }),
        asks(kind, "stale", { state: REQUEST_STATES.stale }),
      ]),
      asks("agentQuestion", "home", {}, HOME),
      asks("agentGuardrail", "home", {}, HOME),
    ],
  },
  {
    component: "DelegatedAnswers",
    states: [
      {
        label: "platform=ios, kind=agentAnswers, state=open",
        render: () => <DelegatedAnswers answers={DELEGATED} botName="Iris" onCorrect={noop} />,
      },
      {
        label: "platform=ios, kind=agentAnswers, state=note",
        render: () => <DelegatedAnswers answers={CORRECTED} botName="Iris" onCorrect={noop} />,
      },
    ],
  },
];
