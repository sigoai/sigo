// A Task that the Bot handed out, in Bot home (board BotLendCard, `handed` to `handedOffline`).
import type { TaskDetailsView } from "@sigo/bots/contract";
import type { SaveTaskWords } from "@sigo/bots/headless";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { CardOffline } from "./CardOffline.tsx";
import { Surface, TaskWords } from "./lendCardParts.tsx";
import { TaskFields } from "./TaskFields.tsx";

export function TaskDetailsCard({
  view,
  botName,
  problem,
  onSave,
  onTell,
  onCancelTask,
  onShowInChat,
  onClose,
}: {
  readonly view: TaskDetailsView;
  readonly botName: string;
  /** Why the last press on `Cancel Task` changed nothing. */
  readonly problem?: string | undefined;
  readonly onSave: SaveTaskWords;
  /** Leads to the message field of the Bot. */
  readonly onTell: () => void;
  readonly onCancelTask: () => void;
  /** Undefined when the conversation shows no card of the Task. */
  readonly onShowInChat?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const colors = useThemeColors();
  const [editing, setEditing] = useState(false);
  const off = view.offline !== undefined;
  const action = (label: string, testID: string, onPress: () => void) => (
    <Button full variant="secondary" disabled={off} testID={testID} onPress={onPress}>
      {label}
    </Button>
  );
  return (
    <Surface label={`Task: ${view.title}`} testID="task-details">
      <View className="flex-row items-center gap-2">
        <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
          {view.what}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          testID="task-details-close"
          onPress={onClose}
          className="-my-2 -mr-3 h-11 w-11 items-center justify-center"
        >
          <Icon accessible={false} name="close" size={18} color={colors.fgMuted} />
        </Pressable>
      </View>
      {editing ? (
        <TaskFields view={view} onSave={onSave} onDone={() => setEditing(false)} />
      ) : (
        <>
          <TaskWords view={view} />
          {view.says !== undefined && (
            <Text accessibilityLiveRegion="polite" className="mt-3.5 text-body text-fg-muted">
              {view.says}
            </Text>
          )}
          {view.offline !== undefined && <CardOffline text={view.offline} />}
          {problem !== undefined && (
            <Text
              accessibilityRole="alert"
              testID="task-details-problem"
              className="mt-3.5 text-body text-danger"
            >
              {problem}
            </Text>
          )}
          <View className="gap-2 pt-4">
            {view.canTell && action(`Tell ${botName} what to do…`, "task-details-tell", onTell)}
            {view.canEdit && action("Edit", "task-details-edit", () => setEditing(true))}
            {action("Cancel Task…", "task-details-cancel", onCancelTask)}
            {onShowInChat && (
              <Button full variant="ghost" testID="task-details-chat" onPress={onShowInChat}>
                Show in chat
              </Button>
            )}
          </View>
        </>
      )}
    </Surface>
  );
}
