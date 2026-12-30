import {
  freshStartCopy,
  freshStartNotice,
  type FreshStart,
  type FreshStartPlace,
} from "@sigo/bots/headless";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  cn,
  COMPACT_CONFIRM_CLASS,
} from "../../ui/index.ts";

/**
 * "Start fresh with <Bot>?" (DeskBotChat `fresh`, decision 0205). What the Bot has to finish first is
 * said here and goes away by itself, so the dialog can stay open until the button works.
 */
export function BotFreshStartDialog({
  botName,
  place,
  freshStart,
  onClose,
  onDone,
}: {
  readonly botName: string;
  readonly place?: FreshStartPlace | undefined;
  readonly freshStart: FreshStart;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const { pending, problem, waiting } = freshStart;
  const copy = freshStartCopy(botName, place);
  const failed = problem !== null && !waiting;
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent
        data-slot="bot-fresh-start-dialog"
        className={COMPACT_CONFIRM_CLASS.content}
      >
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            {copy.consequence}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {problem !== null && !pending && (
          <p
            role={failed ? "alert" : "status"}
            className={cn("m-0 text-body leading-5", failed ? "text-danger" : "text-fg")}
          >
            {freshStartNotice(problem, botName)}
          </p>
        )}
        <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
          <AlertDialogCancel disabled={pending} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="primary"
            className="font-semibold"
            disabled={waiting}
            loading={pending}
            onClick={() => freshStart.start(onDone)}
          >
            {pending ? "Starting…" : failed ? "Try again" : "Start fresh"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
