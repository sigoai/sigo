import { describe, expect, it } from "vitest";

import {
  clearMobileNavigationEnvironment,
  clearMobileNavigationService,
  dismissMobileDetail,
  hasMobileDetail,
  initialMobileNavigation,
  openBotFromBot,
  openBotFromHome,
  openBotFromPush,
  openSpaceFromHome,
  openTerminalDeepLink,
  openTerminalChanges,
  openTerminalFromBot,
  openTerminalFromHome,
  openTerminalFromSpace,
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
  it("starts cleanly at Inbox with an empty detail stack on normal launch", () => {
    const state = initialMobileNavigation(undefined);
    expect(state).toEqual({ tab: "inbox", stack: [] });
    expect(hasMobileDetail(state)).toBe(false);
    expect(topMobileDetail(state)).toBeUndefined();
    expect(popMobileNavigation(state)).toBe(state);
  });

  it("opens a terminal deep link on launch with Inbox as the pop destination", () => {
    const link = makeLink("env-1", "t1");
    const launched = initialMobileNavigation({ kind: "terminal", link });

    expect(launched.tab).toBe("inbox");
    expect(hasMobileDetail(launched)).toBe(true);
    expect(topMobileDetail(launched)).toMatchObject({
      kind: "terminal",
      link,
      fromInbox: false,
    });

    const popped = popMobileNavigation(launched);
    expect(popped).toEqual({ tab: "inbox", stack: [] });
  });

  it("returns to Computers when popping a terminal opened from Computers", () => {
    const link = makeLink("env-1", "t1");
    const onSpaces = selectMobileTab(initialMobileNavigation(undefined), "spaces");
    const inTerminal = openTerminalFromHome(onSpaces, {
      link,
      fromInbox: false,
      originTab: "spaces",
      title: "zsh",
      place: { folder: "sigo", computer: "MacBook" },
    });

    expect(inTerminal.tab).toBe("spaces");
    expect(inTerminal.stack).toHaveLength(1);
    expect(topMobileDetail(inTerminal)).toMatchObject({
      kind: "terminal",
      link,
      fromInbox: false,
      title: "zsh",
      place: { folder: "sigo", computer: "MacBook" },
    });

    const popped = popMobileNavigation(inTerminal);
    expect(popped).toEqual({ tab: "spaces", stack: [] });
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
      fromInbox: false,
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

  it("returns to Inbox when popping a terminal opened from Inbox, Queue, or Bot decision card", () => {
    const link = makeLink("env-1", "t-inbox");
    const inTerminal = openTerminalFromHome(initialMobileNavigation(undefined), {
      link,
      fromInbox: true,
      originTab: "inbox",
      title: "Agent task",
    });

    expect(inTerminal.tab).toBe("inbox");
    expect(topMobileDetail(inTerminal)).toMatchObject({
      kind: "terminal",
      link,
      fromInbox: true,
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
      fromInbox: false,
    });
    expect(popMobileNavigation(next)).toEqual({ tab: "inbox", stack: [] });
  });

  it("resets the detail stack on incoming bot push and sets root tab to Bots", () => {
    const link = makeLink("env-1", "t1");
    const onSpaceTerminal = openTerminalFromHome(
      selectMobileTab(initialMobileNavigation(undefined), "spaces"),
      { link, fromInbox: false, originTab: "spaces" },
    );

    const next = openBotFromPush(onSpaceTerminal, {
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

  it("resets the detail stack when explicitly jumping to Inbox or Spaces", () => {
    const link = makeLink("env-1", "t1");
    const deep = openTerminalFromBot(
      openBotFromHome(selectMobileTab(initialMobileNavigation(undefined), "bots"), {
        ref: { environmentId: "env-1", botId: "bot-1" },
      }),
      { link },
    );

    expect(resetMobileNavigationToTab(deep, "inbox")).toEqual({ tab: "inbox", stack: [] });
    expect(resetMobileNavigationToTab(deep, "spaces")).toEqual({ tab: "spaces", stack: [] });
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
      fromInbox: true,
      originTab: "inbox",
    });
    const reopened = openTerminalFromHome(opened, {
      link: duplicate,
      fromInbox: true,
      originTab: "inbox",
    });
    const top = topMobileDetail(reopened);
    expect(top?.kind).toBe("terminal");
    expect(top?.kind === "terminal" ? top.link : undefined).toBe(first);
  });

  it("allocates a unique per-push key so a late onDismissed from a popped screen cannot dismiss a re-pushed screen", () => {
    const link = makeLink("env-1", "t-repush");
    const firstTerminal = openTerminalFromHome(initialMobileNavigation(undefined), {
      link,
      fromInbox: true,
      originTab: "inbox",
    });
    const firstTerminalKey = topMobileDetail(firstTerminal)!.key;

    const poppedTerminal = popMobileNavigation(firstTerminal);
    const secondTerminal = openTerminalFromHome(poppedTerminal, {
      link,
      fromInbox: true,
      originTab: "inbox",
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
      fromInbox: true,
      originTab: "inbox",
      title: "Old title",
    });
    const refreshed = openTerminalFromHome(opened, {
      link: makeLink("env-1", "t-update"),
      fromInbox: true,
      originTab: "inbox",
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

  it("keeps the page of what no Space shows apart from the Spaces of its computer", () => {
    const outside = { environmentId: "env-1", computerName: "MacBook Pro", outside: true } as const;
    const space = {
      environmentId: "env-1",
      computerName: "MacBook Pro",
      coreId: "core-1",
      spaceId: "sp-13",
      spaceName: "sigo-13",
    };
    const opened = openSpaceFromHome(initialMobileNavigation(undefined), outside);
    const again = openSpaceFromHome(opened, outside);
    const other = openSpaceFromHome(opened, space);
    expect(topMobileDetail(again)?.key).toBe(topMobileDetail(opened)?.key);
    expect(topMobileDetail(other)?.key).not.toBe(topMobileDetail(opened)?.key);
  });

  it("pops Spaces -> Space detail -> Terminal back to Space detail and clears revoked Spaces", () => {
    const target = {
      environmentId: "env-1",
      computerName: "MacBook Pro",
      coreId: "core-1",
      spaceId: "sp-13",
      spaceName: "sigo-13",
      branch: "feat/sigo-13",
    };
    const inSpace = openSpaceFromHome(initialMobileNavigation(undefined), target);
    expect(inSpace.tab).toBe("spaces");
    expect(inSpace.stack).toHaveLength(1);
    expect(topMobileDetail(inSpace)).toMatchObject({ kind: "space", target });

    const link = makeLink("env-1", "t1");
    const inTerminal = openTerminalFromSpace(inSpace, { link, title: "claude" });
    expect(inTerminal.stack).toHaveLength(2);
    expect(inTerminal.stack[0]?.kind).toBe("space");
    expect(inTerminal.stack[1]?.kind).toBe("terminal");

    const backToSpace = popMobileNavigation(inTerminal);
    expect(backToSpace.stack).toHaveLength(1);
    expect(topMobileDetail(backToSpace)?.kind).toBe("space");

    const cleared = clearMobileNavigationEnvironment(backToSpace, "env-1");
    expect(cleared.stack).toEqual([]);
  });
});
