import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  LIVE_ACTIVITY_ATTRIBUTES_TYPE,
  liveActivityAssociatedData,
  type LiveActivityState,
} from "@sigo/notifications/contract";
import { expect, test } from "vitest";

import {
  INBOX_LINK,
  INBOX_NEEDS_YOU_LINK,
  isInboxLink,
  isInboxNeedsYouLink,
  parseInboxLink,
} from "./inbox/inbox-link.ts";

// Live Activity spans the TS contract, the main app native module, and the Widget Extension; verify they stay in sync.
const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const appAttributes = read("modules/live-activity/ios/SigoActivityAttributes.swift");
const widgetAttributes = read("plugins/live-activity/SigoActivityAttributes.swift");
const widget = read("plugins/live-activity/SigoLiveActivityWidget.swift");
const module = read("modules/live-activity/ios/LiveActivityModule.swift");

test("主 App 与 Widget 编译同一份属性结构体，名字和字段与契约一致", () => {
  expect(appAttributes).toBe(widgetAttributes);
  expect(appAttributes).toContain(`struct ${LIVE_ACTIVITY_ATTRIBUTES_TYPE}: ActivityAttributes`);
  const fields: (keyof LiveActivityState)[] = [
    "computers",
    "waiting",
    "working",
    "doneToday",
    "front",
  ];
  for (const field of fields) expect(appAttributes).toMatch(new RegExp(`var ${field}: `));
});

test("Widget 解密用的附加数据、密钥文件和 Inbox 深链与 App 一致", () => {
  expect(liveActivityAssociatedData("x")).toBe("Sigo live activity v1\nx");
  expect(widget).toContain('"Sigo live activity v1\\n\\(installation)"');
  const keyFile = /let keyFile = "([^"]+)"/;
  expect(widget.match(keyFile)?.[1]).toBe(module.match(keyFile)?.[1]);
  expect(widget).toContain(`URL(string: "${INBOX_LINK}")`);
});

test("只有 sigo://inbox 被当作打开 Inbox", () => {
  expect(isInboxLink(INBOX_LINK)).toBe(true);
  expect(isInboxLink("sigo://inbox/")).toBe(true);
  expect(isInboxLink("sigo://inbox/x")).toBe(false);
  expect(isInboxLink("sigo://inbox?x=1")).toBe(false);
  expect(isInboxLink("https://inbox")).toBe(false);
  expect(isInboxLink("sigo://terminal?x=1")).toBe(false);
  expect(isInboxLink("not a url")).toBe(false);
});

test("Bots Live Activity links to Inbox Needs you group and renders Bots summary in Swift Widget", () => {
  expect(widget).toContain(`URL(string: "${INBOX_NEEDS_YOU_LINK}")`);
  expect(widget).toContain("BotsLockScreenView");
  expect(widget).toContain("tasks running");
  expect(widget).toContain("need you");
  expect(isInboxNeedsYouLink(INBOX_NEEDS_YOU_LINK)).toBe(true);
  expect(parseInboxLink(INBOX_NEEDS_YOU_LINK)).toEqual({ group: "attention" });
  expect(parseInboxLink(INBOX_LINK)).toEqual({});
  expect(parseInboxLink("sigo://inbox?group=other")).toBeNull();
});
