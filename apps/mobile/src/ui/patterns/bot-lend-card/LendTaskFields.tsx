// The Task of a Lent terminal as fields, in its card and next to the conversation it came from.
import type { LendTaskView } from "@sigo/bots/contract";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Input } from "../../primitives/input/Input.tsx";
import { CardOffline } from "./CardOffline.tsx";

/** `conflict` when the Task was changed after the version of the words. */
export type SaveLendTask = (words: {
  /** The version of the Task that the words were written from. */
  readonly version: number;
  readonly title: string;
  readonly about: string;
  readonly checks: readonly string[];
}) => Promise<"saved" | "conflict" | "failed">;

const FIELD = "rounded-[14px] border border-line bg-fill-faint px-3.5 py-[11px] text-title text-fg";

export function LendTaskFields({
  view,
  onSave,
  onDone,
}: {
  readonly view: LendTaskView;
  readonly onSave: SaveLendTask;
  readonly onDone: () => void;
}) {
  const colors = useThemeColors();
  const nextId = useRef(view.checks.length);
  const [openedAt] = useState(view.version);
  const [title, setTitle] = useState(view.title);
  const [about, setAbout] = useState(view.about);
  const [checks, setChecks] = useState<readonly { readonly id: number; readonly text: string }[]>(
    () => view.checks.map((text, id) => ({ id, text })),
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<"conflict" | "failed">();

  async function save() {
    // `Save mine` was pressed with the other words known, so it may replace them.
    const version = problem === "conflict" ? view.version : openedAt;
    setSaving(true);
    const result = await onSave({ version, title, about, checks: checks.map(({ text }) => text) });
    setSaving(false);
    if (result === "saved") onDone();
    else setProblem(result);
  }

  return (
    <View testID="bot-lend-fields" className="gap-3.5 pt-3.5">
      <View className="gap-1.5">
        <Text className="text-label font-medium text-fg-muted">Task</Text>
        <Input
          multiline
          accessibilityLabel="Task"
          testID="bot-lend-title"
          value={title}
          onChangeText={(text) => setTitle(text.replaceAll("\n", " "))}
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
          onChangeText={setAbout}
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
              onChangeText={(next) =>
                setChecks((lines) =>
                  lines.map((line) =>
                    line.id === id ? { id, text: next.replaceAll("\n", " ") } : line,
                  ),
                )
              }
              className={`${FIELD} min-w-0 flex-1`}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${text || "empty line"}`}
              testID={`bot-lend-remove-${index}`}
              onPress={() => setChecks((lines) => lines.filter((line) => line.id !== id))}
              className="h-12 w-11 items-center justify-center"
            >
              <Icon accessible={false} name="close" size={18} color={colors.fgMuted} />
            </Pressable>
          </View>
        ))}
        <View className="items-start">
          <Button
            variant="ghost"
            size="regular"
            testID="bot-lend-add"
            onPress={() => {
              const id = nextId.current++;
              setChecks((lines) => [...lines, { id, text: "" }]);
            }}
          >
            Add a line
          </Button>
        </View>
      </View>
      {view.says !== undefined && <Text className="text-body text-fg-muted">{view.says}</Text>}
      {view.offline !== undefined && <CardOffline text={view.offline} />}
      {problem !== undefined && (
        <Text accessibilityRole="alert" testID="bot-lend-problem" className="text-body text-danger">
          {problem === "conflict"
            ? "This Task was changed somewhere else meanwhile. Your text is still here."
            : "Not saved. Your text is still here, so you can try again."}
        </Text>
      )}
      <View className="gap-2">
        <Button
          full
          variant="primary"
          loading={saving}
          disabled={view.offline !== undefined || title.trim() === ""}
          testID="bot-lend-save"
          onPress={() => void save()}
        >
          {problem === "conflict" ? "Save mine" : "Save"}
        </Button>
        <Button full variant="secondary" testID="bot-lend-cancel-edit" onPress={onDone}>
          {problem === "conflict" ? "Show the other" : "Cancel"}
        </Button>
      </View>
    </View>
  );
}
