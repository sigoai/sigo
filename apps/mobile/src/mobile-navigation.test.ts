import { describe, expect, it } from "vitest";

import {
  leaveGoneBotConversation,
  moveBotToConversation,
  nameBotConversation,
  openBotConversation,
  openBotConversations,
  openBotPlace,
  showLocalTask,
} from "./mobile-navigation-bots.ts";
import {
  clearMobileNavigationEnvironment,
  clearMobileNavigationService,
  dismissMobileDetail,
  initialMobileNavigation,
  openBotFromBot,
  openBotFromHome,
  openBotFromPush,
  openChangesFromHome,
  openTerminalDeepLink,
  openTerminalChanges,
  openTerminalFromBot,
  openTerminalFromHome,
  popMobileNavigation,
  resetMobileNavigationToTab,
  selectMobileTab,
  topMobileDetail,
} from "./mobile-navigation.ts";
import { terminalLink } from "./terminal-link.ts";

const SERVICE = new URL("https://sigo.example");

function makeLink(environmentId: string, address: string) {
  return terminalLink(SERVICE, environmentId, {
    environmentId,
    coreId: "core-1",
    terminalId: address,
  });
}

describe("mobile-navigation", () => {
  it("returns to the proposing Bot after opening the new Bot and its terminal", () => {
    const iris = openBotFromHome(initialMobileNavigation(undefined), {
      ref: { environmentId: "env-1", botId: "iris" },
    });
    const nova = openBotFromBot(iris, { ref: { environmentId: "env-1", botId: "nova" } });
    expect(topMobileDetail(nova)).toMatchObject({ kind: "bot", ref: { botId: "nova" } });
    const terminal = openTerminalFromBot(nova, { link: makeLink("env-1", "t1") });
    expect(popMobileNavigation(terminal)).toEqual(nova);
    expect(popMobileNavigation(nova)).toEqual(iris);
  });

  it("pushes Changes above the same terminal and restores it on Back", () => {
    const link = makeLink("env-1", "t1");
    const terminal = initialMobileNavigation({ kind: "terminal", link });
    const changes = openTerminalChanges(terminal, "Terminal title");
    expect(topMobileDetail(changes)).toMatchObject({
      kind: "changes",
      link,
      title: "Terminal title",
    });
    expect(popMobileNavigation(changes).stack[0]).toBe(terminal.stack[0]);
    expect(clearMobileNavigationEnvironment(changes, "env-1").stack).toEqual(terminal.stack);
  });
  it("starts cleanly at Terminals with an empty detail stack on normal launch", () => {
    const state = initialMobileNavigation(undefined);
    expect(state).toEqual({ tab: "inbox", stack: [] });
    expect(state.stack).toEqual([]);
    expect(topMobileDetail(state)).toBeUndefined();
    expect(popMobileNavigation(state)).toBe(state);
  });

  it("opens a terminal deep link on launch with Terminals as the pop destination", () => {
    const link = makeLink("env-1", "t1");
    const launched = initialMobileNavigation({ kind: "terminal", link });

    expect(launched.tab).toBe("inbox");
    expect(launched.stack).not.toEqual([]);
    expect(topMobileDetail(launched)).toMatchObject({
      kind: "terminal",
      link,
    });

    const popped = popMobileNavigation(launched);
    expect(popped).toEqual({ tab: "inbox", stack: [] });
  });

  it("goes back to the tab that a terminal was opened from", () => {
    const link = makeLink("env-1", "t1");
    const onTasks = selectMobileTab(initialMobileNavigation(undefined), "tasks");
    const inTerminal = openTerminalFromHome(onTasks, {
      link,
      title: "zsh",
      place: { folder: "sigo", computer: "MacBook" },
    });

    expect(inTerminal.tab).toBe("tasks");
    expect(inTerminal.stack).toHaveLength(1);
    expect(topMobileDetail(inTerminal)).toMatchObject({
      kind: "terminal",
      link,
      title: "zsh",
      place: { folder: "sigo", computer: "MacBook" },
    });

    const popped = popMobileNavigation(inTerminal);
    expect(popped).toEqual({ tab: "tasks", stack: [] });
  });

  it("pops Bots -> Bot conversation -> Terminal back to the Bot conversation and then to Bots", () => {
    const link = makeLink("env-1", "t-bot");
    const onBots = selectMobileTab(initialMobileNavigation(undefined), "bots");
    const inBot = openBotFromHome(onBots, {
      ref: { environmentId: "env-1", botId: "bot-1" },
    });

    expect(inBot.tab).toBe("bots");
    expect(inBot.stack).toHaveLength(1);
    expect(topMobileDetail(inBot)?.kind).toBe("bot");

    const inTerminal = openTerminalFromBot(inBot, {
      link,
      title: "Claude Code",
    });

    expect(inTerminal.tab).toBe("bots");
    expect(inTerminal.stack).toHaveLength(2);
    expect(inTerminal.stack[0]?.kind).toBe("bot");
    expect(inTerminal.stack[1]).toMatchObject({
      kind: "terminal",
      link,
      title: "Claude Code",
    });

    const backToBot = popMobileNavigation(inTerminal);
    expect(backToBot.tab).toBe("bots");
    expect(backToBot.stack).toHaveLength(1);
    expect(topMobileDetail(backToBot)).toMatchObject({
      kind: "bot",
      ref: { environmentId: "env-1", botId: "bot-1" },
    });

    const backToBots = popMobileNavigation(backToBot);
    expect(backToBots).toEqual({ tab: "bots", stack: [] });
  });

  it("returns to Terminals when popping a terminal opened from there", () => {
    const link = makeLink("env-1", "t-inbox");
    const inTerminal = openTerminalFromHome(initialMobileNavigation(undefined), {
      link,
      title: "Agent task",
    });

    expect(inTerminal.tab).toBe("inbox");
    expect(topMobileDetail(inTerminal)).toMatchObject({
      kind: "terminal",
      link,
      title: "Agent task",
    });

    expect(popMobileNavigation(inTerminal)).toEqual({ tab: "inbox", stack: [] });
  });

  it("resets the detail stack on foreground terminal deep link without piling stale screens", () => {
    const first = makeLink("env-1", "t1");
    const incoming = makeLink("env-2", "t2");
    const onBotTerminal = openTerminalFromBot(
      openBotFromHome(selectMobileTab(initialMobileNavigation(undefined), "bots"), {
        ref: { environmentId: "env-1", botId: "bot-1" },
      }),
      { link: first, title: "First" },
    );

    const next = openTerminalDeepLink(onBotTerminal, incoming);
    expect(next.tab).toBe("inbox");
    expect(next.stack).toHaveLength(1);
    expect(topMobileDetail(next)).toMatchObject({
      kind: "terminal",
      link: incoming,
    });
    expect(popMobileNavigation(next)).toEqual({ tab: "inbox", stack: [] });
  });

  it("resets the detail stack on incoming bot push and sets root tab to Bots", () => {
    const link = makeLink("env-1", "t1");
    const onTaskTerminal = openTerminalFromHome(
      selectMobileTab(initialMobileNavigation(undefined), "tasks"),
      { link },
    );

    const next = openBotFromPush(onTaskTerminal, {
      ref: { environmentId: "env-2", botId: "bot-9" },
    });

    expect(next.tab).toBe("bots");
    expect(next.stack).toHaveLength(1);
    expect(topMobileDetail(next)).toMatchObject({
      kind: "bot",
      ref: { environmentId: "env-2", botId: "bot-9" },
    });
    expect(popMobileNavigation(next)).toEqual({ tab: "bots", stack: [] });
  });

  it("resets the detail stack when explicitly jumping to a tab", () => {
    const link = makeLink("env-1", "t1");
    const deep = openTerminalFromBot(
      openBotFromHome(selectMobileTab(initialMobileNavigation(undefined), "bots"), {
        ref: { environmentId: "env-1", botId: "bot-1" },
      }),
      { link },
    );

    expect(resetMobileNavigationToTab(deep, "inbox")).toEqual({ tab: "inbox", stack: [] });
    expect(resetMobileNavigationToTab(deep, "tasks")).toEqual({ tab: "tasks", stack: [] });
  });

  it("dismisses a detail entry idempotently by key for native interactive pop syncing", () => {
    const link = makeLink("env-1", "t1");
    const onBot = openBotFromHome(selectMobileTab(initialMobileNavigation(undefined), "bots"), {
      ref: { environmentId: "env-1", botId: "bot-1" },
    });
    const onTerminal = openTerminalFromBot(onBot, { link });
    const terminalKey = onTerminal.stack[1]!.key;

    const afterDismiss = dismissMobileDetail(onTerminal, terminalKey);
    expect(afterDismiss).toEqual(onBot);
    // A second dismiss for the already-popped key is a safe no-op.
    expect(dismissMobileDetail(afterDismiss, terminalKey)).toBe(afterDismiss);
  });

  it("clears the stack on service revocation and removes only matching bots on environment revocation", () => {
    const linkEnv1 = makeLink("env-1", "t1");
    const onBotAndTerminal = openTerminalFromBot(
      openBotFromHome(selectMobileTab(initialMobileNavigation(undefined), "bots"), {
        ref: { environmentId: "env-1", botId: "bot-1" },
      }),
      { link: linkEnv1 },
    );

    expect(clearMobileNavigationService(onBotAndTerminal)).toEqual({ tab: "inbox", stack: [] });

    // Environment revocation removes the revoked Bot entry while leaving TerminalScreen mounted to show its refusal UI.
    const afterEnvRevoke = clearMobileNavigationEnvironment(onBotAndTerminal, "env-1");
    expect(afterEnvRevoke.tab).toBe("bots");
    expect(afterEnvRevoke.stack).toHaveLength(1);
    expect(topMobileDetail(afterEnvRevoke)).toMatchObject({
      kind: "terminal",
      link: linkEnv1,
    });

    // Revoking an unrelated environment leaves the stack untouched.
    expect(clearMobileNavigationEnvironment(onBotAndTerminal, "env-other")).toBe(onBotAndTerminal);
  });

  it("reuses the existing terminal link object when reopening the same href", () => {
    const first = makeLink("env-1", "t1");
    const duplicate = makeLink("env-1", "t1");
    const opened = openTerminalFromHome(initialMobileNavigation(undefined), {
      link: first,
    });
    const reopened = openTerminalFromHome(opened, {
      link: duplicate,
    });
    const top = topMobileDetail(reopened);
    expect(top?.kind).toBe("terminal");
    expect(top?.kind === "terminal" ? top.link : undefined).toBe(first);
  });

  it("allocates a unique per-push key so a late onDismissed from a popped screen cannot dismiss a re-pushed screen", () => {
    const link = makeLink("env-1", "t-repush");
    const firstTerminal = openTerminalFromHome(initialMobileNavigation(undefined), {
      link,
    });
    const firstTerminalKey = topMobileDetail(firstTerminal)!.key;

    const poppedTerminal = popMobileNavigation(firstTerminal);
    const secondTerminal = openTerminalFromHome(poppedTerminal, {
      link,
    });
    const secondTerminalKey = topMobileDetail(secondTerminal)!.key;

    expect(secondTerminalKey).not.toBe(firstTerminalKey);
    expect(dismissMobileDetail(secondTerminal, firstTerminalKey)).toBe(secondTerminal);
    expect(topMobileDetail(secondTerminal)?.key).toBe(secondTerminalKey);

    // Same guarantee for Bot conversations popped and re-pushed before native onDismissed arrives.
    const botInput = {
      ref: { environmentId: "env-1", botId: "bot-repush" },
    };
    const firstBot = openBotFromHome(
      selectMobileTab(initialMobileNavigation(undefined), "bots"),
      botInput,
    );
    const firstBotKey = topMobileDetail(firstBot)!.key;
    const secondBot = openBotFromHome(popMobileNavigation(firstBot), botInput);
    const secondBotKey = topMobileDetail(secondBot)!.key;

    expect(secondBotKey).not.toBe(firstBotKey);
    expect(dismissMobileDetail(secondBot, firstBotKey)).toBe(secondBot);
    expect(topMobileDetail(secondBot)?.key).toBe(secondBotKey);
  });

  it("preserves the existing key on in-place metadata updates for the same top terminal or bot", () => {
    const first = makeLink("env-1", "t-update");
    const opened = openTerminalFromHome(initialMobileNavigation(undefined), {
      link: first,
      title: "Old title",
    });
    const refreshed = openTerminalFromHome(opened, {
      link: makeLink("env-1", "t-update"),
      title: "New title",
    });
    expect(topMobileDetail(refreshed)?.key).toBe(topMobileDetail(opened)?.key);

    const botOpened = openBotFromHome(selectMobileTab(initialMobileNavigation(undefined), "bots"), {
      ref: { environmentId: "env-1", botId: "bot-1" },
    });
    const botRefreshed = openBotFromHome(botOpened, {
      ref: { environmentId: "env-1", botId: "bot-1" },
    });
    expect(topMobileDetail(botRefreshed)?.key).toBe(topMobileDetail(botOpened)?.key);
  });

  it("opens the changes of a Space over the list, and drops them with their computer", () => {
    const link = makeLink("env-1", "t1");
    const opened = openChangesFromHome(initialMobileNavigation(undefined), link, "sigo");
    expect(opened.stack).toHaveLength(1);
    expect(topMobileDetail(opened)).toMatchObject({ kind: "changes", link, title: "sigo" });
    expect(clearMobileNavigationEnvironment(opened, "env-1").stack).toEqual([]);
  });

  it("opens one page of changes, also for one file", () => {
    const link = makeLink("env-1", "t1");
    const terminal = initialMobileNavigation({ kind: "terminal", link });
    const file = openTerminalChanges(terminal, "Terminal title", "src/a.ts");
    expect(file.stack).toHaveLength(2);
    expect(topMobileDetail(file)).toMatchObject({ kind: "changes", path: "src/a.ts" });
  });

  describe("the conversations of a Bot", () => {
    const ref = { environmentId: "env-1", botId: "bot-1" };
    const onBots = selectMobileTab(initialMobileNavigation(undefined), "bots");
    const inMain = openBotFromHome(onBots, { ref });
    const inList = openBotConversations(inMain);
    const inSide = openBotConversation(inList, { ref, conversation: "side_a" });
    const kinds = (state: typeof inMain) => state.stack.map(({ kind }) => kind);

    it("opens the place that a link names over the Main conversation of its Bot", () => {
      const side = openBotPlace(inList, { ref, place: { conversation: "side_a", message: 7 } });
      expect(side.stack).toMatchObject([
        { kind: "bot", key: inMain.stack[0]?.key },
        { kind: "bot-conversation", conversation: "side_a", link: { message: 7 } },
      ]);
      const task = openBotPlace(side, { ref, place: { task: "task_1", message: 3 } });
      expect(task.stack).toMatchObject([
        { kind: "bot", key: inMain.stack[0]?.key, link: { task: "task_1", message: 3 } },
      ]);
    });

    it("goes back from a conversation to the list, to Main and to the Bots", () => {
      expect(kinds(inSide)).toEqual(["bot", "bot-conversations", "bot-conversation"]);
      const toList = popMobileNavigation(inSide);
      expect(topMobileDetail(toList)?.kind).toBe("bot-conversations");
      const toMain = popMobileNavigation(toList);
      expect(toMain.stack).toEqual(inMain.stack);
      expect(popMobileNavigation(toMain)).toEqual({ tab: "bots", stack: [] });
    });

    it("keeps the page of a new conversation when its first message names it", () => {
      const inNew = openBotConversation(inList, { ref, conversation: "new" });
      const key = topMobileDetail(inNew)?.key ?? "";
      const named = nameBotConversation(inNew, key, "side_b");
      expect(topMobileDetail(named)).toMatchObject({ key, conversation: "side_b" });
      expect(topMobileDetail(popMobileNavigation(named))?.kind).toBe("bot-conversations");
    });

    it("leads back from a pushed conversation to where the person was", () => {
      const link = makeLink("env-1", "t1");
      const inTerminal = openTerminalFromHome(onBots, { link });
      const pushed = openBotConversation(inTerminal, { ref, conversation: "side_a" });
      expect(popMobileNavigation(pushed)).toEqual(inTerminal);
      // The same conversation is not stacked on itself.
      const again = openBotConversation(pushed, { ref, conversation: "side_a", decision: "c1" });
      expect(again.stack).toHaveLength(2);
      expect(topMobileDetail(again)).toMatchObject({
        key: topMobileDetail(pushed)?.key,
        decision: "c1",
      });
    });

    it("keeps a conversation under the terminal that it opens", () => {
      const opened = openTerminalFromBot(inSide, { link: makeLink("env-1", "t1") });
      expect(popMobileNavigation(opened)).toEqual(inSide);
    });

    it("puts the conversation of a linked card in the place of Main", () => {
      const linked = openBotFromHome(onBots, { ref, decision: "c1" });
      const moved = moveBotToConversation(linked, linked.stack[0]?.key ?? "", "side_a");
      expect(moved.stack).toMatchObject([
        { kind: "bot-conversation", ref, conversation: "side_a", decision: "c1" },
      ]);
    });

    it("shows Main in place of a conversation that is gone", () => {
      const left = leaveGoneBotConversation(inSide, topMobileDetail(inSide)?.key ?? "");
      expect(left.stack).toEqual([{ ...inMain.stack[0], conversationGone: true }]);
      const pushed = openBotConversation(onBots, { ref, conversation: "side_a" });
      expect(
        leaveGoneBotConversation(pushed, topMobileDetail(pushed)?.key ?? "").stack,
      ).toMatchObject([{ kind: "bot", ref, conversationGone: true }]);
    });

    it("shows a Task in Main, below this page or above one that a notification opened", () => {
      const shown = showLocalTask(inSide, topMobileDetail(inSide)?.key ?? "", "task-1");
      expect(shown.stack).toEqual([{ ...inMain.stack[0], task: { id: "task-1" } }]);
      const pushed = openBotConversation(onBots, { ref, conversation: "side_a" });
      const over = showLocalTask(pushed, topMobileDetail(pushed)?.key ?? "", "task-1");
      expect(over.stack).toMatchObject([
        { kind: "bot-conversation", conversation: "side_a" },
        { kind: "bot", ref, task: { id: "task-1" } },
      ]);
    });

    it("leaves every page of a computer that is revoked", () => {
      expect(clearMobileNavigationEnvironment(inSide, "env-1").stack).toEqual([]);
    });
  });
});
