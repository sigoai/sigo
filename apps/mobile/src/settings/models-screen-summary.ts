import {
  botIdsUsingCodingPlan,
  botIdsUsingCredential,
  getCredentialDisplayName,
  getModelProvider,
  type CliSubscriptionKind,
  type ModelAccessOverviewResponse,
} from "@sigo/model-access/contract";
import { formatBotNameListAnd, readinessLabel } from "@sigo/model-access/headless";

import type { ModelsProviderRowView } from "./models-screen-surface.tsx";

/** What pays for a coding plan's agent. */
const PLAN_NAME: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "Claude plan",
  codex: "ChatGPT plan",
  antigravity: "Google AI plan",
};

/** What stopped, and who it stops: `Key rejected. Iris can't answer.` */
function trouble(what: string, bots: readonly string[]): string {
  return bots.length > 0 ? `${what}. ${formatBotNameListAnd(bots)} can't answer.` : `${what}.`;
}

function usedBy(bots: readonly string[]): string {
  return `Used by ${bots.join(", ")}`;
}

/**
 * What Bots think with on one computer (board IOSModels). One that works says who uses it; one that does not says what
 * happened and who it stops, with the button that fixes it, and comes first.
 */
export function buildRowsForComputer({
  overview,
  botNameById,
}: {
  readonly overview: ModelAccessOverviewResponse | undefined;
  readonly botNameById: ReadonlyMap<string, string>;
}): readonly ModelsProviderRowView[] {
  if (!overview) return [];
  const nameOf = (id: string) => botNameById.get(id) ?? id;

  const plans = overview.codingPlans.flatMap((plan): ModelsProviderRowView[] => {
    const { state } = plan.readiness;
    if (state === "not_found") return [];
    const bots = botIdsUsingCodingPlan(overview.botModels, plan.codingPlan).map(nameOf);
    const paid = PLAN_NAME[plan.codingPlan];
    const signIn = state === "sign_in_required";
    const stopped = signIn && bots.length > 0;
    const broken = stopped || (state !== "ready" && !signIn);
    return [
      {
        id: `plan:${plan.codingPlan}`,
        kind: "coding_plan",
        name: plan.displayName,
        line: broken
          ? trouble(stopped ? "Signed out" : readinessLabel(plan.readiness), bots)
          : signIn
            ? `Sign in to use your ${paid}`
            : bots.length > 0
              ? usedBy(bots)
              : `Your ${paid}`,
        broken,
        // There is nothing to open behind a plan that works: its agent keeps it.
        opens: signIn,
        ...(stopped && { fix: { kind: "sign_in" } as const }),
        codingPlan: plan.codingPlan,
      },
    ];
  });

  const keys = overview.credentials.map((credential): ModelsProviderRowView => {
    const { usageUrl } = getModelProvider(credential.provider);
    const bots = botIdsUsingCredential(overview.botModels, credential.id).map(nameOf);
    const rejected = credential.status === "invalid_key";
    const spent = credential.status === "out_of_credit";
    return {
      id: `cred:${credential.id}`,
      kind: "api_key",
      name: getCredentialDisplayName(credential),
      line: rejected
        ? trouble("Key rejected", bots)
        : spent
          ? trouble("No credit left", bots)
          : bots.length > 0
            ? usedBy(bots)
            : "No Bot uses it yet",
      broken: rejected || spent,
      opens: true,
      ...(rejected && { fix: { kind: "replace_key" } as const }),
      ...(spent && usageUrl && { fix: { kind: "add_credit", url: usageUrl } as const }),
      credentialId: credential.id,
      providerId: credential.provider,
    };
  });

  return [...keys, ...plans].toSorted((a, b) => Number(b.broken) - Number(a.broken));
}
