import { type Accessor, Text, View } from "nsh";

import { Button } from "../ui/index.ts";

/** What a Chat pane says about an action that did not happen. */
export interface ChatNoticeVm {
  /** What did not happen, in one sentence without a full stop. */
  readonly title: string;
  /** Why, or what to do about it. */
  readonly body: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}

export interface ChatNoticeProps {
  readonly notice: Accessor<ChatNoticeVm | null>;
  readonly onDismiss: () => void;
}

/**
 * Persistent in-pane notice above the message field (`ChatThread.dc.html` `state=stopFailed`
 * and the other failed actions): one bold sentence, one line and its buttons, with no icon, tint
 * or border (rule M7).
 * It never leaves by itself, unlike a toast: the owner clears it when the user dismisses it or a
 * later action works.
 */
export function ChatNotice(props: ChatNoticeProps) {
  return (
    <>
      {() => {
        const notice = props.notice();
        if (!notice) return null;
        const { action } = notice;
        return (
          <View
            testID="chat-notice"
            role="alert"
            accessibilityLabel={`${notice.title}. ${notice.body}`}
            class="mx-3 mb-2.5 rounded-(--radius-card) corner-squircle bg-fill-faint px-4 pt-3.5 pb-4"
          >
            <Text class="text-(--text-body-lg) font-semibold text-fg">{notice.title}</Text>
            <Text class="mt-0.5 text-(--text-body) text-fg-muted">{notice.body}</Text>
            <View class="mt-3 flex-row gap-2">
              {action ? (
                <Button
                  testID="chat-notice-action"
                  variant="primary"
                  label={action.label}
                  accessibilityLabel={action.label}
                  class="rounded-(--radius-capsule) px-3.5 font-medium"
                  onPress={action.onPress}
                />
              ) : null}
              <Button
                testID="chat-notice-dismiss"
                variant="ghost"
                label="Dismiss"
                accessibilityLabel="Dismiss"
                class="rounded-(--radius-capsule) bg-fill-regular px-3.5 font-medium"
                onPress={props.onDismiss}
              />
            </View>
          </View>
        );
      }}
    </>
  );
}
