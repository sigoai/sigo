import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { renderBoardStylesheets } from "./board.ts";
import { BRAND_ACCENT } from "./brand.ts";
import { tokenCatalog } from "./catalog.ts";
import { checkContrast, checkModeSlots } from "./checks.ts";
import { composite, contrastRatio, isInGamut, parseColor, type Rgba, withAlpha } from "./color.ts";
import { CONTRAST_MIN, type Surface } from "./contrast.ts";
import { renderWebThemeCss } from "./css.ts";
import { renderMobileThemeArtifacts } from "./mobile.ts";
import { MODES, platformOf, type Mode } from "./modes.ts";
import { MOTION_DURATION, MOTION_EASING, MOTION_SPRING } from "./motion.ts";
import { TERMINAL_SCHEMES } from "./primitives.ts";
import { tokenColor, tokenLiteral } from "./resolve.ts";
import {
  ELEVATION,
  IOS_METRICS,
  MOBILE_TYPE_RAMP,
  RADIUS,
  WEB_DENSITY,
  WEB_LAYOUT,
  WEB_RADIUS,
  CONCENTRIC_INSET,
  concentricRadius,
  WEB_TYPE_RAMP,
  webRadiusDeclarations,
} from "./rules.ts";
import { COLOR_TOKENS, type ColorToken } from "./semantic.ts";
import { terminalPalette, terminalPaletteName } from "./terminal.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const TOKENS = COLOR_TOKENS as Readonly<Record<string, ColorToken>>;

function color(name: string, mode: Mode): Rgba {
  const value = tokenColor(name, mode);
  assert.ok(value, `${mode} ${name}`);
  return value;
}

/** Resolve a backing surface to an opaque color: composite surface tokens over background (surfaces may be translucent); composite tint first for tinted surfaces. */
function surfaceColor(surface: Surface, mode: Mode): Rgba | undefined {
  const base = tokenColor("surface-canvas", mode);
  if (!base) return undefined;
  if (typeof surface === "string") {
    const fill = tokenColor(surface, mode);
    return fill && composite(fill, base);
  }
  const over = tokenColor(surface.over, mode);
  const tint = tokenColor(surface.tint, mode);
  if (!over || !tint) return undefined;
  return composite(withAlpha(tint, surface.alpha ?? 1), composite(over, base));
}

function ratio(foreground: string, background: string, mode: Mode): number {
  const bg = surfaceColor(background, mode);
  assert.ok(bg, `${mode} ${background}`);
  return contrastRatio(composite(color(foreground, mode), bg), bg);
}

test("mode 是 web / ios / android × dark / light 六档", () => {
  assert.equal(MODES.length, 6);
  assert.deepEqual([...new Set(MODES.map(platformOf))], ["web", "ios", "android"]);
});

test("每个 token 六档齐全，absent 必须写理由（tokens:check 槽位检查）", () => {
  assert.deepEqual(checkModeSlots(tokenCatalog()), []);
});

test("关键槽取画板值", () => {
  assert.equal(tokenLiteral("accent", "web-dark"), "#EDEDEF");
  assert.equal(tokenLiteral("accent", "web-light"), "#18181B");
  assert.equal(tokenLiteral("surface-canvas", "web-dark"), "#0B0B0D");
  assert.equal(tokenLiteral("surface-canvas", "web-light"), "#FFFFFF");
  assert.equal(tokenLiteral("status-attention", "web-dark"), "#F87171");
  assert.equal(tokenLiteral("status-attention", "ios-dark"), "#FF453A");
  assert.equal(tokenLiteral("status-attention", "android-dark"), "#FFB4AB");
  assert.equal(tokenLiteral("status-active", "web-dark"), "#F2A33A");
  assert.equal(tokenLiteral("status-active", "ios-dark"), "#FF9F0A");
  assert.equal(tokenLiteral("status-active", "android-dark"), "#FFB86B");
  assert.equal(tokenLiteral("accent", "android-dark"), "#E4E4E7");
  assert.equal(tokenLiteral("surface-canvas", "ios-dark"), "#000000");
  assert.equal(tokenLiteral("surface-canvas", "ios-light"), "#FFFFFF");
  assert.equal(tokenLiteral("line-focus", "web-dark"), "var(--accent)");
  assert.equal(BRAND_ACCENT.light, "#18181B");
});

