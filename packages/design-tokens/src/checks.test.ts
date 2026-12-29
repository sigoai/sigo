import assert from "node:assert/strict";

import { test } from "vitest";

import type { TokenEntry } from "./catalog.ts";
import {
  checkBoardRedefinitions,
  checkBoardReferences,
  checkContrast,
  checkDanglingTokens,
  checkDeprecatedReferences,
  checkModeSlots,
  countDeprecatedReferences,
  checkShellReferences,
  classifyBoardReferences,
  parseRedefinitionBaseline,
  shrinkRedefinitionBaseline,
  type TokenIssue,
} from "./checks.ts";
import { absent, type ModeValues } from "./modes.ts";
import type { ColorToken } from "./semantic.ts";

const SIX = {
  "web-dark": "#000000",
  "web-light": "#FFFFFF",
  "ios-dark": "#000000",
  "ios-light": "#FFFFFF",
  "android-dark": "#000000",
  "android-light": "#FFFFFF",
} as const satisfies ModeValues;

/** Inverse of SIX: white in dark modes, black in light modes, passing 4.5:1 on SIX surfaces. */
const INV = {
  "web-dark": "#FFFFFF",
  "web-light": "#000000",
  "ios-dark": "#FFFFFF",
  "ios-light": "#000000",
  "android-dark": "#FFFFFF",
  "android-light": "#000000",
} as const satisfies ModeValues;

function entry(name: string, values: ModeValues = SIX): TokenEntry {
  return { name, kind: "color", usage: "test", avoid: "test", values };
}

function summary(issues: readonly TokenIssue[]): string[] {
  return issues.map((issue) => `${issue.check} ${issue.token} ${issue.mode ?? "*"}`);
}

// -- Mode slot completeness --

test("槽位：漏写 mode 报出 token 名和缺的那一档", () => {
  const { "ios-light": _dropped, ...rest } = SIX;
  const issues = checkModeSlots([entry("surface-x", rest as unknown as ModeValues)]);
  assert.deepEqual(summary(issues), ["mode-slots surface-x ios-light"]);
  assert.match(issues[0]?.message ?? "", /surface-x.*ios-light/);
});

test("槽位：absent 不写原因、空字面量、多出的 mode 都报", () => {
  const values = {
    ...SIX,
    "web-dark": absent(""),
    "android-light": "",
    "desktop-dark": "#000000",
  } as unknown as ModeValues;
  const issues = checkModeSlots([entry("fill-x", values)]);
  // Unknown mode is not one of the six modes, so it is omitted from issue.mode and named only in the message.
  assert.deepEqual(summary(issues), [
    "mode-slots fill-x web-dark",
    "mode-slots fill-x android-light",
    "mode-slots fill-x *",
  ]);
  assert.match(issues[2]?.message ?? "", /未知的 mode desktop-dark/);
});

test("槽位：引用未知 token 或该档 absent 的 token 都算缺槽", () => {
  const issues = checkModeSlots([
    entry("fg", { ...SIX, "ios-dark": absent("iOS 没有") }),
    entry("fg-on-x", { ...SIX, "web-dark": "var(--nope)", "ios-dark": "var(--fg)" }),
  ]);
  assert.deepEqual(summary(issues), ["mode-slots fg-on-x web-dark", "mode-slots fg-on-x ios-dark"]);
});

test("槽位：齐全且 absent 有原因时不报", () => {
  assert.deepEqual(checkModeSlots([entry("fg", { ...SIX, "web-dark": absent("理由") })]), []);
});

// -- Contrast --

function color(values: ModeValues, contrast?: ColorToken["contrast"]): ColorToken {
  return { usage: "test", values, ...(contrast && { contrast }) };
}

test("对比度：不达标报出 token、承载面和 mode", () => {
  const table = {
    "surface-canvas": color(SIX),
    fg: color({ ...INV, "ios-light": "#EEEEEE" }, { on: ["surface-canvas"], role: "text" }),
  };
  const issues = checkContrast(table);
  assert.deepEqual(summary(issues), ["contrast fg ios-light"]);
  assert.match(issues[0]?.message ?? "", /ios-light fg on "surface-canvas"/);
});

