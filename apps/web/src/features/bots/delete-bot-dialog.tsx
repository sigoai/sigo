import type { BotSummary } from "@sigo/bots/contract";
import {
  botMutationPolicy,
  deleteBotOnEnvironment,
  type BotActionTarget,
} from "@sigo/bots/headless";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  toast,
} from "../../ui/index.ts";
import { useBotDraft } from "./bot-draft-storage.ts";
import { forgetBotWork } from "./bot-drafts.ts";

/** Asks once before a Bot is deleted from the list (DeskSidebarMenus board). */
export function DeleteBotDialog({
  bot,
  target,
  onClose,
  onDeleted,
}: {
  bot: BotSummary;
  target: BotActionTarget;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { environmentId, id, name } = bot;
  const queryClient = useQueryClient();
  const [, setDraft] = useBotDraft(environmentId, id);
  const remove = useMutation({
    ...botMutationPolicy,
    mutationFn: () => deleteBotOnEnvironment(queryClient, target, id),
    onSuccess() {
      setDraft("");
      forgetBotWork({ environmentId, botId: id });
      toast.success(`Deleted ${name}`);
      onDeleted();
    },
  });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Its Tasks are assigned to you. Work in progress continues. Its conversation and memory
            are deleted.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError && (
          <Alert variant="destructive">
            <AlertDescription>Could not delete {name}. Try again.</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>
            Delete Bot
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
