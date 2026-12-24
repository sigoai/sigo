import { type Accessor, Text, View } from "nsh";
import type { FilesRailSliceVm } from "sigo-native";

export interface FilesOfflineNoticeProps {
  readonly slice: Accessor<FilesRailSliceVm>;
  /** File or folder the user tried to open while the computer is offline. */
  readonly refusedFile: Accessor<string | null>;
}

/** Below the last known tree: which computer is away and how old its files are. */
export function FilesOfflineNotice(props: FilesOfflineNoticeProps) {
  return (
    <If when={props.slice().offline}>
      <View
        testID="files-offline-notice"
        role="status"
        accessibilityLabel={props.slice().offlineTitle}
        class="shrink-0 pl-3 pr-2 pt-3 pb-2 flex-col gap-0.5"
      >
        <Text class="text-(--text-body-sm) font-semibold text-fg select-none">
          {() => props.slice().offlineTitle}
        </Text>
        <Text class="text-(--text-body-sm) text-fg-muted select-none">
          {() => props.slice().offlineDetail}
        </Text>
        <If when={props.refusedFile()}>
          {(name) => (
            <Text
              testID="files-offline-refused"
              role="alert"
              class="text-(--text-body-sm) text-fg select-none"
            >
              {() => `Cannot open ${name()} while offline.`}
            </Text>
          )}
        </If>
      </View>
    </If>
  );
}
