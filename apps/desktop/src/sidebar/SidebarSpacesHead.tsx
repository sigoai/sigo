import { type Accessor, computed, Text, View } from "nsh";
import type { SidebarSpacesSliceVm } from "sigo-native";

import { canFilterComputers, filterName, needsLabel } from "./sidebar-filter.ts";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";

export interface SidebarSpacesHeadProps {
  readonly spaces: Accessor<SidebarSpacesSliceVm>;
  /** How many wait for an answer on the computers that the filter hides. */
  readonly hiddenNeeds: Accessor<number>;
  readonly onFilter: () => void;
  readonly onAdd: () => void;
}

/** The line over the Spaces: which computers are listed, and `+` (decision 0212). */
export function SidebarSpacesHead(props: SidebarSpacesHeadProps) {
  const filters = computed(() => canFilterComputers(props.spaces()));
  const waiting = computed(() => needsLabel(props.hiddenNeeds()));
  return (
    <View class={SIDEBAR_HEAD}>
      <Text class={`flex-1 ${SIDEBAR_HEAD_NAME}`}>Spaces</Text>
      {() =>
        filters() ? (
          <SidebarHeadButton
            testID="sidebar-computer-filter"
            icon="list-filter"
            label={`Filter by computer: ${filterName(props.spaces())}`}
            dot={waiting() && `${waiting()} on other computers`}
            onPress={props.onFilter}
          />
        ) : null
      }
      <SidebarHeadButton
        testID="sidebar-group-add-spaces"
        icon="plus"
        label="New Space or computer"
        onPress={props.onAdd}
      />
    </View>
  );
}
