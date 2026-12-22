import { type Accessor, computed, effect, signal, View } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import {
  SettingsButton,
  SettingsEmpty,
  SettingsLoading,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  toast,
} from "../ui/index.ts";
import {
  type CloudEnvironmentUsageItem,
  type CloudUsageSummaryData,
  createLoadCounter,
  formatCloudHours,
  formatPlanName,
  formatResetTime,
  NEAR_LIMIT,
  parseCloudUsageJson,
} from "./plan-usage-helpers.ts";
import type { DesktopSettingsSection } from "./settings-sections.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

export type { CloudEnvironmentUsageItem, CloudUsageSummaryData };

export interface PlanAndUsageSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly initialUsage?: Accessor<CloudUsageSummaryData | undefined>;
  readonly initialLoading?: Accessor<boolean>;
  readonly initialError?: Accessor<string>;
  readonly onLoadUsage?: () => Promise<CloudUsageSummaryData>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
}

function showBillingToast(label: string) {
  toast({ title: `${label} is on sigo.sh` });
}

/**
 * Plan, inside Account (`DeskPlanUsage.dc.html`, Decision 0167): what you have, then what is left as
 * plain numbers. A tinted block comes first only when something stopped.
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
      errorMessage.set(err instanceof Error ? err.message : "Check your network");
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

  return (
    <SettingsPageFrame
      title="Plan"
      backLabel="Back to Account"
      onBack={() => props.onNavigateSection?.("account")}
    >
      <View testID="desk-settings-page-plan" class="flex-col gap-[26px]">
        {() => content()}
      </View>
    </SettingsPageFrame>
  );

  function content() {
    if (!signedIn()) {
      return (
        <SettingsEmpty
          testID="desk-settings-signed-out-plan"
          text="This computer is free to use. Sign in to use cloud computers"
        >
          <SettingsButton
            testID="desk-settings-plan-go-account"
            variant="primary"
            label="Sign in"
            onPress={() => props.onNavigateSection?.("account")}
          />
        </SettingsEmpty>
      );
    }
    if (errorMessage()) {
      return (
        <SettingsNotice
          testID="desk-settings-plan-error"
          role="alert"
          title="Couldn't load your plan"
          description={errorMessage()}
        >
          <SettingsButton
            testID="desk-settings-plan-retry"
            inset
            variant="fix"
            label="Try again"
            onPress={() => void loadUsage()}
          />
        </SettingsNotice>
      );
    }
    const data = usage();
    if (loading() || !data) {
      return <SettingsLoading testID="desk-settings-plan-loading" label="Loading your plan" />;
    }
    return planRows(data);
  }
}

function planRows(data: CloudUsageSummaryData) {
  const free = data.plan === "free";
  const max = data.plan === "max";
  const usedUp = !free && data.exhausted;
  const limit = formatCloudHours(data.limitSeconds);
  return (
    <>
      {usedUp ? (
        <SettingsNotice
          testID="desk-settings-plan-exhausted-note"
          title="Today's cloud computer time is used up"
          description={`Bots on it wait until ${formatResetTime(data.resetsAt)}. Everything else keeps working`}
        >
          {max ? null : (
            <SettingsButton
              variant="primary"
              label="Upgrade to Max"
              onPress={() => showBillingToast("Upgrade")}
            />
          )}
        </SettingsNotice>
      ) : null}
      <View class="flex-col">
        <SettingsRow
          testID="desk-settings-plan-name"
          title={formatPlanName(data.plan)}
          description={
            free
              ? "For one person getting started"
              : `Includes ${limit} h of cloud computer time a day`
          }
        >
          <SettingsButton
            testID="desk-settings-plan-action"
            variant={free ? "primary" : "plain"}
            label={free ? "Upgrade to Pro" : "Manage billing"}
            onPress={() => showBillingToast(free ? "Upgrade" : "Billing")}
          />
        </SettingsRow>
        <SettingsRow
          testID="desk-settings-plan-compare"
          title="Compare plans"
          chevron="page"
          onPress={() => showBillingToast("Plan comparison")}
        />
      </View>
      <SettingsSection title="Usage">
        <SettingsRow
          testID="desk-settings-plan-cloud"
          title={free ? "Cloud computer" : "Cloud computer today"}
          value={free ? "With Pro" : `${formatCloudHours(data.usedSeconds)} of ${limit} h`}
          valueTone={!free && data.usageRatio >= NEAR_LIMIT ? "attention" : "default"}
        />
      </SettingsSection>
    </>
  );
}
