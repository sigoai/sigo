import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

import { test } from "vitest";

import { checkBoundary, checkSpecServerImportBoundary } from "../boundaries.mjs";

const root = cwd();
const domain = resolve(root, "contexts/access/src/domain/device.ts");
const web = resolve(root, "apps/web/src/main.tsx");

test("包边界拦截私有路径、反向依赖和领域层 React", () => {
  assert.ok(checkBoundary(root, domain, "../../../terminals/src/contract.js"));
  assert.ok(checkBoundary(root, domain, "@sigo/terminals/src/contract"));
  assert.ok(checkBoundary(root, domain, "@sigo/web/assets"));
  assert.ok(checkBoundary(root, domain, "react/jsx-runtime"));
  assert.ok(checkBoundary(root, domain, "../headless/use-device.js"));
  assert.ok(checkBoundary(root, web, "@sigo/access/server"));
  assert.equal(checkBoundary(root, web, "@sigo/access/contract"), null);
});

test("Vite 资源后缀（?url）按去掉后缀的导出路径检查", () => {
  assert.equal(checkBoundary(root, web, "@sigo/terminal-vt/ghostty-vt.wasm?url"), null);
  assert.ok(checkBoundary(root, web, "@sigo/terminal-vt/dist/ghostty-vt.wasm?url"));
});

test("包边界按包名区分同名部署目录和 context 目录", () => {
  const connector = resolve(root, "contexts/environment/src/infrastructure/relay-connector.ts");
  assert.equal(checkBoundary(root, connector, "@sigo/relay/contract"), null);
  assert.ok(checkBoundary(root, connector, "@sigo/relay/src/contract.js"));
});

test("Electron Desktop cannot import Environment server entrypoints", () => {
  const main = resolve(root, "apps/desktop-electron/src/main.ts");
  for (const specifier of [
    "@sigo/terminals/server",
    "@sigo/notifications/server",
    // Environment identity and account linking belong to environment: main process asks Host daemon via local owner API (SIGO-158 review S1).
    "@sigo/environment/server",
  ])
    assert.ok(checkBoundary(root, main, specifier), specifier);
  for (const file of ["account.ts", "main-host-daemon.ts"])
    assert.ok(
      checkBoundary(
        root,
        resolve(root, "apps/desktop-electron/src", file),
        "@sigo/environment/server",
      ),
      file,
    );
  assert.equal(checkBoundary(root, main, "@sigo/terminals/contract"), null);
  assert.equal(checkBoundary(root, main, "@sigo/environment/contract"), null);
});

test("Electron desktop main process holds no device key or relay connection (SIGO-167)", () => {
  for (const file of ["main.ts", "relay-account.ts"]) {
    const source = resolve(root, "apps/desktop-electron/src", file);
    for (const specifier of ["@sigo/relay/client", "@sigo/access/client"])
      assert.ok(checkBoundary(root, source, specifier), `${file} ${specifier}`);
    assert.equal(checkBoundary(root, source, "@sigo/accounts/client"), null);
    assert.equal(checkBoundary(root, source, "@sigo/relay/contract"), null);
  }
});

test("ADR-0087 restricts NSH Desktop TSX shell to @sigo/{keymap,commands,design-tokens} only", () => {
  const nshApp = resolve(root, "apps/desktop/src/App.tsx");
  for (const allowed of [
    "@sigo/keymap",
    "@sigo/commands",
    "@sigo/design-tokens",
    "nsh",
    "nsh/desktop",
    "sigo-native",
  ]) {
    assert.equal(checkBoundary(root, nshApp, allowed), null, `should allow ${allowed}`);
  }
  for (const forbidden of [
    "@sigo/terminals/contract",
    "@sigo/layout/contract",
    "@sigo/environment/contract",
    "@sigo/daemon-protocol",
    "@sigo/desktop-bridge",
    "@sigo/state",
    "@sigo/state/react",
    "react",
    "react-dom",
    "@tanstack/react-query",
    "zustand",
    "./gen/protocol.ts",
  ]) {
    assert.ok(checkBoundary(root, nshApp, forbidden), `should block ${forbidden}`);
  }
});

test("禁用注释必须写原因", async () => {
  const { missingDisableReason } = await import("../oxlint-plugin-sigo.mjs");
  assert.ok(missingDisableReason(" oxlint-disable-next-line eslint/no-debugger"));
  assert.ok(missingDisableReason(" eslint-disable react-hooks/refs "));
  assert.ok(missingDisableReason(" eslint-disable-line no-debugger -- "));
  assert.equal(
    missingDisableReason(" oxlint-disable-next-line eslint/no-debugger -- 调试入口"),
    null,
  );
  assert.equal(missingDisableReason(" 普通注释 eslint-disable 只是提到"), null);
});

