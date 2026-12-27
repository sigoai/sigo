import { useId } from "react";

import { Button } from "../../ui/index.ts";
import { useExplainerMentions } from "../explainers/use-explainer-mentions.ts";
import { useExplainerShare } from "../explainers/use-explainer-sharing.ts";
import type { WorkspaceTasksContextValue } from "../tasks/index.ts";

export function ExplainerMentionShare({
  id,
  ctx,
  position,
  dismiss,
}: {
  readonly id: string;
  readonly ctx: WorkspaceTasksContextValue;
  readonly position: { top: number; left: number };
  readonly dismiss: () => void;
}) {
  const { access, items } = useExplainerMentions(
    ctx.session,
    ctx.workspace.id,
    id,
    ctx.canMutate && !ctx.isOffline,
  );
  const { update } = useExplainerShare(access, id, true);
  const titleId = useId();
  const name = ctx.workspace.name;
  if (!items?.[0]?.canShare || access.accountId !== ctx.currentAccountId) return null;
  return (
    <section
      role="dialog"
      aria-labelledby={titleId}
      data-slot="explainer-mention-share"
      style={position}
      className="absolute z-20 w-85 rounded-card bg-surface-popover px-4 py-3.5 text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      <h2 id={titleId} className="m-0 text-body font-semibold">
        Share it with {name}?
      </h2>
      <p className="mt-1 mb-3 text-label leading-4.5 text-fg-muted">
        Only you can open this page. Others here see "Private Explainer".
      </p>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="primary"
          onClick={() =>
            update.mutate(
              { workspaceId: ctx.workspace.id, projectId: null },
              { onSuccess: dismiss },
            )
          }
          disabled={update.isPending}
        >
          Share with {name}
        </Button>
        <Button type="button" variant="secondary" onClick={dismiss}>
          Keep private
        </Button>
      </div>
      {update.isError && (
        <p role="alert" className="mt-2 text-label leading-4.5">
          Could not share this Explainer.
        </p>
      )}
    </section>
  );
}
