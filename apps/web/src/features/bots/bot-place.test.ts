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
    hibernated: false,
    ...over,
  });

test("says where the Bot works, and first what keeps it from working", () => {
  expect(place({})).toBe("Cloud computer");
  expect(place({ bot: { runtime: "local", status: "active" } })).toBe("Local");
  expect(place({ bot: { runtime: "local", status: "active" }, offline: true })).toBe(
    "Studio Mac · offline",
  );
  expect(place({ bot: { runtime: "cloud", status: "paused" } })).toBe("Paused");
  expect(place({ hibernated: true })).toBe("Cloud computer · hibernated");
  expect(place({ usage, quotaExhausted: true })).toBe("Cloud computer · paused");
});

test("the time that is left is said also while the computer sleeps", () => {
  expect(place({ usage, hibernated: true })).toBe("Cloud computer · 19% left today");
  expect(cloudTimeLeft(usage)).toBe("11 minutes left today");
});
