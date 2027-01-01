import type { BotSummary, OpenBotConversation } from "@sigo/bots/contract";
import { ChevronLeft } from "lucide-react";
import {
  createContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

import { BotAvatar } from "../../ui/index.ts";
import { useShortcut } from "../keyboard/shortcuts.ts";
import { isComposingKey } from "../keyboard/terminal-keyboard-scope.ts";
import type { BotConversationActions } from "./bot-conversation-menu.tsx";
import { BotConversationTitleName } from "./bot-conversation-title.tsx";
import { BotConversationUnreadMark } from "./bot-conversation-unread-mark.tsx";
import { BotHomeNotReadContext, CloseBotHomeContext } from "./bot-home-card.tsx";
import type { BotPanelHost, BotPanelState } from "./bot-panel-host.ts";
import { BOT_HOME_MAX_WIDTH, BOT_HOME_MIN_WIDTH } from "./bot-panel-store.ts";
import { useBotHomeResize, useBotPanelMotion, useShownWidth } from "./use-bot-panel-layout.ts";

/** Closes a Bot home that covers the conversation, before something in the conversation is shown. */
export const RevealConversationContext = createContext<() => void>(() => undefined);

/** Bot home as the page opens and closes it, whatever stands in the two cards. */
export interface BotPageFrame {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** How many conversations other than the open one were answered and not opened since. */
  readonly notRead?: number | undefined;
  readonly panelHost: BotPanelHost | undefined;
}

/**
 * The two cards of the Bot page (DeskBotChat board, decisions 0203 and 0255): the conversation, and Bot home beside it
 * or, while the page leaves the conversation less than 480px, over it. The name of the Bot opens and closes it. It needs
 * nothing from the shell around it.
 */
export function BotPageLayout({
  label,
  title,
  open,
  onOpenChange,
  notRead = 0,
  home,
  homeLabel,
  panelHost,
  over,
  children,
}: BotPageFrame & {
  readonly label: string;
  /** `undefined` while there is no Bot to name. */
  readonly title: BotPageHeading | undefined;
  /** Bot home; `undefined` while there is no Bot to show it for. */
  readonly home: ReactNode | undefined;
  readonly homeLabel: string;
  /** What lies over both cards to be looked at. They take no input meanwhile. */
  readonly over?: ReactNode;
  /** The conversation below the title row. */
  readonly children: ReactNode;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const homeId = useId();

  const available = home !== undefined;
  const shown = available && open;
  const state: BotPanelState = !available ? "none" : open ? "open" : "closed";
  const { geometry, dragging, handle } = useBotHomeResize(useShownWidth(pageRef));
  const covered = shown && geometry.placement === "over";
  const {
    conversation: conversationRef,
    home: homeRef,
    veil: veilRef,
  } = useBotPanelMotion({ available, open: shown, geometry });
  useToastRoom(geometry.width);

  const toggle = () => onOpenChange(!open);
  const close = () => {
    onOpenChange(false);
    toggleRef.current?.focus();
  };
  const reveal = () => {
    if (covered) flushSync(() => onOpenChange(false));
  };
  usePanelCommand(state, toggle, panelHost);
  usePanelFocus({ body: bodyRef, home: homeRef, toggle: toggleRef }, shown, covered);
  const looking = Boolean(over);
  // `Esc` closes what lies on top first.
  useCloseOnEscape(pageRef, covered && !looking, close);

  return (
    <div
      ref={pageRef}
      data-slot="bot-page"
      data-panel={state}
      data-placement={geometry.placement}
      data-dragging={dragging || undefined}
      className="bot-page"
    >
      <main
        ref={conversationRef}
        inert={looking}
        aria-label={label}
        data-slot="bot-session-card"
        className="bot-page-card bot-page-conversation"
      >
        <header data-slot="bot-page-title" className="bot-page-title">
          {title && (
            <BotPageTitle
              {...title}
              open={shown}
              notRead={notRead}
              homeId={available ? homeId : undefined}
              toggleRef={toggleRef}
              onToggle={toggle}
            />
          )}
        </header>
        <div
          ref={bodyRef}
          data-slot="bot-page-body"
          inert={covered}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          {children}
        </div>
      </main>
      <div
        ref={veilRef}
        aria-hidden="true"
        data-slot="bot-home-veil"
        className="bot-page-veil"
        hidden={geometry.placement === "beside"}
        onClick={close}
      />
      {available && (
        <aside
          ref={homeRef}
          id={homeId}
          aria-label={homeLabel}
          data-slot="bot-home"
          tabIndex={-1}
          inert={!shown || looking}
          className="bot-page-card bot-page-home"
          style={{ width: geometry.width }}
        >
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize Bot home"
            aria-valuenow={geometry.width}
            aria-valuemin={Math.min(BOT_HOME_MIN_WIDTH, geometry.width)}
            aria-valuemax={Math.min(BOT_HOME_MAX_WIDTH, geometry.maxWidth)}
            data-slot="bot-home-resize"
            className="bot-page-resize"
            {...handle}
          />
          <CloseBotHomeContext value={close}>
            <RevealConversationContext value={reveal}>
              <BotHomeNotReadContext value={notRead}>{home}</BotHomeNotReadContext>
            </RevealConversationContext>
          </CloseBotHomeContext>
        </aside>
      )}
      {looking && (
        <div data-slot="bot-page-over" className="bot-page-over">
          {over}
        </div>
      )}
    </div>
  );
}

/** `Show Bot home` and `Hide Bot home`: said by the shell when it has a menu for them, and here otherwise. */
function usePanelCommand(state: BotPanelState, toggle: () => void, host: BotPanelHost | undefined) {
  const available = state !== "none";
  useShortcut("toggle-right-panel", toggle, {
    available,
    registered: host === undefined,
    rightPanel: { surface: "bot-home", open: state === "open" },
  });
  const asked = useEffectEvent(() => {
    if (available) toggle();
  });
  useEffect(() => host?.onToggle(() => asked()), [host]);
  useEffect(() => host?.report(state), [host, state]);
  useEffect(() => {
    if (!host) return;
    return () => host.report("none");
  }, [host]);
}

/**
 * Keeps the keyboard where the person can see it: what Bot home covers gives it to Bot home, and
 * a closed Bot home gives it back to the button.
 */
function usePanelFocus(
  {
    body,
    home,
    toggle,
  }: {
    readonly body: RefObject<HTMLElement | null>;
    readonly home: RefObject<HTMLElement | null>;
    readonly toggle: RefObject<HTMLElement | null>;
  },
  shown: boolean,
  covered: boolean,
) {
  const wasShown = useRef(shown);
  useLayoutEffect(() => {
    const { activeElement } = document;
    // Nothing had it, or what had it is already inert.
    const nowhere = !activeElement || activeElement === document.body;
    const closes = wasShown.current && !shown;
    wasShown.current = shown;
    if (covered && (nowhere || body.current?.contains(activeElement))) home.current?.focus();
    if (closes && (nowhere || home.current?.contains(activeElement))) toggle.current?.focus();
  }, [body, home, toggle, shown, covered]);
}

function useCloseOnEscape(
  page: RefObject<HTMLElement | null>,
  covered: boolean,
  close: () => void,
) {
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || isComposingKey(event)) return;
    // Another Desktop tab, or a dialog, is in front of this page.
    if (page.current?.closest('[inert], [aria-hidden="true"]')) return;
    event.preventDefault();
    close();
  });
  useEffect(() => {
    if (!covered) return;
    const listen = (event: KeyboardEvent) => onEscape(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [covered]);
}

/** Notices stay clear of Bot home beside the conversation; they are drawn outside of the page. */
function useToastRoom(width: number) {
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--bot-home-width", `${width}px`);
  }, [width]);
}

