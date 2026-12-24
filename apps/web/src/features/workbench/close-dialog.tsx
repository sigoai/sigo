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
import { KeyboardReturn } from "../../ui/keyboard-return.tsx";

/** Asks once before a close that ends an agent at work (decision 0184). */
export function CloseDialog({
  what,
  question,
  onAnswer,
}: {
  what: "pane" | "tab";
  question: string;
  onAnswer: (close: boolean) => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && onAnswer(false)}>
      <AlertDialogContent className={COMPACT_CONFIRM_CLASS.content}>
        <KeyboardReturn />
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
            Close this {what}?
          </AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            {question}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
          <AlertDialogCancel className="bg-fill-strong font-medium">Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="font-semibold"
            onClick={() => onAnswer(true)}
          >
            Close {what}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
