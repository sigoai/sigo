import { captureAnchor } from "@sigo/explainers/client";
import type { SelectionPage, SharedExplainerVersion } from "@sigo/explainers/contract";
import { useState } from "react";

import { ExplainerCommentComposer, ExplainerCommentThreads } from "./explainer-comments.tsx";
import { ExplainerContentFrame, type ExplainerFrameSelection } from "./explainer-content-frame.tsx";
import { DiscussionRailShell, SelectionOverlay } from "./explainer-discussion.tsx";
import { locateExplainerComments, type useExplainerComments } from "./use-explainer-comments.ts";

export function WorkspaceExplainerDiscussion({
  page,
  searchMatch,
  comments,
  workspaceName,
  railOpen,
  closeRail,
}: {
  page: SharedExplainerVersion;
  searchMatch: string | undefined;
  comments: ReturnType<typeof useExplainerComments>;
  workspaceName: string;
  railOpen: boolean;
  closeRail: () => void;
}) {
  const [frame, setFrame] = useState<{ version: number; page: SelectionPage }>();
  const [selection, setSelection] = useState<ExplainerFrameSelection>();
  const active = selection?.version === page.version ? selection : undefined;
  const model = frame?.version === page.version ? frame.page : undefined;
  const anchor = active && model ? captureAnchor(model, active.location) : undefined;
  const marks = locateExplainerComments(comments.items, model, page.version);
  const rect = comments.draft?.rect ?? active?.rect;
  return (
    <div className="flex min-h-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <ExplainerContentFrame
          html={page.html}
          version={page.version}
          searchMatch={searchMatch}
          marks={marks ? [...marks.values()] : []}
          onPage={setFrame}
          onSelection={setSelection}
          onMove={(rect) => {
            setSelection((value) => value && { ...value, rect });
            comments.move(rect);
          }}
        />
        {rect && ((comments.authorized && anchor) || comments.draft) && (
          <SelectionOverlay
            rect={rect}
            composing={Boolean(comments.draft)}
            comment={() => {
              if (anchor) comments.start(anchor, rect);
            }}
            copy={() => {
              if (anchor) void navigator.clipboard.writeText(anchor.quote).catch(() => undefined);
            }}
            dismiss={() => {
              setSelection(undefined);
              comments.dismiss();
            }}
          >
            <ExplainerCommentComposer
              key={comments.draft?.id}
              workspaceName={workspaceName}
              onSubmit={(text) => comments.create(text, () => setSelection(undefined))}
              pending={comments.mutation.isPending}
              failed={comments.mutation.isError}
            />
          </SelectionOverlay>
        )}
      </div>
      {railOpen && comments.authorized && (
        <DiscussionRailShell title="Comments" close={closeRail}>
          <ExplainerCommentThreads
            workspaceName={workspaceName}
            comments={comments}
            marks={marks}
            version={page.version}
          />
        </DiscussionRailShell>
      )}
    </div>
  );
}