test("视觉值回退门：一份范围表覆盖 web 与 mobile 壳", async () => {
  const { visualShellOf } = await import("../oxlint-plugin-sigo.mjs");
  assert.equal(
    visualShellOf(root, resolve(root, "apps/web/src/features/settings/settings-dialog.tsx")),
    "web",
  );
  // Before merge, web `.ts` was covered only by the hex rule; now both share one scope.
  assert.equal(visualShellOf(root, resolve(root, "apps/web/src/terminal-theme.ts")), "web");
  assert.equal(visualShellOf(root, resolve(root, "apps/mobile/src/app/home.tsx")), "mobile");
  // Component library, generated artifacts, tests, styles.css, and packages outside shells are excluded.
  assert.equal(visualShellOf(root, resolve(root, "apps/web/src/ui/tabs.tsx")), null);
  assert.equal(visualShellOf(root, resolve(root, "apps/web/src/styles.css")), null);
  assert.equal(visualShellOf(root, resolve(root, "apps/web/src/app.test.tsx")), null);
  assert.equal(
    visualShellOf(root, resolve(root, "apps/mobile/src/platform/theme/palette.generated.ts")),
    null,
  );
  assert.equal(visualShellOf(root, resolve(root, "apps/desktop-electron/src/tray.ts")), null);
  assert.equal(visualShellOf(root, resolve(root, "apps/desktop/src/App.tsx")), "desktop");
});

test("壳代码不写字面色值，含类名里的 -[#hex] 任意值", async () => {
  const { isColorLiteral, shellVisualLiteral } = await import("../oxlint-plugin-sigo.mjs");
  const web = resolve(root, "apps/web/src/features/settings/settings-dialog.tsx");
  const webTs = resolve(root, "apps/web/src/terminal-theme.ts");
  const mobile = resolve(root, "apps/mobile/src/terminal-observer.tsx");
  const ui = resolve(root, "apps/web/src/ui/button.tsx");
  assert.ok(shellVisualLiteral(root, web, "#4F57D9"));
  assert.ok(shellVisualLiteral(root, web, "rgba(0,0,0,0.4)"));
  assert.ok(shellVisualLiteral(root, web, "rounded-md bg-[#4F57D9] p-2"));
  assert.ok(shellVisualLiteral(root, webTs, "hover:border-[#11223344]"));
  assert.ok(shellVisualLiteral(root, mobile, "#fff"));
  assert.ok(shellVisualLiteral(root, mobile, "text-[#fff]"));
  assert.equal(shellVisualLiteral(root, web, "#main"), null);
  assert.equal(shellVisualLiteral(root, webTs, "bg-accent text-fg"), null);
  assert.equal(shellVisualLiteral(root, ui, "bg-[#4F57D9]"), null);
  assert.ok(isColorLiteral(" oklch(0.7 0.1 250) "));
  assert.equal(isColorLiteral("bg-accent"), false);
});

test("web 壳不写 px 任意值类名，也不在样式对象里写 px 值", async () => {
  const { shellVisualLiteral, shellVisualProperty } = await import("../oxlint-plugin-sigo.mjs");
  const web = resolve(root, "apps/web/src/features/settings/settings-dialog.tsx");
  const mobile = resolve(root, "apps/mobile/src/terminal-observer.tsx");
  assert.ok(shellVisualLiteral(root, web, "text-[13px] font-medium"));
  assert.ok(shellVisualLiteral(root, web, "w-[calc(100%-12px)]"));
  assert.equal(shellVisualLiteral(root, web, "text-body gap-2 tracking-[0.12em]"), null);
  // NativeWind layout arbitrary values in mobile are outside scope.
  assert.equal(shellVisualLiteral(root, mobile, "h-[52px] w-full"), null);
  // style={{ width: "12px" }}
  assert.ok(shellVisualProperty("web", "width", "12px"));
  assert.ok(shellVisualProperty("web", "padding", "0 12px"));
  assert.equal(shellVisualProperty("web", "width", "100%"), null);
  assert.equal(shellVisualProperty("web", "width", undefined), null);
});

