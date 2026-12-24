import type { LayoutNode } from "@sigo/layout/contract";
import { paneName } from "@sigo/layout/contract";
import { tabLabel, type TerminalDirectory } from "@sigo/terminals/contract";
import { useState } from "react";

import {
  Button,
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
import type { CoreLayout } from "./core-layout.ts";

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
  actions,
}: {
  pane: LayoutNode;
  core: Core;
  layout: CoreLayout;
  shown: boolean;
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
        actions={actions}
      />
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

/** The panes of one tab. It shows the focused one, and the others as names in its title row. */
export function TabPanes({
  root,
  core,
  layout,
  focused,
  shown,
}: {
  root: LayoutNode;
  core: Core;
  layout: CoreLayout;
  focused: string | undefined;
  shown: boolean;
}) {
  const panes = paneNodes(root);
  const pane = panes.find(({ id }) => id === focused) ?? panes[0];
  if (!pane) return null;
  const others = panes.filter((other) => other !== pane);
  return (
    <div className="ring-hairline flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-surface-card ring-line">
      <PaneBody
        key={`${pane.id}:${pane.content?.terminal ?? ""}`}
        pane={pane}
        core={core}
        layout={layout}
        shown={shown}
        actions={
          others.length > 0 && <OtherPanes panes={others} core={core} onFocus={layout.focusPane} />
        }
      />
    </div>
  );
}
