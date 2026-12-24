import { paneName, type LayoutNode } from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import type { SplitRules, SplitSizes } from "@sigo/terminal-engine/bindings";
import { tabLabel, type TerminalDirectory } from "@sigo/terminals/contract";
import { Ellipsis } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type PointerEvent } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../ui/index.ts";
import { AgentTerminalPane } from "../conversations/agent-terminal-pane.tsx";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import type { CoreLayout, PanePlace, TabPlace } from "./core-layout.ts";
import { PaneDropZone } from "./pane-drag-view.tsx";
import type { PaneDragging } from "./pane-drag.ts";
import { SplitDividers } from "./split-dividers.tsx";
import { withSizes } from "./split-sizes.ts";
import { useStageSize } from "./use-stage-size.ts";

const FilePane = lazy(() =>
  import("../files/file-pane.tsx").then(({ FilePane: component }) => ({ default: component })),
);

type Core = TerminalDirectory["cores"][number];

/** The panes of a tab in the order of its splits. */
export function paneNodes(node: LayoutNode): LayoutNode[] {
  return node.type === "row" || node.type === "column"
    ? (node.children ?? []).flatMap(paneNodes)
    : [node];
}

function paneTitle(pane: LayoutNode, core: Core): string {
  const { terminal, file } = pane.content ?? {};
  const named = paneName(pane);
  if (named) return named;
  if (terminal) return tabLabel({ panes: [terminal] }, core.terminals);
  return file?.path.split(/[\\/]/).at(-1) || "Pane";
}

export interface PaneActions {
  readonly split: (place: PanePlace, direction: "right" | "down", terminal: string | null) => void;
  readonly close: (place: PanePlace) => void;
  /** Settles when the layout has the sizes, or when it does not take them. */
  readonly resize: (place: TabPlace, sizes: SplitSizes) => Promise<void>;
}

const onTitle = (target: EventTarget) =>
  target instanceof Element && target.closest('[data-slot="pane-title"]') !== null;

/** Two names, then a number (rule M15). */
const NAMED = 2;

