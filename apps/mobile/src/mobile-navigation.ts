import type { BotPlace } from "@sigo/bots/contract";

import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import type { HomeTab } from "./home-tabs.tsx";
import type { MobileDestination, MobileExplainerPlace } from "./mobile-launch.ts";
import { reuseTerminalLink, type TerminalLink, type TerminalPlace } from "./terminal-link.ts";

// UI-decoupled mobile navigation stack (SIGO-615): the tabs (Terminals / Bots / Tasks, and Search on iOS) with
// pushed Bot, terminal, and Changes detail screens.
// Each detail entry carries a stable `key` so native ScreenStack Push/Pop transitions (SIGO-616)
// can render `state.stack` directly without reshaping state.

export interface MobileBotDetail {
  readonly kind: "bot";
  readonly key: string;
  readonly ref: SelectedBotRef;
  readonly decision?: string | undefined;
  /** What a notification calls the Bot, for the page before the Bot is read. */
  readonly name?: string | undefined;
  /** The conversation that this page took the place of no longer exists, and the page says so. */
  readonly conversationGone?: boolean | undefined;
  /** `Show in chat` of this Task was pressed. Another press is another object. */
  readonly task?: { readonly id: string } | undefined;
  /** The place that a link leads to on this page. Another press is another object. */
  readonly link?: BotPlace | undefined;
}

/** The list of a Bot's conversations with its owner, above its Main conversation (rule T24). */
export interface MobileBotConversationsDetail {
  readonly kind: "bot-conversations";
  readonly key: string;
  readonly ref: SelectedBotRef;
}

/** One Side conversation of a Bot, or `New conversation` before its first message. */
export interface MobileBotConversationDetail {
  readonly kind: "bot-conversation";
  readonly key: string;
  readonly ref: SelectedBotRef;
  /** Its ID, or `NEW_BOT_CONVERSATION`. */
  readonly conversation: string;
  readonly decision?: string | undefined;
  readonly name?: string | undefined;
  readonly link?: BotPlace | undefined;
}

export interface MobileTerminalDetail {
  readonly kind: "terminal";
  readonly key: string;
  readonly link: TerminalLink;
  readonly title: string | undefined;
  readonly place: TerminalPlace | undefined;
}

export interface MobileChangesDetail {
  readonly kind: "changes";
  readonly key: string;
  readonly link: TerminalLink;
  readonly title: string;
  readonly path?: string;
}

export type MobileExplainerDetail =
  | {
      readonly kind: "explainer";
      readonly key: string;
      readonly target: MobileExplainerPlace;
    }
  | { readonly kind: "explainer-list"; readonly key: string; readonly target?: undefined };

/** Every page of a Bot. */
export type MobileBotPage =
  | MobileBotDetail
  | MobileBotConversationsDetail
  | MobileBotConversationDetail;

export type MobileDetailEntry =
  | MobileBotPage
  | MobileTerminalDetail
  | MobileChangesDetail
  | MobileExplainerDetail;

export interface MobileNavigationState {
  readonly tab: HomeTab;
  readonly stack: readonly MobileDetailEntry[];
}

export interface OpenTerminalInput {
  readonly link: TerminalLink;
  readonly title?: string | undefined;
  readonly place?: TerminalPlace | undefined;
}

export interface OpenBotInput {
  readonly decision?: string | undefined;
  readonly ref: SelectedBotRef;
  readonly name?: string | undefined;
  readonly link?: BotPlace | undefined;
}

export interface OpenBotConversationInput extends OpenBotInput {
  /** Its ID, or `NEW_BOT_CONVERSATION`. */
  readonly conversation: string;
}

let nextDetailKey = 0;

export function allocateDetailKey(
  prefix: "bot" | "bot-conversations" | "bot-conversation" | "terminal" | "changes" | "explainer",
  identity: string,
): string {
  nextDetailKey += 1;
  return `${prefix}:${nextDetailKey}:${identity}`;
}

export function sameBotRef(a: SelectedBotRef, b: SelectedBotRef): boolean {
  return a.environmentId === b.environmentId && a.botId === b.botId;
}

export function isBotPage(entry: MobileDetailEntry | undefined): entry is MobileBotPage {
  return (
    entry?.kind === "bot" ||
    entry?.kind === "bot-conversations" ||
    entry?.kind === "bot-conversation"
  );
}

