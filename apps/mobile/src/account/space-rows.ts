import type { LayoutView } from "@sigo/layout/client";
import { paneName, type LayoutNode } from "@sigo/layout/contract";
import type { InboxEntry, TerminalDirectory, TerminalReference } from "@sigo/terminals/contract";

import type { TerminalPlace } from "../terminal-link.ts";
import {
  agentKey,
  computerTree,
  reportedAgents,
  treeAgent,
  type ComputerTreeSource,
  type TreeAgent,
} from "./computer-tree.ts";
import { buildPaneStatusLookup, describeLayoutPane } from "./pane-geometry.ts";
import { layoutSpace } from "./space-views.ts";

// The rows of the page of a Space (board IOSSpaceDetail, decision 0202): every pane of every tab in the order of the
// tabs, agents and plain shells alike. Panes that share a tab are joined.

export interface SpaceRow extends Pick<
  TreeAgent,
  "name" | "agent" | "line" | "mark" | "time" | "strong"
> {
  readonly key: string;
  readonly kind: "terminal" | "file" | "unknown";
  /** What a tap opens; undefined for a file and for a terminal that ended. */
  readonly target:
    | { readonly reference: TerminalReference; readonly place: TerminalPlace | undefined }
    | undefined;
  /** The row above, or below, is a pane of the same tab. */
  readonly joined: { readonly above: boolean; readonly below: boolean };
}

export interface SpaceRowsSource {
  readonly directory: TerminalDirectory;
  readonly layout: LayoutView | undefined;
  readonly coreId: string;
  readonly spaceId: string;
  readonly entries: readonly InboxEntry[];
  /** What is shown is what the phone saw last. */
  readonly off: boolean;
  readonly now: number;
}

type PaneRow = Omit<SpaceRow, "key" | "joined">;

function spaceRow(row: PaneRow, key: string, joined: SpaceRow["joined"]): SpaceRow {
  return { ...row, key, joined };
}

function leaves(node: LayoutNode): LayoutNode[] {
  if (node.type === "row" || node.type === "column") return (node.children ?? []).flatMap(leaves);
  return [node];
}

/** A folder as a person writes it: under the home folder it starts with `~`. */
function folderLine(cwd: string | null | undefined, home: string | undefined): string | undefined {
  if (!cwd) return undefined;
  if (!home || (cwd !== home && !cwd.startsWith(`${home}/`))) return cwd;
  return `~${cwd.slice(home.length)}`;
}

const NO_LOOKUP = buildPaneStatusLookup([]);

export function spaceRows(source: SpaceRowsSource): SpaceRow[] {
  const { directory, layout, coreId, spaceId, off, now } = source;
  const { environmentId } = directory;
  const reported = reportedAgents(source.entries);
  const terminals = directory.cores.find((core) => core.coreId === coreId)?.terminals ?? [];

  const paneRow = (node: LayoutNode): PaneRow => {
    const pane = describeLayoutPane(node, directory, environmentId, coreId, NO_LOOKUP, {}, now);
    const quiet = { agent: null, mark: undefined, time: "", strong: false };
    if (!pane.reference)
      return { ...quiet, kind: pane.kind, name: pane.title, line: pane.footer, target: undefined };
    const { terminalId } = pane.reference;
    const terminal = terminals.find((item) => item.terminalId === terminalId);
    const agent = reported.get(agentKey(pane.reference));
    // The layout can be ahead of the directory: a terminal that was just made has no name yet.
    if (!terminal && !agent)
      return {
        ...quiet,
        kind: "terminal",
        name: paneName(node) || "Terminal",
        line: undefined,
        target: undefined,
      };
    if (terminal && !pane.live)
      return { ...quiet, kind: "terminal", name: pane.title, line: "Ended", target: undefined };
    if (!agent)
      return {
        ...quiet,
        kind: "terminal",
        name: pane.title,
        line: folderLine(terminal?.cwd, layout?.home),
        target: { reference: pane.reference, place: pane.place },
      };
    const row = treeAgent(agent, { directory, off, now });
    return {
      kind: "terminal",
      // A name the person gave the pane wins over the title of the agent.
      name: paneName(node) || row.name,
      agent: row.agent,
      line: row.line,
      mark: row.mark,
      time: row.time,
      strong: row.strong,
      target: { reference: row.reference, place: pane.place ?? row.place },
    };
  };

  return (layoutSpace(layout, spaceId)?.tabs ?? []).flatMap((tab) =>
    leaves(tab.root)
      // An empty tab still has its root: there is nothing to list.
      .filter((node) => node.content != null)
      .map((node, index, panes) =>
        spaceRow(paneRow(node), `${tab.id}:${node.id}`, {
          above: index > 0,
          below: index < panes.length - 1,
        }),
      ),
  );
}

/** What no Space of the computer shows, as rows of the same kind. */
export function outsideRows(source: ComputerTreeSource): SpaceRow[] {
  return computerTree(source).outside.map((agent) =>
    spaceRow(
      { ...agent, kind: "terminal", target: { reference: agent.reference, place: agent.place } },
      agent.key,
      { above: false, below: false },
    ),
  );
}
