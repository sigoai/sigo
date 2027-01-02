import type { LayoutSnapshot, LayoutSpace, VersionedLayout } from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import type { SplitRules } from "@sigo/terminal-engine/bindings";
import { tabLabel, type TerminalDirectory } from "@sigo/terminals/contract";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../ui/index.ts";
import { spaceLink } from "../environment/computer-links.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { markSpaceShown } from "../environment/terminal-place.ts";
import { SpaceFilesHost } from "../files/space-files-host.tsx";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { PeekHost } from "../peek/peek-host.tsx";
import { usePeek } from "../peek/peek-slot.tsx";
import { ONE_PANE_BELOW_PX } from "../shell/shell-layout.ts";
import { useViewportWidth } from "../shell/viewport-width.ts";
import { EmptySpace } from "./agent-menu.tsx";
import { CloseDialog } from "./close-dialog.tsx";
import { askBeforeClosing } from "./close-question.ts";
import type { CoreLayout, PanePlace, TabPlace } from "./core-layout.ts";
import { focusedRoot } from "./focused-root.ts";
import { focusFrontPane } from "./front-pane-focus.ts";
import { layoutFailure } from "./layout-failure.ts";
import { tabsToMount } from "./mounted-tabs.ts";
import { PaneDragGhost } from "./pane-drag-view.tsx";
import { PaneDragging, type PaneDragTarget } from "./pane-drag.ts";
import { typeInTab, typeWhenIdle } from "./pane-keyboard.ts";
import type { PaneActions } from "./pane-menu.tsx";
import { PanesContext, type PanesInFront } from "./panes-context.ts";
import { ScratchSheet } from "./scratch/scratch-sheet.tsx";
import { useScratch } from "./scratch/use-scratch.ts";
import { SpaceShortcuts } from "./space-shortcuts.tsx";
import { paneNodes, paneTitle, TabStage } from "./tab-stage.tsx";
import { agentGroups, tabItems } from "./tab-strip-model.ts";
import { TabStrip, tabDomId, tabPanelDomId, type TabStripActions } from "./tab-strip.tsx";
import { useCoreLayout } from "./use-core-layout.ts";
import { useFocusedPane } from "./use-focused-pane.ts";
import { usePeekedTerminal } from "./use-peeked-terminal.ts";
import { useWorkbenchTitle } from "./use-workbench-title.ts";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The address named a tab that is closed, so the Space shows another one. */
    tabGone?: boolean | undefined;
  }
}

type Core = TerminalDirectory["cores"][number];

interface SpacePageProps {
  readonly core: Core;
  readonly spaceId: string;
  readonly name: string;
  /** What the computer published last. */
  readonly watched: VersionedLayout;
}

/** The tab that the address names, or else the one that was in front of this Space last. */
function useFrontTab(layout: CoreLayout, core: Core, space: LayoutSpace): string | undefined {
  const { environmentId } = useEnvironmentContext();
  const navigate = useNavigate();
  const { tab: layoutTab } = useSearch({ strict: false });
  const last = useStore(layout.store, ({ fronts }) => fronts[space.id]);
  const has = (tabId: string | undefined) => space.tabs.some(({ id }) => id === tabId);
  const front = [layoutTab, last].find(has) ?? space.tabs[0]?.id;
  useEffect(() => {
    if (front) layout.showTab({ spaceId: space.id, tabId: front });
  }, [layout, space.id, front]);
  useEffect(() => {
    if (!front || front === layoutTab) return;
    const tabGone = layoutTab !== undefined && !layout.knew(layoutTab);
    void navigate({
      ...spaceLink(environmentId, core.coreId, space.id, front),
      replace: true,
      state: (state) => ({ ...state, tabGone }),
    });
  }, [layout, environmentId, core.coreId, space.id, front, layoutTab, navigate]);
  return front;
}

/** Tabs that were in front on this page, the last one first. */
function useRecentTabs(front: string | undefined): readonly string[] {
  const [recent, setRecent] = useState<readonly string[]>([]);
  if (!front || recent[0] === front) return recent;
  const next = [front, ...recent.filter((tabId) => tabId !== front)];
  setRecent(next);
  return next;
}

const spaceOf = (document: LayoutSnapshot, tabId: string): string =>
  document.spaces.find(({ tabs }) => tabs.some(({ id }) => id === tabId))?.id ?? "";

