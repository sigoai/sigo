import { CircleX } from "lucide-react";
import { createContext, use, useLayoutEffect, useRef } from "react";
import type * as React from "react";

import { AgentMark } from "./agent-mark.tsx";
import { cn } from "./lib/utils.ts";
import { SlidingThumb, SlidingThumbGroup } from "./motion/index.ts";
import { StatusDot, type Status } from "./status-badge.tsx";

/** Card status: the four Inbox groups plus exited process. */
type PaneCardStatus = Status | "exited";

/** Card body: terminal canvas or chat view (decision 0028; switching replaces body only). */
type PaneCardView = "terminal" | "chat";

/**
 * Structured title bar content a card publishes for surfaces that draw its title bar natively (workbench single canvas, SIGO-529): plain
 * values only, so the title bar can be drawn without reading the DOM.
 */
interface PaneCardChrome {
  readonly focused: boolean;
  /** True when this card is the sole visible pane on the tab stage (decision 0138). */
  readonly solo?: boolean | undefined;
  readonly title: string;
  readonly titleEditorWidth?: number;
  readonly titleGroupWidth?: number;
  readonly subtitle: string | undefined;
  readonly agent: string | null | undefined;
  readonly status: PaneCardStatus;
  readonly offline: boolean;
  readonly caption: string | undefined;
  readonly menu: boolean;
  readonly grid: { readonly cols: number; readonly rows: number } | undefined;
  /** The `Terminal | Chat` switch with the view shown, when the card draws it (decision 0115). */
  readonly views: PaneCardView | undefined;
}

/** Receives a card's title bar content on every change (and `undefined` when the card unmounts); provided per layout leaf. */
const PaneCardChromeContext = createContext<
  ((chrome: PaneCardChrome | undefined) => void) | undefined
>(undefined);

interface PaneCardFrameProps extends React.ComponentProps<"section"> {
  /** Overrides `data-slot` while keeping `data-pane-frame` intact even under Radix `asChild` triggers; defaults to `"pane-card"`. */
  slot?: string | undefined;
  /** Focused card: `surface-pane`; unfocused: `surface-pane-dim`; solo visible pane: `surface-pane-solo` (decision 0138). */
  focused: boolean;
  /** Single visible pane in the tab (single-pane tab or zoomed pane, decision 0138): uses `surface-pane-solo` while keeping semantic `focused` state. */
  solo?: boolean | undefined;
  /** Unfocused `Needs you` ring (`status="attention"` while unfocused; decisions 0024 / 0116 / 0138). */
  attentionRing?: boolean | undefined;
  /** True while this pane is the active drag source (dims on the canvas stage and suppresses the hover grip). */
  dragging?: boolean | undefined;
}

/**
 * Shared outer container for every workbench layout pane card (Terminal, File, or Unknown placeholder; decisions 0021-0027, 0056, 0138):
 * `radius-panel` corners, no outer border or `elevation-rest` shadow, focus distinguished solely by background tokens
 * (`surface-pane`, `surface-pane-dim`, `surface-pane-solo`), and `--pane-card-surface` exposed via `[data-pane-frame]`.
 */
function PaneCardFrame({
  slot = "pane-card",
  focused,
  solo = false,
  attentionRing = false,
  dragging = false,
  className,
  children,
  ...props
}: PaneCardFrameProps) {
  return (
    // Spread incoming props first so `data-slot` is not overwritten when used as a Radix context-menu trigger (`asChild`).
    <section
      {...props}
      data-slot={slot}
      data-pane-frame=""
      data-focused={focused}
      data-solo={solo || undefined}
      data-drag-source={dragging || undefined}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-panel text-body text-fg outline-none",
        solo ? "bg-surface-pane-solo" : focused ? "z-1 bg-surface-pane" : "bg-surface-pane-dim",
        attentionRing && "ring-[1.5px] ring-status-attention-ring",
        className,
      )}
    >
      {children}
    </section>
  );
}

interface PaneCardHeaderProps extends React.ComponentProps<"header"> {
  /** Whether the title bar can be dragged to rearrange panes (hidden when single pane, zoomed, or unsupported computer; Decision 0082). */
  draggable?: boolean | undefined;
}