test("卡片方案 token 取 MainCards 画板值，web 与 mobile 都产出", () => {
  // Expected values copied from docs/design/README.md (pane cards) and Foundations board, not derived from source.
  const expected: Record<string, readonly [dark: string, light: string]> = {
    "surface-ground": ["#0B0B0E", "#EEEEF0"],
    "surface-pane": ["#1D1D23", "#FFFFFF"],
    "surface-pane-dim": ["#15151A", "#F6F6F7"],
    "surface-pane-solo": ["var(--surface-pane-dim)", "var(--surface-pane)"],
    "surface-card-dim": ["#1A1A20", "#F6F6F7"],
    "fill-segment": ["rgba(0,0,0,0.22)", "rgba(0,0,0,0.05)"],
    "fill-segment-on": ["#36363E", "#FFFFFF"],
    "status-attention-ring": ["rgba(248,113,113,0.45)", "rgba(220,38,38,0.32)"],
  };
  for (const [name, [dark, light]] of Object.entries(expected)) {
    for (const platform of ["web", "android"] as const) {
      assert.equal(tokenLiteral(name, `${platform}-dark`), dark, `${platform} ${name}`);
      assert.equal(tokenLiteral(name, `${platform}-light`), light, `${platform} ${name}`);
    }
    assert.ok(tokenLiteral(name, "ios-dark"), `ios ${name}`);
  }
  assert.equal(tokenLiteral("surface-card", "web-dark"), "#1D1D23");
  assert.equal(tokenLiteral("surface-card", "web-light"), "#FAFAFB");
  assert.equal(tokenLiteral("fg-subtle", "web-dark"), "#9E9EA8");
  assert.equal(tokenLiteral("fg-subtle", "web-light"), "#66676F");
  assert.equal(
    ELEVATION.lift["web-dark"],
    "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
  );
  assert.equal(ELEVATION.rest["web-light"], "0 0 0 1px rgba(0, 0, 0, 0.08)");
  for (const mode of ["ios-dark", "android-light"] as const) {
    assert.ok(ELEVATION.lift[mode], mode);
    assert.ok(ELEVATION.rest[mode], mode);
  }
});

test("迁移期别名与图表槽不再回到词表", () => {
  const names = new Set<string>(Object.keys(COLOR_TOKENS));
  const removed = /^(info|working|success|warning|sidebar-.+|chart-.+)$/;
  assert.deepEqual(
    [...names].filter((name) => removed.test(name)),
    [],
  );
});

/** Naming rule (README naming rules): category prefix surface / fg / line / fill + role, or role color family. */
const TOKEN_NAME_RULE =
  /^(?:(?:surface|fg|line|fill|syntax)(?:-[a-z0-9]+)*|accent(?:-dim)?|danger|status-(?:attention|active|done|idle)(?:-dim|-ring)?|tile-[1-4]|label-(?:gray|red|orange|yellow|green|teal|blue|violet))$/;

test("语义色名能看出用途：surface / fg / line / fill 或角色色族", () => {
  assert.deepEqual(
    Object.keys(COLOR_TOKENS).filter((name) => !TOKEN_NAME_RULE.test(name)),
    [],
  );
});

