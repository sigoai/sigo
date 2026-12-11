import { describe, expect, it } from "vitest";

import {
  clearMobileNavigationEnvironment,
  clearMobileNavigationService,
  dismissMobileDetail,
  hasMobileDetail,
  initialMobileNavigation,
  mobileBackLabel,
  openBotFromHome,
  openBotFromPush,
  openTerminalDeepLink,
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
    address,
  });
}

describe("mobile-navigation", () => {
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

  it("returns to Projects when popping a terminal opened from Projects", () => {
    const link = makeLink("env-1", "t1");
    const onProjects = selectMobileTab(initialMobileNavigation(undefined), "spaces");
    const inTerminal = openTerminalFromHome(onProjects, {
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
      environmentName: "MacBook",
      online: true,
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
        environmentName: "MacBook",
        online: true,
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
    const onProjectTerminal = openTerminalFromHome(
      selectMobileTab(initialMobileNavigation(undefined), "spaces"),
      { link, fromInbox: false, originTab: "spaces" },
    );

    const next = openBotFromPush(onProjectTerminal, {
      ref: { environmentId: "env-2", botId: "bot-9" },
      environmentName: "Studio",
      online: true,
    });

    expect(next.tab).toBe("bots");
    expect(next.stack).toHaveLength(1);
    expect(topMobileDetail(next)).toMatchObject({
      kind: "bot",
      ref: { environmentId: "env-2", botId: "bot-9" },
    });
    expect(popMobileNavigation(next)).toEqual({ tab: "bots", stack: [] });
  });

  it("resets the detail stack when explicitly jumping to Inbox or Projects", () => {
    const link = makeLink("env-1", "t1");
    const deep = openTerminalFromBot(
      openBotFromHome(selectMobileTab(initialMobileNavigation(undefined), "bots"), {
        ref: { environmentId: "env-1", botId: "bot-1" },
        environmentName: "MacBook",
        online: true,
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
      environmentName: "MacBook",
      online: true,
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
        environmentName: "MacBook",
        online: true,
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

  it("computes the accessible back label from the underlying stack entry or root tab", () => {
    const link = makeLink("env-1", "t1");
    const fromInbox = openTerminalFromHome(initialMobileNavigation(undefined), {
      link,
      fromInbox: true,
      originTab: "inbox",
    });
    const fromProjects = openTerminalFromHome(
      selectMobileTab(initialMobileNavigation(undefined), "spaces"),
      { link, fromInbox: false, originTab: "spaces" },
    );
    const fromBot = openTerminalFromBot(
      openBotFromHome(selectMobileTab(initialMobileNavigation(undefined), "bots"), {
        ref: { environmentId: "env-1", botId: "bot-1" },
        environmentName: "MacBook",
        online: true,
      }),
      { link },
    );

    expect(mobileBackLabel(fromInbox)).toBe("Back to Inbox");
    expect(mobileBackLabel(fromProjects)).toBe("Back to Projects");
    expect(mobileBackLabel(fromBot)).toBe("Back to Bot");
    expect(mobileBackLabel(popMobileNavigation(fromBot))).toBe("Back to Bots");
  });
});