/** Shared 32px single-line workbench pane title bar with bottom `line-hair` divider and optional hover drag grip (decisions 0055, 0082). */
function PaneCardHeader({ draggable = false, className, children, ...props }: PaneCardHeaderProps) {
  return (
    <header
      {...props}
      data-slot="pane-card-head"
      data-draggable={draggable || undefined}
      className={cn(
        "relative flex h-8 flex-none items-center gap-2 overflow-hidden border-b border-line-hair pr-2 pl-3.5",
        className,
      )}
    >
      {children}
      {draggable && (
        <span
          data-slot="pane-drag-grip"
          role="img"
          aria-label="Drag to move pane"
          className="pane-drag-grip"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <circle cx="3.5" cy="8" r="1.2" />
            <circle cx="8" cy="8" r="1.2" />
            <circle cx="12.5" cy="8" r="1.2" />
          </svg>
        </span>
      )}
    </header>
  );
}

interface PaneCardProps extends Omit<React.ComponentProps<"section">, "title"> {
  /** Status icon; `attention` adds a `status-attention-ring` while unfocused (decisions 0024 / 0116), `exited` swaps to a red cross and `fg-muted` title. */
  status: PaneCardStatus;
  /** Identity of the terminal shown (see `StatusDot` `pingKey`); the header shows In progress as the shared braille spinner. */
  pingKey?: string | undefined;
  /** Focused card: `surface-pane`; unfocused: `surface-pane-dim`; solo visible pane: `surface-pane-solo` (decision 0138). No card border, hairline, or `elevation-rest`, and full content opacity. */
  focused: boolean;
  /** Single visible pane in the tab (single-pane tab or zoomed pane, decision 0138): uses `surface-pane-solo` (`#15151A` dark, `#FFFFFF` light) while keeping semantic `focused` state. */
  solo?: boolean | undefined;
  title: string;
  /** Inline title editor. It keeps the title position while the subtitle yields. */
  titleEditor?: React.ReactNode;
  /** Agent running in this pane, as its display label (`claude`, `codex`, ...). Omitted or null: plain terminal, shown with the shell mark. */
  agent?: string | null | undefined;
  /** Subtitle `agent · worktree · branch`, `<Device> just typed`, or computer name when offline. Omitted when empty. */
  meta?: React.ReactNode;
  /** Plain-text subtitle for native title bars when `meta` is not a string. */
  metaText?: string | undefined;
  /** Plain-text trailing caption for native title bars (the DOM shows it inside `actions`). */
  caption?: string | undefined;
  /** Core grid size (screen-reader only in the DOM title bar). */
  grid?: { readonly cols: number; readonly rows: number } | undefined;
  /** Computer offline: hollow circle icon, `fg-muted` title, appends ", computer offline" to `aria-label`. Body dimming is handled by outer `data-core="lost"` styles. */
  offline?: boolean;
  /** Header right: short status hints such as control state; stays on the same line as title without wrapping. */
  actions?: React.ReactNode;
  /** Full-width notice bar below header (`TakeoverBanner`). */
  notice?: React.ReactNode;
  /** Footer bar, one of: needs-you reply bar, exited bar, or offline bar. In chat view, request card replaces the reply bar so caller omits it. */
  footer?: React.ReactNode;
  /** Header far-right pane menu; also holds the `Terminal | Chat` choice. */
  menu?: React.ReactNode;
  /** Active body view; defaults to terminal. */
  view?: PaneCardView | undefined;
  /** Whether chat history is available; when false, body stays on terminal. */
  chatAvailable?: boolean;
  /** Switches between Terminal and Chat views; when provided alongside `chatAvailable`, renders the capsule switch in the header (decisions 0055, 0115). */
  onView?: ((view: PaneCardView) => void) | undefined;
  /** Chat view body, typically `<ChatThread bare />`; replaces terminal body when `view="chat"` and `chatAvailable`. */
  chat?: React.ReactNode;
  /** Whether the title bar can be dragged to rearrange panes (hidden when single pane, zoomed, or unsupported computer; Decision 0082). */
  draggable?: boolean | undefined;
  /** True while this pane is the active drag source (dims on the canvas stage and suppresses the hover grip). */
  dragging?: boolean | undefined;
  /** Pointer-down handler on the title bar header for drag-to-rearrange. */
  onHeaderPointerDown?: React.PointerEventHandler<HTMLElement> | undefined;
  /** Double-click on the title text opens the terminal pane name editor. */
  onTitleDoubleClick?: (() => void) | undefined;
}

