import { newBotLine, type NewBotCard, type NewBotDecisionAnswer } from "@sigo/bots/contract";
import { autoPickedCodingPlan } from "@sigo/model-access/contract";
import { formatRoutineTrigger } from "@sigo/routines/headless";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";

import { BotAvatar, BotProposalCard } from "../../ui/index.ts";
import { useComputerFacts } from "../connectors/use-computer-facts.ts";
import { botLink } from "./bot-links.ts";
import { useModelAccessOverview } from "./model-access-api.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

interface Props {
  readonly card: NewBotCard;
  readonly environmentId: string;
  readonly botName: string;
  readonly device: string;
  readonly pending: boolean;
  readonly offline: boolean;
  readonly problem?: string | undefined;
  readonly onAnswer: (answer: NewBotDecisionAnswer) => void;
}

export function BotProposalInChat(props: Props) {
  const { card, environmentId, device } = props;
  const line = newBotLine(card, device, formatRoutineTrigger);
  if (!line) return <OpenProposal {...props} />;
  if (card.answer?.decision !== "created")
    return (
      <p className="m-0 text-body text-fg-subtle">
        {line.result} {line.note}
      </p>
    );
  return (
    <Link
      {...botLink(environmentId, card.answer.botId)}
      className="flex min-h-8 items-center gap-2 rounded-row text-body text-fg-subtle no-underline hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <BotAvatar {...card.payload.avatar} className="size-4.5 flex-none" />
      <span className="font-medium text-fg-muted">{line.result}</span>
      <span className="min-w-0 flex-1 wrap-anywhere">{line.note}</span>
      {card.answer.needsSignIn && (
        <span
          aria-label="Needs you"
          role="img"
          className="size-2 rounded-full bg-status-attention"
        />
      )}
      <ChevronRight aria-hidden="true" className="size-3 flex-none" />
    </Link>
  );
}

function OpenProposal({
  environmentId,
  card,
  botName,
  pending,
  offline,
  problem,
  onAnswer,
}: Props) {
  const { computerName } = useComputerFacts(environmentId);
  const { data, isError } = useModelAccessOverview(environmentId, undefined, !offline);
  useDiscoveryRefreshOnMount(environmentId);
  const plans = data?.codingPlans ?? [];
  const selected = card.payload.modelId
    ? plans.find(
        (plan) => plan.codingPlan === card.payload.modelId && plan.readiness.state === "ready",
      )
    : autoPickedCodingPlan(plans);
  return (
    <BotProposalCard
      proposal={card.payload}
      botName={botName}
      computer={computerName === "this computer" ? card.payload.computer : computerName}
      model={selected ? { id: selected.codingPlan, name: selected.displayName } : null}
      pending={pending}
      offline={offline}
      problem={
        problem ??
        (isError ? "Could not check models. Check the computer and try again." : undefined)
      }
      onAnswer={onAnswer}
    />
  );
}
