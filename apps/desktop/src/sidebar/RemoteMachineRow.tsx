import { type Accessor, computed, Text, View } from "nsh";
import { type RemoteMachineGroupSliceVm, SigoLayout } from "sigo-native";

import { Icon, IconButton, toast } from "../ui/index.ts";
import { resolveRemoteMachineNotice } from "./spaces-model.ts";

interface RemoteMachineRowProps {
  readonly machine: Accessor<RemoteMachineGroupSliceVm>;
  readonly onCreateSpace: (environmentId: string, machineId: string) => void;
}

export function RemoteMachineRow(props: RemoteMachineRowProps) {
  const notice = computed(() => resolveRemoteMachineNotice(props.machine()));
  const selectMachine = () => {
    const { environmentId, id, name } = props.machine();
    void SigoLayout.dispatch(
      JSON.stringify({ type: "selectRemoteMachine", environmentId, machineId: id }),
    ).catch(() => {
      toast({
        tone: "danger",
        title: `Could not open ${name}`,
        description: "Check the remote machine connection, then select it again.",
      });
    });
  };

  return (
    <View
      testID={`remote-machine-row-${props.machine().id}`}
      role="region"
      accessibilityLabel={`Remote machine ${props.machine().name}`}
      class="h-[26px] pl-3 pr-1 flex-row items-center gap-1.5 rounded-(--radius-row) select-none"
    >
      <View
        class="flex-row items-center gap-1.5"
        testID={`remote-machine-select-${props.machine().id}`}
        role="button"
        accessible={true}
        focusable={true}
        accessibilityLabel={`Open remote machine ${props.machine().name}`}
        onPress={selectMachine}
      >
        <Icon name="server" size="xs" tone="subtle" />
        <Text class="text-(--text-caption) font-medium text-fg-muted select-none truncate">
          {() => props.machine().name}
        </Text>
      </View>
      {() =>
        notice().label ? (
          <Text
            testID={`remote-machine-status-${props.machine().id}`}
            class={
              props.machine().online
                ? "flex-1 text-(--text-caption) text-fg-subtle select-none truncate"
                : "flex-1 text-(--text-caption) text-danger select-none truncate"
            }
          >
            {() => notice().label}
          </Text>
        ) : (
          <View class="flex-1" />
        )
      }
      {() =>
        notice().showNewSpace ? (
          <IconButton
            testID={`remote-machine-new-space-${props.machine().id}`}
            icon="plus"
            size="sm"
            variant="ghost"
            accessibilityLabel={`New Space on remote machine ${props.machine().name}`}
            onPress={() => props.onCreateSpace(props.machine().environmentId, props.machine().id)}
          />
        ) : null
      }
    </View>
  );
}