test("壳样式对象的字号键：web 拦写死的数字，mobile 一律走字号档", async () => {
  const { shellVisualProperty } = await import("../oxlint-plugin-sigo.mjs");
  // style={{ fontSize: 13 }}
  assert.ok(shellVisualProperty("web", "fontSize", 13));
  assert.ok(shellVisualProperty("web", "lineHeight", 1.5));
  assert.equal(shellVisualProperty("web", "fontSize", undefined), null);
  // Icon dimensions such as size={18} are outside scope.
  assert.equal(shellVisualProperty("web", "size", 18), null);
  assert.ok(shellVisualProperty("mobile", "fontSize", 15));
  assert.ok(shellVisualProperty("mobile", "lineHeight", 20));
  assert.ok(shellVisualProperty("mobile", "letterSpacing", undefined));
  // fontWeight is not a visual token value.
  assert.equal(shellVisualProperty("mobile", "fontWeight", "600"), null);
  assert.equal(shellVisualProperty("mobile", "size", 18), null);
});

test("motion 只经 web 的 ui/motion 入口导入，mobile 不用 motion", async () => {
  const { motionImportViolation } = await import("../motion-rule.mjs");
  const shell = resolve(root, "apps/web/src/workbench-sidebar.tsx");
  const library = resolve(root, "apps/web/src/ui/sheet.tsx");
  const entry = resolve(root, "apps/web/src/ui/motion/provider.tsx");
  const mobile = resolve(root, "apps/mobile/src/ui/tabs.tsx");
  assert.ok(motionImportViolation(root, shell, "motion/react"));
  assert.ok(motionImportViolation(root, library, "motion/react-m"));
  assert.ok(motionImportViolation(root, shell, "framer-motion"));
  assert.ok(motionImportViolation(root, shell, "motion-dom"));
  assert.match(motionImportViolation(root, mobile, "motion/react"), /reanimated/);
  assert.equal(motionImportViolation(root, entry, "motion/react"), null);
  assert.equal(motionImportViolation(root, shell, "./ui/motion/index.ts"), null);
  // Other packages whose names start with "motion" are not blocked.
  assert.equal(motionImportViolation(root, shell, "motionless"), null);
});

test("transition 的时序键不写字面量，目标值和非字面量不拦", async () => {
  const { isTimingLiteral, motionLiteralScope } = await import("../motion-rule.mjs");
  const number = (value) => ({ type: "Literal", value });
  const array = (...values) => ({ type: "ArrayExpression", elements: values.map(number) });
  const identifier = { type: "Identifier", name: "motionDuration" };
  assert.ok(isTimingLiteral("duration", number(0.2)));
  assert.ok(isTimingLiteral("ease", array(0.4, 0, 0.2, 1)));
  assert.ok(isTimingLiteral("ease", number("easeOut")));
  assert.ok(isTimingLiteral("stiffness", number(400)));
  assert.equal(isTimingLiteral("duration", identifier), false);
  assert.equal(isTimingLiteral("y", number(4)), false);
  assert.equal(isTimingLiteral("type", number("spring")), false);
  assert.ok(motionLiteralScope(root, resolve(root, "apps/web/src/workbench-sidebar.tsx")));
  assert.ok(motionLiteralScope(root, resolve(root, "apps/web/src/ui/sheet.tsx")));
  assert.equal(motionLiteralScope(root, resolve(root, "apps/web/src/ui/motion/presets.ts")), false);
  assert.equal(motionLiteralScope(root, resolve(root, "apps/web/src/app.test.tsx")), false);
  assert.equal(motionLiteralScope(root, resolve(root, "apps/mobile/src/ui/tabs.tsx")), false);
});

