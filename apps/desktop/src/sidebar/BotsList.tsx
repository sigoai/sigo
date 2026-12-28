import { type Accessor, computed, type Point, Text, View } from "nsh";
import type { SidebarBotsSliceVm, WebSurfaceSnapshot } from "sigo-native";

import { newBotPage, openPageInTab, type PageToOpen } from "../navigation/open-place.ts";
import type { PageSelection } from "../navigation/page-selection.ts";
import { reuse } from "../shell/reuse.ts";
import {
  askOnce,
  BotMark,
  CapsuleButton,
  CutText,
  type DesktopMenuEntry,
  Icon,
  menuLabel,
  popupMenu,
  Scroll,
  StateMark,
} from "../ui/index.ts";
import { type BotRowVm, buildBotRows, describeBotRow, selectedBotRow } from "./bot-rows.ts";
import { deleteBotQuestion } from "./end-questions.ts";
import { PageRow } from "./PageRow.tsx";
import type { SidebarActions } from "./sidebar-actions.ts";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";
import { SidebarSays } from "./SidebarSays.tsx";
import { SidebarUnavailable } from "./SidebarUnavailable.tsx";

export interface BotsListProps {
  readonly bots: Accessor<SidebarBotsSliceVm>;
  readonly selection: Accessor<PageSelection>;
  readonly webSurface: Accessor<WebSurfaceSnapshot | undefined>;
  readonly nowMs: Accessor<number>;
  readonly actions: SidebarActions;
  readonly skipNativePopup: boolean;
}

function Row(props: {
  readonly row: Accessor<BotRowVm>;
  readonly selected: Accessor<boolean>;
  readonly onOpen: () => void;
  readonly onMenu: (at: Point) => void;
}) {
  const row = props.row;
  const face = computed(() => row().face);
  const state = computed(() => row().state);
  return (
    <PageRow
      testID={`sidebar-row-${row().bot ? `bot:${row().bot?.botId}` : row().key}`}
      label={describeBotRow(row())}
      names={`${row().name}\n${row().line}`}
      selected={props.selected()}
      expanded={null}
      class="min-h-[48px] pl-[9px] gap-2.5"
      onOpen={props.onOpen}
      onMenu={props.onMenu}
    >
      {({ hovered, onCut }) => (
        <>
          <View class="w-6 h-6 shrink-0 items-center justify-center">
            {() => {
              const mark = face();
              return mark ? (
                <BotMark seed={mark.seed} tone={mark.tone} size="lg" />
              ) : (
                <Icon name="list-checks" size="md" tone="subtle" />
              );
            }}
          </View>
          <View class="flex-1 min-w-0 flex-col">
            <View class="flex-row items-center gap-1.5">
              <CutText
                text={row().name}
                class={`flex-1 min-w-0 text-(--text-body) font-medium ${row().quiet ? "text-fg-muted" : "text-fg"} select-none truncate`}
                hovered={hovered()}
                onCut={onCut}
              />
              <If when={row().time}>
                {(time) => (
                  <Text class="shrink-0 text-(--text-label) text-fg-subtle tabular-nums select-none">
                    {time()}
                  </Text>
                )}
              </If>
              {() => {
                const mark = state();
                // The label of the row says the state.
                return mark ? <StateMark state={mark} labelled class="ml-0.5 mr-px" /> : null;
              }}
            </View>
            <Text
              class={`min-w-0 text-(--text-label) ${props.selected() ? "text-fg-muted" : "text-fg-subtle"} select-none truncate`}
            >
              {row().line}
            </Text>
          </View>
        </>
      )}
    </PageRow>
  );
}

/** The Bots of every computer (`DeskNavigation.dc.html`, `place=bots`, decision 0227). */
export function BotsList(props: BotsListProps) {
  const selected = computed(() => selectedBotRow(props.selection()));
  const rows = computed<readonly BotRowVm[]>((previous) =>
    reuse(previous, buildBotRows(props.bots(), selected(), props.nowMs())),
  );
  const problem = computed(() => props.bots().problem);
  const anyHidden = computed(() => props.bots().bots.some(({ hidden }) => hidden));
  const empty = computed(() => rows().length === 0);

  const open = (page: PageToOpen) => openPageInTab(page, props.webSurface(), props.actions);
  const newBot = () => open(newBotPage(props.bots()));
  const show = (menuId: string, items: readonly DesktopMenuEntry[], at: Point) =>
    void popupMenu(items, {
      menuId,
      at,
      ...(props.skipNativePopup && { skipNativePopup: true }),
    });
  /** Menu of the label, the only way back for hidden Bots. */
  const listMenu = (at: Point) =>
    show(
      "sidebar-bots",
      [
        { id: "new-bot", label: "New Bot", icon: "plus", onSelect: newBot },
        {
          id: "show-hidden-bots",
          label: "Show hidden Bots",
          icon: "eye",
          disabled: !anyHidden(),
          onSelect: props.actions.showHiddenBots,
        },
      ],
      at,
    );
  const botMenu = ({ bot }: BotRowVm, at: Point) => {
    if (!bot) return;
    const { botId, environmentId, name, offline } = bot;
    const remove = () => props.actions.deleteBot(environmentId, botId);
    show(
      "sidebar-bot",
      [
        {
          id: "bot-hide",
          label: "Hide",
          icon: "eye-off",
          onSelect: () => props.actions.hideBot(botId),
        },
        { type: "separator" },
        {
          id: "bot-delete",
          label: menuLabel("Delete…", offline ? "Offline" : null),
          icon: "trash-2",
          destructive: true,
          disabled: offline,
          onSelect: () => askOnce(deleteBotQuestion(name, remove)),
        },
      ],
      at,
    );
  };

  return (
    <View
      testID="sidebar-group-bots"
      role="region"
      accessibilityLabel="Bots"
      class="flex-1 min-h-0 flex-col gap-[3px]"
    >
      <View
        testID="sidebar-group-label-bots"
        class={SIDEBAR_HEAD}
        onContextMenu={(event) => listMenu(event.pagePosition)}
      >
        <Text class={`flex-1 ${SIDEBAR_HEAD_NAME}`}>Bots</Text>
        <SidebarHeadButton
          testID="sidebar-group-add-bots"
          icon="plus"
          label="New Bot"
          onPress={newBot}
        />
      </View>
      <SidebarUnavailable
        testID="sidebar-bots-unavailable"
        feature="Bots"
        problem={problem}
        onRetry={props.actions.retryBots}
        onOpenSettings={() => props.actions.openSettings("general")}
      />
      <Scroll
        testID="sidebar-bots"
        class="flex-1 -mx-2.5"
        contentClass="px-2.5 pb-3 flex-col gap-px"
        fadingEdgeLength={12}
      >
        <SidebarSays
          when={() => empty() && !anyHidden() && !problem()}
          text="They work while you are away."
        />
        {() =>
          empty() && anyHidden() ? (
            <View class="px-[9px] py-1 flex-row">
              <CapsuleButton
                testID="sidebar-show-hidden-bots"
                tone="filled"
                label="Show hidden Bots"
                onPress={props.actions.showHiddenBots}
              />
            </View>
          ) : null
        }
        <Each of={rows()} key={(row) => row.key}>
          {(row) => (
            <Row
              row={row}
              selected={() => row().key === selected()}
              onOpen={() => open(row().page)}
              onMenu={(at) => botMenu(row(), at)}
            />
          )}
        </Each>
      </Scroll>
    </View>
  );
}
