import { createCollabExtensions, type CollabRevisionDetail } from "@sigo/collab/schema";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { EditorContent, useEditor } from "@tiptap/react";

import { Button, NoticeButton, NoticeCard } from "../../../ui/index.ts";
import { withCollabBlockViews } from "../../documents/collab-block-views.tsx";
import { previewContent, previewDecorations } from "./version-decorations.ts";
import { versionAuthors, versionTime } from "./version-labels.ts";

interface Access {
  readonly serviceOrigin: string;
  readonly getToken: () => Promise<string>;
}

function Snapshot({
  revision,
  previous,
  serviceOrigin,
  getToken,
}: Access & {
  readonly revision: CollabRevisionDetail;
  readonly previous: CollabRevisionDetail | undefined;
}) {
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    content: previewContent(revision),
    extensions: withCollabBlockViews(createCollabExtensions(), { serviceOrigin, getToken }),
    editorProps: {
      decorations: previewDecorations(previous),
      attributes: { role: "document", "aria-label": "Version preview" },
    },
  });
  return (
    <EditorContent
      className="sigo-collab-editor pb-32 [&_.ProseMirror>p]:[contain-intrinsic-height:auto_--spacing(6)] [&_.ProseMirror>p]:[content-visibility:auto]"
      editor={editor}
    />
  );
}

export function VersionPreview({
  revision,
  previous,
  failed,
  retry,
  back,
  ...access
}: Access & {
  readonly revision: CollabRevisionDetail | undefined;
  readonly previous: CollabRevisionDetail | undefined;
  readonly failed: boolean;
  readonly retry: () => void;
  readonly back: () => void;
}) {
  if (revision)
    return <Snapshot key={previous?.id} {...access} revision={revision} previous={previous} />;
  if (!failed) return <p role="status">Loading version...</p>;
  return (
    <div role="alert">
      This version did not load. Nothing is lost.
      <Button type="button" onClick={retry}>
        Retry
      </Button>
      <Button type="button" onClick={back}>
        Back to now
      </Button>
    </div>
  );
}

export function VersionCard({
  version,
  now,
  members,
  canMutate,
  blocked,
  pending,
  error,
  notice,
  dismiss,
  undo,
  restore,
  retry,
  retrySync,
  back,
}: {
  readonly version: CollabRevisionDetail | undefined;
  readonly now: number;
  readonly members: readonly WorkspaceMember[];
  readonly canMutate: boolean;
  readonly blocked: string | null;
  readonly pending: boolean;
  readonly error: string | null;
  readonly notice: { message: string; undoId: string | null } | null;
  readonly dismiss: () => void;
  readonly undo: (id: string) => void;
  readonly restore: () => void;
  readonly retry: (() => void) | undefined;
  readonly retrySync: (() => void) | undefined;
  readonly back: () => void;
}) {
  const undoId = notice?.undoId;
  if (notice || (error && !version))
    return (
      <NoticeCard
        role={error ? "alert" : "status"}
        className="pointer-events-auto"
        text={error ?? notice?.message}
        detail={blocked ?? undefined}
        onClose={dismiss}
      >
        {canMutate && undoId && (
          <NoticeButton disabled={!!blocked || pending} onClick={() => undo(undoId)}>
            Undo
          </NoticeButton>
        )}
        {canMutate && retry && (
          <NoticeButton disabled={!!blocked || pending} onClick={retry}>
            Retry
          </NoticeButton>
        )}
      </NoticeCard>
    );
  if (!version) return null;
  const authors = versionAuthors(version.editors, members).full;
  return (
    <section
      aria-label="Selected version"
      className="pointer-events-auto mx-3 flex w-full max-w-170 flex-col gap-2 rounded-panel bg-surface-popover p-4 text-body leading-5 text-fg-on-popover shadow-composer-focus"
    >
      <div>
        <div className="font-semibold">
          This is how it was {versionTime(version.createdAt, now).long}
        </div>
        <div className="text-fg-muted">
          {authors && `${authors} ${version.cause === "restore" ? "restored" : "edited"} it. `}
          {!canMutate
            ? "Guests can look at versions, members can restore them."
            : (blocked ?? "Restoring keeps the versions after it.")}
        </div>
        {error && <div role="alert">{error}</div>}
      </div>
      <div className="flex flex-wrap gap-2">
        {canMutate && blocked && retrySync && (
          <Button type="button" onClick={retrySync}>
            Try again
          </Button>
        )}
        {canMutate && (
          <Button
            type="button"
            variant="primary"
            disabled={!!blocked || pending}
            onClick={retry ?? restore}
          >
            {pending ? "Restoring\u2026" : retry ? "Retry" : "Restore this version"}
          </Button>
        )}
        <Button type="button" disabled={pending} onClick={back}>
          Back to now
        </Button>
      </div>
    </section>
  );
}