test("sigo/ui-copy enforces English-only UI copy across Web and Mobile (SIGO-337)", async () => {
  const {
    default: plugin,
    uiCopyScope,
    uiCopyViolation,
  } = await import("../oxlint-plugin-sigo.mjs");
  const web = resolve(root, "apps/web/src/features/settings/settings-dialog.tsx");
  const webUi = resolve(root, "apps/web/src/ui/status-badge.tsx");
  const webTs = resolve(root, "apps/web/src/features/workbench/pane-status.ts");
  const mobile = resolve(root, "apps/mobile/src/home-tabs.tsx");
  const mobileUi = resolve(root, "apps/mobile/src/ui/primitives/status-badge/StatusBadge.tsx");
  const fontWarmup = resolve(root, "apps/web/src/features/workbench/font-warmup.ts");
  const webTest = resolve(root, "apps/web/src/features/workbench/terminal-clipboard.test.ts");
  const mobileTest = resolve(root, "apps/mobile/src/inbox/inbox-view.test.ts");
  const mobileGenerated = resolve(root, "apps/mobile/src/platform/theme/palette.generated.ts");
  const outside = resolve(root, "contexts/notifications/src/contract.ts");

  // Scope covers non-test Web & Mobile source files including ui/**.
  for (const file of [web, webUi, webTs, mobile, mobileUi]) {
    assert.equal(uiCopyScope(root, file), true, file);
  }
  // Scope excludes exempted font-warmup, tests, generated theme files, and non-UI packages.
  for (const file of [fontWarmup, webTest, mobileTest, mobileGenerated, outside]) {
    assert.equal(uiCopyScope(root, file), false, file);
  }

  // Pure English UI copy and non-CJK typographic symbols pass.
  for (const text of [
    "Sign out",
    "Retry",
    "All terminals",
    "Terminal output",
    "Needs you · 2 min",
    "Reconnecting…",
    "claude · worktree",
    "relay.example.com",
    "⌘J",
    "  ",
  ]) {
    assert.equal(uiCopyViolation(root, web, text), null, text);
    assert.equal(uiCopyViolation(root, webUi, text), null, text);
    assert.equal(uiCopyViolation(root, mobile, text), null, text);
    assert.equal(uiCopyViolation(root, mobileUi, text), null, text);
  }

  // CJK ideographs and full-width punctuation are blocked in Web/Mobile source (including ui/**).
  for (const text of ["退出这台电脑", "Space 预览", "刚刚", "电脑、手机", "（测试）"]) {
    assert.ok(uiCopyViolation(root, web, text), `web should reject: ${text}`);
    assert.ok(uiCopyViolation(root, webUi, text), `web ui should reject: ${text}`);
    assert.ok(uiCopyViolation(root, webTs, text), `web ts should reject: ${text}`);
    assert.ok(uiCopyViolation(root, mobile, text), `mobile should reject: ${text}`);
    assert.ok(uiCopyViolation(root, mobileUi, text), `mobile ui should reject: ${text}`);
  }

  // Exempted font-warmup and test files are allowed to contain CJK strings.
  assert.equal(uiCopyViolation(root, fontWarmup, "等你回复 · 刚刚 终端"), null);
  assert.equal(uiCopyViolation(root, webTest, "中文剪贴板测试"), null);
  assert.equal(uiCopyViolation(root, mobileTest, "刚刚"), null);
  assert.equal(uiCopyViolation(root, outside, "有新提醒，打开应用查看。"), null);

  // AST rule visitors: report CJK in JSXText, JSXAttribute, string Literal, and TemplateElement.
  const reported = [];
  const listeners = plugin.rules["ui-copy"].create({
    cwd: root,
    filename: web,
    report: (issue) => reported.push(issue),
  });
  listeners.JSXText?.({ value: "Sign out" });
  listeners.JSXAttribute?.({
    name: { name: "aria-label" },
    value: { type: "Literal", value: "All terminals" },
  });
  listeners.Literal?.({ type: "Literal", value: "Needs you" });
  listeners.Literal?.({ type: "Literal", value: /中文/, regex: { pattern: "中文", flags: "" } });
  listeners.TemplateElement?.({ value: { cooked: "Reconnecting in " } });
  assert.equal(reported.length, 0, "English copy and RegExp literals should not be reported");

  listeners.JSXText?.({ value: "退出登录" });
  const attrLiteral = { type: "Literal", value: "全部终端" };
  listeners.JSXAttribute?.({ name: { name: "aria-label" }, value: attrLiteral });
  // Literal child of JSXAttribute must not double-report.
  listeners.Literal?.({ ...attrLiteral, parent: { type: "JSXAttribute" } });
  listeners.Literal?.({ type: "Literal", value: "电脑离线" });
  listeners.TemplateElement?.({ value: { cooked: "刚刚输入" } });
  assert.equal(
    reported.length,
    4,
    "Should report once each for JSXText, JSXAttribute, Literal, TemplateElement",
  );

  // Exempted file produces no visitors and no reports.
  const exemptReported = [];
  const exemptListeners = plugin.rules["ui-copy"].create({
    cwd: root,
    filename: fontWarmup,
    report: (issue) => exemptReported.push(issue),
  });
  assert.deepEqual(Object.keys(exemptListeners), []);
  assert.deepEqual(exemptReported, []);
});

