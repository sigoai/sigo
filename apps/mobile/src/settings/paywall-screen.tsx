// Mobile Plan / Upgrade screen implementing the IOSPaywall board (ADR-0046, ADR-0052).
// iOS purchases go through Apple In-App Purchase only (App Review 3.1.1); accounts already paying on the web
// see the read-only `onWeb` state with no buy button so they are never double-charged. A build with no purchase
// channel shows `notAvailable`: what each plan includes, why it cannot be bought, and no price or buy button.
import type { CloudPlanTier } from "@sigo/cloud-environments/contract";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Card, FormScrollView, Icon, Segmented } from "../ui/index.ts";
import { planPurchase, type PurchaseUpgrade } from "../workspaces/storekit-upgrade.ts";

function formatPlanName(plan: CloudPlanTier): string {
  if (plan === "max") return "Max";
  if (plan === "pro") return "Pro";
  return "Free";
}

export type PaidPlanChoice = Exclude<CloudPlanTier, "free">;
export type BillingPeriodChoice = "yearly" | "monthly";

const PLAN_OPTIONS = [
  { value: "pro", label: "Pro" },
  { value: "max", label: "Max" },
] as const satisfies readonly { value: PaidPlanChoice; label: string }[];

const PLAN_FEATURES: Record<PaidPlanChoice, readonly string[]> = {
  pro: [
    "Own and join unlimited Workspaces",
    "Up to 5 Bots and 50 Routines",
    "Cloud computer, 1 hour a day",
    "50 GB storage, 90-day history",
    "Inviting people and guests is free",
  ],
  max: [
    "Own and join unlimited Workspaces",
    "Up to 20 Bots and 200 Routines",
    "Cloud computer, 4 hours a day",
    "250 GB storage, unlimited history",
    "Inviting people and guests is free",
  ],
};

const PLAN_PRICES: Record<
  PaidPlanChoice,
  { readonly monthly: string; readonly yearly: string; readonly yearlyMonthly: string }
> = {
  pro: { monthly: "$10", yearly: "$96", yearlyMonthly: "$8" },
  max: { monthly: "$25", yearly: "$240", yearlyMonthly: "$20" },
};

const NO_PURCHASE_COPY =
  "You can't buy a plan in this version of Sigo yet. You stay on Free, and everything in Free keeps working.";

const TERMS_URL = "https://sigo.sh/terms";
const PRIVACY_URL = "https://sigo.sh/privacy";

export interface PaywallScreenProps {
  /** Current account plan tier; paid plans render the `onWeb` read-only state. */
  readonly currentPlan: CloudPlanTier;
  readonly onDone: () => void;
  /** Purchase channel; without one the screen offers no purchase. */
  readonly onPurchase?: PurchaseUpgrade | undefined;
  /** Optional scroll props from `usePageScrolled` to drive native bar elevation/edge effects. */
  readonly scrollProps?: Record<string, unknown>;
}

