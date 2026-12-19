import { resolve } from "node:path";

import { describe, expect, test } from "vitest";

import {
  webDesktopGlobalReason,
  webWorkbenchImportReason,
} from "../web-workbench-boundary-rule.mjs";

const root = "/repo";
const file = (path) => resolve(root, path);

describe("sigo/web-workbench-boundary import guard (ADR-0087 / SIGO-1063)", () => {
  test.each([
    ["apps/web/src/features/settings/keyboard-settings.tsx", "../workbench/shortcuts.ts"],
    ["apps/web/src/features/settings/settings-dialog.tsx", "../desktop/use-desktop-updates.ts"],
    ["apps/web/src/features/bots/bots-api.ts", "../workbench/workbench-context.ts"],
    ["apps/web/src/features/bots/bot-home-panel.test.tsx", "../workbench/workbench-stores.tsx"],
    ["apps/web/src/features/bots/bot-chat-view.tsx", "../host/use-host-bridge.ts"],
    ["apps/web/src/features/bots/bot-reply-markdown.tsx", "../files/markdown-preview.tsx"],
    [
      "apps/web/src/features/explainers/explainer-source-popover.tsx",
      "../files/file-diff-view.tsx",
    ],
    [
      "apps/web/src/features/explainers/explainer-follow-up-outcome.tsx",
      "../terminals/terminal-links.ts",
    ],
    ["apps/web/src/features/tasks/task-move-commands.ts", "../workbench/workbench-commands.ts"],
    [
      "apps/web/src/features/workspaces/workspace-join-route.tsx",
      "../desktop/desktop-proxy-fetch.ts",
    ],
    ["apps/web/src/features/cloud/cloud-api.ts", "../host/host-bridge.ts"],
    ["apps/web/src/features/account/account-transport.ts", "../host/host-account.ts"],
    ["apps/web/src/features/devices/use-devices.ts", "../workbench/workbench-context.ts"],
    ["apps/web/src/features/bots/bots-sidebar.tsx", "../conversations/chat-tool-lines.tsx"],
    ["apps/web/src/features/bots/use-coding-plan-sign-in.ts", "../inbox/use-inbox-navigation.ts"],
    ["apps/web/src/features/computers/my-computers-page.tsx", "../workbench/workbench-links.ts"],
    ["apps/web/src/routes/__root.tsx", "../features/desktop/window-controls.tsx"],
    ["apps/web/src/client.tsx", "./features/workbench/font-warmup.ts"],
    ["apps/web/src/router.tsx", "./features/host/host-bridge.ts"],
    ["apps/web/src/ui/overlay.test.tsx", "../features/workbench/workbench-stores.tsx"],
    [
      "apps/web/src/routes/computers.$environmentId.bots.$botId.tsx",
      "../features/workbench/workbench-links.ts",
    ],
  ])(
    "rejects import from retired workbench directories with zero allowlist: %s -> %s",
    (from, spec) => {
      const reason = webWorkbenchImportReason(root, file(from), spec);
      expect(reason).toContain("ADR-0087");
    },
  );

  test.each([
    ["apps/web/src/features/bots/bots-api.ts", "../environment/environment-context.ts"],
    ["apps/web/src/features/bots/bots-api.ts", "../desktop-host/use-desktop-host.ts"],
    ["apps/web/src/features/bots/bot-reply-markdown.tsx", "../../ui/code/markdown-pre.tsx"],
    [
      "apps/web/src/features/explainers/explainer-source-popover.tsx",
      "../../ui/code/file-diff-view.tsx",
    ],
    ["apps/web/src/features/settings/keyboard-settings.tsx", "../keyboard/shortcuts.ts"],
    ["apps/web/src/features/settings/settings-dialog.tsx", "../shell/focus-return-context.ts"],
    ["apps/web/src/features/security/access-scopes.ts", "../preferences/palette-favorites.ts"],
    ["apps/web/src/features/bots/bot-chat-view.tsx", "../../ui/lib/clock.tsx"],
    ["apps/web/src/features/bots/bots-api.ts", "@sigo/bots/contract"],
    ["apps/web/src/features/account/account-transport.ts", "../desktop-host/use-desktop-host.ts"],
  ])("allows retained shared modules and package imports: %s -> %s", (from, spec) => {
    expect(webWorkbenchImportReason(root, file(from), spec)).toBeNull();
  });
});

describe("sigo/web-workbench-boundary desktopWorkbench global guard (zero tolerance)", () => {
  test("blocks window.desktopWorkbench reads in all production and test web files", () => {
    expect(
      webDesktopGlobalReason(
        root,
        file("apps/web/src/features/settings/settings-dialog.tsx"),
        "desktopWorkbench",
      ),
    ).toContain("ADR-0087");
    expect(
      webDesktopGlobalReason(
        root,
        file("apps/web/src/features/host/host-bridge.ts"),
        "desktopWorkbench",
      ),
    ).toContain("ADR-0087");
    expect(
      webDesktopGlobalReason(root, file("apps/web/src/router.test.tsx"), "desktopWorkbench"),
    ).toContain("ADR-0087");
  });

  test("allows unrelated globals and sigoDesktopBridge", () => {
    expect(
      webDesktopGlobalReason(
        root,
        file("apps/web/src/features/desktop-host/desktop-host.ts"),
        "sigoDesktopBridge",
      ),
    ).toBeNull();
  });
});
