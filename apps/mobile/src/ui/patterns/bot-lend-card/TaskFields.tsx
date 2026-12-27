// The words of a Task as fields, in the card that shows them.
import type { TaskWordsView } from "@sigo/bots/contract";
import { useTaskDraft, type SaveTaskWords } from "@sigo/bots/headless";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Input } from "../../primitives/input/Input.tsx";
import { CardOffline } from "./CardOffline.tsx";

const FIELD = "rounded-[14px] border border-line bg-fill-faint px-3.5 py-[11px] text-title text-fg";

export function TaskFields({
  view,
  onSave,
  onDone,
}: {
  readonly view: TaskWordsView;
  readonly onSave: SaveTaskWords;
  readonly onDone: () => void;
}) {
  const colors = useThemeColors();
  const draft = useTaskDraft(view, onSave, onDone);
  const { about, checks, conflict, problem, saving, title } = draft;

  return (
    <View testID="bot-lend-fields" className="gap-3.5 pt-3.5">
      <View className="gap-1.5">
        <Text className="text-label font-medium text-fg-muted">Task</Text>
        <Input
          multiline
          accessibilityLabel="Task"
          testID="bot-lend-title"
          value={title}
          onChangeText={draft.setTitle}
          className={FIELD}
        />
      </View>
      <View className="gap-1.5">
        <Text className="text-label font-medium text-fg-muted">What to do</Text>
        <Input
          multiline
          accessibilityLabel="What to do"
          testID="bot-lend-about"
          value={about}
          onChangeText={draft.setAbout}
          className={`${FIELD} max-h-48 min-h-[76px]`}
        />
      </View>
      <View className="gap-1.5">
        <Text className="text-label font-medium text-fg-muted">Done when</Text>
        {checks.map(({ id, text }, index) => (
          <View key={id} className="flex-row items-center gap-1">
            <Input
              multiline
              accessibilityLabel="Thing to check"
              testID={`bot-lend-check-${index}`}
              value={text}
              onChangeText={(next) => draft.setCheck(id, next)}
              className={`${FIELD} min-w-0 flex-1`}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${text || "empty line"}`}
              testID={`bot-lend-remove-${index}`}
              onPress={() => draft.removeCheck(id)}
              className="h-12 w-11 items-center justify-center"
            >
              <Icon accessible={false} name="close" size={18} color={colors.fgMuted} />
            </Pressable>
          </View>
        ))}
        <View className="items-start">
          <Button variant="ghost" size="regular" testID="bot-lend-add" onPress={draft.addCheck}>
            Add a line
          </Button>
        </View>
      </View>
      {view.offline !== undefined && <CardOffline text={view.offline} />}
      {problem !== undefined && (
        <Text accessibilityRole="alert" testID="bot-lend-problem" className="text-body text-danger">
          {problem}
        </Text>
      )}
      <View className="gap-2">
        <Button
          full
          variant="primary"
          loading={saving}
          disabled={!saving && !draft.canSave}
          testID="bot-lend-save"
          onPress={() => void draft.save()}
        >
          {conflict ? "Save mine" : "Save"}
        </Button>
        <Button full variant="secondary" testID="bot-lend-cancel-edit" onPress={onDone}>
          {conflict ? "Show the other" : "Cancel"}
        </Button>
      </View>
    </View>
  );
}
