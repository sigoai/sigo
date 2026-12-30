// Machine-checkable design decision rules (SIGO-147): stage bad inputs and valid patterns in a temp directory,
// run the real oxlint plugin, and verify error counts per file and rule. Pure functions test boundary cases separately.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { cwd } from "node:process";

import { afterAll, beforeAll, test } from "vitest";

import {
  blueIdentifierViolation,
  blueStringViolation,
  designRuleScope,
  focusVariantDim,
  hasIconGlyph,
  isDotClass,
} from "../design-decision-rules.mjs";

const root = cwd();
const RULES = ["blue-in-progress-only", "no-unread-dot", "no-dim-unfocused-pane", "no-emoji-icon"];

const FIXTURES = {
  // ---- blue-in-progress-only
  "apps/web/src/features/blue-bad.tsx": `
export function A() {
  return (
    <div>
      <span className="bg-blue-500" />
      <span className="hover:text-sky-400/50" />
      <span className="text-status-active" />
    </div>
  );
}
`,
  "apps/mobile/src/inbox/blue-bad.tsx": `
import { View } from "react-native";
export function A({ colors }: { colors: Record<string, string> }) {
  return <View style={{ backgroundColor: colors.statusActive }} className="bg-status-active-dim" />;
}
`,
  "apps/web/src/features/blue-good.tsx": `
import { StatusDot, statusTone } from "../../ui/index.ts";
export function A() {
  return (
    <div className="bg-accent text-indigo-500 border-violet-300">
      <StatusDot status="active" />
      <span className={statusTone("active")} />
    </div>
  );
}
`,
  "apps/web/src/ui/status-badge.tsx": `
const TONE = { active: "text-status-active" };
export const tone = TONE.active;
`,
  "apps/mobile/src/ui/primitives/status-badge/StatusBadge.tsx": `
const STATUS_TOKEN = { active: { color: "statusActive", bg: "bg-status-active" } };
export const token = STATUS_TOKEN.active;
`,

  // ---- no-unread-dot
  "apps/web/src/features/unread-bad.tsx": `
import { StatusDot } from "../../ui/index.ts";
export function A({ unread, entry }: { unread: boolean; entry: { mark: { read: boolean } } }) {
  return (
    <div>
      {unread && <span className="size-2 rounded-capsule bg-accent" />}
      {!entry.mark.read ? <StatusDot status="active" /> : null}
      <span className={unread ? "h-[6px] w-[6px] rounded-capsule bg-fill-primary" : "hidden"} />
    </div>
  );
}
`,
  "apps/web/src/features/unread-good.tsx": `
import { UnreadTitle } from "../../ui/index.ts";
export function A({ unread, online, noticeCount }: { unread: boolean; online: boolean; noticeCount: number }) {
  return (
    <div data-unread={unread}>
      <UnreadTitle unread={unread}>标题</UnreadTitle>
      {online && <span className="size-2 rounded-capsule bg-status-done" />}
      {noticeCount > 0 && <span className="size-2 rounded-capsule bg-status-attention" />}
      {unread && <span className="font-bold">未读</span>}
    </div>
  );
}
`,
  // The one named exception (design decision 0238): the Done mark of a conversation that was not opened.
  "apps/web/src/features/bots/bot-conversation-unread-mark.tsx": `
import { StatusDot } from "../../ui/index.ts";
export function BotConversationUnreadMark({ unread }: { unread: boolean }) {
  return (
    <span>
      {unread && <StatusDot status="done" />}
      {unread && <StatusDot status="attention" />}
      {unread && <span className="size-2 rounded-capsule bg-status-done" />}
    </span>
  );
}
`,
  // The phone has its own one file.
  "apps/mobile/src/bots/bot-conversation-unread-mark.tsx": `
import { StatusDot } from "../ui/index.ts";
export function BotConversationUnreadMark({ unread }: { unread: boolean }) {
  return (
    <>
      {unread && <StatusDot status="done" size="lg" />}
      {unread && <StatusDot status="attention" />}
    </>
  );
}
`,
  "apps/mobile/src/bots/unread-elsewhere-bad.tsx": `
import { StatusDot } from "../ui/index.ts";
export function A({ unread }: { unread: boolean }) {
  return unread && <StatusDot status="done" size="lg" />;
}
`,
  "apps/web/src/features/bots/unread-elsewhere-bad.tsx": `
import { StatusDot } from "../../ui/index.ts";
export function A({ unread }: { unread: boolean }) {
  return <div>{unread && <StatusDot status="done" />}</div>;
}
`,

  // ---- no-dim-unfocused-pane
  "apps/web/src/features/dim-bad.tsx": `
import { cn } from "../../ui/index.ts";
export function A({ focused, isFocused }: { focused: boolean; isFocused: boolean }) {
  return (
    <div>
      <div className={focused ? "" : "opacity-60"} />
      <div className={cn("p-2", !focused && "opacity-60")} />
      <div className="data-[focused=false]:opacity-60" />
      <div style={{ opacity: isFocused ? 1 : 0.6 }} />
      <div className={cn({ "opacity-50": !focused })} />
    </div>
  );
}
`,
  "apps/web/src/features/dim-good.tsx": `
import { cn } from "../../ui/index.ts";
export function A({ focused, disabled }: { focused: boolean; disabled: boolean }) {
  return (
    <div>
      <div className={focused ? "z-1 bg-surface-card shadow-lift" : "bg-surface-card-dim shadow-rest"} />
      <button className="disabled:opacity-50 hover:opacity-100 focus-visible:opacity-100" />
      <div className={cn(disabled && "opacity-60")} />
      <div className="group-data-[focused=true]/day:relative" />
    </div>
  );
}
`,

  // ---- no-emoji-icon
  "apps/web/src/features/emoji-bad.tsx": `
const ICON = { done: "✔" };
export function A({ n }: { n: number }) {
  return (
    <div>
      <span>✅ 完成</span>
      <button type="button">{"✕"}</button>
      <span>{ICON.done}</span>
      <span>{\`\${n} ✓\`}</span>
    </div>
  );
}
`,
  "apps/mobile/src/ui/patterns/chat/emoji-good.tsx": `
import { Text, View } from "react-native";
const namedReactions: Record<string, string> = { "👍": "赞", "❤️": "喜欢" };
const fixtures = [{ emoji: "🎉", count: 1 }];
function Picker(_props: { quickReactions: string[] }) {
  return null;
}
export function A() {
  return (
    <View>
      {/* 关闭钮画 ✕ 描边 SVG，注释不查 */}
      <Text>⏎ 发送 · ⌘K · ⌄</Text>
      <Text>© 2026 Sigo™</Text>
      <Picker quickReactions={["👍", "👀"]} />
      <Text>{namedReactions["👍"]}{fixtures.length}</Text>
      {/* oxlint-disable-next-line sigo/no-emoji-icon -- 模拟 agent 输出内容，不是图标。 */}
      <Text>{"lint ✓"}</Text>
    </View>
  );
}
`,

  // ---- Out of scope: tests, generated artifacts, non-rendering layers
  "apps/web/src/features/out-of-scope.test.tsx": `
export const A = () => <span className="bg-blue-500 text-status-active">✅</span>;
`,
  "apps/mobile/src/platform/theme/palette.generated.ts": `
export const palette = { statusActive: "#0A84FF", label: "✅" };
`,
  "packages/sample/src/sample.tsx": `
export const A = () => <span className="bg-blue-500">✅</span>;
`,
};

