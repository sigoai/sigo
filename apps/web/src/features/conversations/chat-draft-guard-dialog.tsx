import {
  CHAT_DRAFT_GUARD_DESCRIPTION,
  CHAT_DRAFT_GUARD_OPEN_TERMINAL,
  CHAT_DRAFT_GUARD_REPLACE,
  CHAT_DRAFT_GUARD_TITLE,
} from "@sigo/conversations/headless";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  COMPACT_CONFIRM_CLASS,
} from "../../ui/index.ts";

/**
 * Confirmation dialog shown when Chat detects user-typed draft text in the native terminal input
 * line (ADR-0086, SIGO-1037, revised decision 0119 §8).
 */
export function ChatDraftGuardDialog({
  draft,
  replacing,
  onReplace,
  onOpenTerminal,
  onCancel,
}: {
  readonly draft: string | undefined;
  readonly replacing: boolean;
  readonly onReplace: () => void;
  readonly onOpenTerminal: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <AlertDialog
      open={draft !== undefined}
      onOpenChange={(open) => {
        if (!open && !replacing) onCancel();
      }}
    >
      <AlertDialogContent
        data-slot="chat-draft-guard-dialog"
        className={COMPACT_CONFIRM_CLASS.content}
      >
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
            {CHAT_DRAFT_GUARD_TITLE}
          </AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            {CHAT_DRAFT_GUARD_DESCRIPTION}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {draft !== undefined && (
          <pre
            data-slot="chat-draft-guard-text"
            className="rounded-control m-0 max-h-36 overflow-auto bg-fill-faint px-3 py-2 font-mono text-body-sm break-words whitespace-pre-wrap text-fg ring-1 ring-line-hair ring-inset"
          >
            {draft}
          </pre>
        )}
        <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
          <Button type="button" variant="secondary" disabled={replacing} onClick={onOpenTerminal}>
            {CHAT_DRAFT_GUARD_OPEN_TERMINAL}
          </Button>
          <Button type="button" variant="primary" disabled={replacing} onClick={onReplace}>
            {CHAT_DRAFT_GUARD_REPLACE}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
