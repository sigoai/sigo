// @vitest-environment jsdom
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { BotOfflineStrip, BotQuotaLockCard } from "../bots/bot-chat-view.tsx";
import { PlanAndUsageView } from "./plan-and-usage.tsx";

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

describe("PlanAndUsageView", () => {
  test("renders Free state with Not on Free indicator, local-free-forever reassurance, and Upgrade to Pro CTA", () => {
    const onUpgrade = vi.fn();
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
    render(<PlanAndUsageView signedIn usage={freeUsage} onUpgradeToPro={onUpgrade} />);

    expect(screen.getByText("Free")).toBeInTheDocument();
    expect(screen.getByText("Not on Free")).toBeInTheDocument();
    expect(screen.getByText(/Local environments are free forever/)).toBeInTheDocument();
    expect(screen.queryByText(/trial/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/this month/i)).not.toBeInTheDocument();

    const upgrade = screen.getByRole("button", { name: "Upgrade to Pro" });
    expect(upgrade).toHaveAttribute("data-variant", "accent");
    fireEvent.click(upgrade);
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });

  test("Compare plans is a quiet link and AI models opens Models", () => {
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

    expect(screen.getByRole("heading", { name: "Usage" })).toBeInTheDocument();
    const compare = screen.getByRole("button", { name: "Compare plans" });
    expect(compare).toHaveAttribute("data-variant", "ghost");
    fireEvent.click(compare);
    expect(onComparePlans).toHaveBeenCalledTimes(1);
    // The plan row holds the page's only primary action, and on Pro it is not an upgrade.
    expect(document.querySelectorAll('[data-variant="accent"]')).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: /Not included in a plan/ }));
    expect(onOpenModels).toHaveBeenCalledTimes(1);
  });

  test("renders Pro and Max daily quota states with fair-use daily reset note", () => {
    render(<PlanAndUsageView signedIn usage={BASE_PRO_USAGE} />);
    expect(screen.getByText("Pro")).toBeInTheDocument();
    expect(screen.getByText("Cloud computer today")).toBeInTheDocument();
    expect(screen.getByText("0.4 hours")).toBeInTheDocument();
    expect(screen.getByText("0.4 hours").parentElement).toHaveTextContent("0.4 hours of 1 hour");
    // Below 80% of the limit the count stays plain, without a meter.
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manage billing" })).toHaveAttribute(
      "data-variant",
      "secondary",
    );
    expect(screen.getByText(/fair use, not sold separately/)).toBeInTheDocument();
    expect(screen.getByText("cloud-1")).toBeInTheDocument();
    expect(screen.getByText("Running")).toBeInTheDocument();

    cleanup();
    const maxUsage: CloudUsageSummary = {
      ...BASE_PRO_USAGE,
      plan: "max",
      usedSeconds: 4_320,
      limitSeconds: 14_400,
      remainingSeconds: 10_080,
      usageRatio: 0.3,
    };
    render(<PlanAndUsageView signedIn usage={maxUsage} />);
    expect(screen.getByText("Max")).toBeInTheDocument();
    expect(screen.getByText("1.2 hours")).toBeInTheDocument();
    expect(screen.getByText("1.2 hours").parentElement).toHaveTextContent("1.2 hours of 4 hours");
  });

  test("renders quotaExhausted state with daily lock note, Upgrade to Max CTA, and paused Cloud environment", () => {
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
    render(<PlanAndUsageView signedIn usage={exhaustedUsage} onUpgradeToMax={onUpgradeToMax} />);

    expect(screen.getByText("Pro")).toBeInTheDocument();
    expect(screen.getByText("Used up today")).toBeInTheDocument();
    expect(
      screen.getByText(/History, tasks, delivery evidence and terminals stay viewable/),
    ).toBeInTheDocument();
    expect(screen.getByText("Paused")).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "Cloud computer today" })).toHaveAttribute(
      "aria-valuenow",
      "100",
    );
    expect(screen.queryByRole("button", { name: "Buy more hours" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Max" }));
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