function SpaceTabs({
  layout,
  rules,
  core,
  name,
  document,
  space,
}: {
  layout: CoreLayout;
  rules: SplitRules;
  core: Core;
  name: string;
  document: LayoutSnapshot;
  space: LayoutSpace;
}) {
  const { client, environmentId } = useEnvironmentContext();
  const navigate = useNavigate();
  const { coreId } = core;
  const spaceId = space.id;
  const front = useFrontTab(layout, core, space);
  const frontTab = space.tabs.find(({ id }) => id === front);
  useFocusedPane(layout, frontTab);
  useEffect(() => markSpaceShown(environmentId, coreId, spaceId), [environmentId, coreId, spaceId]);
  const recent = useRecentTabs(front);
  const focused = useStore(layout.store, (state) => state.focused);
  const inFront = frontTab ? paneNodes(frontTab.root) : [];
  const frontPane = inFront.find(({ id }) => id === focused[front ?? ""]) ?? inFront[0];
  const place = JSON.stringify([environmentId, coreId, spaceId, front]);
  const peek = usePeek();
  const peeked = usePeekedTerminal(layout, { environmentId, coreId }, place);
  const terminal = peeked
    ? tabLabel({ panes: [peeked] }, core.terminals)
    : frontPane?.content?.terminal && paneTitle(frontPane, core);
  useWorkbenchTitle(terminal ? `${terminal} - ${name}` : name);
  const scratch = useScratch(client, core, spaceId, frontPane);
  const scratchRoot = useStore(scratch.scratch.store, ({ session }) => session?.root);
  const tabGone = useLocation({ select: ({ state }) => state.tabGone === true });
  const onePane = useViewportWidth() < ONE_PANE_BELOW_PX;
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [asked, setAsked] = useState<{ place: TabPlace | PanePlace; question: string }>();
  const { view } = useAccountInbox();
  const agents = agentGroups(view, environmentId, coreId);
  const scratchBusy = core.terminals.some(
    ({ scratch: kept }) => kept?.foregroundBusy && kept.root === scratchRoot,
  );
  const tabs = tabItems(space, core.terminals, front, agents);

  const root = focusedRoot({ environmentId, coreId, spaceId }, frontPane);
  const { cwd } =
    core.terminals.find(({ terminalId }) => terminalId === frontPane?.content?.terminal) ?? {};
  const openFile = (path: string): Promise<boolean> =>
    front && frontPane
      ? layout.openFile({ spaceId, tabId: front, paneId: frontPane.id }, path)
      : Promise.resolve(false);

  async function run(edit: () => Promise<unknown>) {
    setFailure(undefined);
    try {
      await edit();
    } catch (error) {
      setFailure(layoutFailure(error));
    }
  }
  const show = (tabId: string) => navigate(spaceLink(environmentId, coreId, spaceId, tabId));

  function close(place: TabPlace | PanePlace) {
    const terminals = Object.fromEntries(
      core.terminals.map(({ terminalId }) => [
        terminalId,
        tabLabel({ panes: [terminalId] }, core.terminals),
      ]),
    );
    return run(() => layout.close(place, { space: name, terminals }));
  }
  /** What had the keyboard is gone, so the pane that shows now takes it. */
  function typeOn() {
    const tabId = layout.store.getState().fronts[spaceId];
    if (tabId) typeWhenIdle(tabId);
  }

  function askToClose(place: TabPlace | PanePlace) {
    const agents = layout
      .endedByClosing(place)
      .filter((id) =>
        core.terminals.some(({ terminalId, program }) => terminalId === id && program?.agent),
      );
    void askBeforeClosing(client.rpc, coreId, agents).then((question) =>
      question ? setAsked({ place, question }) : close(place).then(typeOn),
    );
  }

  const paneActions: PaneActions = {
    split: (place, direction, terminal) => {
      setCreating(true);
      void run(() => layout.splitPane(place, direction, terminal)).finally(() =>
        setCreating(false),
      );
    },
    close: askToClose,
    rename: (place, name) => void run(() => layout.rename(place, name)),
    resize: (place, sizes) => run(() => layout.resizeSplit(place, sizes)),
  };

  function dropPane(place: PanePlace, target: PaneDragTarget) {
    if (target.kind === "stage") return run(() => layout.movePane(place, target.drop.target));
    return run(async () => {
      const moved = await layout.movePaneOut(
        place,
        target.kind === "tab" ? target.tabId : undefined,
      );
      if (moved) await show(moved.tabId);
      else setFailure("The pane or the tab is gone, so nothing moved.");
    });
  }
  const dragOptions = {
    rules,
    onDrop: (place: PanePlace, target: PaneDragTarget) => void dropPane(place, target),
    onOvertaken: () =>
      setFailure("The pane did not move, because its tab changed on the way. Try again."),
  };
  const [dragging] = useState(() => new PaneDragging(dragOptions));
  useEffect(() => dragging.configure(dragOptions));
  useEffect(() => () => dragging.stop(), [dragging]);

  const panes: PanesInFront = {
    core,
    openAsPane: async (terminalId) => {
      let placed = false;
      await run(async () => {
        if (front && frontPane)
          placed = await layout.placeTerminal(
            { spaceId, tabId: front, paneId: frontPane.id },
            terminalId,
          );
        if (!placed) setFailure("The pane beside it is gone, so nothing moved. Try again.");
      });
      return placed;
    },
  };

  const actions: TabStripActions = {
    select: (tabId) => {
      if (tabId !== front) return void show(tabId);
      if (peek.target) peek.closeThen(focusFrontPane);
    },
    create: (what, name) => {
      const terminal = tabs.find((tab) => tab.front)?.terminals[0] ?? null;
      setCreating(true);
      void run(async () => {
        const { tabId } = await layout.createTab(what, { spaceId, terminal }, name);
        await show(tabId);
      }).finally(() => setCreating(false));
    },
    close: (tabId) => askToClose({ spaceId, tabId }),
    rename: (tabId, next) => void run(() => layout.rename({ spaceId, tabId }, next)),
    move: (tabId, index) => void run(() => layout.moveTab({ spaceId, tabId }, index)),
  };

  const over = Number(peeked !== undefined) + Number(scratchRoot !== undefined);
  return (
    <section
      aria-label={name}
      data-slot="space-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col pe-(--card-gap) pb-(--card-gap) in-data-[sidebar=folded]:ps-(--card-gap) in-data-[sidebar=over]:ps-(--card-gap)"
    >
      <h1 className="sr-only">{name}</h1>
      <SpaceShortcuts
        layout={layout}
        space={space}
        front={front}
        focused={front && focused[front]}
        busy={creating}
        canSplit={!onePane}
        onShow={show}
        onNewTab={() => actions.create("shell")}
        onCloseTab={actions.close}
        panes={paneActions}
      />
      <PanesContext value={panes}>
        <SpaceFilesHost
          coreId={coreId}
          focusedRoot={root}
          cwd={cwd}
          openFile={openFile}
          typeInFront={() => front && typeInTab(front)}
        >
          <TabStrip
            spaceName={name}
            spaceId={spaceId}
            tabs={tabs}
            creating={creating}
            coreId={coreId}
            dragging={dragging}
            scratch={{
              open: scratch.open,
              toggle: scratch.toggle,
              unavailable: scratch.unavailable,
              busy: scratchBusy,
            }}
            actions={actions}
          />
          {tabGone && (
            <p role="status" className="m-0 flex-none px-3 pb-2 text-body text-fg-muted">
              That tab is closed. This is its Space.
            </p>
          )}
          {failure && (
            <p role="alert" className="m-0 flex-none px-3 pb-2 text-body text-danger">
              {failure}
            </p>
          )}
          {!front && (
            <EmptySpace
              coreId={coreId}
              spaceName={name}
              onStart={actions.create}
              disabled={creating}
            />
          )}
          <div
            className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col [&[hidden]]:hidden"
            hidden={!front}
          >
            <PeekHost place={place}>
              {tabsToMount(document, recent, over).map((tab) => (
                <div
                  key={tab.id}
                  role="tabpanel"
                  id={tabPanelDomId(tab.id)}
                  aria-labelledby={tabDomId(tab.id)}
                  hidden={tab.id !== front}
                  className="flex min-h-0 flex-1 [&[hidden]]:hidden"
                >
                  <TabStage
                    place={{ spaceId: spaceOf(document, tab.id), tabId: tab.id }}
                    root={tab.root}
                    core={core}
                    layout={layout}
                    rules={rules}
                    onePane={onePane}
                    creating={creating}
                    dragging={dragging}
                    actions={paneActions}
                    focused={focused[tab.id]}
                    shown={tab.id === front}
                  />
                </div>
              ))}
            </PeekHost>
            <ScratchSheet control={scratch} />
          </div>
        </SpaceFilesHost>
      </PanesContext>
      <PaneDragGhost dragging={dragging} />
      {asked && (
        <CloseDialog
          title={`Close this ${"paneId" in asked.place ? "pane" : "tab"}?`}
          action={"paneId" in asked.place ? "Close pane" : "Close tab"}
          question={asked.question}
          onAnswer={(yes) => {
            setAsked(undefined);
            if (yes) void close(asked.place).then(typeOn);
          }}
        />
      )}
    </section>
  );
}

function SpaceOfLayout({
  layout,
  rules,
  ...props
}: Omit<SpacePageProps, "watched"> & { layout: CoreLayout; rules: SplitRules }) {
  const document = useStore(layout.store, (state) => state.layout.value);
  const space = document?.spaces.find(({ id }) => id === props.spaceId);
  // It closed a moment ago: the page around says so as soon as the computer does.
  if (!document || !space) return null;
  return (
    <SpaceTabs
      layout={layout}
      rules={rules}
      core={props.core}
      name={props.name}
      document={document}
      space={space}
    />
  );
}

/** A Space with its tabs. The computer page loads the workbench through this module. */
export default function SpacePage({ watched, ...props }: SpacePageProps) {
  const { client } = useEnvironmentContext();
  const { layout, rules, failed, retry } = useCoreLayout(client, props.core.coreId, watched);
  if (layout && rules) return <SpaceOfLayout layout={layout} rules={rules} {...props} />;
  if (!failed) return null;
  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyTitle>The workbench did not load</EmptyTitle>
        <EmptyDescription>Your programs still run on the computer.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" variant="primary" onClick={retry}>
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  );
}
