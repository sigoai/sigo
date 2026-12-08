// @vitest-environment jsdom
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { BotOfflineStrip, BotQuotaLockCard } from "../bots/bot-chat-view.tsx";
import { PlanAndUsageView } from "./plan-and-usage.tsx";

afterEach(() => cleanup());

const BASE_TRIAL_USAGE: CloudUsageSummary = {
  accountId: "acct_1",
  plan: "trial",
  month: "2026-12",
  usedSeconds: 2_880,
  limitSeconds: 18_000,
  remainingSeconds: 15_120,
  usageRatio: 0.16,
  warning80: false,
  exhausted: false,
  trialEnded: false,
  resetsAt: "2027-01-01T00:00:00.000Z",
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
  test("renders free trial state with local-free-forever reassurance and Upgrade to Pro CTA", () => {
    const onUpgrade = vi.fn();
    render(<PlanAndUsageView signedIn usage={BASE_TRIAL_USAGE} onUpgradeToPro={onUpgrade} />);

    expect(screen.getByText("Free")).toBeInTheDocument();
    expect(screen.getAllByText("Cloud trial").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Local environments are free forever/)).toBeInTheDocument();
    expect(screen.getByText("0.8 hours")).toBeInTheDocument();
    expect(screen.getByText("/ 5 hours")).toBeInTheDocument();
    expect(screen.getByText("cloud-1")).toBeInTheDocument();
    expect(screen.getByText("Running")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });

  test("renders quotaExhausted state with lock note, Buy more hours CTA, and paused Cloud environment", () => {
    const onBuyMore = vi.fn();
    const exhaustedUsage: CloudUsageSummary = {
      ...BASE_TRIAL_USAGE,
      plan: "pro",
      usedSeconds: 720_000,
      limitSeconds: 720_000,
      remainingSeconds: 0,
      usageRatio: 1,
      warning80: true,
      exhausted: true,
      environments: [{ ...BASE_TRIAL_USAGE.environments[0]!, state: "hibernated" }],
    };
    render(<PlanAndUsageView signedIn usage={exhaustedUsage} onBuyMoreHours={onBuyMore} />);

    expect(screen.getByText("Pro")).toBeInTheDocument();
    expect(screen.getByText("Used up this month")).toBeInTheDocument();
    expect(
      screen.getByText(/History, tasks, delivery evidence and terminals stay viewable/),
    ).toBeInTheDocument();
    expect(screen.getByText("Paused")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Buy more hours" }));
    expect(onBuyMore).toHaveBeenCalledTimes(1);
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

  test("100% quota lock card offers Move back to local and View plans while clarifying viewing stays unlocked", () => {
    const onPlans = vi.fn();
    const onMoveLocal = vi.fn();
    render(
      <BotQuotaLockCard
        botName="Iris"
        trialEnded={false}
        resetDateLabel="Jan 1"
        onViewPlans={onPlans}
        onMoveBackToLocal={onMoveLocal}
      />,
    );

    expect(screen.getByText("Monthly cloud time used up; Iris paused")).toBeInTheDocument();
    expect(
      screen.getByText(/History, tasks, delivery evidence and terminals stay viewable/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Move back to local" }));
    expect(onPlans).toHaveBeenCalledTimes(1);
    expect(onMoveLocal).toHaveBeenCalledTimes(1);
  });
});
