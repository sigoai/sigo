import { describe, expect, test } from "vitest";

import {
  checkTerminalVtExports,
  runPostCutoverGuard,
  scanFileContent,
} from "./post-cutover-guard.mjs";

describe("ADR-0087 section 10 post-cutover guard", () => {
  test("passes with zero violations on the cutover repository", () => {
    expect(checkTerminalVtExports()).toEqual([]);
    expect(runPostCutoverGuard()).toEqual([]);
  });

  test("rejects Electron, desktopWorkbench, terminal-view, terminal-renderer, and loopback regressions", () => {
    expect(
      scanFileContent("apps/web/src/example.ts", "const bridge = window.desktopWorkbench;").map(
        (v) => v.ruleId,
      ),
    ).toEqual(["no-desktop-workbench-bridge"]);

    expect(
      scanFileContent("package.json", '"filter": "@sigo/desktop-electron"').map((v) => v.ruleId),
    ).toEqual(["no-desktop-electron"]);

    expect(
      scanFileContent("apps/desktop/package.json", '"electron-updater": "^6.0.0"').map(
        (v) => v.ruleId,
      ),
    ).toEqual(["no-electron-packaging"]);

    expect(
      scanFileContent("apps/mobile/src/screen.tsx", 'import "@sigo/terminal-view";').map(
        (v) => v.ruleId,
      ),
    ).toEqual(["no-terminal-view"]);

    expect(
      scanFileContent("apps/web/src/renderer.ts", 'import "@sigo/terminal-renderer";').map(
        (v) => v.ruleId,
      ),
    ).toEqual(["no-terminal-renderer-pkg"]);

    expect(
      scanFileContent(
        "crates/sigo-access/src/caller.rs",
        'PeerOrigin::LoopbackCookie => "loopback"',
      ).map((v) => v.ruleId),
    ).toEqual(["no-loopback-cookie-origin"]);

    expect(
      scanFileContent("crates/sigo-host-core/src/store.rs", 'let p = "local-credential.json";').map(
        (v) => v.ruleId,
      ),
    ).toEqual(["no-loopback-cookie-files"]);

    expect(
      scanFileContent(
        "apps/server/src/workspaces-api.ts",
        'const origin = "sigo-local://workbench";',
      ).map((v) => v.ruleId),
    ).toEqual(["no-non-relay-local-workbench-origin"]);
  });

  test("allows Relay peer pool origin and Better Auth desktop token endpoint per ADR-0087", () => {
    expect(
      scanFileContent(
        "crates/sigo-relay-initiator/src/noise.rs",
        'pub const DESKTOP_WORKBENCH_ORIGIN: &str = "sigo-local://workbench";',
      ),
    ).toEqual([]);
    expect(
      scanFileContent(
        "crates/sigo-service-client/src/account.rs",
        'const PATH: &str = "/api/auth/electron/token";',
      ),
    ).toEqual([]);
    expect(
      scanFileContent(
        "docs/adr/0087-native-desktop-workbench-on-nsh.md",
        "apps/desktop-electron and packages/terminal-view",
      ),
    ).toEqual([]);
  });
});
