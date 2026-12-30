import { isOutsideTarget, type SpacePageTarget } from "./account/space-target.ts";
import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import type { HomeTab } from "./home-tabs.tsx";
import type { MobileDestination, MobileExplainerTarget } from "./mobile-launch.ts";
import { reuseTerminalLink, type TerminalLink, type TerminalPlace } from "./terminal-link.ts";

// UI-decoupled mobile navigation stack (SIGO-615): Root Tabs (Inbox / Bots / Spaces) with
// pushed Bot, Space, terminal, and Changes detail screens.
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
}

/** The list of a Bot's conversations with its owner, above its Main conversation (rule T23). */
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
}

export interface MobileSpaceDetail {
  readonly kind: "space";
  readonly key: string;
  readonly target: SpacePageTarget;
}

export interface MobileTerminalDetail {
  readonly kind: "terminal";
  readonly key: string;
  readonly link: TerminalLink;
  readonly title: string | undefined;
  readonly place: TerminalPlace | undefined;
  readonly fromInbox: boolean;
}

export interface MobileChangesDetail {
  readonly kind: "changes";
  readonly key: string;
  readonly link: TerminalLink;
  readonly title: string;
  readonly path?: string;
}

export type MobileExplainerDetail =
  | { readonly kind: "explainer"; readonly key: string; readonly target: MobileExplainerTarget }
  | { readonly kind: "explainer-list"; readonly key: string; readonly target?: undefined };

/** Every page of a Bot. */
export type MobileBotPage =
  | MobileBotDetail
  | MobileBotConversationsDetail
  | MobileBotConversationDetail;

export type MobileDetailEntry =
  | MobileBotPage
  | MobileSpaceDetail
  | MobileTerminalDetail
  | MobileChangesDetail
  | MobileExplainerDetail;

export interface MobileNavigationState {
  readonly tab: HomeTab;
  readonly stack: readonly MobileDetailEntry[];
}

export interface OpenTerminalFromHomeInput {
  readonly link: TerminalLink;
  readonly fromInbox: boolean;
  readonly originTab?: HomeTab | undefined;
  readonly title?: string | undefined;
  readonly place?: TerminalPlace | undefined;
}

export interface OpenBotInput {
  readonly decision?: string | undefined;
  readonly ref: SelectedBotRef;
  readonly name?: string | undefined;
}

export interface OpenBotConversationInput extends OpenBotInput {
  /** Its ID, or `NEW_BOT_CONVERSATION`. */
  readonly conversation: string;
}

export interface OpenTerminalFromBotInput {
  readonly link: TerminalLink;
  readonly title?: string | undefined;
  readonly place?: TerminalPlace | undefined;
}

let nextDetailKey = 0;

function allocateDetailKey(
  prefix: "bot" | "bot-conversations" | "bot-conversation" | "space" | "terminal" | "explainer",
  identity: string,
): string {
  nextDetailKey += 1;
  return `${prefix}:${nextDetailKey}:${identity}`;
}

function sameBotRef(a: SelectedBotRef, b: SelectedBotRef): boolean {
  return a.environmentId === b.environmentId && a.botId === b.botId;
}

export function isBotPage(entry: MobileDetailEntry | undefined): entry is MobileBotPage {
  return (
    entry?.kind === "bot" ||
    entry?.kind === "bot-conversations" ||
    entry?.kind === "bot-conversation"
  );
}

function sameSpaceTarget(a: SpacePageTarget, b: SpacePageTarget): boolean {
  if (a.environmentId !== b.environmentId) return false;
  if (isOutsideTarget(a) || isOutsideTarget(b)) return isOutsideTarget(a) && isOutsideTarget(b);
  return a.coreId === b.coreId && a.spaceId === b.spaceId;
}

function spaceEntry(
  existing: MobileSpaceDetail | undefined,
  target: SpacePageTarget,
): MobileSpaceDetail {
  const key =
    existing && sameSpaceTarget(existing.target, target)
      ? existing.key
      : allocateDetailKey(
          "space",
          isOutsideTarget(target)
            ? `${target.environmentId}:outside`
            : `${target.environmentId}:${target.coreId}:${target.spaceId}`,
        );
  return {
    kind: "space",
    key,
    target,
  };
}

function botEntry(
  existing: MobileBotDetail | undefined,
  { ref, name, decision }: OpenBotInput,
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
  };
}