/** Retired legacy semantic names from SIGO-132: must not return to the vocabulary, nor appear in shells, UI libraries, boards, or tests. */
const RETIRED_NAMES = [
  "accent-dim-foreground",
  "accent-foreground",
  "background",
  "badge",
  "border",
  "card",
  "card-dim",
  "card-edge",
  "card-foreground",
  "card-plain",
  "chip",
  "control-edge",
  "destructive",
  "destructive-foreground",
  "disabled-text",
  "fill",
  "fill-2",
  "fill-3",
  "float",
  "foreground",
  "glass",
  "glass-edge",
  "glass-highlight",
  "ground",
  "grouped-background",
  "hair",
  "hover",
  "input",
  "input-well-edge",
  "input-well-edge-focus",
  "key",
  "key-active",
  "modal",
  "muted-foreground",
  "needs-ring",
  "overlay-border",
  "overlay-ring",
  "pane-focus-head",
  "pane-focus-ring",
  "popover",
  "popover-foreground",
  "primary",
  "primary-dim",
  "primary-foreground",
  "request-text",
  "ring",
  "scrim",
  "scrollbar-thumb",
  "scrollbar-thumb-hover",
  "seg-bg",
  "seg-on",
  "selected",
  "sidebar",
  "switch-thumb-off",
  "switch-track-off",
  "switch-track-on",
  "terminal-background",
  "terminal-dim",
  "terminal-foreground",
  "text-3",
  "tile-1-foreground",
  "tile-2-foreground",
  "tile-3-foreground",
  "tile-4-foreground",
  "tooltip",
  "tooltip-foreground",
] as const;

/**
 * Reference forms for retired names: CSS variables, Tailwind color utilities; mobile also checks palette keys.
 * `fill-` is both a Tailwind utility prefix and a new category prefix, so matches against active token names (`fill-selected`) are not flagged.
 */
function retiredReferences(text: string, mobile: boolean): string[] {
  const names = [...RETIRED_NAMES].sort((a, b) => b.length - a.length).join("|");
  const camel = RETIRED_NAMES.map((name) =>
    name.replace(/-([a-z0-9])/g, (_match, char: string) => char.toUpperCase()),
  ).join("|");
  const utility =
    "bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|outline|divide|fill|stroke|from|via|to|decoration|caret|placeholder";
  const patterns = [
    new RegExp(`(?<![\\w-])--(?:color-)?(?:${names})(?![\\w-])`, "g"),
    new RegExp(`(?<![\\w-])(?:${utility})-(?:${names})(?![\\w-])`, "g"),
    ...(mobile ? [new RegExp(`\\b(?:colors|palette)\\.(?:${camel})\\b`, "g")] : []),
  ];
  return patterns
    .flatMap((pattern) => text.match(pattern) ?? [])
    .filter((match) => !(match in COLOR_TOKENS));
}

test("旧语义名不回到词表", () => {
  const names = new Set<string>(Object.keys(COLOR_TOKENS));
  assert.deepEqual(
    RETIRED_NAMES.filter((name) => names.has(name)),
    [],
  );
});

/** Reading every source file mostly waits for the disk, which other work on the machine slows down. */
const REPOSITORY_SCAN_TIMEOUT_MS = 60_000;

/** Binary assets that cannot contain style references (screenshot baselines, images, fonts). */
const BINARY_FILE = /\.(?:png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf)$/i;

test(
  "旧语义名在 web、mobile、画板与测试里零残留",
  () => {
    const files = execFileSync(
      "git",
      [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--deduplicate",
        "--",
        "apps/web/src",
        "apps/web/index.html",
        "apps/mobile/src",
        "apps/mobile/tailwind.config.js",
        "apps/desktop/src",
        "packages/design-tokens/src",
        "tooling/tests",
        "docs/design/*.dc.html",
        "docs/design/*.css",
      ],
      { cwd: repo, encoding: "utf8" },
    )
      .split("\n")
      .filter((path) => path && path !== "packages/design-tokens/src/tokens.test.ts")
      // Binary files such as screenshot baselines hold no style references; reading them as text accounted for most of this test's runtime (exceeding the timeout under load).
      .filter((path) => !BINARY_FILE.test(path))
      .filter((path) => existsSync(join(repo, path)));
    assert.ok(files.length > 100, `只扫了 ${files.length} 个文件`);
    const hits = files.flatMap((path) =>
      retiredReferences(
        readFileSync(join(repo, path), "utf8"),
        path.startsWith("apps/mobile/"),
      ).map((match) => `${path}: ${match}`),
    );
    assert.deepEqual(hits, []);
  },
  REPOSITORY_SCAN_TIMEOUT_MS,
);