test("对比度：前景 token 必须声明承载面", () => {
  const table = { "surface-canvas": color(SIX), "fg-muted": color(SIX) };
  assert.deepEqual(summary(checkContrast(table)), ["contrast fg-muted *"]);
});

test("对比度：承载面写了不存在的 token 时报错而不是跳过", () => {
  const table = {
    "surface-canvas": color(SIX),
    fg: color(INV, { on: ["surface-nope"], role: "text" }),
  };
  assert.deepEqual(summary(checkContrast(table)), ["contrast fg *"]);
});

test("对比度：豁免只放宽到声明的下限", () => {
  const table = {
    "surface-canvas": color(SIX),
    fg: color(
      { ...INV, "web-light": "#949494" },
      {
        on: ["surface-canvas"],
        role: "text",
        contrastWaiver: { reason: "画板定值", min: 3, modes: ["web-light"] },
      },
    ),
  };
  assert.deepEqual(checkContrast(table), []);
});

// -- Board references --

const CATALOG = [
  entry("fg"),
  entry("tile-1"),
  entry("surface-glass", {
    ...SIX,
    "web-dark": absent("只在 iOS"),
    "web-light": absent("只在 iOS"),
  }),
];

test("画板引用：不存在的变量报出变量名和画板", () => {
  const issues = checkBoardReferences(
    [{ path: "docs/design/X.dc.html", content: "<div style='color: var(--fg-mutd)'></div>" }],
    CATALOG,
  );
  assert.deepEqual(summary(issues), ["board-reference fg-mutd *"]);
  assert.match(issues[0]?.message ?? "", /X\.dc\.html.*--fg-mutd/);
});

test("画板引用：画板样式表额外产出的圆角与字体变量不算缺失", () => {
  const board = {
    path: "D.dc.html",
    content: "<div style='border-radius: var(--radius-panel); font: var(--font-sans)'></div>",
  };
  assert.deepEqual(summary(checkBoardReferences([board], CATALOG)), [
    "board-reference font-sans *",
    "board-reference radius-panel *",
  ]);
  assert.deepEqual(checkBoardReferences([board], CATALOG, ["radius-panel", "font-sans"]), []);
});

test("画板引用：Desk 画板引用 web 档 absent 的 token 时报出 mode", () => {
  const issues = checkBoardReferences(
    [{ path: "D.dc.html", content: "<div class='sd-dark'>var(--surface-glass)</div>" }],
    CATALOG,
  );
  assert.deepEqual(summary(issues), [
    "board-reference surface-glass web-dark",
    "board-reference surface-glass web-light",
  ]);
});

test("画板引用：画板本地定义的变量和拼接前缀不算缺失，但单独归类", () => {
  const board = {
    path: "I.dc.html",
    content:
      "<style>.t{--fill-grabber:#fff}</style><i style='background: var(--fill-grabber)'></i>" +
      "<b style=\"background: var(--tile-' + n + ')\"></b><p style='color: var(--fg)'></p>",
  };
  assert.deepEqual(checkBoardReferences([board], CATALOG), []);
  assert.deepEqual(classifyBoardReferences(board, CATALOG), {
    tokens: ["fg", "tile-"],
    local: ["fill-grabber"],
    missing: [],
    redefined: [],
  });
});

// -- Board token redefinitions --

const SHADOWING = {
  path: "docs/design/IOSX.dc.html",
  content:
    "<style>.t-dark{--fg:#FFF;--fill-grabber:#fff}.t-light{--fg:#000}</style><p style='color: var(--fg)'></p>",
};

test("画板重定义：本地用字面值重定义 token 同名变量时报出 token 和处数", () => {
  const issues = checkBoardRedefinitions([SHADOWING], CATALOG, {});
  assert.deepEqual(summary(issues), ["board-redefinition fg *"]);
  assert.match(issues[0]?.message ?? "", /IOSX\.dc\.html.*--fg.*2 处/);
});

