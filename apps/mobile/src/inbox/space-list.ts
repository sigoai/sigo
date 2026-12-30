import { computerSpaces, type ComputerSpace } from "@sigo/layout/client";
import { paneTerminals } from "@sigo/layout/contract";
import type { InboxEntry } from "@sigo/terminals/contract";

import { computerStatus } from "../account/computer-status.ts";
import {
  agentKey,
  computerTree,
  foldedMark,
  spaceKeyOf,
  type TreeGroup,
  type TreeSpace,
} from "../account/computer-tree.ts";
import { OUTSIDE_NAME } from "../account/space-target.ts";
import { layoutSpace } from "../account/space-views.ts";
import type { Computer } from "../account/use-computers.ts";
import type { AgentMarkState } from "../ui/index.ts";
import type { ComputerRead } from "./computer-spaces-store.ts";
import { outsideKey, type SpaceOf, type TerminalSpace } from "./terminals-view.ts";

// The Spaces of every computer: which one a terminal is in, and the rows of the sheet that chooses one (board IOSSpaces).

type Reads = Readonly<Record<string, ComputerRead>>;

export interface AccountSpace extends TerminalSpace {
  readonly space: ComputerSpace;
}

export interface AccountSpaces {
  /** In the order of the computers and of their Spaces. */
  readonly spaces: readonly AccountSpace[];
  readonly spaceOf: SpaceOf;
}

export function accountSpaces(ids: readonly string[], reads: Reads): AccountSpaces {
  const byTerminal = new Map<string, TerminalSpace>();
  const spaces = ids.flatMap((environmentId) => {
    const { directory, layouts = [] } = reads[environmentId] ?? {};
    if (!directory) return [];
    const layoutOf = new Map(directory.cores.map(({ coreId }, at) => [coreId, layouts[at]]));
    return computerSpaces(directory.cores, layouts).map((space, index): AccountSpace => {
      const { coreId, spaceId, name } = space;
      const item = { key: spaceKeyOf(environmentId, space), name, index, environmentId, space };
      const placed = layoutSpace(layoutOf.get(coreId), spaceId);
      for (const terminalId of placed ? paneTerminals(placed) : [])
        byTerminal.set(agentKey({ environmentId, coreId, terminalId }), item);
      return item;
    });
  });
  return { spaces, spaceOf: ({ reference }) => byTerminal.get(agentKey(reference)) };
}

export interface SpaceListRow {
  readonly key: string;
  readonly kind: "space" | "worktree" | "outside";
  readonly name: string;
  /** The place of a Space on its computer, which decides its mark. */
  readonly index: number;
  /** How many commits a worktree is behind. */
  readonly behind: number;
  readonly mark: AgentMarkState | undefined;
}

/** The Spaces of one computer, or of one Remote machine it reaches. */
export interface SpaceListGroup {
  readonly key: string;
  readonly computer: Computer;
  /** A Remote machine: it has no actions of its own here. */
  readonly machine: boolean;
  readonly name: string;
  readonly note: string;
  readonly off: boolean;
  /** It has not answered for a while, and Sigo keeps trying. */
  readonly lost: boolean;
  /** It does not let this phone in yet; its own page says what to do. */
  readonly access: string | undefined;
  readonly loading: boolean;
  readonly rows: readonly SpaceListRow[];
}

/** Why a computer has nothing to show, when the person can do something about it. */
export function accessNote(kind: ComputerRead["kind"] | undefined): string | undefined {
  if (kind === "waiting") return "Needs approval";
  if (kind === "refused") return "Access refused";
  return kind === "update-required" ? "Update required" : undefined;
}

export interface SpaceListSource {
  readonly computers: readonly Computer[];
  readonly reads: Reads;
  readonly entriesOf: (environmentId: string) => readonly InboxEntry[];
  readonly now: number;
}

function computerGroups(computer: Computer, source: SpaceListSource): SpaceListGroup[] {
  const read = source.reads[computer.id];
  const { directory } = read ?? {};
  const off = !computer.online || read?.kind === "failed";
  const access = computer.online ? accessNote(read?.kind) : undefined;
  const lost = !off && read?.trouble === "lost";
  const note = off ? computerStatus({ ...computer, online: false }, source.now) : "";
  const own: Omit<SpaceListGroup, "rows"> = {
    key: computer.id,
    computer,
    machine: false,
    name: computer.name,
    note: note || (access ?? (read?.trouble ? "Reconnecting…" : "")),
    off,
    lost,
    access,
    loading: !off && !access && (!directory || read?.loading === true),
  };
  if (!directory || !read) return [{ ...own, rows: [] }];

  const tree = computerTree({
    directory,
    layouts: read.layouts,
    failedCoreIds: read.failedCoreIds,
    entries: source.entriesOf(computer.id),
    off,
    now: source.now,
  });
  const places = new Map(
    computerSpaces(directory.cores, read.layouts).map((space, index) => [
      spaceKeyOf(computer.id, space),
      index,
    ]),
  );
  const rowOf = ({ key, space, worktree, agents }: TreeSpace): SpaceListRow => ({
    key,
    kind: worktree ? "worktree" : "space",
    name: space.name,
    index: places.get(key) ?? 0,
    behind: (worktree && space.repository?.behind) || 0,
    mark: foldedMark(agents),
  });
  const rowsOf = (group: TreeGroup | undefined) => (group?.spaces ?? []).map(rowOf);
  const outside: SpaceListRow[] =
    tree.outside.length === 0
      ? []
      : [
          {
            key: outsideKey(computer.id),
            kind: "outside",
            name: OUTSIDE_NAME,
            index: 0,
            behind: 0,
            mark: foldedMark(tree.outside),
          },
        ];
  return [
    { ...own, rows: [...rowsOf(tree.groups.find(({ machine }) => !machine)), ...outside] },
    ...tree.groups.flatMap((group): SpaceListGroup[] =>
      group.machine
        ? [
            {
              ...own,
              key: `${computer.id}:${group.key}`,
              machine: true,
              name: group.machine.name,
              note: off ? own.note : group.machine.note,
              lost: false,
              loading: false,
              rows: rowsOf(group),
            },
          ]
        : [],
    ),
  ];
}

export function spaceList(source: SpaceListSource): SpaceListGroup[] {
  return source.computers.flatMap((computer) => computerGroups(computer, source));
}
