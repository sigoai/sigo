import {
  disconnectQuestion,
  formatGrantLevelLabel,
  type ConnectionRow,
  type ConnectionUse,
} from "@sigo/connectors/headless";
import { use, type KeyboardEvent } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  BotAvatar,
  Button,
  cn,
} from "../../../ui/index.ts";
import { isApple } from "../../keyboard/shortcuts.ts";
import { InDialog } from "../dialog/step-frame.tsx";
import { UNKNOWN_BOT } from "./computer-group.tsx";
import type { ConnectorBot } from "./connectors-page-view.tsx";

const ACTION = "h-8 gap-2 px-3.5 text-body";

interface DisconnectQuestionProps {
  readonly row: ConnectionRow;
  readonly uses: readonly ConnectionUse[];
  readonly computerName: string;
  readonly bots: ReadonlyMap<string, ConnectorBot>;
  readonly busy: boolean;
  /** Why the last try did not work. */
  readonly problem?: string | undefined;
  readonly onConfirm: () => void;
}

/** Ends a sign-in for every Bot, after naming them (rule D10). There is no `Undo`. */
export function DisconnectDialog({
  onCancel,
  onClosed,
  ...question
}: DisconnectQuestionProps & {
  readonly onCancel: () => void;
  /** Gives the keyboard back. */
  readonly onClosed: () => void;
}) {
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Enter" || !(isApple ? event.metaKey : event.ctrlKey)) return;
    event.preventDefault();
    if (!question.busy) question.onConfirm();
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent
        data-slot="disconnect-dialog"
        onKeyDown={onKeyDown}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
        className="block border-0 bg-surface-popover p-6 shadow-(--elevation-modal) ring-1 ring-line-hair data-[size=default]:sm:max-w-100"
      >
        <DisconnectQuestion {...question} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** What the dialog says. The Gallery draws it without a dialog around it. */
export function DisconnectQuestion({
  row,
  uses,
  computerName,
  bots,
  busy,
  problem,
  onConfirm,
}: DisconnectQuestionProps) {
  const inDialog = use(InDialog);
  const Title = inDialog ? AlertDialogTitle : "h2";
  const Body = inDialog ? AlertDialogDescription : "p";
  const Cancel = inDialog ? AlertDialogCancel : Button;
  const { title, body } = disconnectQuestion(row, computerName, uses.length);
  return (
    <>
      <Title className="m-0 text-title leading-6 font-semibold text-pretty text-fg">{title}</Title>
      <Body className="m-0 mt-1 text-body leading-5 text-pretty text-fg-muted">{body}</Body>
      {uses.length > 0 && (
        <ul
          aria-label="Bots that lose it"
          className="m-0 mt-3 flex list-none flex-col p-0 text-body text-fg"
        >
          {uses.map(({ botId, level }) => {
            const bot = bots.get(botId);
            return (
              <li
                key={botId}
                className="flex min-h-9 items-center gap-2.5 border-line not-first:border-t"
              >
                {bot && <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="xs" />}
                <span className="min-w-0 flex-1 truncate">{bot?.name ?? UNKNOWN_BOT}</span>
                <span className="flex-none text-fg-subtle">{formatGrantLevelLabel(level)}</span>
              </li>
            );
          })}
        </ul>
      )}
      {problem !== undefined && (
        <p role="alert" className="m-0 mt-4 text-label text-pretty text-danger">
          {problem}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Cancel type="button" variant="ghost" className={cn(ACTION, "font-normal text-fg-muted")}>
          Cancel
        </Cancel>
        <Button
          type="button"
          variant="destructive"
          loading={busy}
          onClick={onConfirm}
          data-slot="disconnect-confirm"
          className={cn(ACTION, "disabled:opacity-100")}
        >
          {busy ? "Disconnecting…" : "Disconnect"}
          {!busy && (
            // Fainter words would be hard to read on `danger`.
            <span aria-hidden="true" className="text-label font-normal">
              {isApple ? "⌘⏎" : "Ctrl ⏎"}
            </span>
          )}
        </Button>
      </div>
    </>
  );
}