test("画板重定义：存量记在基线里放行，超出基线报错，减少后要求收紧基线", () => {
  assert.deepEqual(checkBoardRedefinitions([SHADOWING], CATALOG, { IOSX: { fg: 2 } }), []);
  assert.deepEqual(summary(checkBoardRedefinitions([SHADOWING], CATALOG, { IOSX: { fg: 1 } })), [
    "board-redefinition fg *",
  ]);
  const stale = checkBoardRedefinitions([SHADOWING], CATALOG, {
    IOSX: { fg: 3, "tile-1": 1 },
    Gone: { fg: 1 },
  });
  assert.deepEqual(summary(stale), [
    "board-redefinition fg *",
    "board-redefinition tile-1 *",
    "board-redefinition fg *",
  ]);
  assert.match(stale[0]?.message ?? "", /收紧/);
});

test("画板重定义：基线只会收紧，不会放宽", () => {
  assert.deepEqual(
    shrinkRedefinitionBaseline(
      { IOSX: { fg: 3, "tile-1": 1 }, Gone: { fg: 1 } },
      { IOSX: { fg: 2, accent: 4 } },
    ),
    { IOSX: { fg: 2 } },
  );
});

test("画板重定义：基线文件写坏时报出原因", () => {
  assert.deepEqual(parseRedefinitionBaseline({ boards: { IOSX: { fg: 2 } } }), {
    ok: true,
    boards: { IOSX: { fg: 2 } },
  });
  for (const raw of [
    null,
    { boards: [] },
    { boards: { IOSX: { fg: 0 } } },
    { boards: { IOSX: "x" } },
  ]) {
    const parsed = parseRedefinitionBaseline(raw);
    assert.equal(parsed.ok, false);
  }
});

// -- Deprecated references --

const DEPRECATED = {
  "surface-sidebar": { replacement: "surface-ground", reason: "决策 0021" },
} as const;

const SHELL = {
  path: "apps/web/src/x.tsx",
  content:
    "<aside className='has-data-[x]:bg-surface-sidebar text-fg' style={{ background: 'var(--surface-sidebar)' }} />" +
    "<i className='bg-surface-sidebar-x surface-sidebar' />",
};

test("废弃引用：认 Tailwind 类和 var(--x)，不认更长的 token 名和裸词", () => {
  assert.deepEqual(countDeprecatedReferences(SHELL, DEPRECATED), { "surface-sidebar": 2 });
  assert.deepEqual(
    countDeprecatedReferences(
      { path: "apps/web/src/a.css", content: "a{color:var(--color-surface-sidebar)}" },
      DEPRECATED,
    ),
    { "surface-sidebar": 1 },
  );
});

test("废弃引用：没有基线时报错并给出替代 token", () => {
  const issues = checkDeprecatedReferences([SHELL], DEPRECATED, {});
  assert.deepEqual(summary(issues), ["deprecated-reference surface-sidebar *"]);
  assert.match(issues[0]?.message ?? "", /x\.tsx.*2 处.*surface-ground/);
});

test("废弃引用：基线内放行，超出报错，减少或文件消失后要求收紧", () => {
  assert.deepEqual(
    checkDeprecatedReferences([SHELL], DEPRECATED, { [SHELL.path]: { "surface-sidebar": 2 } }),
    [],
  );
  assert.deepEqual(
    summary(
      checkDeprecatedReferences([SHELL], DEPRECATED, { [SHELL.path]: { "surface-sidebar": 1 } }),
    ),
    ["deprecated-reference surface-sidebar *"],
  );
  const stale = checkDeprecatedReferences([SHELL], DEPRECATED, {
    [SHELL.path]: { "surface-sidebar": 3 },
    "apps/web/src/gone.tsx": { "surface-sidebar": 1 },
  });
  assert.equal(stale.length, 2);
  for (const item of stale) assert.match(item.message, /收紧/);
});

// -- Dangling tokens --

test("悬空：壳、组件库、画板都没引用的 token 报出名字", () => {
  const issues = checkDanglingTokens(
    [entry("fg"), entry("fill-unused"), entry("line-hair")],
    [
      { path: "apps/web/src/a.tsx", content: 'className="text-fg"' },
      { path: "docs/design/B.dc.html", content: "border: var(--line-hair)" },
    ],
    {},
  );
  assert.deepEqual(summary(issues), ["dangling fill-unused *"]);
});

