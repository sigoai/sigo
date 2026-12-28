import type { SidebarWorkspaceItemSliceVm, WaitingSliceVm, WaitingThingVm } from "sigo-native";

import { explainersPage, type PageToOpen, workspacePageAt } from "../navigation/open-place.ts";
import {
  type PageSelection,
  WORKSPACE_PAGES,
  workspacePageRoute,
} from "../navigation/page-selection.ts";

/** One row of the Workspaces list. */
export interface WorkspaceRowVm {
  readonly key: string;
  readonly kind: "request" | "workspace" | "page" | "explainers";
  readonly name: string;
  /** The tile before the name; `null` on a page and on My Explainers. */
  readonly tile: { readonly letter: string; readonly tone: number } | null;
  /** Somebody waits for the person there. */
  readonly waits: boolean;
  /** Whether its pages are listed; `null` when it has none. */
  readonly expanded: boolean | null;
  readonly page: PageToOpen;
  readonly workspaceId: string;
}

const EXPLAINERS_KEY = "my-explainers";
const pageKey = (workspaceId: string, page: string) => `workspace:${workspaceId}:${page}`;

/** Key of the row that the page in front selects, or empty. The Workspace itself never is. */
export function selectedWorkspaceRow(selection: PageSelection): string {
  if (selection.kind === "workspace") return pageKey(selection.workspaceId, selection.page);
  return selection.kind === "explainers" ? EXPLAINERS_KEY : "";
}

const letterOf = (name: string) => (Array.from(name.trim())[0] ?? "?").toUpperCase();

/** An invitation, a request to join or an ownership transfer. Its card has the answers. */
function requestRow({ name, workspace }: WaitingThingVm, tone: number): readonly WorkspaceRowVm[] {
  const requestId = workspace?.requestId;
  if (!workspace || !requestId) return [];
  const route = `/?${new URLSearchParams({ request: requestId }).toString()}`;
  return [
    {
      key: `request:${requestId}`,
      kind: "request",
      name,
      tile: { letter: letterOf(name), tone },
      waits: true,
      expanded: null,
      page: { tabId: `request:${requestId}`, route, title: name },
      workspaceId: workspace.workspaceId,
    },
  ];
}

/**
 * What waits for an answer, every Workspace with the pages of the open one, and the Explainers of
 * the person (decision 0227).
 */
export function buildWorkspaceRows(options: {
  readonly workspaces: readonly SidebarWorkspaceItemSliceVm[];
  readonly waiting: WaitingSliceVm | undefined;
  /** The Workspace whose pages are listed, or empty. */
  readonly open: string;
  readonly explainers: boolean;
}): readonly WorkspaceRowVm[] {
  const { workspaces, open } = options;
  const things = options.waiting?.things ?? [];
  const waitsIn = new Set(things.flatMap(({ workspace }) => workspace?.workspaceId ?? []));
  const toneOf = (id: string | undefined) =>
    workspaces.find(({ workspaceId }) => workspaceId === id)?.tone ?? 1;
  const rows = workspaces.flatMap(({ workspaceId, name, tone, route }) => {
    const expanded = workspaceId === open;
    const row: WorkspaceRowVm = {
      key: `workspace:${workspaceId}`,
      kind: "workspace",
      name,
      tile: { letter: letterOf(name), tone },
      waits: waitsIn.has(workspaceId),
      expanded,
      page: workspacePageAt(route),
      workspaceId,
    };
    // Not every Service has Explainers.
    const pages = WORKSPACE_PAGES.filter((page) => page !== "Explainers" || options.explainers).map(
      (page): WorkspaceRowVm => ({
        key: pageKey(workspaceId, page),
        kind: "page",
        name: page,
        tile: null,
        waits: false,
        expanded: null,
        page: workspacePageAt(workspacePageRoute(workspaceId, page)),
        workspaceId,
      }),
    );
    return expanded ? [row].concat(pages) : [row];
  });
  const explainers: WorkspaceRowVm = {
    key: EXPLAINERS_KEY,
    kind: "explainers",
    name: "My Explainers",
    tile: null,
    waits: false,
    expanded: null,
    page: explainersPage(),
    workspaceId: "",
  };
  return [
    ...things.flatMap((thing) => requestRow(thing, toneOf(thing.workspace?.workspaceId))),
    ...rows,
    ...(options.explainers ? [explainers] : []),
  ];
}
