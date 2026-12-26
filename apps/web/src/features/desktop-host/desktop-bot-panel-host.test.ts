import type { DesktopBridgeReportRightPanelInput } from "@sigo/desktop-bridge";
import { expect, test } from "vitest";

import { createDesktopBotPanelHost } from "./desktop-bot-panel-host.ts";

function windowOfTabs() {
  const listeners = new Set<(tabId: string) => void>();
  const reports: DesktopBridgeReportRightPanelInput[] = [];
  return {
    reports,
    ask: (tabId: string) => listeners.forEach((listener) => listener(tabId)),
    host: {
      reportRightPanel: (input: DesktopBridgeReportRightPanelInput) => void reports.push(input),
      onToggleRightPanel(listener: (tabId: string) => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  };
}

test("only the page of the tab that was asked toggles Bot home, until it stops listening", () => {
  const desktop = windowOfTabs();
  let toggles = 0;
  const stop = createDesktopBotPanelHost(desktop.host, "tab-1").onToggle(() => {
    toggles += 1;
  });

  desktop.ask("tab-2");
  expect(toggles).toBe(0);
  desktop.ask("tab-1");
  expect(toggles).toBe(1);
  stop();
  desktop.ask("tab-1");
  expect(toggles).toBe(1);
});

test("the window hears the state of Bot home for that tab", () => {
  const desktop = windowOfTabs();
  const { report } = createDesktopBotPanelHost(desktop.host, "tab-1");
  report("closed");
  report("open");
  report("none");
  expect(desktop.reports).toEqual([
    { tabId: "tab-1", state: "bot-home-closed" },
    { tabId: "tab-1", state: "bot-home-open" },
    { tabId: "tab-1", state: "none" },
  ]);
});