test("sigo/english-comments forbids CJK characters and full-width punctuation in comments (ADR-0029)", async () => {
  const { default: plugin, englishCommentViolation } = await import("../oxlint-plugin-sigo.mjs");

  // English comments and standard ASCII / non-CJK typographic symbols pass.
  for (const comment of [
    " Keep terminal alive while pane is closed.",
    " oxlint-disable-next-line sigo/english-comments -- CJK width example",
    " Arrow -> and em-dash — plus ellipsis… and shortcut ⌘J",
    " ",
    "",
  ]) {
    assert.equal(englishCommentViolation(comment), null, comment);
  }

  // CJK ideographs and CJK/full-width punctuation are rejected.
  for (const comment of [
    " 中文注释",
    " English with full-width comma，oops",
    " English with full-width colon：oops",
    " English with CJK brackets 「test」",
    " English with full-width parens （note）",
    " oxlint-disable-next-line sigo/ui-copy -- 中文原因",
  ]) {
    assert.ok(englishCommentViolation(comment), `should reject: ${comment}`);
  }

  // AST rule visitor reports each offending comment at its location.
  const reported = [];
  const comments = [
    { value: " Clean English comment", loc: { start: { line: 1, column: 0 } } },
    { value: " 这里有中文", loc: { start: { line: 2, column: 0 } } },
    { value: " Full-width colon：here", loc: { start: { line: 3, column: 0 } } },
  ];
  const listeners = plugin.rules["english-comments"].create({
    sourceCode: { getAllComments: () => comments },
    report: (issue) => reported.push(issue),
  });
  listeners.Program();
  assert.equal(reported.length, 2);
  assert.deepEqual(
    reported.map((item) => item.loc.start.line),
    [2, 3],
  );
});

test("ADR-0031 quarantines @earendil-works/pi-*, chord, and subscription CLI SDKs inside @sigo/pi-brain-adapter", () => {
  const adapter = resolve(root, "packages/pi-brain-adapter/src/index.ts");
  const tooling = resolve(root, "packages/bot-tooling/src/index.ts");
  const botsServer = resolve(root, "contexts/bots/src/server.ts");
  const desktopMain = resolve(root, "apps/desktop-electron/src/main.ts");
  const relay = resolve(root, "apps/relay/src/index.ts");

  const quarantined = [
    "@earendil-works/pi-durable",
    "@earendil-works/pi-durable/storage/sqlite/node",
    "@earendil-works/pi-durable/tool-search",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-ai/providers/faux",
    "@earendil-works/pi-schema",
    "@earendil-works/chord",
    "@earendil-works/chord/output",
    "@anthropic-ai/claude-agent-sdk",
    "@anthropic-ai/claude-code",
    "@openai/codex-sdk",
    "@agentclientprotocol/sdk",
  ];

  for (const specifier of quarantined) {
    assert.equal(checkBoundary(root, adapter, specifier), null, `adapter may import ${specifier}`);
    for (const caller of [tooling, botsServer, desktopMain, relay]) {
      assert.ok(
        checkBoundary(root, caller, specifier),
        `${caller} must not import quarantined package ${specifier}`,
      );
    }
  }
});

test("ADR-0031 forbids horizontal sibling imports among the five Environment Bot contexts", () => {
  const siblings = ["bots", "skills", "routines", "connectors", "model-access"];
  for (const from of siblings) {
    const serverFile = resolve(root, `contexts/${from}/src/server.ts`);
    const contractFile = resolve(root, `contexts/${from}/src/contract.ts`);
    for (const to of siblings) {
      if (from === to) continue;
      for (const entry of ["/server", "/contract", "/client", "/headless"]) {
        assert.ok(
          checkBoundary(root, serverFile, `@sigo/${to}${entry}`),
          `${from}/server must not import @sigo/${to}${entry}`,
        );
        assert.ok(
          checkBoundary(root, contractFile, `@sigo/${to}${entry}`),
          `${from}/contract must not import @sigo/${to}${entry}`,
        );
      }
    }
  }

  // Allowed imports: foundation packages and approved contract edges.
  assert.equal(
    checkBoundary(root, resolve(root, "contexts/bots/src/server.ts"), "@sigo/bot-tooling"),
    null,
  );
  assert.equal(
    checkBoundary(root, resolve(root, "contexts/bots/src/server.ts"), "@sigo/terminals/contract"),
    null,
  );
  assert.equal(
    checkBoundary(root, resolve(root, "contexts/bots/src/headless/index.ts"), "react"),
    null,
  );
  assert.ok(checkBoundary(root, resolve(root, "contexts/bots/src/server.ts"), "react"));
});

