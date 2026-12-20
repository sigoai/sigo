import { computed, Text, View } from "nsh";

import { Button, Icon, StatusBadgeDot } from "../ui/index.ts";
import {
  getProviderMeta,
  type ModelAccessOverviewData,
  type ModelCredentialBalanceData,
  type ModelCredentialSummaryData,
  type ModelsComputerOverviewEntry,
} from "./models-types.ts";

function formatCredentialStatus(
  cred: ModelCredentialSummaryData,
  balance?: ModelCredentialBalanceData,
): { readonly label: string; readonly tone: "done" | "attention" } {
  const last4 = cred.keyLast4 ? `••••${cred.keyLast4}` : "";
  if (cred.status === "invalid_key" || cred.status === "rejected") {
    return { label: `Key rejected · ${last4}`, tone: "attention" };
  }
  if (cred.status === "out_of_credit") {
    return { label: `Out of credit · ${last4}`, tone: "attention" };
  }
  const balancePart =
    balance?.status === "available" && balance.formatted ? ` · ${balance.formatted}` : "";
  return {
    label: `Working · ${last4}${balancePart}`,
    tone: "done",
  };
}

function formatPlanReadiness(state: string): {
  readonly label: string;
  readonly tone: "done" | "attention";
} {
  if (state === "ready") return { label: "Ready", tone: "done" };
  if (state === "sign_in_required") return { label: "Sign in required", tone: "attention" };
  if (state === "quota_exhausted") return { label: "Quota exhausted", tone: "attention" };
  return { label: state || "Needs attention", tone: "attention" };
}

function botNamesForCredential(
  overview: ModelAccessOverviewData | undefined,
  credentialId: string,
  botNameById: ReadonlyMap<string, string>,
): readonly string[] {
  if (!overview) return [];
  const names: string[] = [];
  for (const bm of overview.botModels) {
    if (bm.brain?.credentialId === credentialId || bm.routineCheap?.credentialId === credentialId) {
      names.push(botNameById.get(bm.botId) ?? bm.botId);
    }
  }
  return names;
}

function botNamesForCodingPlan(
  overview: ModelAccessOverviewData | undefined,
  codingPlan: string,
  botNameById: ReadonlyMap<string, string>,
): readonly string[] {
  if (!overview) return [];
  const names: string[] = [];
  for (const bm of overview.botModels) {
    if (bm.brain?.cliKind === codingPlan || bm.routineCheap?.cliKind === codingPlan) {
      names.push(botNameById.get(bm.botId) ?? bm.botId);
    }
  }
  return names;
}

export interface ModelsComputerSectionProps {
  readonly entry: ModelsComputerOverviewEntry;
  readonly botNameById: ReadonlyMap<string, string>;
  readonly onAddProvider: (entry: ModelsComputerOverviewEntry) => void;
  readonly onSignInCodingPlan: (environmentId: string, codingPlan: string) => void;
  readonly onManageCredential: (
    entry: ModelsComputerOverviewEntry,
    cred: ModelCredentialSummaryData,
    usedByNames: readonly string[],
    balanceFormatted?: string,
  ) => void;
  readonly onReplaceCredential: (
    entry: ModelsComputerOverviewEntry,
    cred: ModelCredentialSummaryData,
  ) => void;
}