export function PaywallScreen({
  currentPlan,
  onDone,
  onPurchase = planPurchase,
  scrollProps,
}: PaywallScreenProps) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const [selectedPlan, setSelectedPlan] = useState<PaidPlanChoice>("pro");
  const [period, setPeriod] = useState<BillingPeriodChoice>("yearly");
  const [purchasing, setPurchasing] = useState(false);
  const [notice, setNotice] = useState<{
    readonly tone: "destructive" | "accent";
    readonly text: string;
  }>();

  const onWeb = currentPlan !== "free";
  const purchase = onWeb ? undefined : onPurchase;
  const displayedPlan: PaidPlanChoice = onWeb
    ? currentPlan === "max"
      ? "max"
      : "pro"
    : selectedPlan;
  const planName = formatPlanName(displayedPlan);
  const features = PLAN_FEATURES[displayedPlan];
  const prices = PLAN_PRICES[displayedPlan];

  const intro = onWeb
    ? `You're on ${planName}.`
    : "You're on Free. Plans unlock what Sigo can do; AI models aren't sold, so use Sigo's free model or your own key.";

  const ctaLabel = `Get ${planName} for ${period === "yearly" ? `${prices.yearly} a year` : `${prices.monthly} a month`}`;

  async function handleBuy(buy: PurchaseUpgrade) {
    setPurchasing(true);
    setNotice(undefined);
    try {
      const outcome = await buy();
      if (outcome.kind === "purchased") {
        setNotice({ tone: "accent", text: `Upgraded to ${planName}.` });
      } else if (outcome.kind === "failed") {
        setNotice({ tone: "destructive", text: outcome.message });
      }
    } finally {
      setPurchasing(false);
    }
  }

  return (
    <View testID="settings-paywall" className="flex-1 bg-surface-canvas">
      <FormScrollView
        style={styles.scroll}
        contentContainerClassName="gap-4 px-5 pb-8 pt-2"
        {...scrollProps}
      >
        <View className="gap-1.5">
          <Text accessibilityRole="header" className="text-display font-bold text-fg">
            {onWeb || purchase ? "Choose a plan" : "Plans"}
          </Text>
          <Text className="text-body text-fg-muted">{intro}</Text>
        </View>

        {!onWeb && (
          <Segmented
            options={PLAN_OPTIONS}
            value={selectedPlan}
            onChange={setSelectedPlan}
            testID="paywall-plan-segment"
          />
        )}

        <Card
          radius="grouped"
          pad="none"
          className="gap-2.5 px-4 py-3.5"
          accessibilityLabel={onWeb ? "Included in your plan" : `Included in ${planName}`}
        >
          {features.map((feature) => (
            <View key={feature} className="flex-row items-center gap-2.5">
              <Icon accessible={false} name="checkmark" size={16} color={colors.accent} />
              <Text className="flex-1 text-body text-fg">{feature}</Text>
            </View>
          ))}
        </Card>

        {purchase && (
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel="Billing period"
            className="gap-2.5"
          >
            {(
              [
                {
                  id: "yearly",
                  name: "Yearly",
                  sub: `${prices.yearlyMonthly} a month, billed once a year`,
                  price: prices.yearly,
                  save: true,
                },
                {
                  id: "monthly",
                  name: "Monthly",
                  sub: "Cancel any time",
                  price: prices.monthly,
                  save: false,
                },
              ] as const
            ).map((option) => {
              const selected = period === option.id;
              return (
                <Pressable
                  key={option.id}
                  testID={`paywall-period-${option.id}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  accessibilityLabel={`${option.name}, ${option.price}, ${option.sub}`}
                  onPress={() => setPeriod(option.id)}
                  className="min-h-[64px] flex-row items-center gap-3 rounded-banner bg-surface-card px-4 py-2.5"
                  style={
                    selected
                      ? { borderWidth: 2, borderColor: colors.accent }
                      : { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.lineHair }
                  }
                >
                  <View className="flex-1 gap-0.5">
                    <View className="flex-row items-center gap-2">
                      <Text className="text-title font-semibold text-fg">{option.name}</Text>
                      {option.save && (
                        <View className="rounded-full bg-accent-dim px-2 py-0.5">
                          <Text className="text-caption font-semibold text-accent">Save 20%</Text>
                        </View>
                      )}
                    </View>
                    <Text className="text-label text-fg-muted">{option.sub}</Text>
                  </View>
                  <Text className="text-title font-semibold tabular-nums text-fg">
                    {option.price}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {!purchase && (
          <Card
            radius="grouped"
            pad="none"
            className="flex-row items-start gap-3 px-4 py-3.5"
            testID="paywall-no-purchase"
          >
            <View className="mt-0.5">
              <Icon
                accessible={false}
                name={onWeb ? "laptop-outline" : "information-circle-outline"}
                size={20}
                color={colors.fgMuted}
              />
            </View>
            <Text className="flex-1 text-body text-fg-muted">
              {onWeb
                ? `You pay for ${planName} on the web. To change or cancel it, open Settings › Plan in Sigo on your Mac. Buying here would charge you twice, so it's turned off.`
                : NO_PURCHASE_COPY}
            </Text>
          </Card>
        )}

        {notice && (
          <Callout tone={notice.tone} alert={notice.tone === "destructive"} testID="paywall-notice">
            {notice.text}
          </Callout>
        )}
      </FormScrollView>

      <View
        className="gap-2.5 bg-surface-canvas px-5 pt-3"
        style={{ paddingBottom: Math.max(insets.bottom, 20) }}
      >
        {purchase ? (
          <Button
            variant="accent"
            size="large"
            full
            loading={purchasing}
            onPress={() => void handleBuy(purchase)}
            testID="paywall-cta"
          >
            {ctaLabel}
          </Button>
        ) : (
          <Button variant="accent" size="large" full onPress={onDone} testID="paywall-done">
            Done
          </Button>
        )}
        {purchase && (
          <Text className="text-center text-caption text-fg-muted">
            Renews automatically until canceled in Settings › Apple Account › Subscriptions. Payment
            is charged to your Apple Account.{" "}
            <Text
              accessibilityRole="link"
              className="text-accent underline"
              onPress={() => void openLink(TERMS_URL)}
            >
              Terms
            </Text>
            {" · "}
            <Text
              accessibilityRole="link"
              className="text-accent underline"
              onPress={() => void openLink(PRIVACY_URL)}
            >
              Privacy
            </Text>
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ scroll: { flex: 1 } });