test("平台专用槽只在本平台产出", () => {
  for (const name of ["surface-glass", "line-glass", "line-glass-highlight", "fill-badge"]) {
    for (const mode of MODES) {
      const present = tokenLiteral(name, mode) !== undefined;
      assert.equal(present, platformOf(mode) === "ios", `${mode} ${name}`);
    }
  }
  for (const name of ["fill-hover", "surface-popover"]) {
    for (const mode of MODES) {
      assert.equal(tokenLiteral(name, mode) !== undefined, platformOf(mode) === "web", name);
    }
  }
});

test("每个有值的槽都能求值且落在 sRGB 色域内", () => {
  const outOfGamut = MODES.flatMap((mode) =>
    Object.keys(TOKENS).filter((name) => {
      const value = tokenLiteral(name, mode) === undefined ? undefined : tokenColor(name, mode);
      return value !== undefined && !isInGamut(value);
    }),
  );
  assert.deepEqual(outOfGamut, []);
});

test("对比度闸：前景槽都声明了承载面，且逐 mode 过阈值（tokens:check 对比度检查）", () => {
  assert.deepEqual(checkContrast(COLOR_TOKENS), []);
  const declared = Object.values(TOKENS).filter((token) => token.contrast).length;
  assert.ok(declared > 20, `只有 ${declared} 个 token 声明了承载面`);
});

test("web 主文字在 background / card 上达到 7:1", () => {
  for (const mode of ["web-dark", "web-light"] as const) {
    for (const surface of ["surface-canvas", "surface-card"]) {
      assert.ok(ratio("fg", surface, mode) >= 7, `${mode} ${surface}`);
    }
  }
});

test("web card scheme keeps >= 4.5:1 tertiary/secondary text and >= 7:1 primary text across ground, pane, and card surfaces", () => {
  for (const mode of ["web-dark", "web-light"] as const) {
    for (const surface of [
      "surface-ground",
      "surface-pane-dim",
      "surface-pane",
      "surface-pane-solo",
      "surface-card-dim",
      "surface-card",
    ]) {
      assert.ok(ratio("fg-subtle", surface, mode) >= 4.5, `${mode} text-3 on ${surface}`);
      assert.ok(ratio("fg-muted", surface, mode) >= 4.5, `${mode} muted on ${surface}`);
      assert.ok(ratio("fg", surface, mode) >= 7, `${mode} fg on ${surface}`);
    }
    assert.ok(ratio("fg-muted", "fill-segment-on", mode) >= 4.5, `${mode} muted on seg-on`);
  }
});

test("web：半透明 fill-2 叠 card 后，次要文字仍达到 4.5:1", () => {
  for (const mode of ["web-dark", "web-light"] as const) {
    const card = surfaceColor("surface-card", mode);
    assert.ok(card);
    const filled = composite(color("fill-regular", mode), card);
    const text = composite(color("fg-muted", mode), filled);
    assert.ok(contrastRatio(text, filled) >= 4.5, mode);
  }
});