/** What the page is about, in the middle of its top. */
export interface BotPageHeading {
  readonly bot: Pick<BotSummary, "name" | "avatar">;
  /** What keeps the Bot from working. */
  readonly hindrance: string | undefined;
  /** It answers somewhere, or something it gave out is worked on. */
  readonly working?: boolean | undefined;
  /** The name of the Routine whose conversation this is. */
  readonly routine: string | undefined;
  /** What stands in the place of the Main conversation. */
  readonly side?: OpenBotConversation | undefined;
  /** What the owner can do with the Side conversation now. */
  readonly changes?: BotConversationActions | undefined;
  /** The way back to the Main conversation. */
  readonly onBack: () => void;
}

/**
 * The name of the Bot, or of its Routine, floats over the conversation as a capsule. A press opens and closes Bot home.
 * A Side conversation has its own name beside it, which opens the menu of that conversation (decision 0255).
 */
function BotPageTitle({
  bot,
  hindrance,
  working = false,
  routine,
  side,
  changes,
  onBack,
  open,
  notRead,
  homeId,
  toggleRef,
  onToggle,
}: BotPageHeading & {
  readonly open: boolean;
  readonly notRead: number;
  readonly homeId: string | undefined;
  readonly toggleRef: RefObject<HTMLButtonElement | null>;
  readonly onToggle: () => void;
}) {
  const stored = side?.kind === "side" ? side.summary : undefined;
  const aside = routine === undefined && (side?.kind === "new" || side?.kind === "side");
  const opens =
    routine === undefined ? "Conversations, Tasks, About and Settings" : "about this Routine";
  const name = routine ?? bot.name;
  // The capsule of a Routine is named after it, so its mark does not say what the Bot does.
  const moves = working && routine === undefined;
  const unread = notRead > 0 ? `${notRead} not read` : undefined;
  const capsule = (
    <button
      ref={toggleRef}
      type="button"
      data-slot="bot-home-toggle"
      aria-expanded={open}
      aria-controls={homeId}
      aria-label={[name, hindrance ?? (moves ? "working" : ""), unread, opens]
        .filter(Boolean)
        .join(", ")}
      onClick={onToggle}
      className="bot-page-capsule"
    >
      <BotAvatar
        seed={bot.avatar.seed}
        tone={bot.avatar.tone}
        size="xs"
        className="-m-px size-5"
        muted={hindrance !== undefined}
        working={moves}
      />
      <span className="truncate">{name}</span>
      {hindrance !== undefined && (
        <span data-slot="bot-hindrance" className="flex-none font-normal text-fg-muted">
          {hindrance}
        </span>
      )}
      <BotConversationUnreadMark unread={notRead > 0} />
    </button>
  );
  return (
    <>
      {(aside || routine !== undefined) && (
        <button
          type="button"
          className="right-rail-icon-btn bot-page-back"
          aria-label={aside ? `Back to the conversation with ${bot.name}` : `Back to ${bot.name}`}
          onClick={onBack}
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
      )}
      {aside ? (
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="flex max-w-2/5 flex-none">{capsule}</div>
          <div className="bot-page-name">
            <BotConversationTitleName
              id={stored?.id}
              name={stored?.title ?? "New conversation"}
              archived={stored?.archivedAt != null}
              actions={changes}
            />
          </div>
        </div>
      ) : (
        <h1 className="m-0 flex min-w-0">{capsule}</h1>
      )}
    </>
  );
}
