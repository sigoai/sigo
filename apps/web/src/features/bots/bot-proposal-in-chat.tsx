import { newBotLine, type NewBotCard, type NewBotDecisionAnswer } from "@sigo/bots/contract";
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
  if (props.card.status === "pending") return <OpenProposal {...props} />;
  return <BotProposalLine {...props} />;
}

export function BotProposalLine({
  card,
  environmentId,
  device,
}: Pick<Props, "card" | "environmentId" | "device">) {
  const line = newBotLine(card, device, formatRoutineTrigger);
  if (!line) return null;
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
          className="size-2 rounded-capsule bg-status-attention"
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
  const models = useModelAccessOverview(environmentId, undefined, !offline);
  useDiscoveryRefreshOnMount(environmentId);
  return (
    <BotProposalCard
      proposal={card.payload}
      botName={botName}
      computer={computerName === "this computer" ? card.payload.computer : computerName}
      key={card.id}
      plans={models.data?.codingPlans ?? []}
      checking={!offline && (models.isPending || (models.isError && models.isFetching))}
      pending={pending}
      offline={offline}
      problem={
        problem ??
        (models.isError ? "Could not check models. Check the computer and try again." : undefined)
      }
      onAnswer={(answer) => {
        if (models.isError && answer.decision === "create") {
          void models.refetch();
          return;
        }
        onAnswer(answer);
      }}
    />
  );
}
