import { type Accessor, computed, type Point, Text, View } from "nsh";
import type { SidebarBotsSliceVm, WaitingSliceVm, WebSurfaceSnapshot } from "sigo-native";

import { openPageInTab, type PageToOpen, workspacePageAt } from "../navigation/open-place.ts";
import { type PageSelection, workspaceSettingsRoute } from "../navigation/page-selection.ts";
import { reuse } from "../shell/reuse.ts";
import { CutText, Icon, InitialTile, popupMenu, Scroll, StateMark } from "../ui/index.ts";
import { PageRow } from "./PageRow.tsx";
import type { SidebarActions } from "./sidebar-actions.ts";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";
import { SidebarSays } from "./SidebarSays.tsx";
import { buildWorkspaceRows, selectedWorkspaceRow, type WorkspaceRowVm } from "./workspace-rows.ts";

export interface WorkspacesListProps {
  readonly bots: Accessor<SidebarBotsSliceVm | undefined>;
  readonly waiting: Accessor<WaitingSliceVm | undefined>;
  readonly selection: Accessor<PageSelection>;
  readonly webSurface: Accessor<WebSurfaceSnapshot | undefined>;
  readonly actions: SidebarActions;
  readonly skipNativePopup: boolean;
}

const REQUEST_LINE = "Needs your answer";

const ROW_CLASS = {
  request: "min-h-[48px] pl-[9px] gap-2.5",
  workspace: "min-h-[30px] pl-[9px] gap-2",
  page: "min-h-[30px] pl-[33px] gap-2",
  explainers: "min-h-[30px] mt-3 pl-[9px] gap-2",
} as const satisfies Readonly<Record<WorkspaceRowVm["kind"], string>>;

function Row(props: {
  readonly row: Accessor<WorkspaceRowVm>;
  readonly selected: Accessor<boolean>;
  readonly onOpen: () => void;
  readonly onMenu: (at: Point) => void;
}) {
  const row = props.row;
  const says = () => {
    const { kind, name, waits } = row();
    return [name, kind === "request" ? REQUEST_LINE : waits ? "Needs you" : ""]
      .filter(Boolean)
      .join(", ");
  };
  return (
    <PageRow
      testID={`sidebar-row-${row().key}`}
      label={says()}
      names={row().name}
      selected={props.selected()}
      expanded={row().expanded}
      class={ROW_CLASS[row().kind]}
      onOpen={props.onOpen}
      onMenu={props.onMenu}
    >
      {({ hovered, onCut }) => (
        <>
          <If when={row().tile}>
            {(tile) => <InitialTile letter={tile().letter} tone={tile().tone} />}
          </If>
          <If when={row().kind === "explainers"}>
            <Icon name="page" size="md" tone="subtle" class="mx-0.5" />
          </If>
          <View class="flex-1 min-w-0 flex-col">
            <CutText
              text={row().name}
              class="min-w-0 text-(--text-body) text-fg select-none truncate"
              hovered={hovered()}
              onCut={onCut}
            />
            <If when={row().kind === "request"}>
              <Text class="text-(--text-label) text-fg-subtle select-none truncate">
                {REQUEST_LINE}
              </Text>
            </If>
          </View>
          <If when={row().waits}>
            <StateMark state="needs" labelled class="ml-0.5 mr-px" />
          </If>
          <If when={row().expanded !== null}>
            <Icon
              name={row().expanded ? "chevron-down" : "chevron-right"}
              size="xs"
              tone="subtle"
            />
          </If>
        </>
      )}
    </PageRow>
  );
}

/**
 * Every Workspace, the pages of the open one, and the Explainers of the person
 * (`DeskNavigation.dc.html`, `place=workspaces`, decision 0227).
 */
export function WorkspacesList(props: WorkspacesListProps) {
  const signedIn = computed(() => Boolean(props.bots()?.signedIn));
  const workspaces = computed(() => props.bots()?.workspaces ?? []);
  // Its pages stay listed while an Explainer of the person is in front, so no row moves.
  const open = computed<string>((previous) => {
    const selection = props.selection();
    return selection.kind === "workspace" ? selection.workspaceId : (previous ?? "");
  });
  const rows = computed<readonly WorkspaceRowVm[]>((previous) =>
    reuse(
      previous,
      signedIn()
        ? buildWorkspaceRows({
            workspaces: workspaces(),
            waiting: props.waiting(),
            open: open(),
            explainers: Boolean(props.bots()?.explainersAvailable),
          })
        : [],
    ),
  );
  const selected = computed(() => selectedWorkspaceRow(props.selection()));

  const go = (page: PageToOpen) => openPageInTab(page, props.webSurface(), props.actions);
  const add = () => {
    if (signedIn()) props.actions.openPage("workspaces:new", "/?workspaces=new", "New Workspace");
    else props.actions.openSettings("account");
  };
  const menu = ({ kind, workspaceId }: WorkspaceRowVm, at: Point) => {
    if (kind !== "workspace") return;
    const settings = (page: "general" | "members") => () =>
      go(workspacePageAt(workspaceSettingsRoute(workspaceId, page)));
    void popupMenu(
      [
        {
          id: "workspace-invite",
          label: "Invite people…",
          icon: "user-plus",
          onSelect: settings("members"),
        },
        {
          id: "workspace-settings",
          label: "Workspace settings",
          icon: "settings",
          onSelect: settings("general"),
        },
      ],
      {
        menuId: "sidebar-workspace",
        at,
        ...(props.skipNativePopup && { skipNativePopup: true }),
      },
    );
  };

  return (
    <View
      testID="sidebar-group-workspaces"
      role="region"
      accessibilityLabel="Workspaces"
      class="flex-1 min-h-0 flex-col gap-[3px]"
    >
      <View class={SIDEBAR_HEAD}>
        <Text class={`flex-1 ${SIDEBAR_HEAD_NAME}`}>Workspaces</Text>
        <SidebarHeadButton
          testID="sidebar-group-add-workspaces"
          icon="plus"
          label={signedIn() ? "New Workspace" : "Sign in to create Workspaces"}
          onPress={add}
        />
      </View>
      <Scroll
        testID="sidebar-workspaces"
        class="flex-1 -mx-2.5"
        contentClass="px-2.5 pb-3 flex-col gap-px"
        fadingEdgeLength={12}
      >
        <SidebarSays when={() => workspaces().length === 0} text="Where a team keeps its work." />
        <Each of={rows()} key={(row) => row.key}>
          {(row) => (
            <Row
              row={row}
              selected={() => row().key === selected()}
              onOpen={() => go(row().page)}
              onMenu={(at) => menu(row(), at)}
            />
          )}
        </Each>
      </Scroll>
    </View>
  );
}
