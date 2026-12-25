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
  GALLERY_PICTURES,
  TerminalMessageBoxDemo,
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
    component: "TerminalMessageBox",
    states: [
      { label: "Empty", render: () => <TerminalMessageBoxDemo initial="" /> },
      {
        label: "Long draft",
        render: () => (
          <TerminalMessageBoxDemo
            initial={
              "Wait for Android. On a Pixel I will test:\n1. Opening a terminal\n2. Turning the screen\n3. Typing Chinese names\n4. The arrow pad\n5. Dictation\n6. A picture"
            }
          />
        ),
      },
      {
        label: "Dictating",
        render: () => (
          <TerminalMessageBoxDemo
            initial="run the tests and"
            dictation={{ state: "listening", onToggle: noop }}
          />
        ),
      },
      {
        label: "Dictation getting ready",
        render: () => (
          <TerminalMessageBoxDemo initial="" dictation={{ state: "preparing", onToggle: noop }} />
        ),
      },
      {
        label: "Dictation downloading a language",
        render: () => (
          <TerminalMessageBoxDemo
            initial=""
            dictation={{
              state: "preparing",
              download: { language: "French", percent: 13 },
              onToggle: noop,
            }}
          />
        ),
      },
      {
        label: "Pictures",
        render: () => (
          <TerminalMessageBoxDemo initial="Look at these" pictures={GALLERY_PICTURES} />
        ),
      },
      { label: "Sending", render: () => <TerminalMessageBoxDemo initial="Continue" sending /> },
      {
        label: "Disconnected draft (Unsent)",
        render: () => (
          <TerminalMessageBoxDemo initial="Continue" ready={false} statusLabel="Unsent" />
        ),
      },
      {
        label: "Terminal gone",
        render: () => <TerminalMessageBoxDemo initial="Continue" readOnly statusLabel="Unsent" />,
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
              <ChatSurface footer={<TerminalMessageBoxDemo initial="" />}>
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