export function botEntry(
  existing: MobileBotDetail | undefined,
  { ref, name, decision, link }: OpenBotInput,
): MobileBotDetail {
  const key =
    existing && sameBotRef(existing.ref, ref)
      ? existing.key
      : allocateDetailKey("bot", `${ref.environmentId}:${ref.botId}`);
  return {
    kind: "bot",
    key,
    ref,
    ...(name !== undefined && { name }),
    ...(decision !== undefined && { decision }),
    ...(link !== undefined && { link }),
  };
}

function terminalEntry(
  existing: MobileTerminalDetail | undefined,
  link: TerminalLink,
  title: string | undefined,
  place: TerminalPlace | undefined,
): MobileTerminalDetail {
  const stableLink = reuseTerminalLink(existing?.link, link) ?? link;
  const key =
    existing && existing.link.href === stableLink.href
      ? existing.key
      : allocateDetailKey("terminal", stableLink.href);
  return {
    kind: "terminal",
    key,
    link: stableLink,
    title,
    place,
  };
}

function singleTerminalDetail(state: MobileNavigationState): MobileTerminalDetail | undefined {
  return state.stack.length === 1 && state.stack[0]?.kind === "terminal"
    ? state.stack[0]
    : undefined;
}

function singleBotDetail(state: MobileNavigationState): MobileBotDetail | undefined {
  return state.stack.length === 1 && state.stack[0]?.kind === "bot" ? state.stack[0] : undefined;
}

export function initialMobileNavigation(
  destination: MobileDestination | undefined,
): MobileNavigationState {
  if (destination?.kind === "terminal") {
    return {
      tab: "inbox",
      stack: [terminalEntry(undefined, destination.link, undefined, undefined)],
    };
  }
  if (destination?.kind === "lost_connector_sign_in") return { tab: "bots", stack: [] };
  const root = { tab: "inbox", stack: [] } as const;
  return destination?.kind === "explainer" ? openMobileExplainer(root, destination.target) : root;
}

export function openMobileExplainer(
  state: MobileNavigationState,
  target?: MobileExplainerPlace,
): MobileNavigationState {
  return {
    ...state,
    stack: [
      ...state.stack,
      target
        ? { kind: "explainer", key: allocateDetailKey("explainer", target.id), target }
        : { kind: "explainer-list", key: allocateDetailKey("explainer", "list") },
    ],
  };
}

export function topMobileDetail(state: MobileNavigationState): MobileDetailEntry | undefined {
  return state.stack.at(-1);
}

export function selectMobileTab(state: MobileNavigationState, tab: HomeTab): MobileNavigationState {
  if (state.tab === tab) return state;
  return { ...state, tab };
}

export function openTerminalFromHome(
  state: MobileNavigationState,
  input: OpenTerminalInput,
): MobileNavigationState {
  const entry = terminalEntry(singleTerminalDetail(state), input.link, input.title, input.place);
  return {
    tab: state.tab,
    stack: [entry],
  };
}

export function openBotFromHome(
  state: MobileNavigationState,
  input: OpenBotInput,
): MobileNavigationState {
  return {
    tab: state.tab,
    stack: [botEntry(singleBotDetail(state), input)],
  };
}

/** Back from a created Bot returns to the conversation that proposed it. */
export function openBotFromBot(
  state: MobileNavigationState,
  input: OpenBotInput,
): MobileNavigationState {
  const current = topMobileDetail(state);
  if (current?.kind !== "bot") return state;
  if (sameBotRef(current.ref, input.ref)) return state;
  return { ...state, stack: [...state.stack, botEntry(undefined, input)] };
}

/** The changed files of a Space, followed through one of its terminals. */
export function openChangesFromHome(
  state: MobileNavigationState,
  link: TerminalLink,
  title: string,
): MobileNavigationState {
  return {
    tab: state.tab,
    stack: [{ kind: "changes", key: allocateDetailKey("changes", link.href), link, title }],
  };
}

