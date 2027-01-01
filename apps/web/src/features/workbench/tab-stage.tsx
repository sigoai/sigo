import { paneName, type LayoutNode } from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import type { SplitRules, SplitSizes } from "@sigo/terminal-engine/bindings";
import { tabLabel, type TerminalDirectory } from "@sigo/terminals/contract";
import { lazy, Suspense, useEffect, useState, type PointerEvent } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../ui/index.ts";
import { AgentTerminalPane } from "../conversations/agent-terminal-pane.tsx";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import type { CoreLayout, TabPlace } from "./core-layout.ts";
import { PaneDropZone } from "./pane-drag-view.tsx";
import type { PaneDragging } from "./pane-drag.ts";
import { PaneMenu, type PaneActions } from "./pane-menu.tsx";
import { SplitDividers } from "./split-dividers.tsx";
import { withSizes } from "./split-sizes.ts";
import { useStageSize } from "./use-stage-size.ts";
import { WorktreeDialog } from "./worktree-dialog.tsx";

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

const onTitle = (target: EventTarget) =>
  target instanceof Element &&
  target.closest('[data-slot="pane-title"], [aria-label="Pane menu"]') !== null;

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

function PaneBody({
  pane,
  core,
  layout,
  shown,
  focused,
  held,
  actions,
  place,
  split,
  busy,
  extra,
}: {
  pane: LayoutNode;
  core: Core;
  layout: CoreLayout;
  shown: boolean;
  focused: boolean;
  held: boolean;
  actions: PaneActions;
  place: TabPlace;
  split: "none" | "hidden" | "shown";
  busy: boolean;
  extra: React.ReactNode;
}) {
  const { environmentId, client } = useEnvironmentContext();
  const [fresh] = useState(() => layout.takeFresh(pane.id));
  const title = paneTitle(pane, core);
  const terminalId = pane.content?.terminal;
  const [renaming, setRenaming] = useState(false);
  const [picker, setPicker] = useState<"new" | "open">();
  const [fontSize, setFontSize] = useState<number>();
  const menu = {
    place: { ...place, paneId: pane.id },
    reference: terminalId ? { environmentId, coreId: core.coreId, terminalId } : null,
    machine: core.machine?.name,
    split,
    busy,
    actions,
    fontSize,
    onFontSize: setFontSize,
    onWorktree: setPicker,
    onResize: () =>
      document
        .querySelector<HTMLElement>(`[data-pane-id="${CSS.escape(pane.id)}"]`)
        ?.parentElement?.querySelector<HTMLElement>('[data-slot="split-divider"]')
        ?.focus(),
  };
  const buttons = focused && extra;
  const wrapTitle = (children: React.ReactNode) => (
    <>
      <PaneMenu
        {...menu}
        focused={focused}
        onFocus={() => layout.focusPane(pane.id)}
        title={title}
        renaming={renaming}
        setRenaming={setRenaming}
        agent={core.terminals.find(({ terminalId: id }) => id === terminalId)?.program?.key}
      >
        {children}
      </PaneMenu>
      {picker && (
        <WorktreeDialog
          client={client}
          coreId={core.coreId}
          spaceId={place.spaceId}
          spaceName={
            layout.store.getState().layout.value?.spaces.find(({ id }) => id === place.spaceId)
              ?.name ?? "Space"
          }
          mode={picker}
          onClose={() => setPicker(undefined)}
        />
      )}
    </>
  );
  if (terminalId)
    return (
      <AgentTerminalPane
        reference={{ environmentId, coreId: core.coreId, terminalId }}
        title={title}
        fresh={fresh}
        shown={shown}
        focused={focused}
        held={held}
        actions={buttons}
        fontSize={fontSize}
        wrapTitle={wrapTitle}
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
            actions={buttons}
            wrapTitle={wrapTitle}
          />
        </Suspense>
      )
    );
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col text-fg">
      <div className="flex h-11 flex-none items-center gap-1 px-1.5">
        {wrapTitle(
          <span data-slot="pane-title" className="m-0 min-w-0 truncate text-body font-semibold">
            {title}
          </span>,
        )}
        <div className="ms-auto flex flex-none items-center gap-1">{buttons}</div>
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
                  "ring-hairline absolute flex flex-col overflow-hidden rounded-card ring-line transition-none outline-none [&[hidden]]:hidden",
                  isFront ? "bg-surface-pane" : "bg-surface-pane-dim",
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
                  place={place}
                  split={onePane ? "hidden" : alone ? "none" : "shown"}
                  busy={creating}
                  actions={actions}
                  extra={
                    onePane && (
                      <OtherPanes
                        panes={panes.filter((other) => other !== pane)}
                        core={core}
                        onFocus={layout.focusPane}
                      />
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
