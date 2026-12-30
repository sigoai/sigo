// The conversation's rows (IOSChat): what the person said in gray at the right, the agent without a bubble, its steps
// on one quiet line, and what a finished turn changed. The Host daemon groups, counts and words them (ADR-0102).
import { elapsed, type ChatSent } from "@sigo/conversations/client";
import { useElapsed } from "@sigo/conversations/headless";
import type { ChatFileChange, ChatRow, ChatWorking } from "@sigo/daemon-protocol";
import { useEffect, useEffectEvent, useState } from "react";
import { Image, Pressable, Text, useWindowDimensions, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { WorkingText } from "../../primitives/working-text/WorkingText.tsx";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { ChatAgentRow, ChatNoticeRow, ChatStepsLine, type ChatOpening } from "./ChatSteps.tsx";
import { useChatLook } from "./useChatLook.ts";

/** Reads a picture on the computer as a URI, or null when it is gone, too large or no picture. */
export type ReadChatPicture = (path: string, signal: AbortSignal) => Promise<string | null>;

interface ChatRowContext extends ChatOpening {
  readonly readPicture?: ReadChatPicture | undefined;
}

export function ChatRowView({
  row,
  filesBelow = false,
  ...context
}: ChatRowContext & {
  readonly row: ChatRow;
  /** The card at the bottom shows what this turn changed. */
  readonly filesBelow?: boolean;
}) {
  const files = filesBelow ? [] : (row.end?.files ?? []);
  return (
    <View className="gap-[14px]" testID={`chat-row-${row.id}`}>
      <RowContent row={row} {...context} />
      {files.length > 0 && <ChangedFiles files={files} onOpenChanges={context.onOpenChanges} />}
    </View>
  );
}

function RowContent({
  row: { id, kind, opens },
  readPicture,
  ...opening
}: ChatRowContext & { readonly row: ChatRow }) {
  switch (kind.case) {
    case "you":
      return (
        <ChatYouBubble
          text={kind.value.text}
          images={kind.value.images}
          readPicture={readPicture}
        />
      );
    case "reply":
      return <ChatMarkdown text={kind.value.text} />;
    case "steps":
      return <ChatStepsLine id={id} steps={kind.value} opens={opens} {...opening} />;
    case "agent":
      return <ChatAgentRow id={id} agent={kind.value} opens={opens} {...opening} />;
    case "notice":
      return <ChatNoticeRow id={id} notice={kind.value} opens={opens} {...opening} />;
    case undefined:
      return null;
  }
}

export function ChatYouBubble({
  text,
  images,
  readPicture,
}: Pick<ChatSent, "text" | "images"> & Pick<ChatRowContext, "readPicture">) {
  const { reading } = useChatLook();
  return (
    <View className="gap-[8px]">
      {images.map((path, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- a sent message's pictures never change
        <Picture key={index} path={path} readPicture={readPicture} />
      ))}
      {text !== "" && (
        <View className="max-w-[80%] self-end rounded-[22px] bg-surface-card-plain px-[16px] py-[10px]">
          <Text selectable className={`text-fg ${reading}`}>
            {text}
          </Text>
        </View>
      )}
    </View>
  );
}

function Picture({
  path,
  readPicture,
}: Pick<ChatRowContext, "readPicture"> & { readonly path: string }) {
  const colors = useThemeColors();
  const [uri, setUri] = useState<string | null>(null);
  const read = useEffectEvent((signal: AbortSignal) => readPicture?.(path, signal));
  const canRead = readPicture !== undefined;
  useEffect(() => {
    if (!canRead) return undefined;
    const controller = new AbortController();
    void read(controller.signal)?.then(
      (found) => {
        if (!controller.signal.aborted) setUri(found);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [canRead, path]);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="Picture you sent"
      className="h-[96px] w-[132px] items-center justify-center self-end overflow-hidden rounded-[22px] bg-surface-card-plain"
    >
      {uri ? (
        <Image source={{ uri }} className="h-full w-full" onError={() => setUri(null)} />
      ) : (
        <Icon name="image-outline" size={22} color={colors.fgSubtle} />
      )}
    </View>
  );
}

/** What a finished turn changed; it opens the changes. */
export function ChangedFiles({
  files,
  lead = false,
  onOpenChanges,
}: Pick<ChatRowContext, "onOpenChanges"> & {
  readonly files: readonly ChatFileChange[];
  /** The first line of the result card, which has a ground of its own. */
  readonly lead?: boolean;
}) {
  const colors = useThemeColors();
  const { radius, tap, strong } = useChatLook();
  // With text this large the counts go under the title, which would otherwise break inside its words.
  const large = useWindowDimensions().fontScale > 1.5;
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const title = files.length === 1 ? "1 file changed" : `${files.length} files changed`;
  const label = `${title}, ${added} lines added, ${removed} removed`;
  const only = files.length === 1 ? files[0]?.file : undefined;
  return (
    <Pressable
      testID="chat-changed-files"
      accessibilityRole={onOpenChanges ? "button" : "text"}
      accessibilityLabel={onOpenChanges ? `${label}. Show changes` : label}
      disabled={!onOpenChanges}
      onPress={() => onOpenChanges?.(only)}
      className={`flex-row items-center gap-[10px] active:opacity-70 ${large ? "flex-wrap" : ""} ${tap} ${lead ? "" : `bg-surface-card-plain py-[12px] pl-[18px] pr-[16px] ${radius}`}`}
    >
      <Text
        className={`${large ? "w-full" : "flex-1"} text-fg ${strong} ${lead ? "text-title-lg" : "text-callout"}`}
      >
        {title}
      </Text>
      <Text className="text-callout tabular-nums">
        <Text className="text-fg-diff-added">{`+${added}`}</Text>{" "}
        <Text className="text-fg-diff-removed">{`\u2212${removed}`}</Text>
      </Text>
      {onOpenChanges && (
        <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgSubtle} />
      )}
    </Pressable>
  );
}

/** What runs now, and for how long since the person last said something. No mark and no spinner beside it. */
export function ChatWorkingLine({
  working,
  clock,
}: {
  readonly working: ChatWorking;
  readonly clock: number;
}) {
  const time = useElapsed(working.since, clock);
  return (
    <View
      accessible
      accessibilityLabel={working.line}
      testID="chat-working"
      className="flex-row items-center gap-[9px]"
    >
      <WorkingText>{working.line}</WorkingText>
      {working.since > 0 && (
        <Text className="text-body tabular-nums text-fg-muted">{elapsed(time)}</Text>
      )}
    </View>
  );
}
