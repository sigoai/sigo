// What the owner does with a Side conversation (IOSBotChat board, states `conversationsMenu`, `sideRename` and
// `sideDelete`, decision 0238): one menu, a sheet with its name, and a sheet that asks before it is deleted. The Main
// conversation has none of it.
import type { BotConversationStore } from "@sigo/bots/client";
import {
  botConversationChangeProblem,
  useBotConversationChanges,
  type BotActionTarget,
} from "@sigo/bots/headless";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";

import type { PageHeaderMenu } from "../page-header/page-header.ts";
import {
  Button,
  Input,
  Sheet,
  SheetHeader,
  useSheetWith,
  type ContextMenuAction,
} from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";

/** The longest name that the list keeps. */
const NAME_LENGTH = 200;

type Change = "rename" | "archive" | "delete";

interface NamedConversation {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
}

export interface BotConversationMenu {
  /** For a long press on its row. */
  readonly rowActions: (archived: boolean) => readonly ContextMenuAction<Change>[];
  readonly run: (change: Change, conversation: NamedConversation) => void;
  /** The last button in the bar of a Side conversation. */
  readonly barMenu: (conversation: NamedConversation) => PageHeaderMenu;
  /** The conversation that this page deletes: it is gone by the owner's own hand. */
  readonly deleting: string | undefined;
  readonly sheets: ReactNode;
}

/** What comes before the line. An archived conversation has no `Archive`. */
const commands = (archived: boolean) => [
  { key: "rename" as const, label: "Rename\u2026", icon: "pencil" as const },
  ...(archived
    ? []
    : [{ key: "archive" as const, label: "Archive", icon: "archive-outline" as const }]),
];

export function useBotConversationMenu({
  target,
  botId,
  botName,
  conversation,
  working,
  onDeleted,
  onProblem,
}: {
  readonly target: BotActionTarget;
  readonly botId: string;
  readonly botName: string;
  readonly conversation: BotConversationStore;
  /** The conversations in which the Bot answers now. */
  readonly working: readonly string[];
  readonly onDeleted?: (() => void) | undefined;
  /** Says why a name or the archive was not taken; null when a new try begins. */
  readonly onProblem: (text: string | null) => void;
}): BotConversationMenu {
  const { rename, archive, remove } = useBotConversationChanges(target, botId, conversation);
  const renameSheet = useSheetWith<NamedConversation>();
  const deleteSheet = useSheetWith<NamedConversation>();
  const [deleting, setDeleting] = useState<string>();
  const failed = (error: unknown) => onProblem(botConversationChangeProblem(error));
  const asked = deleteSheet.subject;

  function run(change: Change, subject: NamedConversation) {
    onProblem(null);
    if (change === "archive") archive.mutate(subject.id, { onError: failed });
    else if (change === "rename") void renameSheet.present(subject);
    else {
      remove.reset();
      void deleteSheet.present(subject).then((outcome) => {
        if (outcome.status === "confirmed") onDeleted?.();
      });
    }
  }

  function save(subject: NamedConversation, typed: string) {
    renameSheet.controller.confirm();
    const title = typed.trim();
    // An empty field keeps the old name.
    if (title && title !== subject.name)
      rename.mutate({ conversationId: subject.id, title }, { onError: failed });
  }

  function confirmDelete({ id }: NamedConversation) {
    setDeleting(id);
    remove.mutate(id, {
      onSuccess: () => deleteSheet.controller.confirm(),
      onError: () => setDeleting(undefined),
    });
  }

  return {
    rowActions: (archived) => [
      ...commands(archived).map(({ key, label }) => ({
        key,
        label,
        systemImage: key === "rename" ? "pencil" : "archivebox",
      })),
      { key: "delete", label: "Delete\u2026", systemImage: "trash", tone: "destructive" },
    ],
    run,
    barMenu: (subject) => ({
      kind: "menu",
      icon: "ellipsis-vertical",
      glass: false,
      accessibilityLabel: "Rename, archive or delete",
      testID: "bot-conversation-more",
      actions: commands(subject.archived).map(({ key, label, icon }) => ({
        title: label,
        icon,
        onPress: () => run(key, subject),
      })),
      trailingActions: [
        {
          title: "Delete\u2026",
          icon: "trash-outline",
          destructive: true,
          onPress: () => run("delete", subject),
        },
      ],
    }),
    deleting,
    sheets: (
      <>
        <Sheet controller={renameSheet.controller} testID="bot-conversation-rename-sheet">
          {renameSheet.subject && (
            <RenameContent
              key={renameSheet.subject.id}
              name={renameSheet.subject.name}
              onSave={(typed) => renameSheet.subject && save(renameSheet.subject, typed)}
            />
          )}
        </Sheet>
        <Sheet
          controller={deleteSheet.controller}
          dismissible={!remove.isPending}
          testID="bot-conversation-delete-sheet"
        >
          {asked && (
            <DeleteContent
              name={asked.name}
              botName={botName}
              answering={working.includes(asked.id)}
              pending={remove.isPending}
              problem={remove.isError ? botConversationChangeProblem(remove.error) : undefined}
              onCancel={deleteSheet.controller.cancel}
              onDelete={() => confirmDelete(asked)}
            />
          )}
        </Sheet>
      </>
    ),
  };
}

function RenameContent({
  name,
  onSave,
}: {
  readonly name: string;
  readonly onSave: (typed: string) => void;
}) {
  const { radius } = useChatLook();
  const [typed, setTyped] = useState(name);
  return (
    <>
      <SheetHeader title="Rename" />
      <View className="gap-4 px-5 pb-2">
        <Input
          testID="bot-conversation-name"
          accessibilityLabel="Name of this conversation"
          // Not controlled, so that an input method keeps the text that it composes.
          defaultValue={name}
          onChangeText={setTyped}
          maxLength={NAME_LENGTH}
          autoFocus
          selectTextOnFocus
          returnKeyType="done"
          onSubmitEditing={() => onSave(typed)}
          className={`min-h-[52px] bg-fill-faint px-[18px] text-title text-fg ${radius}`}
        />
        <Button full variant="primary" testID="bot-conversation-save" onPress={() => onSave(typed)}>
          Save
        </Button>
      </View>
    </>
  );
}

function DeleteContent({
  name,
  botName,
  answering,
  pending,
  problem,
  onCancel,
  onDelete,
}: {
  readonly name: string;
  readonly botName: string;
  readonly answering: boolean;
  readonly pending: boolean;
  readonly problem: string | undefined;
  readonly onCancel: () => void;
  readonly onDelete: () => void;
}) {
  const { heavy } = useChatLook();
  return (
    <>
      <SheetHeader
        title=""
        {...(pending ? { close: false } : { cancel: { label: "Cancel", onPress: onCancel } })}
      />
      <View className="gap-1 px-5 pb-2">
        <Text accessibilityRole="header" className={`text-title-lg text-fg ${heavy}`}>
          {`Delete \u201c${name}\u201d?`}
        </Text>
        <Text testID="bot-conversation-delete-text" className="text-callout text-fg-muted">
          Its messages and the cards in it that you have not answered are deleted for good, but its
          Tasks stay.
          {answering && ` ${botName} is answering in it now, and that stops.`}
        </Text>
        {problem !== undefined && !pending && (
          <Text accessibilityLiveRegion="polite" className="pt-2 text-body text-danger">
            {problem}
          </Text>
        )}
        <Button
          full
          variant="destructive"
          loading={pending}
          className="mt-5"
          testID="bot-conversation-delete"
          onPress={onDelete}
        >
          Delete
        </Button>
      </View>
    </>
  );
}
