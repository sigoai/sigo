import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  byokProviderIdSchema,
  getModelProvider,
  getModelProviderLabel,
} from "@sigo/model-access/contract";
import {
  botComputerName,
  readinessFixCopy,
  type ReadinessFixAction,
} from "@sigo/model-access/headless";

import { BottomNotice } from "../../ui/index.ts";
import { useModelAccessOverview } from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";

/**
 * What the Bot needs before it can answer (ModelNeededCard board, decisions 0122 and 0225). `Sign in` opens a terminal
 * on the Bot's computer that runs the agent's own login command; the other ways lead to a page or to the settings.
 */
export function BotModelFix({
  environmentId,
  botId,
  botName,
  runtime,
  readiness,
  onOpenModelSettings,
  onReplaceKey,
}: {
  readonly environmentId: string;
  /** Undefined for the first Bot, which does not exist yet. */
  readonly botId: string | undefined;
  readonly botName: string;
  readonly runtime: "local" | "cloud";
  readonly readiness: BotModelReadiness;
  readonly onOpenModelSettings: () => void;
  readonly onReplaceKey: (credentialId: string) => void;
}) {
  const signIn = useCodingPlanSignIn(environmentId);
  const { credentialId, fix } = readiness;
  const needsCredential = readiness.state === "credential_rejected" || fix?.kind === "add_credit";
  const overview = useModelAccessOverview(environmentId, botId, needsCredential);
  const credential = overview.data?.credentials.find(({ id }) => id === credentialId);
  const provider = byokProviderIdSchema.safeParse(credential?.provider);
  const billingUrl =
    fix?.kind === "add_credit"
      ? (fix.billingUrl ??
        (provider.success ? getModelProvider(provider.data).usageUrl : undefined))
      : undefined;
  const copy = readinessFixCopy(
    fix?.kind === "add_credit" && billingUrl !== undefined
      ? { ...readiness, fix: { ...fix, billingUrl } }
      : readiness,
    {
      botName,
      computerName: botComputerName(runtime),
      providerName: provider.success
        ? getModelProviderLabel(provider.data)
        : fix?.kind === "add_credit"
          ? fix.providerName
          : undefined,
    },
  );
  if (!copy) return null;

  function act({ href, kind }: ReadinessFixAction) {
    const page = href ?? (kind === "install_guide" && fix?.kind === "install" && fix.guideUrl);
    if (page) window.open(page, "_blank", "noopener,noreferrer");
    else if (kind === "sign_in" && fix?.kind === "sign_in") signIn.start(fix.codingPlan);
    else if (kind === "replace_key" && credentialId) onReplaceKey(credentialId);
    else onOpenModelSettings();
  }

  return (
    <BottomNotice
      data-slot="bot-model-fix-card"
      title={copy.title}
      text={copy.body}
      actions={copy.actions.map((action) => ({
        label: action.label,
        second: !action.primary,
        // A second press would open a second sign-in terminal.
        disabled: action.kind === "sign_in" && signIn.pending,
        run: () => act(action),
      }))}
    />
  );
}
