import { type Accessor, computed, effect, signal, Text, View } from "nsh";
import { type AccountSnapshot, type SidebarBotsSliceVm, SigoAccount } from "sigo-native";

import { Button, Icon, StatusBadgeDot, toast } from "../ui/index.ts";
import {
  type CloudEnvironmentUsageItem,
  type CloudUsageSummaryData,
  createLoadCounter,
  formatCloudHours,
  formatCloudStateLabel,
  formatResetTime,
  LOCAL_FREE_COPY,
  NEAR_LIMIT,
  parseCloudUsageJson,
} from "./plan-usage-helpers.ts";
import type { DesktopSettingsSection } from "./settings-sections.ts";

export type { CloudEnvironmentUsageItem, CloudUsageSummaryData };

export interface PlanAndUsageSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly initialUsage?: Accessor<CloudUsageSummaryData | undefined>;
  readonly initialLoading?: Accessor<boolean>;
  readonly initialError?: Accessor<string>;
  readonly onLoadUsage?: () => Promise<CloudUsageSummaryData>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
}

function showBillingToast(label: string) {
  toast({ title: `${label} is managed on sigo.sh.` });
}

/**
 * Native Settings -> `Plan and usage` page (`DeskPlanUsage.dc.html`, Decision 0143 & 0158,
 * `DU-015`, SIGO-1120).
 *
 * Displays subscription tier, zero-wake Cloud computer runtime usage (`fetch_cloud_usage`),
 * per-cloud-computer Bot occupancy from the read-only Bots slice (`SIGO-1106`), and a direct
 * link to the native `Models` section. Shows sign-in guidance when signed out.
 */
