// @vitest-environment node

import { BACKGROUND_SCROLLBACK_LINES, RECENT_SCROLLBACK_LINES } from "@sigo/terminal-vt/vt";
import { TERMINAL_HISTORY_LINES } from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import { HistoryTiers, RECENT_VISITS } from "./history-tiers.ts";

// Local history tiers (ADR-0028): keep 10000 lines for visible and recently visited terminals (recent), and 2000 lines for other background terminals (background).

test("挂上时：可见的是 recent，后台挂着、从没看过的是 background", () => {
  const tiers = new HistoryTiers();
  expect(tiers.mount(1, true)).toBe("recent");
  expect(tiers.mount(2, false)).toBe("background");
});

test("看过的终端转到后台仍是 recent，直到挤出最近访问的名额才降为 background", () => {
  const tiers = new HistoryTiers();
  tiers.mount(1, true);
  expect([...tiers.visibility(1, false)]).toEqual([]);
  // Visit RECENT_VISITS - 1 more terminals: 1 remains within the quota.
  for (let id = 2; id <= RECENT_VISITS; id++) {
    tiers.mount(id, false);
    expect([...tiers.visibility(id, true)]).toEqual([[id, "recent"]]);
    tiers.visibility(id, false);
  }
  expect(tiers.tier(1)).toBe("recent");
  // The (RECENT_VISITS + 1)-th visited terminal evicts the least recently viewed terminal 1.
  const last = RECENT_VISITS + 1;
  tiers.mount(last, false);
  expect([...tiers.visibility(last, true)]).toEqual([
    [1, "background"],
    [last, "recent"],
  ]);
});

test("可见的终端不受名额限制；卸下后不再计入", () => {
  const tiers = new HistoryTiers();
  for (let id = 1; id <= RECENT_VISITS + 2; id++) tiers.mount(id, true);
  expect(tiers.tier(1)).toBe("recent");
  tiers.unmount(1);
  expect(tiers.tier(1)).toBeUndefined();
  // Most recently viewed terminal stays within the quota when moved to background; one outside the quota is downgraded.
  expect([...tiers.visibility(RECENT_VISITS + 2, false)]).toEqual([]);
  expect([...tiers.visibility(2, false)]).toEqual([[2, "background"]]);
});

test("renderer scrollback limits match the Host daemon replay tiers", () => {
  expect({ recent: RECENT_SCROLLBACK_LINES, background: BACKGROUND_SCROLLBACK_LINES }).toEqual(
    TERMINAL_HISTORY_LINES,
  );
  expect(TERMINAL_HISTORY_LINES).toEqual({ recent: 10_000, background: 2000 });
});