test("ADR-0031 enforces cloud-environments dependencies, foundation DAG, and desktop/client server guards", () => {
  const cloudServer = resolve(root, "contexts/cloud-environments/src/server.ts");
  assert.equal(checkBoundary(root, cloudServer, "@sigo/accounts/contract"), null);
  assert.equal(checkBoundary(root, cloudServer, "@sigo/relay/contract"), null);
  assert.equal(checkBoundary(root, cloudServer, "@sigo/sqlite-store"), null);
  assert.ok(checkBoundary(root, cloudServer, "@sigo/accounts/server"));
  assert.ok(checkBoundary(root, cloudServer, "@sigo/bots/contract"));
  assert.ok(checkBoundary(root, cloudServer, "@sigo/bots/server"));

  // Foundation DAG: sqlite-store <- decision-protocol <- bot-tooling <- pi-brain-adapter
  assert.equal(
    checkBoundary(
      root,
      resolve(root, "packages/pi-brain-adapter/src/index.ts"),
      "@sigo/bot-tooling",
    ),
    null,
  );
  assert.equal(
    checkBoundary(
      root,
      resolve(root, "packages/bot-tooling/src/index.ts"),
      "@sigo/decision-protocol",
    ),
    null,
  );
  assert.ok(
    checkBoundary(
      root,
      resolve(root, "packages/sqlite-store/src/index.ts"),
      "@sigo/decision-protocol",
    ),
  );
  assert.ok(
    checkBoundary(
      root,
      resolve(root, "packages/decision-protocol/src/index.ts"),
      "@sigo/bot-tooling",
    ),
  );
  assert.ok(
    checkBoundary(
      root,
      resolve(root, "packages/bot-tooling/src/index.ts"),
      "@sigo/pi-brain-adapter",
    ),
  );
  assert.ok(
    checkBoundary(root, resolve(root, "packages/bot-tooling/src/index.ts"), "@sigo/bots/contract"),
  );

  // Desktop main process cannot import bot environment server entries or pi-brain-adapter.
  const desktopMain = resolve(root, "apps/desktop-electron/src/main.ts");
  for (const specifier of [
    "@sigo/bots/server",
    "@sigo/skills/server",
    "@sigo/routines/server",
    "@sigo/connectors/server",
    "@sigo/model-access/server",
    "@sigo/pi-brain-adapter",
  ]) {
    assert.ok(checkBoundary(root, desktopMain, specifier), `desktop main must block ${specifier}`);
  }

  // Web and Mobile clients cannot import pi-brain-adapter or bot server entries.
  const mobile = resolve(root, "apps/mobile/src/home-tabs.tsx");
  assert.ok(checkBoundary(root, web, "@sigo/pi-brain-adapter"));
  assert.ok(checkBoundary(root, mobile, "@sigo/pi-brain-adapter"));
  assert.ok(checkBoundary(root, web, "@sigo/bots/server"));
  assert.equal(checkBoundary(root, web, "@sigo/bots/contract"), null);
  assert.equal(checkBoundary(root, web, "@sigo/bots/headless"), null);
});

test("ADR-0038 enforces @sigo/files boundaries across clients, desktop, headless, and sibling contexts", () => {
  const filesContract = resolve(root, "contexts/files/src/contract.ts");
  const filesServer = resolve(root, "contexts/files/src/server.ts");
  const filesClient = resolve(root, "contexts/files/src/client.ts");
  const filesHeadless = resolve(root, "contexts/files/src/headless/index.ts");
  const desktopMain = resolve(root, "apps/desktop-electron/src/main.ts");
  const mobile = resolve(root, "apps/mobile/src/home-tabs.tsx");

  // React-free contract/server/client; headless allows react but forbids react-dom and react-native.
  assert.ok(checkBoundary(root, filesContract, "react"));
  assert.ok(checkBoundary(root, filesServer, "react"));
  assert.ok(checkBoundary(root, filesClient, "react"));
  assert.equal(checkBoundary(root, filesHeadless, "react"), null);
  assert.ok(checkBoundary(root, filesHeadless, "react-dom"));
  assert.ok(checkBoundary(root, filesHeadless, "react-native"));

  // Server entry is blocked in web, mobile, and desktop main.
  assert.ok(checkBoundary(root, desktopMain, "@sigo/files/server"));
  assert.ok(checkBoundary(root, web, "@sigo/files/server"));
  assert.ok(checkBoundary(root, mobile, "@sigo/files/server"));

  // Clients may import contract, client, and headless; desktop main may import contract.
  assert.equal(checkBoundary(root, web, "@sigo/files/contract"), null);
  assert.equal(checkBoundary(root, web, "@sigo/files/client"), null);
  assert.equal(checkBoundary(root, web, "@sigo/files/headless"), null);
  assert.equal(checkBoundary(root, mobile, "@sigo/files/client"), null);
  assert.equal(checkBoundary(root, desktopMain, "@sigo/files/contract"), null);

  // No other context may depend back on @sigo/files.
  assert.ok(
    checkBoundary(root, resolve(root, "contexts/terminals/src/server.ts"), "@sigo/files/contract"),
  );
  assert.ok(
    checkBoundary(root, resolve(root, "contexts/environment/src/server.ts"), "@sigo/files/server"),
  );

  // Inside @sigo/files, only server files may import @sigo/environment/server (hardened Git runner & machine target port).
  assert.equal(checkBoundary(root, filesServer, "@sigo/environment/server"), null);
  assert.ok(checkBoundary(root, filesContract, "@sigo/environment/server"));
  assert.ok(checkBoundary(root, filesClient, "@sigo/environment/server"));
  assert.ok(checkBoundary(root, filesHeadless, "@sigo/environment/server"));
});

