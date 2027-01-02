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
  title,
  action,
  busy = false,
  disabled = false,
  question,
  onAnswer,
}: {
  title: string;
  action: string;
  busy?: boolean;
  disabled?: boolean;
  question: string;
  onAnswer: (close: boolean) => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onAnswer(false)}>
      <AlertDialogContent className={COMPACT_CONFIRM_CLASS.content}>
        <KeyboardReturn />
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>{title}</AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            {question}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
          <AlertDialogCancel disabled={busy} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            loading={busy}
            disabled={disabled}
            className="font-semibold"
            onClick={() => onAnswer(true)}
          >
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