/**
 * Workbench pane card (PaneCard board, decisions 0021-0027, 0116, 0138): `radius-panel` corners, no outer border or `elevation-rest` shadow,
 * focus distinguished by background contrast alone (`surface-pane` vs. `surface-pane-dim`) without reducing unfocused content opacity;
 * 1.5px `status-attention-ring` only when `status="attention"` and unfocused.
 * Single-line 32px header (aligned with Herdr App): agent mark, title, subtitle, status icon, flex spacer, `actions`, menu.
 * Narrow cards truncate subtitle before title without wrapping, so the terminal body always receives full height.
 * Exposes `--pane-card-surface` to the body as the default terminal background so the entire card brightens together on focus (decisions 0023 / 0138).
 * Static header ink carries `data-chrome-paint`: on the workbench single canvas the renderer draws the title bar natively from the structured content
 * published through `PaneCardChromeContext` (SIGO-529) and the marked DOM ink turns transparent, so pass header `actions` and `menu` with the same
 * marks on their static ink (text, icons) and leave interactive fills (hover, focus, open menu) unmarked.
 */
function PaneCard({
  status,
  pingKey,
  focused,
  solo = false,
  title,
  titleEditor,
  agent,
  meta,
  metaText,
  caption,
  grid,
  offline = false,
  actions,
  notice,
  footer,
  menu,
  view,
  chatAvailable = false,
  onView,
  chat,
  draggable = false,
  dragging = false,
  onHeaderPointerDown,
  onTitleDoubleClick,
  className,
  children,
  ...props
}: PaneCardProps) {
  const showChat = view === "chat" && chatAvailable && chat !== undefined;
  const showViewSwitch = chatAvailable && onView !== undefined;
  const views: PaneCardView | undefined = showViewSwitch
    ? showChat
      ? "chat"
      : "terminal"
    : undefined;
  const exited = status === "exited";
  const muted = exited || offline;
  const label = `${title} terminal${exited ? ", process exited" : ""}${offline ? ", computer offline" : ""}`;
  const publish = use(PaneCardChromeContext);
  const subtitle = (metaText ?? (typeof meta === "string" ? meta : undefined)) || undefined;
  const hasMenu = menu !== undefined && menu !== null && menu !== false;
  const cols = grid?.cols;
  const rows = grid?.rows;
  const editorSlot = useRef<HTMLSpanElement>(null);
  const titleGroup = useRef<HTMLSpanElement>(null);
  const editing = titleEditor !== undefined;
  const canEditTitle = onTitleDoubleClick !== undefined || editing;
  useLayoutEffect(() => {
    if (!publish) return;
    const slot = editorSlot.current?.firstElementChild;
    const group = canEditTitle ? titleGroup.current : null;
    function update() {
      publish?.({
        focused,
        ...(solo && { solo: true }),
        title,
        ...(slot &&
          group && {
            titleEditorWidth:
              slot.getBoundingClientRect().right - group.getBoundingClientRect().left,
          }),
        ...(group && { titleGroupWidth: group.getBoundingClientRect().width }),
        subtitle,
        agent,
        status,
        offline,
        caption,
        menu: hasMenu,
        grid: cols !== undefined && rows !== undefined ? { cols, rows } : undefined,
        views,
      });
    }
    update();
    if (!group) return;
    const observer = new ResizeObserver(update);
    observer.observe(group);
    if (slot) observer.observe(slot);
    return () => observer.disconnect();
  }, [
    publish,
    focused,
    solo,
    title,
    editing,
    canEditTitle,
    subtitle,
    agent,
    status,
    offline,
    caption,
    hasMenu,
    cols,
    rows,
    views,
  ]);
  useLayoutEffect(() => (publish ? () => publish(undefined) : undefined), [publish]);
  const subtitleInk = meta && (
    <span
      data-slot="pane-subtitle"
      data-chrome-paint=""
      className="min-w-0 truncate text-fg-subtle"
    >
      {meta}
    </span>
  );
  return (
    <PaneCardFrame
      {...props}
      aria-label={label}
      focused={focused}
      solo={solo}
      attentionRing={status === "attention" && !focused}
      dragging={dragging}
      data-status={status}
      className={className}
    >
      <PaneCardHeader draggable={draggable} onPointerDown={onHeaderPointerDown}>
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <AgentMark agent={agent} data-chrome-paint="" />
          <span
            ref={titleGroup}
            className={cn(
              "relative min-w-0",
              !canEditTitle && "flex",
              canEditTitle && "pane-name-title-group grid grid-cols-[minmax(0,1fr)] items-center",
            )}
          >
            <button
              type="button"
              data-slot="pane-title-trigger"
              aria-pressed={focused}
              inert={editing}
              onDoubleClick={(event) => {
                if (
                  event.target instanceof Element &&
                  event.target.matches('[data-slot="pane-title"]')
                ) {
                  onTitleDoubleClick?.();
                }
              }}
              className={cn(
                "flex min-w-0 cursor-default items-baseline gap-2 border-0 bg-transparent p-0 text-left focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
                canEditTitle && "col-start-1 row-start-1",
                editing && "invisible",
              )}
            >
              <span
                data-slot={editing ? undefined : "pane-title"}
                data-chrome-paint=""
                className={cn(
                  "max-w-full flex-none truncate font-semibold",
                  muted ? "text-fg-muted" : "text-fg",
                )}
              >
                {title}
              </span>
              {subtitleInk}
            </button>
            {editing && (
              <span className="absolute inset-0 flex min-w-0 items-center gap-2">
                <span ref={editorSlot} className="contents">
                  {titleEditor}
                </span>
                {subtitleInk}
              </span>
            )}
          </span>
          <PaneStatusIcon status={status} offline={offline} pingKey={pingKey} />
        </span>
        {(showViewSwitch || actions || menu) && (
          <div className="flex min-w-0 flex-none items-center gap-1.5">
            {showViewSwitch && (
              <SlidingThumbGroup>
                <div
                  role="tablist"
                  aria-label="View"
                  data-slot="pane-view-switch"
                  className="relative isolate flex flex-none rounded-capsule bg-fill-regular p-0.5"
                >
                  {(
                    [
                      ["terminal", "Terminal"],
                      ["chat", "Chat"],
                    ] as const
                  ).map(([kind, text]) => {
                    const selected = kind === "chat" ? showChat : !showChat;
                    return (
                      <button
                        key={kind}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => onView(kind)}
                        className={cn(
                          "relative h-5.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2.5 text-caption leading-5.5 transition-colors focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
                          selected ? "font-semibold text-fg" : "text-fg-muted hover:text-fg",
                        )}
                      >
                        {selected && <SlidingThumb />}
                        <span className="relative z-10">{text}</span>
                      </button>
                    );
                  })}
                </div>
              </SlidingThumbGroup>
            )}
            {actions}
            {menu}
          </div>
        )}
      </PaneCardHeader>
      {notice}
      {/* The terminal body stays mounted and laid out under Chat: unmounting it drops the canvas bindings and re-claims the
          terminal on return (a takeover and a resize), and display:none measures 0x0 and shrinks the PTY. Chat covers it
          instead, lifted above the shared terminal canvas (z-index 1) the way the terminal search bar is. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* Covered, the body turns invisible (layout kept): its floating controls stack above Chat, since cards share the canvas's stacking context. */}
        <div
          data-slot="pane-card-content"
          inert={showChat}
          className={cn("min-h-0 flex-1 p-3", showChat && "invisible")}
        >
          {children}
        </div>
        {showChat && (
          <div
            data-slot="pane-card-chat"
            className={cn(
              "absolute inset-0 z-2 grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]",
              solo ? "bg-surface-pane-solo" : focused ? "bg-surface-pane" : "bg-surface-pane-dim",
            )}
          >
            {chat}
          </div>
        )}
      </div>
      {footer}
    </PaneCardFrame>
  );
}

function PaneStatusIcon({
  status,
  offline,
  pingKey,
}: {
  status: PaneCardStatus;
  offline: boolean;
  pingKey: string | undefined;
}) {
  if (status === "exited")
    return (
      <CircleX
        data-slot="pane-exited"
        data-chrome-paint=""
        aria-hidden="true"
        className="size-3 flex-none fill-danger text-surface-ground"
      />
    );
  if (offline)
    return (
      <span
        data-slot="pane-lost"
        data-chrome-paint=""
        aria-hidden="true"
        className="size-2 flex-none rounded-capsule border border-fg-subtle"
      />
    );
  return <StatusDot status={status} pingKey={pingKey} spin />;
}

export { AgentMark, PaneCard, PaneCardChromeContext, PaneCardFrame, PaneCardHeader };
export type {
  PaneCardChrome,
  PaneCardFrameProps,
  PaneCardHeaderProps,
  PaneCardProps,
  PaneCardStatus,
  PaneCardView,
};
