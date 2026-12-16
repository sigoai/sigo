import { PRIVATE_EXPLAINER_LABEL } from "@sigo/collab/schema";
import { FileText, LockKeyhole } from "lucide-react";
import { useId, useState } from "react";

import { ExplainerThumbnail } from "../explainers/explainer-discovery.tsx";
import { useExplainerMentions } from "../explainers/use-explainer-mentions.ts";
import { useOptionalWorkspaceTasksSession } from "../tasks/index.ts";
import { useOptionalCollabMentionNavigation } from "./collab-mention-context.tsx";

function PrivateExplainerChip() {
  return (
    <span className="sigo-mention-chip text-fg-muted">
      <LockKeyhole className="size-3 flex-none" aria-hidden="true" />
      {PRIVATE_EXPLAINER_LABEL}
    </span>
  );
}

export function ExplainerMentionChip({ targetId }: { readonly targetId: string }) {
  const ctx = useOptionalWorkspaceTasksSession();
  return ctx ? (
    <LiveExplainerMentionChip targetId={targetId} ctx={ctx} />
  ) : (
    <PrivateExplainerChip />
  );
}

function LiveExplainerMentionChip({
  targetId,
  ctx,
}: {
  readonly targetId: string;
  readonly ctx: NonNullable<ReturnType<typeof useOptionalWorkspaceTasksSession>>;
}) {
  const navigation = useOptionalCollabMentionNavigation();
  const { access, items } = useExplainerMentions(
    ctx.session,
    ctx.workspace.id,
    targetId,
    !ctx.isOffline && ctx.currentAccountId !== null,
  );
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const previewId = useId();
  const item = items?.[0];
  if (!item || !navigation?.openExplainer || access.accountId !== ctx.currentAccountId)
    return <PrivateExplainerChip />;

  const preview = hovered || focused;
  return (
    <span
      className="relative inline-block"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        className="sigo-mention-chip"
        aria-describedby={preview ? previewId : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !preview) return;
          event.stopPropagation();
          setHovered(false);
          setFocused(false);
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          navigation.openExplainer?.(item.id, item.entryId);
        }}
      >
        <FileText className="size-3 flex-none text-fg-muted" aria-hidden="true" />
        {item.title}
      </button>
      {preview && (
        <span
          role="tooltip"
          id={previewId}
          className="absolute top-full left-0 z-20 flex w-85 flex-col gap-2 rounded-card bg-surface-popover p-2 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
        >
          <ExplainerThumbnail
            access={access}
            item={{ ...item, id: item.entryId ?? item.id }}
            workspaceId={item.entryId ? ctx.workspace.id : undefined}
          />
          <span className="font-semibold">{item.title}</span>
          <span className="text-caption text-fg-muted">
            {item.authorName}
            {item.formerMember ? ", former member" : ""} / v{item.version}
          </span>
        </span>
      )}
    </span>
  );
}