test("悬空：mobile 调色板 camelCase 键、Tailwind 阴影类与 token 间引用都算引用", () => {
  const issues = checkDanglingTokens(
    [
      entry("fg-muted"),
      { ...entry("elevation-lift"), kind: "shadow" },
      { ...entry("elevation-floating"), kind: "shadow" },
      entry("line"),
      entry("line-input", { ...SIX, "web-dark": "var(--line)" }),
    ],
    [
      { path: "apps/mobile/src/a.tsx", content: "color: colors.fgMuted" },
      { path: "apps/mobile/src/c.tsx", content: "const { floating } = useElevations();" },
      { path: "apps/web/src/b.tsx", content: '"shadow-lift border-line-input"' },
    ],
    {},
  );
  assert.deepEqual(issues, []);
});

test("悬空：英文单词不算引用，带保留原因的放行，原因过期也报", () => {
  const issues = checkDanglingTokens(
    [entry("line"), entry("fill-kept"), entry("fg")],
    [{ path: "docs/design/A.dc.html", content: "one line of text, color: var(--fg)" }],
    { "fill-kept": "Gallery 预留", fg: "过期原因", "fill-gone": "已删 token" },
  );
  assert.deepEqual(summary(issues), ["dangling line *", "dangling fg *", "dangling fill-gone *"]);
});

// -- Shell references --

const THEME = `:root { --fg: #000; --fg-muted: #111; --elevation-lift: none; --duration-fast: 1ms; }
@theme inline { --color-fg: var(--fg); --color-fg-muted: var(--fg-muted); --color-tile-1: var(--tile-1); --shadow-lift: var(--elevation-lift); }
@theme { --text-body: 1rem; --text-label: 1rem; --text-body--line-height: 1rem; --spacing-row: 36px; }`;

test("壳引用：Tailwind 颜色类指向不存在的 token 时报出类名和文件", () => {
  const issues = checkShellReferences(
    [{ path: "apps/web/src/a.tsx", content: '<span className="text-text-2 text-label" />' }],
    THEME,
  );
  assert.deepEqual(summary(issues), ["shell-reference text-text-2 *"]);
  assert.match(issues[0]?.message ?? "", /apps\/web\/src\/a\.tsx.*text-text-2/);
});

test("shell references: SVG attributes in a string are not color classes", () => {
  const issues = checkShellReferences(
    [
      {
        path: "apps/desktop/src/a.tsx",
        content: '`<svg><path stroke-width="2" fill-opacity=".4"/></svg>`; const c = "fill-gone";',
      },
    ],
    THEME,
  );
  assert.deepEqual(summary(issues), ["shell-reference fill-gone *"]);
});

test("shell references: a CSS box size is not a color class", () => {
  const issues = checkShellReferences(
    [
      {
        path: "apps/web/src/a.css",
        content: ".x { box-sizing: border-box; } .y { @apply border-gone; }",
      },
    ],
    THEME,
  );
  assert.deepEqual(summary(issues), ["shell-reference border-gone *"]);
});

test("壳引用：var(--x) 指向不存在的 token 时报错，非 token 命名空间和本地定义放行", () => {
  const issues = checkShellReferences(
    [
      {
        path: "apps/web/src/a.css",
        content:
          ".x { color: var(--fg-mutd); width: var(--radix-popover-width); --pane-gap: 1px; margin: var(--pane-gap); }",
      },
      {
        path: "apps/web/src/b.tsx",
        content: 'style={{ "--fill-local": 1, color: "var(--fill-local)" }}',
      },
    ],
    THEME,
  );
  assert.deepEqual(summary(issues), ["shell-reference --fg-mutd *"]);
});

test("壳引用：token 类、字号、阴影、非颜色工具类、拼接前缀与 CSS 属性都不报", () => {
  const content = [
    'className="text-fg hover:bg-fg-muted/50 text-body border-t-0 shadow-lift shadow-none',
    "text-center border-transparent bg-black ring-inset outline-offset-2 divide-y text-balance border-t-[0.5px]",
    `bg-tile-\${n} !text-fg"`,
    "style: border-bottom: 1px; text-align: left; text-underline-offset: 1px; calc(var(--spacing)*4) var(--duration-fast) var(--color-fg) var(--spacing-row)",
  ].join(" ");
  assert.deepEqual(checkShellReferences([{ path: "apps/web/src/c.tsx", content }], THEME), []);
});
