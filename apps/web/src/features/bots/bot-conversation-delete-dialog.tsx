import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  COMPACT_CONFIRM_CLASS,
} from "../../ui/index.ts";
import type { BotConversationActions } from "./bot-conversation-menu.tsx";

/**
 * The question before a Side conversation is deleted (DeskBotChat board, `state=sideDelete`, decision 0238): it says
 * what is lost and what stays. While the Bot answers there, it also says that this ends.
 */
export function BotConversationDeleteDialog({
  botName,
  changes,
}: {
  readonly botName: string;
  readonly changes: BotConversationActions | undefined;
}) {
  const asked = changes?.asked;
  if (!changes || !asked) return null;
  const { deleting, problem } = changes;
  return (
    <AlertDialog open onOpenChange={(open) => !open && !deleting && changes.answer(false)}>
      <AlertDialogContent
        data-slot="bot-conversation-delete-dialog"
        className={COMPACT_CONFIRM_CLASS.content}
      >
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
            Delete “{asked.name}”?
          </AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            Its messages and the cards in it that you have not answered are deleted for good, but
            its Tasks stay.
            {asked.answering && ` ${botName} is answering in it now, and that stops.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {problem !== undefined && !deleting && (
          <p role="alert" className="m-0 text-body leading-5 text-danger">
            {problem}
          </p>
        )}
        <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
          <AlertDialogCancel disabled={deleting} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="font-semibold"
            loading={deleting}
            onClick={() => changes.answer(true)}
          >
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