/** The other panes of a split where only one fits. */
function OtherPanes({
  panes,
  core,
  onFocus,
}: {
  panes: readonly LayoutNode[];
  core: Core;
  onFocus: (paneId: string) => void;
}) {
  const more = panes.slice(NAMED);
  return (
    <>
      {panes.slice(0, NAMED).map((pane) => (
        <Button
          key={pane.id}
          type="button"
          variant="ghost"
          size="small"
          className="max-w-36"
          onClick={() => onFocus(pane.id)}
        >
          <span className="truncate">{paneTitle(pane, core)}</span>
        </Button>
      ))}
      {more.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="small" aria-label="More panes">
              +{more.length}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {more.map((pane) => (
              <DropdownMenuItem key={pane.id} onSelect={() => onFocus(pane.id)}>
                {paneTitle(pane, core)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}

function PaneMenu({
  place,
  terminal,
  canSplit,
  busy,
  actions,
}: {
  place: PanePlace;
  terminal: string | null;
  canSplit: boolean;
  busy: boolean;
  actions: PaneActions;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Pane menu" title="Pane menu" className={iconButtonClass}>
        <Ellipsis aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canSplit && (
          <>
            <DropdownMenuItem
              disabled={busy}
              onSelect={() => actions.split(place, "right", terminal)}
            >
              Split right
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={busy}
              onSelect={() => actions.split(place, "down", terminal)}
            >
              Split down
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => actions.close(place)}>Close</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PaneBody({
  pane,
  core,
  layout,
  shown,
  focused,
  held,
  actions,
}: {
  pane: LayoutNode;
  core: Core;
  layout: CoreLayout;
  shown: boolean;
  focused: boolean;
  held: boolean;
  actions: React.ReactNode;
}) {
  const { environmentId } = useEnvironmentContext();
  const [fresh] = useState(() => layout.takeFresh(pane.id));
  const title = paneTitle(pane, core);
  const terminalId = pane.content?.terminal;
  if (terminalId)
    return (
      <AgentTerminalPane
        reference={{ environmentId, coreId: core.coreId, terminalId }}
        title={title}
        fresh={fresh}
        shown={shown}
        focused={focused}
        held={held}
        actions={actions}
      />
    );
  const path = pane.content?.file?.path;
  if (path)
    return (
      // A tab behind the one in front reads and watches nothing.
      shown && (
        <Suspense fallback={null}>
          <FilePane
            reference={{ environmentId, coreId: core.coreId, path }}
            title={title}
            focused={focused}
            actions={actions}
          />
        </Suspense>
      )
    );
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col text-fg">
      <div className="flex h-8 flex-none items-center gap-2 border-b border-line-hair px-3.5">
        <h1 className="m-0 min-w-0 truncate text-body font-semibold">{title}</h1>
        <div className="ms-auto flex flex-none items-center gap-1">{actions}</div>
      </div>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>The browser cannot show this pane yet</EmptyTitle>
          <EmptyDescription>It is still open in the Sigo Desktop app.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </section>
  );
}

/**
 * The panes of one tab where its splits put them. A narrow window shows the focused one alone, with
 * the others as names in its title row; the saved splits stay as they are (rule M15).
 */
export function TabStage({
  place,
  root,
  core,
  layout,
  rules,
  focused,
  shown,
  onePane,
  creating,
  dragging,
  actions,
}: {
  place: TabPlace;
  root: LayoutNode;
  core: Core;
  layout: CoreLayout;
  rules: SplitRules;
  focused: string | undefined;
  shown: boolean;
  onePane: boolean;
  creating: boolean;
  dragging: PaneDragging;
  actions: PaneActions;
}) {
  const { ref, size } = useStageSize();
  /** Sizes that a divider shows before the layout has them. */
  const [preview, setPreview] = useState<SplitSizes>();
  const [held, setHeld] = useState(false);
  const { tabId } = place;
  useEffect(() => dragging.follow(tabId, root), [dragging, tabId, root]);
  useEffect(() => () => dragging.follow(tabId, undefined), [dragging, tabId]);
  const draggedPane = useStore(dragging.store, ({ drag }) => drag?.pane.place.paneId);
  const panes = paneNodes(root);
  const front = panes.find(({ id }) => id === focused) ?? panes[0];
  if (!front) return null;
  const rootJson = JSON.stringify(preview ? withSizes(root, preview) : root);
  const { width, height } = size ?? { width: 0, height: 0 };
  const geometry = rules.solveSplits(rootJson, width, height);
  const rects = new Map(geometry.panes.map(({ paneId, rect }) => [paneId, rect]));
  const alone = onePane || panes.length === 1;

  return (
    <div ref={ref} data-slot="tab-stage" className="relative min-h-0 min-w-0 flex-1">
      {/* An element that moves in the page loses its scroll position, so the order never changes. */}
      {size &&
        panes
          .toSorted((one, other) => (one.id < other.id ? -1 : 1))
          .map((pane) => {
            const isFront = pane === front;
            const inView = isFront || !onePane;
            const rect = rects.get(pane.id);
            if (!rect) return null;
            const focus = () => {
              if (!isFront) layout.focusPane(pane.id);
            };
            // A press on the name focuses the pane when it was not a drag (decision 0082).
            const press = (event: PointerEvent<HTMLElement>) => {
              if (alone || event.button !== 0 || !onTitle(event.target)) return;
              const element = event.currentTarget;
              const { terminal = null } = pane.content ?? {};
              const agent = core.terminals.find(({ terminalId }) => terminalId === terminal);
              dragging.press(
                event,
                {
                  place: { ...place, paneId: pane.id },
                  root,
                  title: paneTitle(pane, core),
                  agent: agent?.program?.agent ? agent.program.key : null,
                  terminal,
                },
                () => {
                  const { activeElement } = document;
                  // The keyboard must not stay in a pane that is not the focused one.
                  if (activeElement instanceof HTMLElement && !element.contains(activeElement))
                    activeElement.blur();
                  focus();
                },
              );
            };
            return (
              <div
                key={`${pane.id}:${pane.content?.terminal ?? ""}`}
                data-slot="pane"
                data-pane-id={pane.id}
                data-focused={isFront}
                // One without a terminal has nothing else to type in (`typeInTab`).
                tabIndex={pane.content?.terminal ? undefined : -1}
                hidden={!inView}
                onPointerDownCapture={(event) => {
                  if (alone || !onTitle(event.target)) focus();
                }}
                onPointerDown={press}
                // The terminal keeps the keyboard while a pane is dragged.
                onMouseDown={(event) => {
                  if (!alone && onTitle(event.target)) event.preventDefault();
                }}
                onFocusCapture={focus}
                className={cn(
                  "ring-hairline absolute flex flex-col overflow-hidden rounded-card bg-surface-card ring-line transition-none outline-none [&[hidden]]:hidden",
                  !alone &&
                    "[&_[data-slot=pane-title]]:cursor-grab [&_[data-slot=pane-title]]:touch-none",
                )}
                style={
                  alone
                    ? { inset: 0 }
                    : { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
                }
              >
                <PaneBody
                  pane={pane}
                  core={core}
                  layout={layout}
                  shown={shown && inView}
                  focused={isFront}
                  held={held}
                  actions={
                    isFront && (
                      <>
                        {onePane && (
                          <OtherPanes
                            panes={panes.filter((other) => other !== pane)}
                            core={core}
                            onFocus={layout.focusPane}
                          />
                        )}
                        <PaneMenu
                          place={{ ...place, paneId: pane.id }}
                          terminal={pane.content?.terminal ?? null}
                          canSplit={!onePane}
                          busy={creating}
                          actions={actions}
                        />
                      </>
                    )
                  }
                />
                {draggedPane === pane.id && (
                  <div
                    aria-hidden="true"
                    data-slot="pane-drag-source"
                    className="pointer-events-none absolute inset-0 z-1 bg-surface-ground opacity-55"
                  />
                )}
              </div>
            );
          })}
      <PaneDropZone dragging={dragging} tabId={tabId} />
      {!onePane && (
        <SplitDividers
          rules={rules}
          rootJson={rootJson}
          dividers={geometry.dividers}
          onPreview={(sizes) => {
            setHeld(true);
            setPreview(sizes);
          }}
          onDone={(sizes) => {
            setHeld(false);
            setPreview(sizes);
            if (!sizes) return;
            // Another divider may be moving by then.
            void actions
              .resize(place, sizes)
              .then(() => setPreview((shown) => (shown === sizes ? undefined : shown)));
          }}
        />
      )}
    </div>
  );
}
