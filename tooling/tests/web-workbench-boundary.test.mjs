import { resolve } from "node:path";

import { describe, expect, test } from "vitest";

import {
  PRE_CUTOVER_ALLOWLIST_FILES,
  PRE_CUTOVER_ALLOWLIST_PREFIXES,
  webDesktopGlobalReason,
  webWorkbenchImportReason,
} from "../web-workbench-boundary-rule.mjs";

const root = "/repo";
const file = (path) => resolve(root, path);

describe("sigo/web-workbench-boundary import guard (ADR-0087 / SIGO-1067)", () => {
  test.each([
    ["apps/web/src/features/settings/keyboard-settings.tsx", "../workbench/shortcuts.ts"],
    ["apps/web/src/features/settings/desktop-updates.tsx", "../desktop/use-desktop-updates.ts"],
    ["apps/web/src/features/bots/bots-api.ts", "../workbench/workbench-context.ts"],
    ["apps/web/src/features/bots/bot-home-panel.test.tsx", "../workbench/workbench-stores.tsx"],
    [
      "apps/web/src/features/explainers/explainer-follow-up-outcome.tsx",
      "../terminals/terminal-links.ts",
    ],
    ["apps/web/src/features/tasks/task-move-commands.ts", "../workbench/workbench-commands.ts"],
    [
      "apps/web/src/features/workspaces/workspace-join-route.tsx",
      "../desktop/desktop-proxy-fetch.ts",
    ],
    ["apps/web/src/features/cloud/cloud-api.ts", "../desktop/desktop-workbench.ts"],
    ["apps/web/src/features/account/account-transport.ts", "../workbench/workbench-context.ts"],
    ["apps/web/src/features/devices/use-devices.ts", "../workbench/workbench-context.ts"],
    ["apps/web/src/features/skills/skill-detail.test.tsx", "../workbench/use-now.ts"],
    [
      "apps/web/src/features/access-tokens/access-tokens-section.tsx",
      "../desktop/use-desktop-bridge.ts",
    ],
    ["apps/web/src/features/documents/document-editor.tsx", "../desktop/use-desktop-bridge.ts"],
    ["apps/web/src/features/security/access-scopes.ts", "../workbench/palette-favorites.ts"],
    ["apps/web/src/features/connectors/connectors-api.ts", "../workbench/workbench-context.ts"],
    ["apps/web/src/features/routines/routines-api.ts", "../workbench/workbench-context.ts"],
    ["apps/web/src/features/environment/use-environment.ts", "../workbench/closed-history.ts"],
    ["apps/web/src/features/environment/environment-api.ts", "../desktop/secure-channel-link.ts"],
    ["apps/web/src/features/host/host-bridge.ts", "../desktop/desktop-workbench.ts"],
    ["apps/web/src/features/keyboard/shortcuts.ts", "../workbench/workbench-commands.ts"],
    ["apps/web/src/features/shell/right-rail-context.ts", "../workbench/desk-shell.tsx"],
    ["apps/web/src/features/bots/bots-sidebar.tsx", "../conversations/chat-tool-lines.tsx"],
    ["apps/web/src/ui/overlay.test.tsx", "../features/workbench/workbench-stores.tsx"],
    ["apps/web/src/router.tsx", "./features/desktop/desktop-workbench.ts"],
    [
      "apps/web/src/routes/computers.$environmentId.bots.$botId.tsx",
      "../features/workbench/workbench-links.ts",
    ],
  ])("rejects import from workbench/terminals/desktop/conversations: %s -> %s", (from, spec) => {
    const reason = webWorkbenchImportReason(root, file(from), spec);
    expect(reason).toContain("ADR-0087");
  });

  test.each([
    ["apps/web/src/features/workbench/workbench-page.tsx", "../desktop/use-desktop-bridge.ts"],
    ["apps/web/src/features/workbench/workbench-page.tsx", "../terminals/terminal-links.ts"],
    ["apps/web/src/features/workbench/workbench-page.tsx", "../conversations/chat-tool-lines.tsx"],
    [
      "apps/web/src/features/terminals/terminal-link-entry.tsx",
      "../workbench/workbench-context.ts",
    ],
    ["apps/web/src/features/desktop/desktop-core-lost.tsx", "../workbench/desk-shell.tsx"],
    ["apps/web/src/features/conversations/chat-pane.tsx", "../workbench/workbench-context.ts"],
  ])("allows imports between the four workbench directories: %s -> %s", (from, spec) => {
    expect(webWorkbenchImportReason(root, file(from), spec)).toBeNull();
  });

  test.each([
    ["apps/web/src/features/files/files-rail.tsx", "../workbench/workbench-context.ts"],
    ["apps/web/src/features/inbox/inbox-sidebar.tsx", "../terminals/terminal-links.ts"],
    ["apps/web/src/features/computers/my-computers-page.tsx", "../workbench/workbench-links.ts"],
    ["apps/web/src/routes/__root.tsx", "../features/desktop/window-controls.tsx"],
    [
      "apps/web/src/routes/computers.$environmentId.tsx",
      "../features/workbench/computer-workbench.tsx",
    ],
    [
      "apps/web/src/routes/computers.$environmentId.terminals.$coreId.$terminalId.tsx",
      "../features/terminals/terminal-link-entry.tsx",
    ],
    ["apps/web/src/client.tsx", "./features/workbench/font-warmup.ts"],
    [
      "apps/web/src/gallery/debug/canvas-transition.tsx",
      "../../features/workbench/canvas-stage.ts",
    ],
    [
      "apps/web/src/gallery/entries/chat-stream.tsx",
      "../../features/conversations/chat-tool-lines.tsx",
    ],
    [
      "apps/web/src/gallery/entries/layout-panes.tsx",
      "../../features/workbench/workbench-rename-field.tsx",
    ],
  ])("allows explicitly allowlisted pre-cutover files: %s -> %s", (from, spec) => {
    expect(webWorkbenchImportReason(root, file(from), spec)).toBeNull();
  });

  test.each([
    ["apps/web/src/features/bots/bots-api.ts", "../environment/environment-context.ts"],
    ["apps/web/src/features/bots/bots-api.ts", "../host/use-host-bridge.ts"],
    ["apps/web/src/features/settings/keyboard-settings.tsx", "../keyboard/shortcuts.ts"],
    ["apps/web/src/features/settings/settings-dialog.tsx", "../shell/focus-return-context.ts"],
    ["apps/web/src/features/security/access-scopes.ts", "../preferences/palette-favorites.ts"],
    ["apps/web/src/features/bots/bot-chat-view.tsx", "../../ui/lib/clock.tsx"],
    ["apps/web/src/features/bots/bots-api.ts", "@sigo/bots/contract"],
    ["apps/web/src/features/account/account-transport.ts", "../desktop-host/use-desktop-host.ts"],
  ])("allows decoupled shared modules and package imports: %s -> %s", (from, spec) => {
    expect(webWorkbenchImportReason(root, file(from), spec)).toBeNull();
  });

  test("allowlist contains no retained non-terminal Group A features", () => {
    const groupA = [
      "apps/web/src/features/access-tokens/",
      "apps/web/src/features/account/",
      "apps/web/src/features/bots/",
      "apps/web/src/features/cloud/",
      "apps/web/src/features/connectors/",
      "apps/web/src/features/devices/",
      "apps/web/src/features/documents/",
      "apps/web/src/features/environment/",
      "apps/web/src/features/explainers/",
      "apps/web/src/features/routines/",
      "apps/web/src/features/security/",
      "apps/web/src/features/settings/",
      "apps/web/src/features/skills/",
      "apps/web/src/features/tasks/",
      "apps/web/src/features/workspaces/",
      "apps/web/src/ui/",
    ];
    for (const prefix of groupA) {
      for (const allowedFile of PRE_CUTOVER_ALLOWLIST_FILES) {
        expect(allowedFile.startsWith(prefix)).toBe(false);
      }
      for (const allowedPrefix of PRE_CUTOVER_ALLOWLIST_PREFIXES) {
        expect(allowedPrefix.startsWith(prefix) || prefix.startsWith(allowedPrefix)).toBe(false);
      }
    }
  });
});

describe("sigo/web-workbench-boundary desktopWorkbench global guard", () => {
  test("blocks direct window.desktopWorkbench reads in production web files outside host-bridge.ts", () => {
    expect(
      webDesktopGlobalReason(
        root,
        file("apps/web/src/features/settings/desktop-general.tsx"),
        "desktopWorkbench",
      ),
    ).toContain("ADR-0087");
    expect(
      webDesktopGlobalReason(
        root,
        file("apps/web/src/features/bots/bots-api.ts"),
        "desktopWorkbench",
      ),
    ).toContain("ADR-0087");
  });

  test("allows window.desktopWorkbench inside host-bridge.ts and test files", () => {
    expect(
      webDesktopGlobalReason(
        root,
        file("apps/web/src/features/host/host-bridge.ts"),
        "desktopWorkbench",
      ),
    ).toBeNull();
    expect(
      webDesktopGlobalReason(root, file("apps/web/src/router.test.tsx"), "desktopWorkbench"),
    ).toBeNull();
  });
});