test("ADR-0059 confines TanStack DB to the sync client and Workspace bindings", () => {
  const syncClient = resolve(root, "packages/sync-client/src/index.ts");
  const workspacesClient = resolve(root, "contexts/workspaces/src/client.ts");
  const workspacesHeadless = resolve(root, "contexts/workspaces/src/headless/index.ts");
  const workspacesServer = resolve(root, "contexts/workspaces/src/server.ts");
  const tasksClient = resolve(root, "contexts/tasks/src/client.ts");

  assert.equal(checkBoundary(root, syncClient, "@tanstack/db"), null);
  assert.ok(checkBoundary(root, syncClient, "@tanstack/react-db"));
  assert.equal(checkBoundary(root, workspacesClient, "@tanstack/db"), null);
  assert.ok(checkBoundary(root, workspacesClient, "@tanstack/react-db"));
  assert.equal(checkBoundary(root, workspacesHeadless, "@tanstack/db"), null);
  assert.equal(checkBoundary(root, workspacesHeadless, "@tanstack/react-db"), null);
  assert.ok(checkBoundary(root, workspacesServer, "@tanstack/react-db"));
  assert.ok(checkBoundary(root, web, "@tanstack/db"));
  assert.ok(checkBoundary(root, web, "@tanstack/react-db"));
  assert.ok(checkBoundary(root, tasksClient, "@tanstack/db"));
});

test("ADR-0060 quarantines yjs and y-partyserver inside @sigo/collab", () => {
  const collabSchema = resolve(root, "packages/collab/src/schema.ts");
  const collabServer = resolve(root, "packages/collab/src/server.ts");
  const collabClient = resolve(root, "packages/collab/src/client.ts");
  const serverCollabRoom = resolve(root, "apps/server/src/collab-room.ts");
  const tasksClient = resolve(root, "contexts/tasks/src/client.ts");

  for (const specifier of [
    "yjs",
    "y-partyserver",
    "y-protocols/sync",
    "y-prosemirror",
    "@tiptap/y-tiptap",
  ]) {
    assert.equal(
      checkBoundary(root, collabServer, specifier),
      null,
      `collab may import ${specifier}`,
    );
    assert.ok(checkBoundary(root, web, specifier), `web must not import ${specifier}`);
    assert.ok(
      checkBoundary(root, serverCollabRoom, specifier),
      `apps/server must not import ${specifier}`,
    );
    assert.ok(
      checkBoundary(root, tasksClient, specifier),
      `contexts/tasks must not import ${specifier}`,
    );
  }
  // @sigo/collab must remain React-free and client shells cannot import @sigo/collab/server.
  assert.ok(checkBoundary(root, collabSchema, "react"));
  assert.ok(checkBoundary(root, collabClient, "react"));
  assert.ok(checkBoundary(root, web, "@sigo/collab/server"));
  assert.equal(checkBoundary(root, web, "@sigo/collab/client"), null);
  assert.equal(checkBoundary(root, web, "@sigo/collab/schema"), null);
});

test("ADR-0072 / SIGO-829 blocks all E2E specs from directly importing context server modules", () => {
  const freshSpec = resolve(root, "tooling/tests/new-feature.spec.ts");
  const runtimeSpec = resolve(root, "tooling/tests/runtime-ondemand.spec.ts");
  const helperFile = resolve(root, "tooling/tests/local-environment.ts");

  for (const spec of [freshSpec, runtimeSpec]) {
    for (const specifier of [
      "../../contexts/access/src/server.ts",
      "../../contexts/bots/src/server.ts",
      "@sigo/bots/server",
      "#test-fixtures/access-server",
    ]) {
      assert.ok(checkBoundary(root, spec, specifier), `${spec} must not import ${specifier}`);
      assert.ok(
        checkSpecServerImportBoundary(root, spec, specifier),
        `checkSpecServerImportBoundary should reject ${specifier} in ${spec}`,
      );
    }

    // Contracts, shared packages, and test helpers remain allowed in specs.
    for (const allowed of [
      "../../contexts/terminals/src/contract.ts",
      "../../contexts/bots/src/contract.ts",
      "@sigo/daemon-protocol",
      "./local-environment.ts",
      "./proto-backend/index.ts",
    ]) {
      assert.equal(checkBoundary(root, spec, allowed), null, `${spec} may import ${allowed}`);
    }
  }

  // Test helper modules (non-.spec.ts) are outside the spec-only ban.
  assert.equal(
    checkSpecServerImportBoundary(root, helperFile, "../../contexts/access/src/server.ts"),
    null,
  );

  // Every E2E spec in tooling/tests/*.spec.ts must be free of forbidden server imports (zero allowlist).
  const importPattern = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g;
  const specsDir = resolve(root, "tooling/tests");
  for (const entry of readdirSync(specsDir)) {
    if (!entry.endsWith(".spec.ts")) continue;
    const absPath = resolve(specsDir, entry);
    const content = readFileSync(absPath, "utf8");
    for (const match of content.matchAll(importPattern)) {
      const spec = match[1];
      if (!spec) continue;
      assert.equal(
        checkSpecServerImportBoundary(root, absPath, spec),
        null,
        `E2E spec tooling/tests/${entry} must not import forbidden server module ${spec}`,
      );
    }
  }
});

