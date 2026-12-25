// Gallery: chat primitives -- bubbles, reactions, replies, actions, pickers, and composers.
import { View } from "react-native";

import {
  ChatSurface,
  DateDivider,
  MessageActions,
  MessageRow,
  ReactionBar,
  ReplyPreview,
  ReplyQuote,
  TriggerPicker,
} from "../../../ui/index.ts";
import {
  FIXED_NOW,
  MESSAGES,
  noop,
  REACTIONS,
  REMOVED_REPLY_REF,
  REPLY_REF,
  TIME_MARK_EARLIER,
  TIME_MARK_TODAY,
  TRIGGER_OPTIONS,
} from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import {
  ACTIONS,
  ComposerAttachmentDemo,
  ComposerDemo,
  TerminalComposerDemo,
  WithRegistry,
} from "./chat-fixtures.tsx";

export const chatPrimitiveEntries: readonly GalleryEntry[] = [
  {
    component: "DateDivider",
    states: [
      { label: "Today", render: () => <DateDivider mark={TIME_MARK_TODAY} now={FIXED_NOW} /> },
      {
        label: "With date",
        render: () => <DateDivider mark={TIME_MARK_EARLIER} now={FIXED_NOW} />,
      },
    ],
  },
  {
    component: "ReactionBar",
    states: [
      {
        label: "Interactive",
        render: () => <ReactionBar reactions={REACTIONS} readOnly={false} onReact={noop} />,
      },
      {
        label: "Non-interactive",
        render: () => <ReactionBar reactions={REACTIONS} readOnly onReact={noop} />,
      },
    ],
  },
  {
    component: "ReplyQuote",
    states: [
      { label: "Original", render: () => <ReplyQuote reply={REPLY_REF} mine={false} /> },
      {
        label: "Deleted original",
        render: () => (
          <ReplyQuote reply={REMOVED_REPLY_REF} mine unavailableLabel="Original message deleted" />
        ),
      },
    ],
  },
  {
    component: "ReplyPreview",
    states: [
      {
        label: "Replying",
        render: () => (
          <ReplyPreview
            authorName="claude"
            excerpt={REPLY_REF.excerpt}
            label="Reply"
            onCancel={noop}
          />
        ),
      },
    ],
  },
  {
    component: "MessageActions",
    states: [
      {
        label: "Actions + quick reactions",
        render: () => (
          <MessageActions
            actions={ACTIONS}
            reactions={REACTIONS}
            quickReactions={["👍", "🎉", "👀"]}
            labels={{ remove: "Delete" }}
            onAction={noop}
            onReact={noop}
            onClose={noop}
          />
        ),
      },
    ],
  },
  {
    component: "TriggerPicker",
    states: [
      {
        label: "Selected / disabled",
        render: () => (
          <TriggerPicker
            testID="gallery-trigger"
            title="Assign to"
            options={TRIGGER_OPTIONS}
            onPick={noop}
          />
        ),
      },
      {
        label: "Loading",
        render: () => (
          <TriggerPicker testID="gallery-trigger-loading" options={[]} loading onPick={noop} />
        ),
      },
      {
        label: "Empty",
        render: () => (
          <TriggerPicker
            testID="gallery-trigger-empty"
            options={[]}
            emptyText="No available agents."
            onPick={noop}
          />
        ),
      },
    ],
  },
  {
    component: "ChatComposer",
    states: [
      { label: "Empty", render: () => <ComposerDemo busy={false} initial="" /> },
      { label: "With draft", render: () => <ComposerDemo busy={false} initial="Continue" /> },
      { label: "busy (stoppable)", render: () => <ComposerDemo busy initial="" /> },
      { label: "locked", render: () => <ComposerDemo busy={false} initial="" locked /> },
      { label: "Invalid attachment", render: () => <ComposerAttachmentDemo /> },
      { label: "Terminal key toggle + key bar", render: () => <TerminalComposerDemo /> },
      { label: "Sending", render: () => <ComposerDemo busy={false} initial="Continue" sending /> },
      {
        label: "Disconnected draft (Unsent)",
        render: () => <ComposerDemo busy={false} initial="1" ready={false} statusLabel="Unsent" />,
      },
    ],
  },
  {
    component: "ChatSurface",
    states: [
      {
        label: "Messages + bottom composer",
        render: () => (
          <View className="h-[320px]">
            <WithRegistry>
              <ChatSurface footer={<ComposerDemo busy={false} initial="" />}>
                {() => (
                  <View className="gap-2 p-2">
                    <MessageRow
                      message={MESSAGES.theirs}
                      mine={false}
                      actions={ACTIONS}
                      onAction={noop}
                      onReact={noop}
                    />
                    <MessageRow
                      message={MESSAGES.mine}
                      mine
                      actions={ACTIONS}
                      onAction={noop}
                      onReact={noop}
                    />
                  </View>
                )}
              </ChatSurface>
            </WithRegistry>
          </View>
        ),
      },
    ],
  },
];
