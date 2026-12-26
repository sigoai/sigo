import { describe, expect, test, vi } from "vitest";

import {
  checkTerminalVtExports,
  FORBIDDEN_PATHS,
  FORBIDDEN_RULES,
  runPostCutoverGuard,
  scanFileContent,
  staleAllowlistViolations,
} from "./post-cutover-guard.mjs";

// Reads much of the repository, which takes longer than the default 5 s on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

describe("ADR-0087 section 10 post-cutover guard", () => {
  test("passes with zero violations on the cutover repository", () => {
    expect(checkTerminalVtExports()).toEqual([]);
    expect(runPostCutoverGuard()).toEqual([]);
    // It reads the whole repository, which mostly waits for a disk that other work also uses.
  }, 60_000);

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

    for (const specifier of ["@sigo/bots/server", "@sigo/files/server", "@sigo/bot-tooling"]) {
      expect(
        scanFileContent("apps/server/src/x.ts", `import "${specifier}";`).map((v) => v.ruleId),
      ).toEqual(["no-typescript-daemon-server"]);
    }
    expect(scanFileContent("apps/web/src/x.ts", 'import "@sigo/bots/contract";')).toEqual([]);

    expect(
      scanFileContent(
        "crates/sigo-access/src/caller.rs",
        'PeerOrigin::LoopbackCookie => "loopback"',
      ).map((v) => v.ruleId),
    ).toEqual(["no-loopback-cookie-origin"]);

    expect(
      scanFileContent("crates/sigo-environment-store/src/store.rs", 'let p = "local-credential.json";').map(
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

  test("allows the Web workbench and keeps its Electron and loopback halves deleted", () => {
    const features = FORBIDDEN_PATHS.filter((path) => path.startsWith("apps/web/src/features/"));
    expect(features.toSorted()).toEqual([
      "apps/web/src/features/desktop",
      "apps/web/src/features/host",
    ]);
    expect(FORBIDDEN_PATHS).toEqual(
      expect.arrayContaining([
        "apps/desktop-electron",
        "crates/sigo-daemon/src/loopback.rs",
        "crates/sigo-environment-store/src/local_owner.rs",
        // `wasm-bindgen` code lives in crates/sigo-web-bindings, not in the renderer.
        "crates/sigo-terminal-renderer/src/web.rs",
        "crates/sigo-terminal-renderer/src/web_chrome.rs",
      ]),
    );
  });

  test("rejects a second owner for the Rust-owned bots.sqlite namespaces", () => {
    for (const line of [
      'export const migrations = { namespace: "bots", tablePrefix: "bot_" };',
      'const plan = { namespace: "model-access" };',
      'export const CONNECTORS_NAMESPACE = "connectors" as const;',
      'export const ROUTINES_TABLE_PREFIX = "routine_" as const;',
    ]) {
      expect(scanFileContent("contexts/bots/src/example.ts", line).map((v) => v.ruleId)).toEqual([
        "no-second-bots-sqlite-owner",
      ]);
    }
    expect(scanFileContent("crates/sigo-bots/src/store.rs", 'namespace: "bots",')).toEqual([]);
    expect(
      scanFileContent("contexts/tasks/src/server/migrations.ts", 'namespace: "tasks",'),
    ).toEqual([]);
  });

  test("records allowlist entries that exempt a real reference and reports the rest as stale", () => {
    const used = new Set();
    expect(
      scanFileContent(
        "crates/sigo-relay-initiator/src/noise.rs",
        'pub const DESKTOP_WORKBENCH_ORIGIN: &str = "sigo-local://workbench";',
        used,
      ),
    ).toEqual([]);
    expect(
      scanFileContent("apps/server/test/mobile-sign-in.test.ts", "no origin here", used),
    ).toEqual([]);
    expect(
      scanFileContent(
        "apps/server/test/account-login-cutover.test.ts",
        '"/api/auth/electron/token"',
        used,
      ),
    ).toEqual([]);
    expect(
      scanFileContent("crates/sigo-skills/src/store/mod.rs", 'namespace: "skills",', used),
    ).toEqual([]);
    expect([...used].map(String)).toEqual([
      String(/^crates\/sigo-relay-initiator\//),
      String(/^apps\/server\/test\/account-login-cutover\.test\.ts$/),
      String(/^crates\/sigo-(?:bots|connectors|routines|model-access|skills)\//),
    ]);

    const stale = staleAllowlistViolations(used);
    expect(stale.map((v) => v.ruleId)).toEqual(["stale-allowlist-entry", "stale-allowlist-entry"]);
    expect(stale.map((v) => v.message).join("\n")).toContain("mobile-sign-in");
    expect(
      staleAllowlistViolations(new Set(FORBIDDEN_RULES.flatMap((r) => r.allowlist ?? []))),
    ).toEqual([]);
  });

  test("allows the Relay peer pool origin and rejects the retired Account exchange", () => {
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
    ).toEqual([expect.objectContaining({ ruleId: "no-electron-account-exchange" })]);
    expect(
      scanFileContent(
        "docs/adr/0087-native-desktop-workbench-on-nsh.md",
        "apps/desktop-electron and packages/terminal-view",
      ),
    ).toEqual([]);
  });
});
