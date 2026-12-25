import { type Accessor, Text, View } from "nsh";

import type { ChatFileChange } from "./chat-state.ts";
import { ChangedFile, DiffCounts, type OpenChatFile } from "./ChatLines.tsx";

export interface ChatChangesProps {
  readonly files: Accessor<readonly ChatFileChange[]>;
  readonly onOpenFile: OpenChatFile;
  /** Asks the agent to take these changes back; null where that is not possible. */
  readonly onUndo: Accessor<((files: readonly ChatFileChange[]) => void) | null>;
  readonly onViewChanges: (() => void) | null;
}

/** The files a turn changed, with a way back and a way to all changes. */
export function ChatChanges(props: ChatChangesProps) {
  const sum = (count: (file: ChatFileChange) => number) =>
    props.files().reduce((total, file) => total + count(file), 0);
  return (
    <View
      testID="chat-changes"
      role="group"
      accessibilityLabel="Files changed"
      class="rounded-(--radius-card) corner-squircle bg-fill-faint px-1.5 pt-2 pb-1.5"
    >
      <View class="min-h-[28px] flex-row items-center gap-2.5 pr-1 pb-0.5 pl-2.5 text-(--text-body-lg)">
        <Text class="font-medium text-fg">
          {props.files().length === 1 ? "1 file" : `${props.files().length} files`}
        </Text>
        <DiffCounts added={sum(({ added }) => added)} removed={sum(({ removed }) => removed)} />
        <View class="flex-1" />
        <View class="flex-row">
          {() => {
            const undo = props.onUndo();
            return undo ? (
              <QuietButton testID="chat-undo" label="Undo" onPress={() => undo(props.files())} />
            ) : null;
          }}
          {props.onViewChanges ? (
            <QuietButton
              testID="chat-view-changes"
              label="View changes"
              onPress={props.onViewChanges}
            />
          ) : null}
        </View>
      </View>
      <Each of={props.files()} key={(file) => file.path}>
        {(file) => <ChangedFile file={file} onOpenFile={props.onOpenFile} />}
      </Each>
    </View>
  );
}

function QuietButton(props: {
  readonly testID: string;
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      class="h-[28px] items-center justify-center rounded-(--radius-row) px-2 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
      onPress={props.onPress}
    >
      <Text class="text-(--text-body) select-none">{props.label}</Text>
    </View>
  );
}
