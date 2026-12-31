import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { expect, test } from "vitest";

import { botBlock, cloudTimeLeft } from "./bot-place.ts";

const usage: CloudUsageSummary = {
  accountId: "account_1",
  day: "2026-12-25",
  plan: "pro",
  limitSeconds: 3600,
  usedSeconds: 2916,
  remainingSeconds: 684,
  usageRatio: 0.81,
  warning80: true,
  exhausted: false,
  resetsAt: "2026-12-26T00:00:00.000Z",
  environments: [],
};

const block = (over: Partial<Parameters<typeof botBlock>[0]>) =>
  botBlock({ bot: { status: "active" }, quotaExhausted: false, offline: false, ...over });

test("the quota takes precedence over offline, and offline over paused", () => {
  expect(block({})).toBeUndefined();
  expect(block({ offline: true })).toBe("offline");
  expect(block({ bot: { status: "paused" } })).toBe("paused");
  // Its computer is away, so nobody can resume it now.
  expect(block({ bot: { status: "paused" }, offline: true })).toBe("offline");
  expect(block({ quotaExhausted: true, offline: true })).toBe("quota");
});

test("the time that is left of a Cloud computer is said in minutes, then in hours", () => {
  expect(cloudTimeLeft(usage)).toBe("11 min left today");
  expect(cloudTimeLeft({ ...usage, remainingSeconds: 3 * 3600 })).toBe("3 hours left today");
});
