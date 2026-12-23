import { type Accessor, Text, View } from "nsh";

import { Button, Icon, IconButton } from "../ui/index.ts";

/** What a Chat pane says about an action that did not happen: why, and the next step when there is one. */
export interface ChatNoticeVm {
  readonly message: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}

export interface ChatNoticeProps {
  readonly notice: Accessor<ChatNoticeVm | null>;
  readonly onDismiss: () => void;
}

/**
 * Persistent in-pane notice above the message field (`ChatThread.dc.html` `state=stopFailed`
 * and the other failed actions).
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
            accessibilityLabel={notice.message}
            class="mx-3 mb-2.5 flex-row items-start gap-2 rounded-(--radius-card) corner-squircle border border-line-hair bg-surface-card px-3 py-2.5"
          >
            <View class="pt-0.5">
              <Icon name="alert-triangle" size="sm" tone="danger" />
            </View>
            <View class="flex-1 items-start gap-2">
              <Text class="text-(--text-body) text-fg">{notice.message}</Text>
              {action ? (
                <Button
                  testID="chat-notice-action"
                  variant="secondary"
                  size="sm"
                  label={action.label}
                  accessibilityLabel={action.label}
                  class="rounded-(--radius-capsule)"
                  onPress={action.onPress}
                />
              ) : null}
            </View>
            <IconButton
              testID="chat-notice-dismiss"
              icon="x"
              size="sm"
              accessibilityLabel="Dismiss"
              class="-mr-1 -mt-[3px]"
              onPress={props.onDismiss}
            />
          </View>
        );
      }}
    </>
  );
}
