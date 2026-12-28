import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { expect, test } from "vitest";

import { botPlace, cloudTimeLeft } from "./bot-place.ts";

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

const place = (over: Partial<Parameters<typeof botPlace>[0]>) =>
  botPlace({
    bot: { runtime: "cloud", status: "active" },
    computerName: "Studio Mac",
    usage: undefined,
    quotaExhausted: false,
    offline: false,
    ...over,
  });

test("says where the Bot works, and first what keeps it from working", () => {
  expect(place({})).toBe("Cloud computer");
  expect(place({ bot: { runtime: "local", status: "active" } })).toBe("Studio Mac");
  expect(place({ bot: { runtime: "local", status: "active" }, offline: true })).toBe(
    "Studio Mac · offline",
  );
  expect(place({ bot: { runtime: "cloud", status: "paused" } })).toBe("Cloud computer · paused");
  expect(place({ usage, quotaExhausted: true })).toBe("Cloud computer · paused");
});

test("the time that is left is said once it gets short", () => {
  expect(place({ usage })).toBe("Cloud computer · 19% left today");
  expect(place({ usage: { ...usage, warning80: false } })).toBe("Cloud computer");
  expect(cloudTimeLeft(usage)).toBe("11 min left today");
  expect(cloudTimeLeft({ ...usage, remainingSeconds: 3 * 3600 })).toBe("3 hours left today");
});
