import { describe, expect, test } from "vitest";

import {
  extractAppBundlePath,
  findResponsibleAppPath,
  imeGateError,
  parsePsLine,
  permissionHints,
  preflightSchema,
  type PreflightResult,
} from "./preflight.ts";

describe("preflightSchema", () => {
  test("校验完整 preflight 输出（含输入法字段）", () => {
    const parsed = preflightSchema.parse({
      type: "preflight",
      screenCapture: true,
      accessibility: true,
      postEvents: true,
      inputSourceId: "com.apple.keylayout.ABC",
      isAsciiLayout: true,
    });
    expect(parsed.inputSourceId).toBe("com.apple.keylayout.ABC");
    expect(parsed.isAsciiLayout).toBe(true);
  });
});

describe("extractAppBundlePath & parsePsLine", () => {
  test("从含空格的 macOS .app 路径提取 bundle 根路径", () => {
    expect(
      extractAppBundlePath(
        "/Users/developer/.local/share/herdr-core/active/Herdr Core.app/Contents/MacOS/herdr-core --daemon",
      ),
    ).toBe("/Users/developer/.local/share/herdr-core/active/Herdr Core.app");
    expect(extractAppBundlePath("/bin/zsh -l")).toBeNull();
  });

  test("解析 ps -o ppid=,command= 输出", () => {
    expect(parsePsLine("  421 /Applications/Ghostty.app/Contents/MacOS/ghostty")).toEqual({
      ppid: 421,
      command: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
    });
    expect(parsePsLine("")).toBeNull();
  });
});

describe("findResponsibleAppPath", () => {
  test("沿 PPID 链路找到最近的 .app 宿主路径", () => {
    const table = new Map<number, { ppid: number; command: string }>([
      [300, { ppid: 200, command: "node tooling/bench/key-to-pixel/cli.ts preflight" }],
      [200, { ppid: 100, command: "/bin/zsh" }],
      [
        100,
        {
          ppid: 1,
          command:
            "/Users/developer/.local/share/herdr-core/active/Herdr Core.app/Contents/MacOS/hc",
        },
      ],
    ]);
    expect(findResponsibleAppPath(300, (pid) => table.get(pid) ?? null)).toBe(
      "/Users/developer/.local/share/herdr-core/active/Herdr Core.app",
    );
  });

  test("无 .app 祖先或出现自环时安全返回 null", () => {
    const table = new Map<number, { ppid: number; command: string }>([
      [10, { ppid: 10, command: "/bin/zsh" }],
    ]);
    expect(findResponsibleAppPath(10, (pid) => table.get(pid) ?? null)).toBeNull();
  });
});

describe("permissionHints & imeGateError", () => {
  const base: PreflightResult = {
    type: "preflight",
    screenCapture: true,
    accessibility: true,
    postEvents: true,
    inputSourceId: "com.apple.keylayout.ABC",
    isAsciiLayout: true,
  };

  test("权限缺失时指明负责的 .app 路径、Bundle ID 与 --prompt 提示", () => {
    const hints = permissionHints(
      { ...base, screenCapture: false, accessibility: false },
      {
        appPath: "/Users/developer/.local/share/herdr-core/active/Herdr Core.app",
        bundleId: "dev.herdr.core",
      },
    );
    expect(hints.join("\n")).toContain("Herdr Core.app");
    expect(hints.join("\n")).toContain("dev.herdr.core");
    expect(hints.join("\n")).toContain("preflight --prompt");
  });

  test("run 默认拒绝非 ASCII 输入法，--allow-ime 放行", () => {
    const cn: PreflightResult = {
      ...base,
      inputSourceId: "com.tencent.inputmethod.wetype.pinyin",
      isAsciiLayout: false,
    };
    expect(imeGateError(base, false)).toBeNull();
    expect(imeGateError(cn, false)).toContain("com.tencent.inputmethod.wetype.pinyin");
    expect(imeGateError(cn, false)).toContain("--allow-ime");
    expect(imeGateError(cn, true)).toBeNull();
  });
});
