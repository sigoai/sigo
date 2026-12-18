// @vitest-environment node

import { nodeTerminals, type LayoutNode } from "@sigo/layout/contract";
import { shownTitle, tabLabel as label, type TabLabelTerminal } from "@sigo/terminals/contract";
import { describe, expect, it } from "vitest";

// Expected values come from herdr-app `defaults/mods/tabs/main.js` `label()` and `terminal::shown_title` test cases.

const pane = (id: string, terminal?: string): LayoutNode => ({
  id,
  type: "block",
  ...(terminal && { content: { terminal } }),
});
const row = (...children: LayoutNode[]): LayoutNode => ({ id: "r", type: "row", children });

const claude = { key: "claude", name: "Claude Code", agent: true };
const zsh = { key: "shell", name: "zsh", agent: false };

function terminals(...list: TabLabelTerminal[]) {
  return list;
}

/** Same as in the shell: layout supplies Pane order, terminals supplies display names. */
function tabLabel(
  tab: { name?: string | null; root: LayoutNode },
  list: TabLabelTerminal[],
  zoomed?: boolean,
) {
  return label({ name: tab.name, panes: nodeTerminals(tab.root) }, list, zoomed);
}

describe("tabLabel", () => {
  const shell: TabLabelTerminal = { terminalId: "t1", title: "leen@mac:~/repo", program: zsh };
  const agent: TabLabelTerminal = { terminalId: "t2", title: "✳ 修复标签标题", program: claude };

  it("起过名的标签原样显示名字（与 herdr-app 一样不 trim）", () => {
    expect(tabLabel({ name: "开发", root: pane("p", "t2") }, terminals(agent))).toBe("开发");
    expect(tabLabel({ name: " ", root: pane("p", "t2") }, terminals(agent))).toBe(" ");
  });

  it("没起名：主窗格是 agent 时显示它的实时标题，即使它不是第一个窗格", () => {
    const root = row(pane("a", "t1"), pane("b", "t2"));
    expect(tabLabel({ root }, terminals(shell, agent))).toBe("修复标签标题");
  });

  it("名字就是程序名时也跟随 agent 标题", () => {
    expect(tabLabel({ name: "Claude Code", root: pane("p", "t2") }, terminals(agent))).toBe(
      "修复标签标题",
    );
  });

  it("没有 agent 时显示第一个窗格的程序名", () => {
    expect(tabLabel({ name: null, root: pane("p", "t1") }, terminals(shell))).toBe("zsh");
  });

  it.each(["", "~/repos/sigo", "/tmp", "leen@mac", "Claude Code", "claude", "t2", "✳"])(
    "没有信息的 agent 标题 %j 退回程序名",
    (title) => {
      const quiet = { ...agent, title };
      expect(tabLabel({ root: pane("p", "t2") }, terminals(quiet))).toBe("Claude Code");
    },
  );

  it("认不出程序或没有终端时显示 Terminal", () => {
    expect(tabLabel({ root: pane("p", "t9") }, terminals())).toBe("Terminal");
    expect(tabLabel({ root: pane("p") }, terminals())).toBe("Terminal");
  });

  it("放大时追加 Z", () => {
    expect(tabLabel({ root: pane("p", "t1") }, terminals(shell), true)).toBe("zsh Z");
  });

  it("标题开头的状态符号去掉，括号保留", () => {
    const bracket = { ...agent, title: "● [WIP] 改标签" };
    expect(tabLabel({ root: pane("p", "t2") }, terminals(bracket))).toBe("[WIP] 改标签");
  });
});

describe("shownTitle", () => {
  it("去掉 agent 转圈的帧", () => {
    expect(shownTitle("✳ Fix the tests")).toBe("Fix the tests");
    expect(shownTitle("⠋ working")).toBe("working");
    expect(shownTitle("◐ ✳  two of them")).toBe("two of them");
    expect(shownTitle("~/Projects/herdr")).toBe("~/Projects/herdr");
    expect(shownTitle("π - pi")).toBe("π - pi");
    expect(shownTitle("✳")).toBe("✳");
    expect(shownTitle("OC ⠋ 可清理")).toBe("OC 可清理");
  });

  it("keeps a waiting Codex title still while Codex blinks its attention mark", () => {
    expect(shownTitle("[ ! ] Action Required | heng")).toBe("Action Required | heng");
    expect(shownTitle("[ . ] Action Required | heng")).toBe("Action Required | heng");
    expect(shownTitle("[ ! ] notes")).toBe("[ ! ] notes");
  });
});
