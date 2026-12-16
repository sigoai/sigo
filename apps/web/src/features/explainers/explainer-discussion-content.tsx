import type { ExplainerVersion } from "@sigo/explainers/contract";
import { useState } from "react";

import { Button, Tabs, TabsList, TabsTrigger } from "../../ui/index.ts";
import { ExplainerCommentComposer, ExplainerCommentThreads } from "./explainer-comments.tsx";
import { ExplainerContentFrame } from "./explainer-content-frame.tsx";
import {
  ComputerPicker,
  DiscussionRailShell,
  FollowUpThreads,
  FollowUpComposer,
  SelectionOverlay,
} from "./explainer-discussion.tsx";
import {
  locateExplainerComments,
  type ExplainerCommentAudience,
  type useExplainerComments,
} from "./use-explainer-comments.ts";
import type { useExplainerDiscussion } from "./use-explainer-discussion.ts";

export function ExplainerDiscussionContent({
  displayed,
  discussion,
  comments,
  audience,
  inactive,
  searchMatch,
  openVersion,
  onFrameEscape,
}: {
  displayed: ExplainerVersion;
  inactive: boolean;
  openVersion: (version: number) => void;
  searchMatch?: string | undefined;
  onFrameEscape?: (() => void) | undefined;
  discussion: ReturnType<typeof useExplainerDiscussion>;
  comments: ReturnType<typeof useExplainerComments>;
  audience: ExplainerCommentAudience | undefined;
}) {
  const workspaceName = audience?.name;
  const [selected, setSelected] = useState("Follow-ups");
  const [lastFocused, setLastFocused] = useState(discussion.focusedFollowUpId);
  if (discussion.focusedFollowUpId !== lastFocused) {
    setLastFocused(discussion.focusedFollowUpId);
    if (discussion.focusedFollowUpId && selected !== "Follow-ups") setSelected("Follow-ups");
  }
  const shared = Boolean(comments.authorized && workspaceName);
  const active = shared ? selected : "Follow-ups";
  const commentMarks = locateExplainerComments(comments.items, discussion.model, displayed.version);
  const rect = comments.draft?.rect ?? discussion.rect;
  const tabs = shared ? (
    <TabsList aria-label="Discussion" size="sm">
      <TabsTrigger value="Follow-ups">Follow-ups {discussion.items.length}</TabsTrigger>
      <TabsTrigger value="Comments">Comments {comments.items.length}</TabsTrigger>
    </TabsList>
  ) : undefined;

  function dismiss() {
    discussion.dismiss();
    comments.dismiss();
  }

  return (
    <Tabs
      value={active}
      onValueChange={setSelected}
      className={
        inactive ? "hidden" : "min-h-0 flex-1 gap-0 data-[orientation=horizontal]:flex-row"
      }
    >
      <div className={inactive ? "hidden" : "relative flex min-h-0 min-w-0 flex-1"}>
        <ExplainerContentFrame
          html={displayed.html}
          version={displayed.version}
          inactive={inactive}
          searchMatch={searchMatch}
          onEscape={onFrameEscape}
          {...discussion.frame}
          onMove={(rect) => {
            discussion.frame.onMove(rect);
            comments.move(rect);
          }}
          marks={[...(discussion.locations ?? []), ...(commentMarks?.values() ?? [])]}
        />
        {rect && (discussion.anchor || comments.draft) && (
          <SelectionOverlay
            rect={rect}
            composing={Boolean(discussion.activeDraft || comments.draft)}
            ask={discussion.startAsk}
            {...(shared && {
              comment: () => {
                if (discussion.anchor) comments.start(discussion.anchor, rect);
              },
            })}
            dismiss={dismiss}
            copy={() => {
              if (discussion.anchor)
                void navigator.clipboard.writeText(discussion.anchor.quote).catch(() => undefined);
            }}
          >
            {comments.draft && workspaceName ? (
              <ExplainerCommentComposer
                key={comments.draft.id}
                workspaceName={workspaceName}
                onSubmit={(text) => comments.create(text, discussion.dismiss)}
                pending={comments.mutation.isPending}
                failed={comments.mutation.isError}
              />
            ) : (
              <FollowUpComposer
                computers={discussion.directory}
                computer={discussion.target}
                choose={discussion.choose}
                trust={discussion.trust}
                expectedResponder={discussion.expectedResponder}
                originalBusy={discussion.originalBusy}
                isOriginTarget={discussion.isOriginTarget}
                originEnvironmentId={discussion.originEnvironmentId}
                originAgent={discussion.originAgent}
                pending={discussion.mutation.isPending}
                error={discussion.mutation.isError}
                errorMessage={
                  discussion.mutation.error instanceof Error
                    ? discussion.mutation.error.message
                    : undefined
                }
                send={discussion.send}
              />
            )}
          </SelectionOverlay>
        )}
      </div>
      {discussion.open && (
        <DiscussionRailShell title={active} tabs={tabs} close={discussion.close}>
          {discussion.activeCommentDraft && audience && (
            <div className="my-2">
              <FollowUpComposer
                key={discussion.activeCommentDraft.followUpId}
                computers={discussion.directory}
                computer={discussion.target}
                choose={discussion.choose}
                trust={discussion.trust}
                expectedResponder={discussion.expectedResponder}
                originalBusy={discussion.originalBusy}
                isOriginTarget={discussion.isOriginTarget}
                originEnvironmentId={discussion.originEnvironmentId}
                originAgent={discussion.originAgent}
                initialQuestion={discussion.activeCommentDraft.initialQuestion}
                commentQuotes={discussion.activeCommentDraft.commentQuotes}
                availableComments={comments.items}
                onToggleComment={(thread) => discussion.toggleCommentInDraft(thread, audience)}
                onCancel={discussion.dismiss}
                pending={discussion.mutation.isPending}
                error={discussion.mutation.isError}
                errorMessage={
                  discussion.mutation.error instanceof Error
                    ? discussion.mutation.error.message
                    : undefined
                }
                send={(question) => discussion.send(question, () => setSelected("Follow-ups"))}
              />
            </div>
          )}
          {active === "Comments" && workspaceName && audience ? (
            <ExplainerCommentThreads
              workspaceName={workspaceName}
              comments={comments}
              marks={commentMarks}
              version={displayed.version}
              onAskAgent={(threads) => discussion.startAskAboutComments(threads, audience)}
            />
          ) : (
            <FollowUpThreads
              items={discussion.items}
              computers={discussion.directory}
              marks={discussion.marks}
              focusedFollowUpId={discussion.focusedFollowUpId}
              originAgent={discussion.originAgent}
              openVersion={openVersion}
              onReply={discussion.replyTo}
              canReply={discussion.canReplyTo}
              onPostToComment={discussion.postToComment}
              postCommentPending={discussion.postCommentPending}
              withdraw={(item) => discussion.mutation.mutate({ kind: "withdraw", item })}
              failed={
                discussion.failed ||
                discussion.postCommentError ||
                (!discussion.activeDraft &&
                  !discussion.activeCommentDraft &&
                  discussion.mutation.isError)
              }
              errorMessage={
                !discussion.activeDraft &&
                !discussion.activeCommentDraft &&
                discussion.mutation.error instanceof Error
                  ? discussion.mutation.error.message
                  : undefined
              }
              pending={discussion.pending || discussion.mutation.isPending}
              renderRetarget={(item) =>
                discussion.retargeting?.followUpId === item.followUpId ? (
                  <div className="flex w-full flex-wrap items-center gap-1">
                    <ComputerPicker
                      computers={discussion.directory.filter(
                        ({ id }) => item.status === "failed" || id !== item.environmentId,
                      )}
                      selected={discussion.target?.id ?? ""}
                      onSelect={discussion.choose}
                    />
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      onClick={discussion.retarget}
                      disabled={discussion.trust !== "trusted" || discussion.mutation.isPending}
                    >
                      {item.status === "failed" ? "Send" : "Change"}
                    </Button>
                    <Button
                      type="button"
                      size="small"
                      variant="ghost"
                      onClick={discussion.cancelRetarget}
                    >
                      Cancel
                    </Button>
                    {discussion.target && discussion.trust === "untrusted" && (
                      <p role="status" className="m-0">
                        This device is not trusted by {discussion.target.name}.
                      </p>
                    )}
                  </div>
                ) : (
                  <Button
                    type="button"
                    size="small"
                    variant="ghost"
                    onClick={() => discussion.startRetarget(item)}
                    disabled={discussion.mutation.isPending}
                  >
                    {item.status === "failed" ? "Try again" : "Change computer"}
                  </Button>
                )
              }
            />
          )}
        </DiscussionRailShell>
      )}
    </Tabs>
  );
}
