import {
  getProviderMeta,
  type ModelAccessOverviewData,
  type ModelCredentialSummaryData,
  type ModelSlotTargetData,
} from "./models-types.ts";

/** Names of the Bots whose own or Routine model matches. */
export function botsUsing(
  overview: ModelAccessOverviewData | undefined,
  names: ReadonlyMap<string, string>,
  uses: (slot: ModelSlotTargetData) => boolean,
): readonly string[] {
  return (overview?.botModels ?? [])
    .filter(({ brain, routineCheap }) =>
      [brain, routineCheap].some((slot) => slot !== null && uses(slot)),
    )
    .map(({ botId }) => names.get(botId) ?? botId);
}

/** "Iris and Atlas", in the order given. */
export function joinNames(names: readonly string[]): string {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

export function credentialTrouble(status: string): string | undefined {
  if (status === "invalid_key" || status === "rejected") return "Key rejected";
  return status === "out_of_credit" ? "Out of credit" : undefined;
}

export interface ReplacementModel {
  readonly id: string;
  readonly label: string;
  readonly target: ModelSlotTargetData;
}

/** Who runs each coding plan's agent, as the computer names it (`brainAdapterForCliKind`). */
const PLAN_ADAPTERS: Readonly<Record<string, string>> = {
  "claude-code": "claude-agent-sdk",
  codex: "codex-app-server",
  antigravity: "antigravity-acp",
};

/** What Bots can switch to when their key goes away. The computer refuses to leave them with none. */
export function replacementModels(
  overview: ModelAccessOverviewData | undefined,
  leaving: ModelCredentialSummaryData,
): readonly ReplacementModel[] {
  if (!overview) return [];
  const plans = overview.codingPlans.flatMap(({ codingPlan, displayName, state }) => {
    const provider = PLAN_ADAPTERS[codingPlan];
    if (!provider || state !== "ready") return [];
    return [
      {
        id: codingPlan,
        label: displayName,
        target: {
          mode: "subscription_cli",
          provider,
          modelId: "default",
          credentialId: "",
          cliKind: codingPlan,
          effort: "",
        },
      },
    ];
  });
  const keys = overview.credentials.flatMap((credential) => {
    const { id, provider, mode, status } = credential;
    if (id === leaving.id || credentialTrouble(status)) return [];
    const inUse = overview.botModels.find(({ brain }) => brain?.credentialId === id)?.brain;
    const modelId =
      inUse?.modelId || (provider === "custom" ? "" : getProviderMeta(provider).defaultModel);
    if (!modelId) return [];
    return [
      {
        id,
        label: getProviderMeta(provider).name,
        target: { mode, provider, modelId, credentialId: id, cliKind: "", effort: "" },
      },
    ];
  });
  return [...plans, ...keys];
}
