import type { CollabDocumentSession } from "@sigo/collab/client";
import { useEffect, useRef, type ReactNode } from "react";

import { useIsNarrowDetail } from "../tasks/use-task-detail-layout.ts";
import { useEarlierVersions } from "../workspaces/versions/use-earlier-versions.tsx";
import { useVersionsEscape } from "../workspaces/versions/use-versions-escape.ts";
import { useOpenLinkedComment, useDocumentReading } from "./document-comment-navigation.ts";
import { DocumentThreadControls } from "./document-comment-rail.tsx";
import {
  DocumentCommentsContext,
  useDocumentComments,
  type DocumentCommentScope,
} from "./document-comments.ts";
import { DocumentEditorHeader, type DocumentEditorHeaderProps } from "./document-editor-header.tsx";

interface Props extends DocumentEditorHeaderProps {
  readonly session: CollabDocumentSession | null;
  readonly roomId: string;
  readonly deleted: boolean;
  readonly children: ReactNode;
  readonly commentScope: DocumentCommentScope;
}

export function DocumentVersions({
  session,
  roomId,
  deleted,
  children,
  commentScope,
  ...header
}: Props) {
  const { document, now } = header;
  const container = useRef<HTMLDivElement>(null);
  const narrow = useIsNarrowDetail(container, undefined);
  const comments = useDocumentComments(commentScope, document.id, now, narrow);
  useOpenLinkedComment(comments);
  const enabled = !deleted && !!commentScope.accountId;
  const history = useEarlierVersions(
    roomId,
    {
      at: document.lastEditedAt ?? document.updatedAt,
      authorId: document.lastEditedBy ?? document.createdBy,
    },
    now,
  );
  useDocumentReading(
    document.id,
    commentScope.sync,
    enabled && !!session && comments.known && !history.preview,
  );
  const { setRoom } = history;
  useEffect(() => setRoom(session), [session, setRoom]);
  if (deleted && history.open) history.changeOpen(false);
  const close = () => history.changeOpen(false);
  useVersionsEscape(history.open, close);
  return (
    <section
      aria-label="Document editor"
      data-slot="document-editor"
      className="@container/doc flex min-w-0 flex-1 flex-col"
    >
      <DocumentEditorHeader
        {...header}
        comments={
          enabled
            ? {
                controls: narrow && comments.open && !history.open && (
                  <DocumentThreadControls comments={comments} />
                ),
                count: comments.count,
                open: comments.open && !history.open,
                toggle: () => {
                  if (history.open) close();
                  comments.toggle(history.open || !comments.open);
                },
              }
            : undefined
        }
        getMarkdown={!history.preview && session ? () => session.getMarkdown() : undefined}
        onOpenVersions={
          deleted ? undefined : () => (history.open ? history.showList() : history.changeOpen(true))
        }
        showVersionsButton={history.open && narrow}
      />
      <div ref={container} className="relative flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          {/* Keep the live editor subscribed while reading a snapshot. */}
          <div className={history.preview ? "hidden" : "contents"}>
            <DocumentCommentsContext value={enabled && !history.open ? comments : null}>
              {children}
            </DocumentCommentsContext>
          </div>
          {history.preview && (
            <div className="thin-scroll min-h-0 flex-1 overflow-auto px-6 pt-5">
              <div className="mx-auto max-w-185">{history.preview}</div>
            </div>
          )}
          {!deleted && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center">
              {history.card}
            </div>
          )}
        </div>
        {history.open && history.panel(narrow, close)}
      </div>
    </section>
  );
}