test("web 圆角、布局与密度 token 固定", () => {
  // ADR-0056: floating panel 16, card 12, inner tiers derived by concentric -6; bubble 24, tile 22.5%, control capsule.
  assert.deepEqual(WEB_RADIUS, { panel: 16, card: 12, row: 10, inner: 6, bubble: 24 });
  assert.equal(WEB_RADIUS.row, concentricRadius(WEB_RADIUS.panel, CONCENTRIC_INSET));
  assert.equal(WEB_RADIUS.inner, concentricRadius(WEB_RADIUS.card, CONCENTRIC_INSET));
  assert.deepEqual(
    webRadiusDeclarations().map(({ name, value }) => `${name}=${value}`),
    [
      "panel=16px",
      "card=12px",
      "row=10px",
      "inner=6px",
      "bubble=24px",
      "tile=22.5%",
      "capsule=9999px",
    ],
  );
  assert.equal(WEB_LAYOUT.row, 36);
  assert.ok(WEB_LAYOUT["row-dense"] < WEB_LAYOUT.row);
  assert.ok(WEB_LAYOUT.row < WEB_LAYOUT["row-comfy"]);
  assert.ok(WEB_DENSITY.compact.row < WEB_LAYOUT.row);
  assert.ok(WEB_DENSITY.compact["row-dense"] < WEB_LAYOUT["row-dense"]);
  assert.equal(IOS_METRICS["grouped-radius"], 22);
  assert.equal(RADIUS.grouped, IOS_METRICS["grouped-radius"]);
});

test("字号阶梯单调、行高不小于字号", () => {
  const ramps = [WEB_TYPE_RAMP, MOBILE_TYPE_RAMP.ios, MOBILE_TYPE_RAMP.android];
  for (const ramp of ramps) {
    const steps = Object.values(ramp);
    const sizes = steps.map(({ size }) => size);
    assert.deepEqual(
      sizes,
      [...sizes].sort((a, b) => a - b),
    );
    for (const step of steps) assert.ok(step.lineHeight >= step.size, step.usage);
  }
  assert.deepEqual(Object.keys(MOBILE_TYPE_RAMP.ios), Object.keys(MOBILE_TYPE_RAMP.android));
  // One token for each size (decision 0217): a role is chosen by size, not between two names for 12px.
  const webSizes = Object.values(WEB_TYPE_RAMP).map(({ size }) => size);
  assert.equal(new Set(webSizes).size, webSizes.length);
  assert.equal(WEB_TYPE_RAMP.headline.size, 22);
  assert.equal(MOBILE_TYPE_RAMP.ios.body.size, 15);
  assert.equal(MOBILE_TYPE_RAMP.android.body.size, 14);
});

test("动效不过冲且状态时长不超过 400ms", () => {
  for (const [name, [x1, y1, x2, y2]] of Object.entries(MOTION_EASING)) {
    for (const x of [x1, x2]) assert.ok(x >= 0 && x <= 1, name);
    for (const y of [y1, y2]) assert.ok(y >= 0 && y <= 1, name);
  }
  for (const [name, { value }] of Object.entries(MOTION_DURATION)) {
    if (name !== "pulse") assert.ok(value <= 400, name);
  }
  for (const [name, spring] of Object.entries(MOTION_SPRING)) {
    const zeta = spring.damping / (2 * Math.sqrt(spring.stiffness * spring.mass));
    const overshoot = zeta >= 1 ? 0 : Math.exp((-zeta * Math.PI) / Math.sqrt(1 - zeta * zeta));
    assert.ok(overshoot <= 0.01, name);
  }
});

test("提交的 theme.css 与 token 源同步", () => {
  const committed = readFileSync(join(repo, "packages/design-tokens/src/theme.css"), "utf8");
  assert.equal(committed, renderWebThemeCss());
});

test("提交的 mobile 生成物与 token 源同步", () => {
  for (const artifact of renderMobileThemeArtifacts()) {
    const committed = readFileSync(join(repo, artifact.path), "utf8");
    assert.equal(committed, artifact.content, artifact.path);
    assert.ok(artifact.content.length > 0, artifact.path);
  }
});

test("theme.css 生成关键 bridge、等宽字体与密度作用域", () => {
  const css = renderWebThemeCss();
  for (const needle of [
    "--color-surface-canvas: var(--surface-canvas);",
    "--color-accent: var(--accent);",
    "--color-status-attention: var(--status-attention);",
    "--radius-*: initial;",
    "--radius-card: 12px;",
    "--radius-capsule: 9999px;",
    "--spacing-row: 2.25rem;",
    "--text-body: 0.8125rem;",
    "--text-label: 0.75rem;",
    '--font-mono: "JetBrains Mono"',
    '[data-density="compact"] {\n  --spacing-row: 2rem;',
    "--ease-standard: cubic-bezier(0.4, 0, 0.2, 1);",
  ]) {
    assert.ok(css.includes(needle), needle);
  }
});

