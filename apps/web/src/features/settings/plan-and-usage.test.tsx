// @vitest-environment jsdom
import type { BotSummary } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { BotOfflineStrip, BotQuotaLockCard } from "../bots/bot-chat-cards.tsx";
import { meterWarns, PlanAndUsageView } from "./plan-and-usage.tsx";

afterEach(() => cleanup());

const BASE_PRO_USAGE: CloudUsageSummary = {
  accountId: "acct_1",
  plan: "pro",
  day: "2026-12-11",
  usedSeconds: 1_440,
  limitSeconds: 3_600,
  remainingSeconds: 2_160,
  usageRatio: 0.4,
  warning80: false,
  exhausted: false,
  resetsAt: "2026-12-12T00:00:00.000Z",
  environments: [
    {
      environmentId: "111111111111111111111111",
      name: "cloud-1",
      state: "running",
      activeBackupKey: null,
      updatedAt: 1_700_000_000_000,
    },
  ],
};

describe("meterWarns (decision 0165 bar color rule)", () => {
  test("usage that grows by itself warns from 80%", () => {
    expect(meterWarns("use", 0.79)).toBe(false);
    expect(meterWarns("use", 0.8)).toBe(true);
    expect(meterWarns("use", 1)).toBe(true);
  });

  test("limits filled one at a time stay neutral even when full", () => {
    expect(meterWarns("slot", 0.8)).toBe(false);
    expect(meterWarns("slot", 1)).toBe(false);
  });
});

