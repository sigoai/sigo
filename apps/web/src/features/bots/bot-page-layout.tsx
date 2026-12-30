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

import { BotAvatar, cn } from "../../ui/index.ts";
import { useShortcut } from "../keyboard/shortcuts.ts";
import { isComposingKey } from "../keyboard/terminal-keyboard-scope.ts";
import type { BotConversationActions } from "./bot-conversation-menu.tsx";
import { BotConversationTitleName } from "./bot-conversation-title.tsx";
import { BotConversationUnreadMark } from "./bot-conversation-unread-mark.tsx";
import { CloseBotHomeContext } from "./bot-home-card.tsx";
import { BOT_HOME_TABS, type BotHomeTab } from "./bot-home-view.ts";
import type { BotPanelHost, BotPanelState } from "./bot-panel-host.ts";
import { BOT_HOME_MAX_WIDTH, BOT_HOME_MIN_WIDTH } from "./bot-panel-store.ts";
import { useBotHomeResize, useBotPanelMotion, useShownWidth } from "./use-bot-panel-layout.ts";

/** Closes a Bot home that covers the conversation, before something in the conversation is shown. */
export const RevealConversationContext = createContext<() => void>(() => undefined);

/** Bot home as the page opens and closes it, whatever stands in the two cards. */
export interface BotPageFrame {
  readonly open: boolean;
  /** Which of the three words is shown, or was last. */
  readonly tab: BotHomeTab;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenTab: (tab: BotHomeTab) => void;
  /** How many conversations other than the open one were answered and not opened since. */
  readonly notRead?: number | undefined;
  readonly panelHost: BotPanelHost | undefined;
}

/**
 * The two cards of the Bot page (DeskBotChat board, decisions 0203 and 0225): the conversation, and Bot home beside it
 * or, while the page leaves the conversation less than 480px, over it. `Conversations`, `Tasks` and `Settings` in the
 * title row open it, and a second press closes it. It needs nothing from the shell around it.
 */
export function BotPageLayout({
  label,
  title,
  open,
  tab,
  onOpenChange,
  onOpenTab,
  notRead = 0,
  home,
  homeLabel,
  panelHost,
  children,
}: BotPageFrame & {
  readonly label: string;
  /** The start of the title row: what the page is about. */
  readonly title: ReactNode;
  /** Bot home; `undefined` while there is no Bot to show it for. */
  readonly home: ReactNode | undefined;
  readonly homeLabel: string;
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
  useCloseOnEscape(pageRef, covered, close);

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
        aria-label={label}
        data-slot="bot-session-card"
        className="bot-page-card bot-page-conversation"
      >
        <header data-slot="bot-page-title" className="bot-page-title">
          {title}
          {available && (
            <nav aria-label="Beside the conversation" className="ml-auto flex flex-none gap-0.5">
              {BOT_HOME_TABS.map(({ id, label: name }) => {
                const on = open && tab === id;
                const marked = id === "conversations" && notRead > 0;
                return (
                  <button
                    key={id}
                    ref={tab === id ? toggleRef : undefined}
                    type="button"
                    data-slot={`bot-${id}-button`}
                    aria-pressed={on}
                    aria-controls={homeId}
                    aria-label={marked ? `${name}, ${notRead} not read` : undefined}
                    onClick={() => (on ? onOpenChange(false) : onOpenTab(id))}
                    className={cn(
                      "flex h-7 flex-none cursor-pointer items-center gap-1.75 rounded-row border-0 px-2.5 text-body font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
                      on
                        ? "bg-fill-selected text-fg"
                        : "bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg",
                    )}
                  >
                    {name}
                    <BotConversationUnreadMark unread={marked} />
                  </button>
                );
              })}
            </nav>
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
          inert={!shown}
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
            <RevealConversationContext value={reveal}>{home}</RevealConversationContext>
          </CloseBotHomeContext>
        </aside>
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

export function BotPageTitle({
  bot,
  place,
  muted,
  routine,
  side,
  changes,
  onBack,
}: {
  readonly bot: BotSummary;
  readonly place: string;
  readonly muted: boolean;
  readonly routine: string | undefined;
  /** What stands in the place of the conversation. A Side conversation and `New conversation` give the row their name. */
  readonly side?: OpenBotConversation | undefined;
  /** What the owner can do with the Side conversation now. */
  readonly changes?: BotConversationActions | undefined;
  readonly onBack: () => void;
}) {
  const avatar = (
    <BotAvatar
      seed={bot.avatar.seed}
      tone={bot.avatar.tone}
      size="xs"
      className="size-4.5"
      muted={muted}
    />
  );
  const stored = side?.kind === "side" ? side.summary : undefined;
  const aside = side?.kind === "new" || side?.kind === "side";
  if (routine === undefined && !aside)
    return (
      <>
        {avatar}
        <h1 className="m-0 truncate text-body font-semibold text-fg">{bot.name}</h1>
        <span data-slot="bot-place" className="truncate text-body text-fg-subtle">
          {place}
        </span>
      </>
    );
  return (
    <>
      <button
        type="button"
        // The arrow stands at the edge of the row, where the avatar stands without it (DeskBotChat board).
        className="right-rail-icon-btn -mr-1.25 -ml-1.5"
        aria-label={
          routine === undefined
            ? `Back to the conversation with ${bot.name}`
            : "Back to " + bot.name
        }
        onClick={onBack}
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
      </button>
      {routine === undefined && avatar}
      {routine === undefined ? (
        <BotConversationTitleName
          id={stored?.id}
          name={stored?.title ?? "New conversation"}
          archived={stored?.archivedAt != null}
          actions={changes}
        />
      ) : (
        <h1 className="m-0 truncate text-body font-semibold text-fg">{routine}</h1>
      )}
      <span
        data-slot="bot-place"
        className={cn(
          "truncate text-body text-fg-subtle",
          // A narrow page has room for the name only (DeskBotChat board, `width=narrow`).
          routine === undefined && "in-data-[placement=over]:hidden",
        )}
      >
        {bot.name} on {place}
      </span>
    </>
  );
}