test("web 的 tailwind-merge 清单登记了全部字号与圆角档", () => {
  const utils = readFileSync(join(repo, "apps/web/src/ui/lib/utils.ts"), "utf8");
  for (const name of Object.keys(WEB_TYPE_RAMP)) assert.ok(utils.includes(`"${name}"`), name);
  for (const { name } of webRadiusDeclarations()) assert.ok(utils.includes(`"${name}"`), name);
});

test("web source only uses tokenized radius scale (decision 0056)", () => {
  const allowed = new Set([...webRadiusDeclarations().map(({ name }) => name), "none"]);
  const root = join(repo, "apps/web/src");
  const offenders: string[] = [];
  // Strip block and line comments while preserving string literals so prose like "rounded square" in comments does not false-positive.
  const stripComments = (source: string) =>
    source.replace(
      /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
      (token) => (token.startsWith("/") ? " " : token),
    );
  for (const entry of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!/\.(?:tsx?|css)$/.test(entry)) continue;
    const text = stripComments(readFileSync(join(root, entry), "utf8"));
    for (const match of text.matchAll(
      /(?<![\w-])rounded(?:-(?:[trblse]{1,2}))?(?:-([a-z0-9]+))?(?![\w-])/g,
    )) {
      const name = match[1];
      if (name !== undefined) {
        if (!allowed.has(name)) offenders.push(`${entry}: ${match[0]}`);
        continue;
      }
      // Suffix-free `rounded`: count only inside class strings (surrounded by quotes or whitespace), excluding variables (`const rounded =`, `rounded > 0`).
      const end = match.index + match[0].length;
      const inClassList =
        /["'`\s!:]/.test(text[match.index - 1] ?? "") && /["'`\s]/.test(text[end] ?? "");
      const nextToken = text.slice(end).match(/^\s*(\S)/)?.[1] ?? "";
      if (inClassList && !/[=<>?:&|),;.(]/.test(nextToken)) offenders.push(`${entry}: rounded`);
      continue;
    }
  }
  assert.deepEqual(offenders, []);
});

test("token baseline JSON $comment fields stay in English", () => {
  for (const file of [
    "docs/design/token-redefinitions.baseline.json",
    "docs/design/deprecated-token-references.baseline.json",
  ]) {
    const parsed = JSON.parse(readFileSync(join(repo, file), "utf8")) as { $comment?: string };
    assert.ok(parsed.$comment, `${file} should carry $comment`);
    assert.equal(
      /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(parsed.$comment),
      false,
      `${file} $comment must stay in English`,
    );
  }
});

test("终端配色三档：前景、dim 与彩色 ANSI 在本档底上达到 4.5:1", () => {
  const solid = (value: string) => parseColor(value, () => undefined);
  for (const [name, palette] of Object.entries(TERMINAL_SCHEMES)) {
    const background = solid(palette.background);
    const chromatic = palette.ansi.filter((_, index) => index % 8 !== 0 && index % 8 !== 7);
    assert.equal(chromatic.length, 12);
    for (const value of [palette.foreground, palette.dim, ...chromatic]) {
      const ratio = contrastRatio(solid(value), background);
      assert.ok(ratio >= CONTRAST_MIN.text, `${name} ${value} ${ratio.toFixed(2)}`);
    }
  }
});

test("终端「跟随主题」深色是 Sigo、浅色是纸张，与 terminal-* token 同值", () => {
  assert.equal(terminalPaletteName("theme", "dark"), "sigo");
  assert.equal(terminalPaletteName("theme", "light"), "paper");
  assert.equal(terminalPaletteName("contrast", "light"), "contrast");
  for (const [mode, palette] of [
    ["web-dark", terminalPalette("theme", "dark")],
    ["web-light", terminalPalette("theme", "light")],
  ] as const) {
    assert.equal(tokenLiteral("surface-terminal", mode), palette.background);
    assert.equal(tokenLiteral("fg-terminal", mode), palette.foreground);
    assert.equal(tokenLiteral("fg-terminal-dim", mode), palette.dim);
  }
});

