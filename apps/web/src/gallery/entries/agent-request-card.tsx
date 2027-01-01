import type { AgentRequestView } from "@sigo/bots/contract";

import { AgentRequestCard, DelegatedAnswers, type DecisionCardPlace } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import {
  answered,
  CORRECTED,
  DELEGATED,
  LONG_COMMAND,
  REQUEST_STATES,
  REQUESTS,
} from "./agent-request-fixtures.ts";
import { BotDock } from "./bot-dock.tsx";
import { Pressed } from "./pressed.tsx";

// BotDecisionCard board, `kind` agent*. The code of each state names the axes of its board.

const noop = () => undefined;
const NEEDS_YOU: DecisionCardPlace = {
  kind: "needsYou",
  bot: { name: "Iris", avatar: { seed: 1, tone: 1 } },
  computer: { kind: "cloud" },
  onOpenChat: noop,
  onClose: noop,
};
const code = (kind: string, state: string) =>
  `platform=desk kind=${kind} state=${state} cause=none`;

/** It waits in the card at the bottom of the conversation; what was answered is a line in its text. */
function Request({
  request,
  step = 0,
  place,
}: {
  readonly request: AgentRequestView;
  /** The question that is shown. */
  readonly step?: number;
  readonly place?: DecisionCardPlace;
}) {
  const { state } = request.state;
  if (place || (state !== "open" && state !== "offline"))
    return <AgentRequestCard request={request} place={place ?? { kind: "chat" }} onAnswer={noop} />;
  // The last question of several takes no words, so the field stays with the Bot.
  const words = request.ask.kind === "questions" && request.ask.questions.at(step)?.ownWords;
  return (
    <BotDock placeholder={words ? "Or answer in your own words" : undefined}>
      <AgentRequestCard
        request={request}
        place={{ kind: "bottom", agent: "claude-code", onOpenTerminal: noop }}
        onAnswer={noop}
      />
    </BotDock>
  );
}

function AgentRequestGallery() {
  return (
    <div className="flex flex-col gap-6">
      {(["agentQuestion", "agentPermission", "agentGuardrail", "agentTerminal"] as const).map(
        (kind) => (
          <GalleryState key={kind} title="An agent asks" code={code(kind, "open")}>
            <Request request={REQUESTS[kind]} />
          </GalleryState>
        ),
      )}
      <GalleryState title="Several questions, the first">
        <Request request={REQUESTS.agentSeveral} />
      </GalleryState>
      <GalleryState title="Several questions, the last" code={code("agentSeveral", "open")}>
        <Pressed button="1Only Safari">
          <Request request={REQUESTS.agentSeveral} step={1} />
        </Pressed>
      </GalleryState>
      <GalleryState title="A long action" code={code("agentGuardrail", "longText")}>
        <Request request={{ ...REQUESTS.agentGuardrail, command: LONG_COMMAND }} />
      </GalleryState>
      <GalleryState title="A change to a file">
        <Request
          request={{
            ...REQUESTS.agentPermission,
            command: "",
            files: [
              {
                path: "package.json",
                added: 1,
                removed: 1,
                lines: ['-  "test": "vitest"', '+  "test": "vitest && playwright test"'],
              },
            ],
          }}
        />
      </GalleryState>
      <GalleryState title="A long action, from Needs you">
        <Request
          request={{ ...REQUESTS.agentGuardrail, command: LONG_COMMAND }}
          place={NEEDS_YOU}
        />
      </GalleryState>
      <GalleryState title="From Needs you">
        <Request request={REQUESTS.agentQuestion} place={NEEDS_YOU} />
      </GalleryState>
    </div>
  );
}

const WORDS = {
  agentQuestion: ["Answer in your own words\u2026", "Safari now. Chrome goes in a follow-up."],
  agentPermission: ["Decline with note\u2026", "Use the runner that is there."],
} as const;
const CHOSEN = {
  agentQuestion: "Only Safari",
  agentPermission: "Yes",
  agentGuardrail: "Approved",
} as const;

function AgentRequestAnswersGallery() {
  return (
    <div className="flex flex-col gap-6">
      {(["agentQuestion", "agentPermission"] as const).map((kind) => (
        <GalleryState key={kind} title="In your own words" code={code(kind, "note")}>
          <Pressed button={WORDS[kind][0]} text={WORDS[kind][1]}>
            <Request request={REQUESTS[kind]} place={NEEDS_YOU} />
          </Pressed>
        </GalleryState>
      ))}
      {(["agentQuestion", "agentPermission", "agentGuardrail"] as const).flatMap((kind) => {
        const states = {
          ...REQUEST_STATES,
          resolved: answered(CHOSEN[kind]),
          resolvedElsewhere: answered(CHOSEN[kind], true),
        };
        return (["notSent", "offline", "resolved", "resolvedElsewhere", "stale"] as const).map(
          (state) => (
            <GalleryState
              key={`${kind}-${state}`}
              title="Answered, or not"
              code={code(kind, state)}
            >
              <Request request={{ ...REQUESTS[kind], state: states[state] }} />
            </GalleryState>
          ),
        );
      })}
    </div>
  );
}

function DelegatedAnswersGallery() {
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="The last answer" code={code("agentAnswers", "open")}>
        <DelegatedAnswers answers={DELEGATED} botName="Iris" onCorrect={noop} />
      </GalleryState>
      <GalleryState title="All answers">
        <Pressed button="2 earlier answers">
          <DelegatedAnswers answers={DELEGATED} botName="Iris" onCorrect={noop} />
        </Pressed>
      </GalleryState>
      <GalleryState title="Correct it">
        <Pressed button={"Correct\u2026"} text="Use the runner that is there.">
          <DelegatedAnswers answers={DELEGATED} botName="Iris" onCorrect={noop} />
        </Pressed>
      </GalleryState>
      <GalleryState title="Corrected" code={code("agentAnswers", "note")}>
        <DelegatedAnswers answers={CORRECTED} botName="Iris" onCorrect={noop} />
      </GalleryState>
    </div>
  );
}

export const agentRequestEntries = {
  "agent-request-card": { covers: [AgentRequestCard], render: AgentRequestGallery },
  "agent-request-card-answers": { covers: [], render: AgentRequestAnswersGallery },
  "delegated-answers": { covers: [DelegatedAnswers], render: DelegatedAnswersGallery },
} satisfies GalleryGroup;