/** File -> rule -> count. */
const EXPECTED = {
  "apps/web/src/features/blue-bad.tsx": { "blue-in-progress-only": 3 },
  "apps/mobile/src/inbox/blue-bad.tsx": { "blue-in-progress-only": 2 },
  "apps/web/src/features/unread-bad.tsx": { "no-unread-dot": 3 },
  "apps/web/src/features/bots/bot-conversation-unread-mark.tsx": { "no-unread-dot": 2 },
  "apps/web/src/features/bots/unread-elsewhere-bad.tsx": { "no-unread-dot": 1 },
  "apps/mobile/src/bots/bot-conversation-unread-mark.tsx": { "no-unread-dot": 1 },
  "apps/mobile/src/bots/unread-elsewhere-bad.tsx": { "no-unread-dot": 1 },
  "apps/web/src/features/dim-bad.tsx": { "no-dim-unfocused-pane": 5 },
  "apps/web/src/features/emoji-bad.tsx": { "no-emoji-icon": 4 },
};

let workdir = "";
/** @type {Record<string, Record<string, number>>} */
let counts = {};

beforeAll(() => {
  workdir = mkdtempSync(join(tmpdir(), "sigo-design-rules-"));
  for (const [path, source] of Object.entries(FIXTURES)) {
    const file = join(workdir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  const config = {
    plugins: [],
    categories: {},
    jsPlugins: [resolve(root, "tooling/oxlint-plugin-sigo.mjs")],
    options: { reportUnusedDisableDirectives: "error" },
    rules: Object.fromEntries(RULES.map((rule) => [`sigo/${rule}`, "error"])),
  };
  writeFileSync(join(workdir, "oxlintrc.json"), JSON.stringify(config));
  let output = "";
  try {
    output = execFileSync(
      resolve(root, "node_modules/.bin/oxlint"),
      ["-c", "oxlintrc.json", "--format", "json", "apps", "packages"],
      { cwd: workdir, encoding: "utf8" },
    );
  } catch (error) {
    // oxlint exits 1 when diagnostics exist; diagnostics remain on stdout.
    output = error.stdout;
  }
  counts = {};
  for (const diagnostic of JSON.parse(output).diagnostics) {
    const rule = /^sigo\((.+)\)$/.exec(diagnostic.code)?.[1] ?? diagnostic.code;
    const file = diagnostic.filename.split("\\").join("/");
    counts[file] ??= {};
    counts[file][rule] = (counts[file][rule] ?? 0) + 1;
  }
}, 60_000);

afterAll(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
});

test("坏输入按规则报出，条数与构造的违规一致", () => {
  for (const [file, expected] of Object.entries(EXPECTED)) {
    assert.deepEqual(counts[file], expected, file);
  }
});

test("合法写法、豁免和范围外文件都不报", () => {
  const reported = Object.keys(counts).filter((file) => !(file in EXPECTED));
  assert.deepEqual(reported, [], JSON.stringify(counts));
});

test("范围：渲染层源码，除测试、测试替身和生成产物", () => {
  const scoped = (path) => designRuleScope(root, resolve(root, path));
  assert.equal(scoped("apps/web/src/ui/pane-card.tsx"), true);
  assert.equal(scoped("apps/web/src/features/workbench/desk-shell.tsx"), true);
  assert.equal(scoped("apps/mobile/src/ui/patterns/request-card/RequestCard.tsx"), true);
  assert.equal(scoped("apps/desktop/src/tray.ts"), true);
  assert.equal(scoped("apps/web/src/app.test.tsx"), false);
  assert.equal(scoped("apps/mobile/src/test/trueSheetFake.ts"), false);
  assert.equal(scoped("apps/mobile/src/platform/theme/palette.generated.ts"), false);
  assert.equal(scoped("contexts/terminals/src/domain/inbox.ts"), false);
});

test("蓝色：调色板蓝系类与 status-active 只在状态映射表", () => {
  assert.ok(blueStringViolation("p-2 bg-blue-500", false));
  assert.ok(blueStringViolation("dark:ring-cyan-300/40", false));
  assert.ok(blueStringViolation("text-status-active", false));
  assert.ok(blueStringViolation("bg-status-active-dim", false));
  assert.equal(blueStringViolation("text-status-active", true), null);
  assert.equal(blueStringViolation("bg-accent text-indigo-500 bg-status-attention", false), null);
  assert.equal(blueStringViolation("blue sky", false), null);
  assert.ok(blueIdentifierViolation("statusActive", false));
  assert.equal(blueIdentifierViolation("statusActive", true), null);
  assert.equal(blueIdentifierViolation("statusAttention", false), null);
});

test("未读圆点：小尺寸、圆形、有填充色才算圆点", () => {
  assert.ok(isDotClass("size-2 rounded-capsule bg-accent"));
  assert.ok(isDotClass("h-[6px] w-[6px] rounded-capsule bg-status-attention"));
  assert.equal(isDotClass("size-8 rounded-capsule bg-fill-regular"), false);
  assert.equal(isDotClass("size-2 rounded-capsule border border-status-idle"), false);
  assert.equal(isDotClass("size-2 rounded-capsule bg-transparent"), false);
});

test("非焦点降透明：只拦焦点数据属性变体", () => {
  assert.ok(focusVariantDim("data-[focused=false]:opacity-60"));
  assert.ok(focusVariantDim("group-data-[focused=false]/pane:opacity-50"));
  assert.equal(focusVariantDim("focus-visible:opacity-100 disabled:opacity-50"), false);
  assert.equal(focusVariantDim("group-data-[focused=true]/day:relative"), false);
});

test("图标字形：emoji 与 ✓✕ 报，键帽字形和 ©®™ 不报", () => {
  for (const glyph of ["✅", "🔒", "⚠️", "✔", "✖", "✓", "✕", "↩"])
    assert.ok(hasIconGlyph(glyph), glyph);
  for (const text of ["⏎ 发送", "⌘K", "⇧⌥", "⌄", "→", "© Sigo™", "1–9"]) {
    assert.equal(hasIconGlyph(text), false, text);
  }
});
