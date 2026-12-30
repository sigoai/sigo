import { useState } from "react";

import {
  reviewFields,
  type ApprovalReview,
  type NewBotDecisionAnswer,
  type NewBotDecisionPayload,
} from "../contract.ts";

interface Plan {
  readonly codingPlan: string;
  readonly displayName: string;
  readonly readiness: { readonly state: string };
}

/** The shell supplies the model-access policy. An explicit choice survives a change in readiness. */
export function useNewBotProposal<T extends Plan>(
  proposal: NewBotDecisionPayload,
  plans: readonly T[],
  autoPick: (ready: readonly T[]) => T | undefined,
  setup: Readonly<Record<string, { readonly displayName: string }>>,
): {
  readonly review: ApprovalReview;
  readonly showFullText: () => void;
  readonly ready: readonly T[];
  readonly modelId: string | undefined;
  readonly modelName: string;
  readonly setChoice: (choice: string) => void;
  readonly answer: NewBotDecisionAnswer;
} {
  const [expanded, setExpanded] = useState(false);
  const [choice, setChoice] = useState<string>();
  const review = reviewFields([{ label: "Its job", value: proposal.responsibility }], expanded);
  const ready = plans.filter((plan) => plan.readiness.state === "ready");
  const wanted = choice ?? proposal.modelId;
  const selected = wanted ? ready.find((plan) => plan.codingPlan === wanted) : autoPick(ready);
  const modelId = wanted ?? selected?.codingPlan;
  const unavailable =
    plans.find((plan) => plan.codingPlan === wanted)?.displayName ??
    Object.entries(setup).find(([id]) => id === wanted)?.[1].displayName ??
    wanted;
  const modelName =
    selected?.displayName ?? (unavailable ? `${unavailable} unavailable` : "None is ready");
  const answer: NewBotDecisionAnswer = {
    decision: "create",
    ...(expanded && { fullTextOpened: true }),
    ...(modelId && { modelId }),
  };
  return {
    review,
    showFullText: () => setExpanded(true),
    ready,
    modelId,
    modelName,
    setChoice,
    answer,
  };
}