export function ModelsComputerSection(props: ModelsComputerSectionProps) {
  const headerLabel = computed(() => {
    const entry = props.entry;
    return !entry.online
      ? `${entry.name} · offline`
      : entry.isLocal && entry.name !== "This computer"
        ? `This computer · ${entry.name}`
        : entry.name;
  });
  const visiblePlans = computed(
    () => props.entry.overview?.codingPlans.filter((cp) => cp.state !== "not_found") ?? [],
  );
  const creds = computed(() => props.entry.overview?.credentials ?? []);
  const isEmptyComputer = computed(() => visiblePlans().length === 0 && creds().length === 0);

  return (
    <View
      testID={`desk-settings-models-computer-${props.entry.environmentId}`}
      class="flex-col gap-2"
    >
      <View class="px-1 flex-row items-center justify-between gap-2">
        <Text class="text-(--text-body) font-semibold text-fg select-none">{headerLabel()}</Text>
        {() =>
          props.entry.online ? (
            <Button
              testID={`desk-settings-models-add-${props.entry.environmentId}`}
              variant="ghost"
              size="sm"
              icon="plus"
              label="Add provider"
              accessibilityLabel={`Add provider on ${props.entry.name}`}
              onPress={() => props.onAddProvider(props.entry)}
            />
          ) : null
        }
      </View>

      <View class="rounded-(--radius-card) bg-surface-card border border-line-hair flex-col overflow-hidden">
        {() =>
          !props.entry.online ? (
            <View class="px-3 py-3">
              <Text class="text-(--text-label) text-fg-muted select-none">
                Offline. Its providers show when it reconnects.
              </Text>
            </View>
          ) : isEmptyComputer() ? (
            <View class="px-3 py-3">
              <Text class="text-(--text-label) text-fg-muted select-none">
                Nothing connected yet. Coding plans appear here once their agent is installed.
              </Text>
            </View>
          ) : (
            <View class="flex-col">
              <Each of={visiblePlans()} key={(cp) => cp.codingPlan}>
                {(cpAccessor, idx) => {
                  const cp = cpAccessor();
                  const status = formatPlanReadiness(cp.state);
                  const used = botNamesForCodingPlan(
                    props.entry.overview,
                    cp.codingPlan,
                    props.botNameById,
                  );
                  return (
                    <View
                      testID={`desk-settings-models-plan-${cp.codingPlan}`}
                      class={`px-3 py-2.5 flex-row items-center justify-between gap-3 ${
                        idx() > 0 ? "border-t border-line-hair" : ""
                      }`}
                    >
                      <View class="flex-1 min-w-0 flex-col gap-0.5">
                        <View class="flex-row items-center gap-2">
                          <Text class="text-(--text-body) font-semibold text-fg select-none">
                            {cp.displayName}
                          </Text>
                          <StatusBadgeDot tone={status.tone} />
                        </View>
                        <Text class="text-(--text-label) text-fg-muted select-none">
                          {`Coding plan · ${status.label}${used.length > 0 ? ` · Used by ${used.join(", ")}` : ""}`}
                        </Text>
                      </View>
                      {cp.state === "sign_in_required" ? (
                        <Button
                          testID={`desk-settings-models-signin-${cp.codingPlan}`}
                          variant="secondary"
                          size="sm"
                          label="Sign in"
                          accessibilityLabel={`Sign in to ${cp.displayName}`}
                          onPress={() =>
                            props.onSignInCodingPlan(props.entry.environmentId, cp.codingPlan)
                          }
                        />
                      ) : null}
                    </View>
                  );
                }}
              </Each>

              <Each of={creds()} key={(c) => c.id}>
                {(credAccessor, idx) => {
                  const cred = credAccessor();
                  const meta = getProviderMeta(cred.provider);
                  const bal = props.entry.balances?.[cred.id];
                  const status = formatCredentialStatus(cred, bal);
                  const used = botNamesForCredential(
                    props.entry.overview,
                    cred.id,
                    props.botNameById,
                  );
                  const needsBorder = visiblePlans().length > 0 || idx() > 0;
                  return (
                    <View
                      testID={`desk-settings-models-cred-${cred.id}`}
                      role="button"
                      focusable
                      accessibilityLabel={`Manage ${meta.name}`}
                      class={`px-3 py-2.5 flex-row items-center justify-between gap-3 hover:bg-fill-regular cursor-default ${
                        needsBorder ? "border-t border-line-hair" : ""
                      }`}
                      onPress={() =>
                        props.onManageCredential(props.entry, cred, used, bal?.formatted)
                      }
                    >
                      <View class="flex-1 min-w-0 flex-col gap-0.5">
                        <View class="flex-row items-center gap-2">
                          <Text class="text-(--text-body) font-semibold text-fg select-none">
                            {meta.name}
                          </Text>
                          <StatusBadgeDot tone={status.tone} />
                        </View>
                        <Text class="text-(--text-label) text-fg-muted select-none">
                          {`API key · ${status.label}${used.length > 0 ? ` · Used by ${used.join(", ")}` : ""}`}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-2 shrink-0">
                        {cred.status === "invalid_key" || cred.status === "rejected" ? (
                          <Button
                            testID={`desk-settings-models-replace-${cred.id}`}
                            variant="secondary"
                            size="sm"
                            label="Replace key"
                            accessibilityLabel={`Replace ${meta.name} key`}
                            onPress={() => props.onReplaceCredential(props.entry, cred)}
                          />
                        ) : null}
                        <Icon name="chevron-right" size="sm" tone="muted" />
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          )
        }
      </View>
    </View>
  );
}