test("画板样式表由 token 生成：Desk / Web 取 web 档，iOS 取 ios 档，Android 取 android 档", () => {
  const sheets = new Map(renderBoardStylesheets().map((sheet) => [sheet.path, sheet.content]));
  assert.deepEqual(
    [...sheets.keys()],
    ["docs/design/sigo-desk.css", "docs/design/sigo-ios.css", "docs/design/sigo-android.css"],
  );
  const android = sheets.get("docs/design/sigo-android.css") ?? "";
  assert.ok(android.includes(".sa-dark {"));
  assert.ok(android.includes("--surface-canvas: #121214;"));
  const desk = sheets.get("docs/design/sigo-desk.css") ?? "";
  const ios = sheets.get("docs/design/sigo-ios.css") ?? "";
  for (const sheet of [desk, ios])
    assert.ok(sheet.startsWith("/* Generated, do not edit by hand."), sheet);

  const block = (css: string, selector: string) => {
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, selector);
    return css.slice(start, css.indexOf("}", start));
  };
  const deskDark = block(desk, ".sd-dark");
  const deskLight = block(desk, ".sd-light");
  assert.ok(deskDark.includes("color-scheme: dark;"));
  assert.ok(deskDark.includes("--surface-ground: #0B0B0E;"));
  assert.ok(deskDark.includes("--surface-pane: #1D1D23;"));
  assert.ok(deskDark.includes("--surface-pane-dim: #15151A;"));
  assert.ok(deskDark.includes("--surface-card: #1D1D23;"));
  assert.ok(deskDark.includes("--status-attention: #F87171;"));
  assert.ok(deskDark.includes("--fg-muted: #A9A9B2;"));
  assert.ok(deskDark.includes("--elevation-lift: inset 0 1px 0"));
  assert.ok(deskLight.includes("--surface-ground: #EEEEF0;"));
  assert.ok(deskLight.includes("--surface-pane: #FFFFFF;"));
  assert.ok(deskLight.includes("--surface-pane-dim: #F6F6F7;"));
  assert.ok(deskLight.includes("--status-attention-ring: rgba(220,38,38,0.32);"));
  assert.ok(deskLight.includes("--fg-subtle: #66676F;"));
  assert.ok(!deskDark.includes("--surface-glass:"), "iOS 专用槽不进 Desk 样式表");
  for (const desk of [deskDark, deskLight]) {
    assert.ok(desk.includes("--radius-row: 10px;"));
    assert.ok(desk.includes("--radius-card: 12px;"));
    assert.ok(desk.includes("--radius-capsule: 9999px;"));
    assert.ok(desk.includes("--radius-panel: 16px;"));
    assert.ok(desk.includes("--font-sans: -apple-system,"));
    assert.ok(desk.includes('--font-mono: "JetBrains Mono"'));
  }

  const iosDark = block(ios, ".si-dark");
  const iosLight = block(ios, ".si-light");
  assert.ok(iosDark.includes("--surface-canvas: #000000;"));
  assert.ok(iosDark.includes("--line-glass-highlight: rgba(255,255,255,0.08);"));
  assert.ok(iosLight.includes("--status-attention-ring: rgba(215,0,21,0.28);"));
  assert.ok(!iosDark.includes("--fill-hover:"), "web 专用槽不进 iOS 样式表");
  assert.ok(!iosDark.includes("--radius-row:"), "web 圆角档位不进 iOS 样式表");
});

test("提交的画板样式表与 token 源同步", () => {
  for (const sheet of renderBoardStylesheets()) {
    assert.equal(readFileSync(join(repo, sheet.path), "utf8"), sheet.content, sheet.path);
  }
});
