import { UPDATE_TASK_MUTATION, updateTaskInputSchema } from "@sigo/tasks/contract";
import type { WorkspaceMutationRejection } from "@sigo/workspaces/client";
import type { WorkspaceMutateInput } from "@sigo/workspaces/contract";
import { useMutation } from "@tanstack/react-query";

import { Button } from "../../ui/button.tsx";
import { copyText } from "../../ui/lib/clipboard.ts";

export interface DescriptionPort {
  current(id: string): string | undefined;
  submit(input: WorkspaceMutateInput): Promise<void>;
}

export function CopyChange({ text }: { text: string }) {
  const copy = useMutation({
    gcTime: 0,
    mutationFn: () => copyText(text, "Select and copy the text manually."),
  });
  return (
    <Button size="small" onClick={() => copy.mutate()}>
      {copy.data ? "Copied" : "Copy"}
    </Button>
  );
}

// Only this operation checks the original value again in the server-side transaction.
const descriptionOnly = updateTaskInputSchema
  .pick({ id: true, descriptionMarkdown: true, expectedDescriptionMarkdown: true })
  .required()
  .strict();

export function RecoveryChange({
  edit,
  generation,
  description,
}: {
  edit: WorkspaceMutationRejection;
  generation: number;
  description: DescriptionPort | undefined;
}) {
  const payload =
    edit.type === UPDATE_TASK_MUTATION ? descriptionOnly.safeParse(edit.payload).data : undefined;
  const current = payload && description?.current(payload.id);
  const missing =
    payload &&
    current === payload.expectedDescriptionMarkdown &&
    current !== payload.descriptionMarkdown;
  const submit = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async () => {
      if (
        !payload ||
        !description ||
        description.current(payload.id) !== payload.expectedDescriptionMarkdown
      )
        throw new Error("The Task changed. Review it again.");
      await description.submit({
        type: UPDATE_TASK_MUTATION,
        mutationId: crypto.randomUUID(),
        recoveryGeneration: generation,
        payload,
      });
    },
  });
  const matches = payload && current === payload.descriptionMarkdown;
  const outcome =
    submit.isSuccess || matches
      ? "Confirmed value"
      : missing && !submit.isError
        ? "Missing change"
        : "Unknown outcome";
  const text = JSON.stringify(edit.payload, null, 2);
  return (
    <details>
      <summary className="cursor-pointer">
        {outcome} - {edit.type}
      </summary>
      <p>Check the current Workspace and any external effects before repeating a request.</p>
      <pre className="wrap-anywhere whitespace-pre-wrap">{text}</pre>
      <div className="flex flex-wrap gap-2">
        <CopyChange text={text} />
        {missing && submit.isIdle && (
          <Button size="small" onClick={() => submit.mutate()}>
            Reapply description
          </Button>
        )}
      </div>
      {submit.isError && (
        <p role="alert">Could not confirm this change. Check the Task before trying again.</p>
      )}
    </details>
  );
}