export function PlanAndUsageSettingsPage(props: PlanAndUsageSettingsPageProps) {
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  const usage = signal<CloudUsageSummaryData | undefined>(props.initialUsage?.());
  const loading = signal<boolean>(props.initialLoading?.() ?? false);
  const errorMessage = signal<string>(props.initialError?.() ?? "");
  const loadCounter = createLoadCounter();

  async function loadUsage() {
    if (!signedIn()) return;
    if (props.initialUsage?.() !== undefined) {
      usage.set(props.initialUsage());
      loading.set(false);
      errorMessage.set("");
      return;
    }
    const gen = loadCounter.next();
    loading.set(true);
    errorMessage.set("");
    try {
      const data = props.onLoadUsage
        ? await props.onLoadUsage()
        : parseCloudUsageJson(await SigoAccount.fetchCloudUsage());
      if (!loadCounter.isCurrent(gen)) return;
      usage.set(data);
    } catch (err) {
      if (!loadCounter.isCurrent(gen)) return;
      errorMessage.set(
        err instanceof Error ? err.message : "Could not load plan and usage right now.",
      );
    } finally {
      if (loadCounter.isCurrent(gen)) {
        loading.set(false);
      }
    }
  }

  effect(() => {
    const provided = props.initialUsage?.();
    if (provided !== undefined) {
      usage.set(provided);
      return;
    }
    if (props.initialLoading?.() || props.initialError?.()) {
      loading.set(Boolean(props.initialLoading?.()));
      errorMessage.set(props.initialError?.() ?? "");
      return;
    }
    if (signedIn()) {
      void loadUsage();
    } else {
      usage.set(undefined);
      loading.set(false);
      errorMessage.set("");
    }
  });

  const botsByEnvironment = computed(() => {
    const map = new Map<string, string[]>();
    const slice = props.sidebarBots?.();
    if (!slice) return map;
    for (const bot of [...slice.activeBots, ...slice.pausedBots]) {
      const list = map.get(bot.environmentId) ?? [];
      list.push(bot.name);
      map.set(bot.environmentId, list);
    }
    return map;
  });

  return (
    <View testID="desk-settings-page-plan" class="flex-col gap-6">
      {() => {
        if (!signedIn()) {
          return (
            <View class="flex-col gap-2">
              <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">
                Current plan
              </Text>
              <View
                testID="desk-settings-signed-out-plan"
                class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-3"
              >
                <View class="flex-col gap-1">
                  <Text class="text-(--text-body) font-semibold text-fg select-none">
                    Local environments are free forever
                  </Text>
                  <Text class="text-(--text-label) text-fg-muted select-none">
                    Bots, terminals and Inbox on this computer don&apos;t count toward usage time.
                    Sign in under Account and devices to use cloud computers.
                  </Text>
                </View>
                <View class="flex-row">
                  <Button
                    testID="desk-settings-plan-go-account"
                    variant="primary"
                    size="sm"
                    label="Sign in"
                    accessibilityLabel="Go to Account and devices to sign in"
                    onPress={() => props.onNavigateSection?.("account")}
                  />
                </View>
              </View>
            </View>
          );
        }

        if (loading()) {
          return (
            <View class="flex-col gap-2">
              <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">
                Current plan
              </Text>
              <View
                testID="desk-settings-plan-loading"
                role="status"
                class="rounded-(--radius-card) bg-surface-card border border-line-hair px-3 py-3 flex-row items-center gap-2"
              >
                <Icon name="loader-2" size="sm" tone="muted" />
                <Text class="text-(--text-body) text-fg-muted select-none">
                  Loading plan and usage...
                </Text>
              </View>
            </View>
          );
        }

        const err = errorMessage();
        if (err) {
          return (
            <View class="flex-col gap-2">
              <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">
                Current plan
              </Text>
              <View
                testID="desk-settings-plan-error"
                role="alert"
                class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-3"
              >
                <View class="flex-col gap-1">
                  <Text class="text-(--text-body) font-semibold text-fg select-none">
                    Could not load plan and usage
                  </Text>
                  <Text class="text-(--text-label) text-fg-muted select-none">{err}</Text>
                </View>
                <View class="flex-row">
                  <Button
                    testID="desk-settings-plan-retry"
                    variant="secondary"
                    size="sm"
                    label="Try again"
                    accessibilityLabel="Retry loading plan and usage"
                    onPress={() => void loadUsage()}
                  />
                </View>
              </View>
            </View>
          );
        }

        const data = usage();
        if (!data) {
          return (
            <View class="rounded-(--radius-card) bg-surface-card border border-line-hair px-3 py-3">
              <Text class="text-(--text-body) text-fg-muted select-none">
                Loading plan and usage...
              </Text>
            </View>
          );
        }

        const isFree = data.plan === "free";
        const isMax = data.plan === "max";
        const isExhausted = !isFree && data.exhausted;
        const upgradeToMax = isExhausted && !isMax;
        const isPrimaryAction = isFree || upgradeToMax;
        const planName = isFree ? "Free" : isMax ? "Max" : "Pro";
        const planDesc = isFree
          ? "For one person getting started. Own one Workspace and join one more."
          : `Includes ${formatCloudHours(data.limitSeconds)} of cloud computer time a day`;
        const ratio = Math.min(1, Math.max(0, data.usageRatio));
        const nearLimit = !isFree && ratio >= NEAR_LIMIT;
        const locked = isFree || isExhausted;
        const meterPercent = Math.round(ratio * 100);
        const actionLabel = isFree
          ? "Upgrade to Pro"
          : upgradeToMax
            ? "Upgrade to Max"
            : "Manage billing";

        return (
          <View class="flex-col gap-6">
            <View class="flex-col gap-2">
              <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">
                Current plan
              </Text>
              <View class="rounded-(--radius-card) bg-surface-card border border-line-hair px-3 py-3 flex-row items-center justify-between gap-3">
                <View class="flex-1 min-w-0 flex-col gap-0.5">
                  <View class="flex-row items-center gap-2">
                    <Text
                      testID="desk-settings-plan-name"
                      class="text-(--text-body-lg) font-semibold text-fg select-none"
                    >
                      {planName}
                    </Text>
                    {isExhausted ? (
                      <View
                        testID="desk-settings-plan-tag"
                        class="px-2 py-0.5 rounded-(--radius-capsule) bg-fill-strong"
                      >
                        <Text class="text-(--text-caption) font-semibold text-status-attention select-none">
                          Used up today
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text class="text-(--text-label) text-fg-muted select-none">{planDesc}</Text>
                </View>

                <View class="flex-row items-center gap-2 shrink-0">
                  <Button
                    testID="desk-settings-plan-compare"
                    variant="ghost"
                    size="sm"
                    label="Compare plans"
                    accessibilityLabel="Compare plans"
                    onPress={() => showBillingToast("Plan comparison")}
                  />
                  <Button
                    testID="desk-settings-plan-action"
                    variant={isPrimaryAction ? "primary" : "secondary"}
                    size="sm"
                    label={actionLabel}
                    accessibilityLabel={actionLabel}
                    onPress={() => showBillingToast(actionLabel)}
                  />
                </View>
              </View>
            </View>

            <View class="flex-col gap-2">
              <View class="px-3 flex-col gap-0.5">
                <Text class="text-(--text-body) font-semibold text-fg select-none">Usage</Text>
                <Text class="text-(--text-label) text-fg-muted select-none">{LOCAL_FREE_COPY}</Text>
              </View>
              <View class="rounded-(--radius-card) bg-surface-card border border-line-hair flex-col">
                <View class="px-3 py-2.5 flex-row items-center justify-between gap-3">
                  <View class="flex-1 min-w-0 flex-col gap-0.5">
                    <Text class="text-(--text-body) text-fg select-none">
                      {isFree ? "Cloud computer" : "Cloud computer today"}
                    </Text>
                    <Text class="text-(--text-label) text-fg-muted select-none">
                      {isFree
                        ? "Run Bots while this computer sleeps"
                        : `Resets at ${formatResetTime(data.resetsAt)} · fair use, not sold separately`}
                    </Text>
                  </View>
                  {isFree ? (
                    <Text
                      testID="desk-settings-plan-cloud-unavailable"
                      class="text-(--text-label) text-fg-subtle select-none"
                    >
                      Not on Free
                    </Text>
                  ) : (
                    <View class="flex-row items-center gap-2.5 shrink-0">
                      {nearLimit ? (
                        <View
                          testID="desk-settings-plan-usage-meter"
                          role="progressbar"
                          accessibilityLabel="Cloud computer today"
                          class="w-[64px] h-1 rounded-(--radius-capsule) bg-fill-strong overflow-hidden"
                        >
                          <View
                            class="h-full rounded-(--radius-capsule) bg-status-attention"
                            style={{ width: `${meterPercent}%` }}
                          />
                        </View>
                      ) : null}
                      <Text
                        testID="desk-settings-plan-used-hours"
                        class={`text-(--text-label) select-none ${
                          nearLimit ? "font-semibold text-status-attention" : "text-fg-muted"
                        }`}
                      >
                        {`${formatCloudHours(data.usedSeconds)} of ${formatCloudHours(data.limitSeconds)}`}
                      </Text>
                    </View>
                  )}
                </View>

                {isExhausted ? (
                  <View
                    testID="desk-settings-plan-exhausted-note"
                    class="border-t border-line-hair px-3 py-2.5 flex-row items-start gap-2.5"
                  >
                    <Icon name="alert-circle" size="sm" tone="muted" />
                    <Text class="flex-1 text-(--text-label) text-fg-muted select-none">
                      {`Bots on the cloud computer are paused and new events wait until ${formatResetTime(data.resetsAt)}. History, tasks, delivery evidence and terminals stay viewable, or move a Bot back to this computer to keep it running.`}
                    </Text>
                  </View>
                ) : null}

                <Each of={data.environments} key={(env) => env.environmentId}>
                  {(envAccessor) => {
                    const env = envAccessor();
                    const bots = botsByEnvironment().get(env.environmentId) ?? [];
                    const dotTone =
                      !locked && env.state === "running"
                        ? ("done" as const)
                        : !locked && env.state === "waking"
                          ? ("active" as const)
                          : undefined;
                    return (
                      <View
                        testID={`desk-settings-plan-cloud-env-${env.environmentId}`}
                        class="border-t border-line-hair px-3 py-2.5 flex-row items-center justify-between gap-3"
                      >
                        <View class="flex-1 min-w-0 flex-row items-center gap-2.5">
                          <Icon name="cloud" size="sm" tone="muted" />
                          <View class="flex-1 min-w-0 flex-col gap-0.5">
                            <Text class="text-(--text-body) text-fg select-none truncate">
                              {env.name}
                            </Text>
                            <Text class="text-(--text-label) text-fg-muted select-none">
                              {bots.length > 0 ? bots.join(", ") : "No Bot in use"}
                            </Text>
                          </View>
                        </View>
                        <View class="flex-row items-center gap-1.5 shrink-0">
                          {dotTone ? (
                            <StatusBadgeDot tone={dotTone} />
                          ) : (
                            <View class="w-2 h-2 rounded-(--radius-capsule) bg-fg-subtle" />
                          )}
                          <Text class="text-(--text-label) text-fg-muted select-none">
                            {formatCloudStateLabel(env.state, locked)}
                          </Text>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            <View class="flex-col gap-2">
              <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">
                AI models
              </Text>
              <View
                testID="desk-settings-plan-models-link"
                role="button"
                focusable
                accessibilityLabel="Open Models settings"
                class="rounded-(--radius-card) bg-surface-card border border-line-hair px-3 py-2.5 flex-row items-center justify-between gap-3 hover:bg-fill-regular cursor-default"
                onPress={() => props.onNavigateSection?.("models")}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    props.onNavigateSection?.("models");
                  }
                }}
              >
                <View class="flex-1 flex-col gap-0.5">
                  <Text class="text-(--text-body) text-fg select-none">Not included in a plan</Text>
                  <Text class="text-(--text-label) text-fg-muted select-none">
                    You&apos;re on Sigo&apos;s free model. Change it in Models.
                  </Text>
                </View>
                <Icon name="chevron-right" size="sm" tone="muted" />
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
