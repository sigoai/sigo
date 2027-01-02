import { describe, expect, test } from "vitest";

import {
  openTerminalLink,
  reuseTerminalLink,
  terminalLink,
  terminalPlaceSubtitle,
} from "./terminal-link.ts";

const SERVICE = new URL("https://sigo.example");
const ENVIRONMENT = "3f1c9a2e-6b7d-4e5f-8a9b-0c1d2e3f4a5b";
const reference = { environmentId: ENVIRONMENT, coreId: "core-1", terminalId: "t7" };

describe("Terminal links through the Relay", () => {
  test("a workbench link uses the active Service and decodes the terminal once", () => {
    const path = `sigo://workbench/computers/${ENVIRONMENT}/terminals/c%2F1/t%252F`;
    const link = openTerminalLink(path, SERVICE);
    expect(link?.reference).toEqual({
      environmentId: ENVIRONMENT,
      coreId: "c/1",
      terminalId: "t%2F",
    });
    expect(reuseTerminalLink(link, openTerminalLink(link!.href, SERVICE))).toBe(link);
    for (const invalid of [
      path.replace(ENVIRONMENT, "foreign"),
      path.replace("c%2F1", ".."),
      path + "?service=https%3A%2F%2Fevil.example",
      path + "?service=https%3A%2F%2Fsigo.example&service=https%3A%2F%2Fsigo.example",
      path + "#fragment",
      path.replace("workbench", "user@workbench"),
      path.replace("t%252F", "%FF"),
    ]) {
      expect(openTerminalLink(invalid, SERVICE)).toBeUndefined();
    }
  });
  test("the copied link keeps the Service, Computer and terminal reference", () => {
    const href = terminalLink(SERVICE, reference).href;
    expect(href).toBe(
      `sigo://workbench/computers/${ENVIRONMENT}/terminals/core-1/t7?service=https%3A%2F%2Fsigo.example`,
    );
    expect(openTerminalLink(href, SERVICE)).toEqual({
      service: SERVICE,
      environmentId: ENVIRONMENT,
      reference,
      href,
    });
  });

  test("a link cannot change the selected Service", () => {
    const href = terminalLink(new URL("https://evil.example"), reference).href;
    expect(openTerminalLink(href, SERVICE)).toBeUndefined();
    expect(openTerminalLink(href, undefined)).toBeUndefined();
  });

  test("a link needs a Computer and a terminal", () => {
    expect(
      openTerminalLink(`sigo://workbench/computers/${ENVIRONMENT}/terminals/core-1/`, SERVICE),
    ).toBeUndefined();
  });

  test("reopening a terminal reuses its link until the terminal changes", () => {
    const href = terminalLink(SERVICE, reference).href;
    const first = openTerminalLink(href, SERVICE);
    const second = openTerminalLink(href, SERVICE);
    expect(second).not.toBe(first);
    expect(reuseTerminalLink(first, second)).toBe(first);

    const other = terminalLink(SERVICE, { ...reference, terminalId: "t8" });
    expect(reuseTerminalLink(first, other)).toBe(other);
    expect(reuseTerminalLink(first, undefined)).toBeUndefined();
    expect(reuseTerminalLink(undefined, first)).toBe(first);
  });
});

describe("终端页副标题（IOSTerminal 页头）", () => {
  test("有工作目录写目录 · 电脑；目录不是 Space，只有电脑时也不冒充目录", () => {
    expect(terminalPlaceSubtitle({ folder: "sigo", computer: "MacBook Pro" }, "t7", "core-1")).toBe(
      "sigo · MacBook Pro",
    );
    expect(terminalPlaceSubtitle({ folder: "sigo" }, "t7", "core-1")).toBe("sigo");
    expect(terminalPlaceSubtitle({ computer: "MacBook Pro" }, "t7", "core-1")).toBe("t7 · core-1");
  });

  test("深链和冷启动没有目录时回落到地址 · core", () => {
    expect(terminalPlaceSubtitle(undefined, "t7", "core-1")).toBe("t7 · core-1");
  });
});

describe("直连地址", () => {
  test("HTTPS 环境地址和旧的 observe 深链都不再打开：电脑只经账号与中继打开", () => {
    const direct = `https://env.example/?environment=${ENVIRONMENT}&core=core-1&terminal=t7`;
    expect(openTerminalLink(direct, SERVICE)).toBeUndefined();
    expect(
      openTerminalLink(`sigo://observe?link=${encodeURIComponent(direct)}`, SERVICE),
    ).toBeUndefined();
  });
});
