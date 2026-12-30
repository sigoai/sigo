import { proposalLines, proposalStates } from "@sigo/bots/proposal-fixtures";
import { createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";

import { BotProposalLine } from "../../features/bots/bot-proposal-in-chat.tsx";
import { BotProposalCard } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const router = createRouter({ routeTree: createRootRoute() });
const plans = [
  {
    codingPlan: "claude-code",
    displayName: "Claude Code",
    readiness: { state: "ready", fix: null, checkedAt: 1 },
  },
  {
    codingPlan: "codex",
    displayName: "Codex",
    readiness: { state: "ready", fix: null, checkedAt: 1 },
  },
] as const;
const noop = () => undefined;

function proposal(state: keyof typeof proposalStates, bare: boolean) {
  return (
    <GalleryState
      key={state}
      title={bare ? "In the conversation" : "Bot proposal"}
      code={`platform=desk state=${state} bare=${bare}`}
    >
      <div className="w-full max-w-170">
        <BotProposalCard
          place={bare ? "bottom" : "chat"}
          proposal={proposalStates[state]}
          botName="Iris"
          computer="MacBook Pro"
          plans={state === "noModel" ? [] : plans}
          pending={state === "creating"}
          offline={state === "offline"}
          problem={
            state === "failed"
              ? "Nova was not created, and nothing was changed. The disk of MacBook Pro is full."
              : undefined
          }
          onAnswer={noop}
        />
      </div>
    </GalleryState>
  );
}

function BotProposalGallery() {
  return (
    <div className="flex flex-col gap-6">
      {(Object.keys(proposalStates) as (keyof typeof proposalStates)[]).map((state) =>
        proposal(state, false),
      )}
      <RouterContextProvider router={router}>
        {Object.entries(proposalLines).map(([state, card]) => (
          <GalleryState key={state} title="Result" code={`platform=desk state=${state} bare=false`}>
            <div className="w-full max-w-170">
              <BotProposalLine card={card} device="This computer" environmentId="env_local" />
            </div>
          </GalleryState>
        ))}
      </RouterContextProvider>
      {(["open", "longText", "models", "failed"] as const).map((state) => proposal(state, true))}
    </div>
  );
}

export const botProposalEntries = {
  "bot-proposal-card": { covers: [BotProposalCard], render: BotProposalGallery },
} satisfies GalleryGroup;
