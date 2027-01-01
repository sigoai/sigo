import { type Accessor, computed, Text } from "nsh";
import { Button as NshButton } from "nsh/base";
import type { TabItemSliceVm } from "sigo-native";

import { FoldTail, Icon, Tooltip } from "../../ui/index.ts";
import { tabListSummary } from "./tab-strip-model.ts";

/** At the end of tabs that do not all fit: how many there are, and the way to all their panes. */
export function AllPanesButton(props: {
  readonly tabs: Accessor<readonly TabItemSliceVm[]>;
  readonly onPress: () => void;
}) {
  const summary = computed(() => tabListSummary(props.tabs()));
  return (
    <NshButton
      testID="tab-more"
      class="h-7 px-2 flex-row items-center gap-[5px] rounded-(--radius-row) corner-squircle cursor-default hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus"
      accessibilityLabel={`Show all panes, ${summary().label}`}
      tooltip={<Tooltip placement="bottom">Show all panes</Tooltip>}
      onPress={props.onPress}
    >
      {() =>
        summary().needs + summary().working > 0 ? (
          <FoldTail size="sm" needs={summary().needs} working={summary().working} />
        ) : null
      }
      <Text class="text-(--text-label) font-medium tabular-nums text-fg-muted">
        {props.tabs().length}
      </Text>
      <Icon name="chevron-down" size="xs" tone="muted" />
    </NshButton>
  );
}