function terminalEntry(
  existing: MobileTerminalDetail | undefined,
  link: TerminalLink,
  fromInbox: boolean,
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
    fromInbox,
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

function singleSpaceDetail(state: MobileNavigationState): MobileSpaceDetail | undefined {
  return state.stack.length === 1 && state.stack[0]?.kind === "space" ? state.stack[0] : undefined;
}

export function initialMobileNavigation(
  destination: MobileDestination | undefined,
): MobileNavigationState {
  if (destination?.kind === "terminal") {
    return {
      tab: "inbox",
      stack: [terminalEntry(undefined, destination.link, false, undefined, undefined)],
    };
  }
  if (destination?.kind === "lost_connector_sign_in") return { tab: "bots", stack: [] };
  const root = { tab: "inbox", stack: [] } as const;
  return destination?.kind === "explainer" ? openMobileExplainer(root, destination.target) : root;
}

export function openMobileExplainer(
  state: MobileNavigationState,
  target?: MobileExplainerTarget,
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

export function hasMobileDetail(state: MobileNavigationState): boolean {
  return state.stack.length > 0;
}

export function selectMobileTab(state: MobileNavigationState, tab: HomeTab): MobileNavigationState {
  if (state.tab === tab) return state;
  return { ...state, tab };
}

export function openTerminalFromHome(
  state: MobileNavigationState,
  input: OpenTerminalFromHomeInput,
): MobileNavigationState {
  const entry = terminalEntry(
    singleTerminalDetail(state),
    input.link,
    input.fromInbox,
    input.title,
    input.place,
  );
  return {
    tab: input.originTab ?? state.tab,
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

export function openSpaceFromHome(
  state: MobileNavigationState,
  target: SpacePageTarget,
): MobileNavigationState {
  return {
    tab: "spaces",
    stack: [spaceEntry(singleSpaceDetail(state), target)],
  };
}

export function openTerminalFromSpace(
  state: MobileNavigationState,
  input: OpenTerminalFromBotInput,
): MobileNavigationState {
  const space = state.stack[0]?.kind === "space" ? state.stack[0] : undefined;
  const existingTerminal = space
    ? state.stack[1]?.kind === "terminal"
      ? state.stack[1]
      : undefined
    : singleTerminalDetail(state);
  const entry = terminalEntry(existingTerminal, input.link, false, input.title, input.place);
  if (space) {
    return {
      tab: state.tab,
      stack: [space, entry],
    };
  }
  return {
    tab: state.tab,
    stack: [entry],
  };
}

/** Any page of a Bot stays under the terminal that it opens. */
export function openTerminalFromBot(
  state: MobileNavigationState,
  input: OpenTerminalFromBotInput,
): MobileNavigationState {
  const top = topMobileDetail(state);
  const terminal = top?.kind === "terminal" ? top : undefined;
  const below = terminal ? state.stack.slice(0, -1) : state.stack;
  const entry = terminalEntry(terminal, input.link, false, input.title, input.place);
  return { tab: state.tab, stack: isBotPage(below.at(-1)) ? [...below, entry] : [entry] };
}

export function popMobileNavigation(state: MobileNavigationState): MobileNavigationState {
  if (state.stack.length === 0) return state;
  return {
    tab: state.tab,
    stack: state.stack.slice(0, -1),
  };
}

export function openTerminalChanges(
  state: MobileNavigationState,
  title: string,
): MobileNavigationState {
  const terminal = topMobileDetail(state);
  if (terminal?.kind !== "terminal") return state;
  return {
    ...state,
    stack: [
      ...state.stack,
      { kind: "changes", key: `${terminal.key}:changes`, link: terminal.link, title },
    ],
  };
}

export function openTerminalDiff(
  state: MobileNavigationState,
  path: string,
): MobileNavigationState {
  const changes = topMobileDetail(state);
  if (changes?.kind !== "changes") return state;
  const stack = changes.path === undefined ? state.stack : state.stack.slice(0, -1);
  const list = stack.at(-1);
  if (list?.kind !== "changes") return state;
  return { ...state, stack: [...stack, { ...list, key: `${list.key}:file`, path }] };
}

/** Select another pane without replacing the page that led to the current terminal. */
export function switchTerminalPane(
  state: MobileNavigationState,
  input: OpenTerminalFromBotInput,
): MobileNavigationState {
  const terminal = topMobileDetail(state);
  if (terminal?.kind !== "terminal") return state;
  return {
    ...state,
    stack: [
      ...state.stack.slice(0, -1),
      terminalEntry(terminal, input.link, false, input.title, input.place),
    ],
  };
}

/** Reset detail stack to a terminal deep link with Inbox as the pop root. */
export function openTerminalDeepLink(
  state: MobileNavigationState,
  link: TerminalLink,
): MobileNavigationState {
  const entry = terminalEntry(singleTerminalDetail(state), link, false, undefined, undefined);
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

/** The list of the Bot whose page is on top. */
export function openBotConversations(state: MobileNavigationState): MobileNavigationState {
  const bot = topMobileDetail(state);
  if (bot?.kind !== "bot") return state;
  const { environmentId, botId } = bot.ref;
  return {
    ...state,
    stack: [
      ...state.stack,
      {
        kind: "bot-conversations",
        key: allocateDetailKey("bot-conversations", `${environmentId}:${botId}`),
        // The Outside conversation that Main was opened at is no part of this page.
        ref: { environmentId, botId },
      },
    ],
  };
}

function botConversationEntry(
  key: string | undefined,
  { ref, conversation, decision, name }: OpenBotConversationInput,
): MobileBotConversationDetail {
  const { environmentId, botId } = ref;
  return {
    kind: "bot-conversation",
    key: key ?? allocateDetailKey("bot-conversation", `${environmentId}:${botId}`),
    ref: { environmentId, botId },
    conversation,
    ...(name !== undefined && { name }),
    ...(decision !== undefined && { decision }),
  };
}

/**
 * A Side conversation over the page that the person is on, such as the list, or whatever was there
 * when a notification was pressed. Back leads there again.
 */
export function openBotConversation(
  state: MobileNavigationState,
  input: OpenBotConversationInput,
): MobileNavigationState {
  const there = state.stack.findIndex(
    (entry) =>
      entry.kind === "bot-conversation" &&
      entry.conversation === input.conversation &&
      sameBotRef(entry.ref, input.ref),
  );
  if (there === -1) {
    return { ...state, stack: [...state.stack, botConversationEntry(undefined, input)] };
  }
  const entry = botConversationEntry(state.stack[there]?.key, input);
  return { ...state, stack: [...state.stack.slice(0, there), entry] };
}

/** The first message was sent, and `New conversation` is the conversation with this ID from now on. */
export function nameBotConversation(
  state: MobileNavigationState,
  key: string,
  conversation: string,
): MobileNavigationState {
  return {
    ...state,
    stack: state.stack.map((entry) =>
      entry.key === key && entry.kind === "bot-conversation" ? { ...entry, conversation } : entry,
    ),
  };
}

/** A link to a decision opened the Bot, and the card is in this Side conversation: its page takes that place. */
export function moveBotToConversation(
  state: MobileNavigationState,
  key: string,
  conversation: string,
): MobileNavigationState {
  return {
    ...state,
    stack: state.stack.map((entry) =>
      entry.key === key && entry.kind === "bot"
        ? botConversationEntry(undefined, { ...entry, conversation })
        : entry,
    ),
  };
}

/** The Bot has no such conversation: its Main conversation says so, the one below this page or a new one. */
export function leaveGoneBotConversation(
  state: MobileNavigationState,
  key: string,
): MobileNavigationState {
  const index = state.stack.findIndex((entry) => entry.key === key);
  const gone = state.stack[index];
  if (gone?.kind !== "bot-conversation") return state;
  const main = state.stack.findLastIndex(
    (entry, at) => at < index && entry.kind === "bot" && sameBotRef(entry.ref, gone.ref),
  );
  const below = state.stack[main];
  const bot = botEntry(below?.kind === "bot" ? below : undefined, {
    ref: gone.ref,
    name: gone.name,
  });
  return {
    ...state,
    stack: [
      ...state.stack.slice(0, main === -1 ? index : main),
      { ...bot, conversationGone: true },
    ],
  };
}

/** Clear the detail stack and switch to the target root tab (e.g. Inbox "N more", banner "Back to Spaces", sigo://inbox). */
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

/** Remove Bot and Space detail screens for a revoked Environment while leaving TerminalScreen mounted to display its refusal UI. */
export function clearMobileNavigationEnvironment(
  state: MobileNavigationState,
  environmentId: string,
): MobileNavigationState {
  const next = state.stack.filter(
    (entry) =>
      !(isBotPage(entry) && entry.ref.environmentId === environmentId) &&
      !(entry.kind === "space" && entry.target.environmentId === environmentId) &&
      !(entry.kind === "changes" && entry.link.environmentId === environmentId),
  );
  if (next.length === state.stack.length) return state;
  return {
    tab: state.tab,
    stack: next,
  };
}

const ROOT_TITLE: Record<HomeTab, string> = {
  inbox: "Inbox",
  bots: "Bots",
  spaces: "Spaces",
};

/** Title of the root tab page; native stacks use it as the system back title of the first pushed detail. */
export function mobileRootTitle(tab: HomeTab): string {
  return ROOT_TITLE[tab];
}
