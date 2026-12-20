import { type Accessor, computed, effect, signal, Text, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputersSnapshot,
  type SidebarBotsSliceVm,
  SigoModels,
} from "sigo-native";

import { parseJsonRecord } from "../platform/json-record.ts";
import { Button, Icon, toast } from "../ui/index.ts";
import { AddProviderInlinePanel } from "./AddProviderInlinePanel.tsx";
import {
  type AddProviderStep,
  type ModelAccessOverviewData,
  type ModelCredentialBalanceData,
  type ModelCredentialSummaryData,
  type ModelsComputerOverviewEntry,
  parseCredentialBalanceJson,
  parseOverviewJson,
} from "./models-types.ts";
import { ModelsComputerSection } from "./ModelsComputerSection.tsx";
import type { DesktopSettingsSection } from "./settings-sections.ts";

export interface ModelsSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly initialEntries?: Accessor<readonly ModelsComputerOverviewEntry[] | undefined>;
  readonly initialLoading?: Accessor<boolean>;
  readonly initialError?: Accessor<string>;
  readonly onLoadOverview?: (environmentId: string) => Promise<ModelAccessOverviewData>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
}

interface ActiveProviderFlow {
  readonly environmentId: string;
  readonly computerName: string;
  readonly step: AddProviderStep;
  readonly providerId?: string;
  readonly credential?: ModelCredentialSummaryData;
  readonly usedByNames?: readonly string[];
  readonly balanceFormatted?: string;
}

function createLoadCounter() {
  let current = 0;
  return {
    next() {
      current += 1;
      return current;
    },
    isCurrent(id: number) {
      return id === current;
    },
  };
}

/**
 * Native Settings -> `Models` page (`DeskModels.dc.html`, Decision 0132 & 0158, `DU-015`,
 * SIGO-1120).
 *
 * Groups connected coding plans, CLI agent detections, API key credentials (with on-demand
 * balances and quota windows) per Computer. All secondary flows (`Add provider`, `Replace key`,
 * `Custom endpoint`, `Manage`, `Disconnect`, and `Sign in`) expand inline in the right column
 * with zero stacked modals and zero `WKWebView` usage.
 */
