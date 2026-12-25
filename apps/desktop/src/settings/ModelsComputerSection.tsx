import { Text } from "nsh";

import {
  openLink,
  ProviderMark,
  SettingsButton,
  SettingsRow,
  SettingsSection,
} from "../ui/index.ts";
import { botsUsing, credentialTrouble, joinNames } from "./model-usage.ts";
import {
  getProviderMeta,
  type ModelCredentialSummaryData,
  type ModelsComputerOverviewEntry,
} from "./models-types.ts";

export interface ModelsComputerSectionProps {
  readonly entry: ModelsComputerOverviewEntry;
  readonly botNameById: ReadonlyMap<string, string>;
  readonly onSignInCodingPlan: (codingPlan: string) => void;
  readonly onOpenCredential: (
    credential: ModelCredentialSummaryData,
    step: "manage" | "replace",
  ) => void;
}

/** What stopped, and who it stops. */
function describeTrouble(trouble: string, bots: readonly string[]): string {
  return bots.length > 0 ? `${trouble}. ${joinNames(bots)} can't answer` : trouble;
}

/** One computer's models. A working one is its name and its Bots; a broken one has its one fix. */
export function ModelsComputerSection(props: ModelsComputerSectionProps) {
  const entry = props.entry;
  const plans = entry.overview?.codingPlans.filter(({ state }) => state !== "not_found") ?? [];
  const credentials = entry.overview?.credentials ?? [];
  const bare = !entry.online
    ? "Offline"
    : !entry.overview
      ? "Couldn't load its models"
      : "Nothing yet";

  return (
    <SettingsSection
      testID={`desk-settings-models-computer-${entry.environmentId}`}
      title={entry.name}
    >
      {credentials.map((credential) => {
        const meta = getProviderMeta(credential.provider);
        const bots = botsUsing(
          entry.overview,
          props.botNameById,
          (slot) => slot.credentialId === credential.id,
        );
        const trouble = credentialTrouble(credential.status);
        const outOfCredit = credential.status === "out_of_credit";
        return (
          <SettingsRow
            testID={`desk-settings-models-cred-${credential.id}`}
            mark={<ProviderMark provider={credential.provider} />}
            title={meta.name}
            description={trouble ? describeTrouble(trouble, bots) : undefined}
            tone={outOfCredit ? "attention" : "danger"}
            value={trouble ? undefined : bots.join(", ")}
            {...(trouble ? {} : { chevron: "page" as const })}
            onPress={() => props.onOpenCredential(credential, "manage")}
          >
            {trouble && outOfCredit && meta.consoleUrl ? (
              <SettingsButton
                variant="fix"
                label="Add credit"
                onPress={() => void openLink(meta.consoleUrl)}
              />
            ) : trouble ? (
              <SettingsButton
                testID={`desk-settings-models-replace-${credential.id}`}
                variant="fix"
                label="Replace key"
                accessibilityLabel={`Replace ${meta.name} key`}
                onPress={() => props.onOpenCredential(credential, "replace")}
              />
            ) : null}
          </SettingsRow>
        );
      })}
      {plans.map(({ codingPlan, displayName, state }) => {
        const bots = botsUsing(entry.overview, props.botNameById, (s) => s.cliKind === codingPlan);
        const spent = state === "quota_exhausted";
        return (
          <SettingsRow
            testID={`desk-settings-models-plan-${codingPlan}`}
            mark={<ProviderMark provider={codingPlan} />}
            title={displayName}
            description={spent ? describeTrouble("Limit reached", bots) : undefined}
            tone="attention"
            value={state === "ready" ? bots.join(", ") : undefined}
          >
            {state === "sign_in_required" ? (
              <SettingsButton
                testID={`desk-settings-models-signin-${codingPlan}`}
                variant="fix"
                label="Sign in"
                accessibilityLabel={`Sign in to ${displayName}`}
                onPress={() => props.onSignInCodingPlan(codingPlan)}
              />
            ) : null}
          </SettingsRow>
        );
      })}
      {plans.length + credentials.length === 0 ? (
        <Text class="py-2.5 text-(--text-body) text-fg-subtle">{bare}</Text>
      ) : null}
    </SettingsSection>
  );
}
