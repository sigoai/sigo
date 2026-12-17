import { describe, expect, test } from "vitest";

import {
  openTerminalLink,
  relayTerminalHref,
  reuseTerminalLink,
  terminalLink,
  terminalPlaceSubtitle,
} from "./terminal-link.ts";

const SERVICE = new URL("https://sigo.example");
const ENVIRONMENT = "3f1c9a2e-6b7d-4e5f-8a9b-0c1d2e3f4a5b";
const reference = { environmentId: ENVIRONMENT, coreId: "core-1", terminalId: "t7" };

describe("经中继的终端链接", () => {
  test("记住的终端能原样读回：服务、电脑与终端引用", () => {
    const href = relayTerminalHref(SERVICE, ENVIRONMENT, reference);
    expect(href.startsWith("sigo://remote?")).toBe(true);
    expect(openTerminalLink(href, SERVICE)).toEqual({
      service: SERVICE,
      environmentId: ENVIRONMENT,
      reference,
      href,
    });
  });

  test("指向别的服务的链接不打开（服务切换另行确认）", () => {
    const href = relayTerminalHref(new URL("https://evil.example"), ENVIRONMENT, reference);
    expect(openTerminalLink(href, SERVICE)).toBeUndefined();
    expect(openTerminalLink(href, undefined)).toBeUndefined();
  });

  test("缺电脑或终端引用的链接无效", () => {
    expect(
      openTerminalLink(`sigo://remote?service=${SERVICE.origin}&remote=${ENVIRONMENT}`, SERVICE),
    ).toBeUndefined();
  });

  test("同 href 重开复用现有 link 对象，换终端才换对象", () => {
    const href = relayTerminalHref(SERVICE, ENVIRONMENT, reference);
    const first = openTerminalLink(href, SERVICE);
    const second = openTerminalLink(href, SERVICE);
    expect(second).not.toBe(first);
    expect(reuseTerminalLink(first, second)).toBe(first);

    const other = terminalLink(SERVICE, ENVIRONMENT, { ...reference, terminalId: "t8" });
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