/** Any page of a Bot stays under the terminal that it opens. */
export function openTerminalFromBot(
  state: MobileNavigationState,
  input: OpenTerminalInput,
): MobileNavigationState {
  const top = topMobileDetail(state);
  const existingTerminal = top?.kind === "terminal" ? top : undefined;
  const stack = existingTerminal ? state.stack.slice(0, -1) : state.stack;
  const entry = terminalEntry(existingTerminal, input.link, input.title, input.place);
  return {
    tab: state.tab,
    stack: isBotPage(stack.at(-1)) ? [...stack, entry] : [entry],
  };
}

export function popMobileNavigation(state: MobileNavigationState): MobileNavigationState {
  if (state.stack.length === 0) return state;
  return {
    tab: state.tab,
    stack: state.stack.slice(0, -1),
  };
}

/** `path`: the file to show first. */
export function openTerminalChanges(
  state: MobileNavigationState,
  title: string,
  path?: string,
): MobileNavigationState {
  const terminal = topMobileDetail(state);
  if (terminal?.kind !== "terminal") return state;
  return {
    ...state,
    stack: [
      ...state.stack,
      {
        kind: "changes",
        key: `${terminal.key}:changes`,
        link: terminal.link,
        title,
        ...(path !== undefined && { path }),
      },
    ],
  };
}

/** Select another pane without replacing the page that led to the current terminal. */
export function switchTerminalPane(
  state: MobileNavigationState,
  input: OpenTerminalInput,
): MobileNavigationState {
  const terminal = topMobileDetail(state);
  if (terminal?.kind !== "terminal") return state;
  return {
    ...state,
    stack: [
      ...state.stack.slice(0, -1),
      terminalEntry(terminal, input.link, input.title, input.place),
    ],
  };
}

/** Reset detail stack to a terminal deep link with Terminals as the pop root. */
export function openTerminalDeepLink(
  state: MobileNavigationState,
  link: TerminalLink,
  title?: string,
): MobileNavigationState {
  const entry = terminalEntry(singleTerminalDetail(state), link, title, undefined);
  return {
    tab: "inbox",
    stack: [entry],
  };
}

/** Reset detail stack to a Bot conversation from a push notification with Bots as the pop root. */
export function openBotFromPush(
  state: MobileNavigationState,
  input: OpenBotInput,
): MobileNavigationState {
  return {
    tab: "bots",
    stack: [botEntry(singleBotDetail(state), input)],
  };
}

/** Clear the detail stack and switch to the target root tab (e.g. the banner "Back to Terminals", sigo://inbox). */
export function resetMobileNavigationToTab(
  state: MobileNavigationState,
  tab: HomeTab,
): MobileNavigationState {
  if (state.stack.length === 0 && state.tab === tab) return state;
  return { tab, stack: [] };
}

/**
 * Idempotently dismiss a detail entry (and anything above it) by its stable key.
 * Keeps native ScreenStack interactive-pop syncing safe from double-popping.
 */
export function dismissMobileDetail(
  state: MobileNavigationState,
  key: string,
): MobileNavigationState {
  const index = state.stack.findIndex((entry) => entry.key === key);
  if (index === -1) return state;
  return {
    tab: state.tab,
    stack: state.stack.slice(0, index),
  };
}

/** Clear all pushed details when signing out or losing access to the active service. */
export function clearMobileNavigationService(state: MobileNavigationState): MobileNavigationState {
  if (state.stack.length === 0 && state.tab === "inbox") return state;
  return { tab: "inbox", stack: [] };
}

/** Remove the Bot and Changes screens of a revoked Environment while leaving TerminalScreen mounted to display its refusal UI. */
export function clearMobileNavigationEnvironment(
  state: MobileNavigationState,
  environmentId: string,
): MobileNavigationState {
  const next = state.stack.filter(
    (entry) =>
      !(isBotPage(entry) && entry.ref.environmentId === environmentId) &&
      !(entry.kind === "changes" && entry.link.environmentId === environmentId),
  );
  if (next.length === state.stack.length) return state;
  return {
    tab: state.tab,
    stack: next,
  };
}

const ROOT_TITLE: Record<HomeTab, string> = {
  inbox: "Terminals",
  bots: "Bots",
  tasks: "Tasks",
  search: "Search",
};

/** Title of the root tab page; native stacks use it as the system back title of the first pushed detail. */
export function mobileRootTitle(tab: HomeTab): string {
  return ROOT_TITLE[tab];
}