describe("PlanAndUsageView", () => {
  test("Free: the plan block holds Upgrade to Pro, and the cloud computer sits under Not included on Free", () => {
    const onUpgrade = vi.fn();
    const onComparePlans = vi.fn();
    const freeUsage: CloudUsageSummary = {
      ...BASE_PRO_USAGE,
      plan: "free",
      usedSeconds: 0,
      limitSeconds: 0,
      remainingSeconds: 0,
      usageRatio: 1,
      exhausted: true,
      environments: [],
    };
    render(
      <PlanAndUsageView
        signedIn
        usage={freeUsage}
        onUpgradeToPro={onUpgrade}
        onComparePlans={onComparePlans}
      />,
    );

    const plan = screen.getByRole("region", { name: "Current plan" });
    expect(plan).toHaveTextContent("Free");
    expect(plan).toHaveTextContent("For one person getting started");
    expect(screen.queryByText("Used up today")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Usage" })).not.toBeInTheDocument();
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();

    const excluded = screen.getByRole("region", { name: "Not included on Free" });
    expect(excluded).toHaveTextContent("Cloud computer");
    expect(excluded).toHaveTextContent("Keeps Bots working while this computer sleeps");
    expect(excluded).toHaveTextContent("Pro 1 h a day, Max 4 h");
    fireEvent.click(within(excluded).getByRole("button", { name: "Compare plans" }));
    expect(onComparePlans).toHaveBeenCalledTimes(1);
    // Compare plans sits beside the Not included heading on Free, not in the plan block.
    expect(within(plan).queryByRole("button", { name: "Compare plans" })).toBeNull();

    expect(
      screen.getByText("Guests never count toward a limit, and inviting people is free"),
    ).toBeVisible();
    expect(screen.queryByText(/trial/i)).not.toBeInTheDocument();

    const upgrade = within(plan).getByRole("button", { name: "Upgrade to Pro" });
    expect(upgrade).toHaveAttribute("data-variant", "primary");
    fireEvent.click(upgrade);
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });

  test("Pro: Compare plans is quiet in the plan block and Open Models opens Models", () => {
    const onComparePlans = vi.fn();
    const onOpenModels = vi.fn();
    render(
      <PlanAndUsageView
        signedIn
        usage={BASE_PRO_USAGE}
        onComparePlans={onComparePlans}
        onOpenModels={onOpenModels}
      />,
    );

    const plan = screen.getByRole("region", { name: "Current plan" });
    const compare = within(plan).getByRole("button", { name: "Compare plans" });
    expect(compare).toHaveAttribute("data-variant", "ghost");
    fireEvent.click(compare);
    expect(onComparePlans).toHaveBeenCalledTimes(1);
    // The plan block holds the page's only primary action, and on Pro it is not an upgrade.
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
    expect(screen.queryByRole("region", { name: /Not included/ })).toBeNull();

    expect(screen.getByText(/AI models aren't part of any plan/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Models" }));
    expect(onOpenModels).toHaveBeenCalledTimes(1);
  });

  test("Pro and Max: cloud computer time is a neutral meter below 80%, and cloud computers lead with their state", () => {
    render(<PlanAndUsageView signedIn usage={BASE_PRO_USAGE} />);
    expect(screen.getByRole("region", { name: "Current plan" })).toHaveTextContent("Pro");
    expect(screen.getByRole("heading", { name: "Usage" })).toBeInTheDocument();
    const meter = screen.getByRole("meter", { name: "Cloud computer time" });
    expect(meter).toHaveAttribute("aria-valuetext", "0.4 h of 1 h");
    expect(meter.closest('[data-slot="plan-usage-meter"]')).toHaveTextContent(
      "Cloud computer time0.4 h of 1 h",
    );
    expect(meter.querySelector('[data-slot="plan-usage-bar"]')).toHaveAttribute(
      "data-warn",
      "false",
    );
    expect(screen.getByRole("button", { name: "Manage billing" })).toHaveAttribute(
      "data-variant",
      "secondary",
    );
    expect(screen.getByText("cloud-1")).toBeInTheDocument();
    expect(screen.getByText("Running · No Bot uses it yet")).toBeInTheDocument();

    cleanup();
    const maxUsage: CloudUsageSummary = {
      ...BASE_PRO_USAGE,
      plan: "max",
      usedSeconds: 12_960,
      limitSeconds: 14_400,
      remainingSeconds: 1_440,
      usageRatio: 0.9,
      warning80: true,
    };
    render(<PlanAndUsageView signedIn usage={maxUsage} />);
    expect(screen.getByRole("region", { name: "Current plan" })).toHaveTextContent("Max");
    const maxMeter = screen.getByRole("meter", { name: "Cloud computer time" });
    expect(maxMeter).toHaveAttribute("aria-valuetext", "3.6 h of 4 h");
    // At 90% the time that grows by itself turns status-attention.
    expect(maxMeter.querySelector('[data-slot="plan-usage-bar"]')).toHaveAttribute(
      "data-warn",
      "true",
    );
  });

  test("quotaExhausted: the plan block carries the tag, the paused note and Upgrade to Max", () => {
    const onUpgradeToMax = vi.fn();
    const exhaustedUsage: CloudUsageSummary = {
      ...BASE_PRO_USAGE,
      usedSeconds: 3_600,
      limitSeconds: 3_600,
      remainingSeconds: 0,
      usageRatio: 1,
      warning80: true,
      exhausted: true,
      environments: [{ ...BASE_PRO_USAGE.environments[0]!, state: "hibernated" }],
    };
    render(
      <PlanAndUsageView
        signedIn
        usage={exhaustedUsage}
        onUpgradeToMax={onUpgradeToMax}
        botsByEnvironment={
          new Map([
            [
              "111111111111111111111111",
              [
                { name: "Iris" } as unknown as BotSummary,
                { name: "Atlas" } as unknown as BotSummary,
              ],
            ],
          ])
        }
      />,
    );

    const plan = screen.getByRole("region", { name: "Current plan" });
    expect(within(plan).getByText("Used up today")).toBeInTheDocument();
    expect(
      within(plan).getByText(/History, tasks, delivery evidence and terminals stay viewable/),
    ).toBeInTheDocument();
    expect(screen.getByText("Paused · Used by Iris, Atlas")).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "Cloud computer time" })).toHaveAttribute(
      "aria-valuenow",
      "3600",
    );
    expect(screen.queryByRole("button", { name: "Buy more hours" })).not.toBeInTheDocument();

    fireEvent.click(within(plan).getByRole("button", { name: "Upgrade to Max" }));
    expect(onUpgradeToMax).toHaveBeenCalledTimes(1);
  });

  test("local-only signed-out users see free-forever copy with zero unsolicited upgrade CTA", () => {
    render(<PlanAndUsageView signedIn={false} usage={undefined} />);

    expect(screen.getByText(/Local environments are free forever/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Upgrade/i })).not.toBeInTheDocument();
  });
});

describe("BotOfflineStrip and BotQuotaLockCard", () => {
  test("offline strip displays queued count and triggers migration to cloud", () => {
    const onMove = vi.fn();
    render(<BotOfflineStrip computerName="MacBook Pro" queuedCount={3} onMoveToCloud={onMove} />);

    expect(
      screen.getByText("MacBook Pro offline · 3 events queued; resumes when back online"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Move to cloud environment" }));
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  test("100% daily quota lock card offers Move back to local and View plans while clarifying viewing stays unlocked", () => {
    const onPlans = vi.fn();
    const onMoveLocal = vi.fn();
    render(
      <BotQuotaLockCard
        botName="Iris"
        resetTimeLabel="8:00"
        onViewPlans={onPlans}
        onMoveBackToLocal={onMoveLocal}
      />,
    );

    expect(
      screen.getByText("Today's cloud computer time is used up; Iris paused"),
    ).toBeInTheDocument();
    expect(screen.getByText(/resume at 8:00/)).toBeInTheDocument();
    expect(
      screen.getByText(/History, tasks, delivery evidence and terminals stay viewable/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Move back to local" }));
    expect(onPlans).toHaveBeenCalledTimes(1);
    expect(onMoveLocal).toHaveBeenCalledTimes(1);
  });
});
