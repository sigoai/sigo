import { rightPanelCommandTitle } from "@sigo/commands";
import { PanelRight } from "lucide-react";
import {
  createContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useShortcut, useShortcutHint } from "../keyboard/shortcuts.ts";
import type { BotPanelHost, BotPanelState } from "./bot-panel-host.ts";
import { BOT_HOME_MAX_WIDTH, BOT_HOME_MIN_WIDTH } from "./bot-panel-store.ts";
import { useBotHomeResize, useBotPanelMotion, useShownWidth } from "./use-bot-panel-layout.ts";

const HOME_ID = "bot-home";

/** Closes a Bot home that covers the conversation, before something in the conversation is shown. */
export const RevealConversationContext = createContext<() => void>(() => undefined);

/**
 * The two cards of the Bot page (DeskBotChat board, decision 0203): the conversation, and Bot home
 * beside it or, while the page leaves the conversation less than 480px, over it. It needs nothing
 * from the shell around it.
 */
export function BotPageLayout({
  subject,
  label,
  title,
  open,
  onOpenChange,
  home,
  homeLabel,
  unsaved,
  panelHost,
  children,
}: {
  /** Which Bot the page shows; another one is there at once, without motion. */
  readonly subject: string;
  readonly label: string;
  /** The start of the title row: what the page is about. */
  readonly title: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Bot home; `undefined` while there is no Bot to show it for. */
  readonly home: ReactNode | undefined;
  readonly homeLabel: string;
  /** Rules or Memory have a change that is not saved, so a Desktop tab asks before it closes. */
  readonly unsaved: boolean;
  readonly panelHost: BotPanelHost | undefined;
  /** The conversation below the title row. */
  readonly children: ReactNode;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const available = home !== undefined;
  const shown = available && open;
  const state: BotPanelState = !available ? "none" : open ? "open" : "closed";
  const { geometry, dragging, handle } = useBotHomeResize(useShownWidth(pageRef));
  const covered = shown && geometry.placement === "over";
  const {
    conversation: conversationRef,
    home: homeRef,
    veil: veilRef,
  } = useBotPanelMotion(shown, geometry, subject);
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
  useAskBeforeClose(pageRef, unsaved);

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
          {available && <PanelToggle ref={toggleRef} open={open} onToggle={toggle} />}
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
          id={HOME_ID}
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
          <RevealConversationContext value={reveal}>{home}</RevealConversationContext>
        </aside>
      )}
    </div>
  );
}

function PanelToggle({
  ref,
  open,
  onToggle,
}: {
  readonly ref: RefObject<HTMLButtonElement | null>;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const label = rightPanelCommandTitle("bot-home", open);
  const hint = useShortcutHint("toggle-right-panel");
  return (
    <button
      ref={ref}
      type="button"
      data-slot="bot-home-toggle"
      data-active={open}
      aria-label={label}
      aria-pressed={open}
      aria-controls={HOME_ID}
      title={hint ? `${label} ${hint}` : label}
      onClick={onToggle}
      className="right-rail-icon-btn ml-auto"
    >
      <PanelRight aria-hidden="true" className="size-4" />
    </button>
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
  useLayoutEffect(() => {
    const { activeElement } = document;
    if (covered && body.current?.contains(activeElement)) home.current?.focus();
    if (!shown && home.current?.contains(activeElement)) toggle.current?.focus();
  }, [body, home, toggle, shown, covered]);
}

function useCloseOnEscape(
  page: RefObject<HTMLElement | null>,
  covered: boolean,
  close: () => void,
) {
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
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

/** A Desktop tab closes only after its page let it (`sigo:before-close-web-surface`). */
function useAskBeforeClose(page: RefObject<HTMLElement | null>, unsaved: boolean) {
  const desktopHost = useDesktopHost();
  useEffect(() => {
    if (!desktopHost || !unsaved) return;
    const onClose = (event: Event) => {
      const tab = page.current?.closest<HTMLElement>('[data-slot="desktop-web-tab"]');
      if (tab && event instanceof CustomEvent && tab.dataset.tabId === event.detail) {
        event.preventDefault();
      }
    };
    window.addEventListener("sigo:before-close-web-surface", onClose);
    return () => window.removeEventListener("sigo:before-close-web-surface", onClose);
  }, [page, desktopHost, unsaved]);
}
