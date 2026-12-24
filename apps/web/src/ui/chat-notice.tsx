import { Button } from "./button.tsx";

/** An action in Chat that did not go through. */
export interface ChatNotice {
  /** What did not happen, one sentence without a full stop. */
  readonly title: string;
  /** Why, or what to do about it. */
  readonly detail: string;
}

/**
 * The last action that did not go through, above the message field (ChatThread board, `state=sendFailed` and the other
 * failed actions). It stays until the user dismisses it or a later action works, unlike a toast.
 */
export function ChatNoticeCard({
  notice,
  onTerminal,
  onDismiss,
}: {
  readonly notice: ChatNotice;
  readonly onTerminal: () => void;
  readonly onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      data-slot="chat-notice"
      className="mx-3 mb-2.5 rounded-card bg-fill-faint px-4 pt-3.5 pb-4"
    >
      <p className="m-0 text-body-lg font-semibold text-fg">{notice.title}</p>
      <p className="m-0 mt-0.5 text-body text-fg-muted">{notice.detail}</p>
      <div className="mt-3 flex gap-2">
        <Button type="button" variant="primary" onClick={onTerminal}>
          Open terminal
        </Button>
        <Button type="button" variant="secondary" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}