export function ModelsSettingsPage(props: ModelsSettingsPageProps) {
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  const entries = signal<readonly ModelsComputerOverviewEntry[]>(props.initialEntries?.() ?? []);
  const loading = signal<boolean>(props.initialLoading?.() ?? false);
  const errorMessage = signal<string>(props.initialError?.() ?? "");
  const activeFlow = signal<ActiveProviderFlow | undefined>(undefined);
  const loadCounter = createLoadCounter();

  const botNameById = computed(() => {
    const map = new Map<string, string>();
    const slice = props.sidebarBots?.();
    if (!slice) return map;
    for (const bot of [...slice.activeBots, ...slice.pausedBots]) {
      map.set(bot.botId, bot.name);
    }
    return map;
  });

  async function loadAllOverviews() {
    if (!signedIn()) return;
    if (props.initialEntries?.() !== undefined) {
      entries.set(props.initialEntries() ?? []);
      loading.set(false);
      errorMessage.set("");
      return;
    }
    const gen = loadCounter.next();
    loading.set(true);
    errorMessage.set("");
    try {
      const computerList = props.computers?.().computers ?? [];
      const targets =
        computerList.length > 0
          ? computerList.map((c) => ({
              environmentId: c.environmentId,
              name: c.name,
              isLocal: c.isSelf,
              online: c.status === "online",
            }))
          : [{ environmentId: "local", name: "This computer", isLocal: true, online: true }];

      const loaded: ModelsComputerOverviewEntry[] = [];
      let anySuccess = false;
      for (const target of targets) {
        if (!target.online) {
          loaded.push({ ...target });
          continue;
        }
        try {
          const overview = props.onLoadOverview
            ? await props.onLoadOverview(target.environmentId)
            : parseOverviewJson(await SigoModels.getOverview(target.environmentId, ""));
          anySuccess = true;
          const balances: Record<string, ModelCredentialBalanceData> = {};
          for (const cred of overview.credentials) {
            try {
              const rawBal = await SigoModels.getCredentialBalance(target.environmentId, cred.id);
              const parsedBal = parseCredentialBalanceJson(rawBal);
              if (parsedBal?.status === "available") {
                balances[cred.id] = parsedBal;
              }
            } catch {
              // Balance lookup is optional per provider.
            }
          }
          loaded.push({ ...target, overview, balances });
        } catch {
          loaded.push({ ...target });
        }
      }
      if (!loadCounter.isCurrent(gen)) return;
      if (!anySuccess && targets.some((t) => t.online)) {
        errorMessage.set("Check that it is online, then try again.");
      } else {
        entries.set(loaded);
      }
    } catch (err) {
      if (!loadCounter.isCurrent(gen)) return;
      errorMessage.set(err instanceof Error ? err.message : "Could not load models.");
    } finally {
      if (loadCounter.isCurrent(gen)) loading.set(false);
    }
  }

  effect(() => {
    const provided = props.initialEntries?.();
    if (provided !== undefined) {
      entries.set(provided);
      return;
    }
    if (props.initialLoading?.() || props.initialError?.()) {
      loading.set(Boolean(props.initialLoading?.()));
      errorMessage.set(props.initialError?.() ?? "");
      return;
    }
    if (signedIn()) {
      void loadAllOverviews();
    } else {
      entries.set([]);
      loading.set(false);
      errorMessage.set("");
      activeFlow.set(undefined);
    }
  });

  async function handleStartCodingPlanSignIn(environmentId: string, codingPlan: string) {
    try {
      const raw = await SigoModels.startCodingPlanSignIn(environmentId, codingPlan);
      const command = parseJsonRecord(raw)["command"];
      toast({
        title:
          typeof command === "string" && command.length > 0
            ? `Opened sign-in terminal (${command}).`
            : "Opened coding plan sign-in terminal.",
      });
      activeFlow.set(undefined);
    } catch {
      toast({ title: "Could not start coding plan sign-in.", tone: "danger" });
    }
  }

  const hasAnyConnected = computed(() =>
    entries().some((entry) => {
      const ov = entry.overview;
      if (!ov) return false;
      const visiblePlans = ov.codingPlans.filter((cp) => cp.state !== "not_found");
      return visiblePlans.length > 0 || ov.credentials.length > 0;
    }),
  );

  return (
    <View testID="desk-settings-page-models" class="flex-col gap-5">
      {() => {
        if (!signedIn()) {
          return (
            <View
              testID="desk-settings-signed-out-models"
              class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-3"
            >
              <View class="flex-col gap-1">
                <Text class="text-(--text-body) font-semibold text-fg select-none">
                  Sign in to configure Models
                </Text>
                <Text class="text-(--text-label) text-fg-muted select-none">
                  Sign in under Account and devices to connect coding plans and API keys for your
                  computers.
                </Text>
              </View>
              <View class="flex-row">
                <Button
                  testID="desk-settings-models-go-account"
                  variant="primary"
                  size="sm"
                  label="Sign in"
                  accessibilityLabel="Go to Account and devices to sign in"
                  onPress={() => props.onNavigateSection?.("account")}
                />
              </View>
            </View>
          );
        }

        const flow = activeFlow();
        if (flow) {
          return (
            <AddProviderInlinePanel
              environmentId={flow.environmentId}
              computerName={flow.computerName}
              initialStep={flow.step}
              {...(flow.providerId ? { initialProviderId: flow.providerId } : {})}
              {...(flow.credential ? { credential: flow.credential } : {})}
              {...(flow.usedByNames ? { usedByNames: flow.usedByNames } : {})}
              {...(flow.balanceFormatted ? { balanceFormatted: flow.balanceFormatted } : {})}
              onClose={() => activeFlow.set(undefined)}
              onChanged={() => void loadAllOverviews()}
              onStartCodingPlanSignIn={(plan) =>
                void handleStartCodingPlanSignIn(flow.environmentId, plan)
              }
            />
          );
        }

        return (
          <View class="flex-col gap-5">
            <Text class="px-1 text-(--text-label) text-fg-muted select-none">
              Bots use a coding plan you pay for or your own API key. Keys stay encrypted on their
              computer.
            </Text>

            {loading() ? (
              <View
                testID="desk-settings-models-loading"
                role="status"
                class="rounded-(--radius-card) bg-surface-card border border-line-hair px-3 py-3 flex-row items-center gap-2"
              >
                <Icon name="loader-2" size="sm" tone="muted" />
                <Text class="text-(--text-body) text-fg-muted select-none">
                  Checking connected models...
                </Text>
              </View>
            ) : errorMessage() ? (
              <View
                testID="desk-settings-models-error"
                role="alert"
                class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-3"
              >
                <View class="flex-col gap-1">
                  <Text class="text-(--text-body) font-semibold text-fg select-none">
                    Couldn&apos;t load models for this computer.
                  </Text>
                  <Text class="text-(--text-label) text-fg-muted select-none">
                    {errorMessage()}
                  </Text>
                </View>
                <View class="flex-row">
                  <Button
                    testID="desk-settings-models-retry"
                    variant="secondary"
                    size="sm"
                    label="Try again"
                    accessibilityLabel="Try again"
                    onPress={() => void loadAllOverviews()}
                  />
                </View>
              </View>
            ) : (
              <View class="flex-col gap-5">
                {!hasAnyConnected() ? (
                  <View
                    testID="desk-settings-models-empty"
                    class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-3"
                  >
                    <View class="flex-col gap-1">
                      <Text class="text-(--text-body) font-semibold text-fg select-none">
                        Connect a model so your Bots can answer
                      </Text>
                      <Text class="text-(--text-label) text-fg-muted select-none">
                        Sign in to Claude Code or Codex if you have a plan, or paste an API key. It
                        takes under a minute.
                      </Text>
                    </View>
                    <View class="flex-row flex-wrap items-center gap-2">
                      <Button
                        testID="desk-settings-models-quick-anthropic"
                        variant="secondary"
                        size="sm"
                        label="Anthropic key"
                        accessibilityLabel="Connect Anthropic key"
                        onPress={() => {
                          const target = entries()[0];
                          activeFlow.set({
                            environmentId: target?.environmentId ?? "local",
                            computerName: target?.name ?? "This computer",
                            step: "connect",
                            providerId: "anthropic",
                          });
                        }}
                      />
                      <Button
                        testID="desk-settings-models-quick-openrouter"
                        variant="secondary"
                        size="sm"
                        label="OpenRouter key"
                        accessibilityLabel="Connect OpenRouter key"
                        onPress={() => {
                          const target = entries()[0];
                          activeFlow.set({
                            environmentId: target?.environmentId ?? "local",
                            computerName: target?.name ?? "This computer",
                            step: "connect",
                            providerId: "openrouter",
                          });
                        }}
                      />
                      <Button
                        testID="desk-settings-models-empty-add"
                        variant="primary"
                        size="sm"
                        label="Add provider"
                        accessibilityLabel="Add provider"
                        onPress={() => {
                          const target = entries()[0];
                          activeFlow.set({
                            environmentId: target?.environmentId ?? "local",
                            computerName: target?.name ?? "This computer",
                            step: "list",
                          });
                        }}
                      />
                    </View>
                  </View>
                ) : null}

                <Each of={entries()} key={(entry) => entry.environmentId}>
                  {(entryAccessor) => (
                    <ModelsComputerSection
                      entry={entryAccessor()}
                      botNameById={botNameById()}
                      onAddProvider={(target) =>
                        activeFlow.set({
                          environmentId: target.environmentId,
                          computerName: target.name,
                          step: "list",
                        })
                      }
                      onSignInCodingPlan={(envId, plan) =>
                        void handleStartCodingPlanSignIn(envId, plan)
                      }
                      onManageCredential={(target, cred, usedByNames, balanceFormatted) =>
                        activeFlow.set({
                          environmentId: target.environmentId,
                          computerName: target.name,
                          step: "manage",
                          providerId: cred.provider,
                          credential: cred,
                          usedByNames,
                          ...(balanceFormatted ? { balanceFormatted } : {}),
                        })
                      }
                      onReplaceCredential={(target, cred) =>
                        activeFlow.set({
                          environmentId: target.environmentId,
                          computerName: target.name,
                          step: "replace",
                          providerId: cred.provider,
                          credential: cred,
                        })
                      }
                    />
                  )}
                </Each>

                {entries().length > 0 ? (
                  <Text class="px-1 text-(--text-label) text-fg-subtle select-none">
                    Each Bot picks its model in its own settings. Routines use their Bot&apos;s
                    model.
                  </Text>
                ) : null}
              </View>
            )}
          </View>
        );
      }}
    </View>
  );
}