test("ADR-0069 enforces @sigo/documents boundaries and Workspace context DAG (workspaces <- tasks <- documents)", () => {
  const documentsContract = resolve(root, "contexts/documents/src/contract.ts");
  const documentsClient = resolve(root, "contexts/documents/src/client.ts");
  const documentsHeadless = resolve(root, "contexts/documents/src/headless/index.ts");
  const documentsServer = resolve(root, "contexts/documents/src/server.ts");
  const workspacesServer = resolve(root, "contexts/workspaces/src/server.ts");
  const workspacesClient = resolve(root, "contexts/workspaces/src/client.ts");
  const tasksServer = resolve(root, "contexts/tasks/src/server.ts");
  const tasksClient = resolve(root, "contexts/tasks/src/client.ts");
  const mobile = resolve(root, "apps/mobile/src/home-tabs.tsx");
  const server = resolve(root, "apps/server/src/workspace-store-wiring.ts");

  // Acyclic Workspace context DAG: workspaces <- tasks <- documents.
  assert.ok(checkBoundary(root, workspacesServer, "@sigo/documents/server"));
  assert.ok(checkBoundary(root, workspacesClient, "@sigo/documents/client"));
  assert.ok(checkBoundary(root, workspacesClient, "@sigo/documents/contract"));
  assert.ok(checkBoundary(root, workspacesServer, "@sigo/tasks/server"));
  assert.ok(checkBoundary(root, tasksServer, "@sigo/documents/server"));
  assert.ok(checkBoundary(root, tasksClient, "@sigo/documents/contract"));
  assert.equal(checkBoundary(root, documentsContract, "@sigo/workspaces/contract"), null);
  assert.equal(checkBoundary(root, documentsClient, "@sigo/workspaces/client"), null);
  assert.equal(checkBoundary(root, documentsHeadless, "@sigo/workspaces/headless"), null);
  assert.equal(checkBoundary(root, documentsServer, "@sigo/workspaces/server"), null);
  assert.equal(checkBoundary(root, documentsServer, "@sigo/tasks/contract"), null);

  // React-free contract/client/server; headless allows react only.
  assert.ok(checkBoundary(root, documentsContract, "react"));
  assert.ok(checkBoundary(root, documentsClient, "react"));
  assert.ok(checkBoundary(root, documentsServer, "react"));
  assert.equal(checkBoundary(root, documentsHeadless, "react"), null);
  assert.ok(checkBoundary(root, documentsHeadless, "react-dom"));
  assert.ok(checkBoundary(root, documentsHeadless, "react-native"));

  // Client shells cannot import server entrypoint; server apps can import contract/server.
  assert.ok(checkBoundary(root, web, "@sigo/documents/server"));
  assert.ok(checkBoundary(root, mobile, "@sigo/documents/server"));
  assert.equal(checkBoundary(root, web, "@sigo/documents/contract"), null);
  assert.equal(checkBoundary(root, web, "@sigo/documents/client"), null);
  assert.equal(checkBoundary(root, web, "@sigo/documents/headless"), null);
  assert.equal(checkBoundary(root, server, "@sigo/documents/server"), null);

  // Quarantined libraries remain forbidden inside @sigo/documents.
  assert.ok(checkBoundary(root, documentsClient, "@tanstack/db"));
  assert.ok(checkBoundary(root, documentsHeadless, "@tanstack/react-db"));
  assert.ok(checkBoundary(root, documentsServer, "yjs"));
  assert.ok(checkBoundary(root, documentsClient, "yjs"));
});
