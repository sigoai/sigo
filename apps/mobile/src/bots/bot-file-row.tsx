// A file as a row (BotAttachments board, decision 0237): a press saves it, and the cross asks before it removes it.
import {
  attachmentSize,
  cutAttachmentName,
  missingBytesReason,
  type BotAttachment,
  type removeAttachmentQuestion,
  type TaskAttachment,
} from "@sigo/bots/contract";
import {
  readBotAttachmentOnce,
  useRemoveBotAttachment,
  type AttachmentPlace,
  type BotActionTarget,
} from "@sigo/bots/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, IconButton, Spinner, useConfirmDestructive } from "../ui/index.ts";
import { saveFile } from "./attachment-files.ts";

const LONGEST_NAME = 20;
const ENDED = { saved: "Saved", failed: "Not saved. Try again." } as const;

/** A file is only ever handed to the system. Sigo does not open or draw it. */
export function FileRow({
  place,
  file,
  live,
  sharing,
  onSharing,
  question,
  wide = false,
}: {
  readonly place: AttachmentPlace;
  readonly file: BotAttachment;
  /** The computer answers. */
  readonly live: boolean;
  /** The system shows one share sheet at a time. */
  readonly sharing: string | undefined;
  readonly onSharing: (id: string | undefined) => void;
  /** Asked before it is removed. Without it, it is removed somewhere else. */
  readonly question?: ReturnType<typeof removeAttachmentQuestion>;
  /** Fills its place. */
  readonly wide?: boolean;
}) {
  const queries = useQueryClient();
  const colors = useThemeColors();
  const confirm = useConfirmDestructive();
  const removal = useRemoveBotAttachment(place, file.id, () => undefined);
  const [ended, setEnded] = useState<"saved" | "failed">();
  const saves = live && file.bytes.state === "kept";
  const busy = sharing === file.id;
  const reason = missingBytesReason(file);
  const said = removal.failed ? "Not removed. Try again." : ended && ENDED[ended];
  const fact = reason ?? said ?? attachmentSize(file.size);

  async function save() {
    onSharing(file.id);
    setEnded(undefined);
    await readBotAttachmentOnce(queries, place, file.id)
      .then((data) => saveFile(file, data))
      .then((saved) => setEnded(saved ? "saved" : undefined))
      .catch(() => setEnded("failed"));
    onSharing(undefined);
  }

  return (
    <View
      className={`${wide ? "w-full" : "w-[292px]"} max-w-full flex-row items-center rounded-banner bg-fill-strong`}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={reason ? `${file.name}. ${reason}` : `Save ${file.name}, ${fact}`}
        accessibilityState={{ disabled: !saves, busy }}
        disabled={!saves || sharing !== undefined}
        onPress={() => void save()}
        className={`min-h-[60px] min-w-0 flex-1 flex-row items-center gap-3 py-1.5 pl-4 ${question && saves ? "pr-2" : "pr-4"}`}
      >
        <Icon accessible={false} name="document-outline" size={22} color={colors.fgMuted} />
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="text-callout text-fg">
            {cutAttachmentName(file.name, LONGEST_NAME)}
          </Text>
          <Text
            numberOfLines={1}
            accessibilityLiveRegion="polite"
            className="text-label text-fg-muted"
          >
            {fact}
          </Text>
        </View>
        {busy ? (
          <Spinner />
        ) : (
          saves && (
            <Icon accessible={false} name="download-outline" size={22} color={colors.fgMuted} />
          )
        )}
      </Pressable>
      {question && saves && (
        <View className="mr-1">
          <IconButton
            name="close"
            size={44}
            accessibilityLabel={`Remove ${file.name}`}
            disabled={removal.pending || busy}
            onPress={() =>
              confirm({
                title: question.title,
                message: question.body,
                confirmLabel: "Remove",
                onConfirm: removal.remove,
              })
            }
          />
        </View>
      )}
    </View>
  );
}

/** What the agents of a Task are handed (decision 0237). A picture is a row too; it is drawn where it was sent. */
export function LocalTaskFiles({
  files,
  target,
  live,
  botId,
}: {
  readonly files: readonly TaskAttachment[];
  readonly target: BotActionTarget;
  readonly live: boolean;
  readonly botId: string;
}) {
  const [sharing, onSharing] = useState<string>();
  return (
    <View className="gap-1.5">
      {files.map(({ conversationId, attachment }) => (
        <FileRow
          key={attachment.id}
          place={{ target, botId, conversationId }}
          file={attachment}
          live={live}
          sharing={sharing}
          onSharing={onSharing}
          wide
        />
      ))}
    </View>
  );
}
