import type { ExplainerVersion } from "@sigo/explainers/contract";

import { Button } from "../../ui/index.ts";
import { ExplainerContentFrame } from "./explainer-content-frame.tsx";
import {
  ComputerPicker,
  DiscussionRail,
  FollowUpComposer,
  SelectionOverlay,
} from "./explainer-discussion.tsx";
import type { useExplainerDiscussion } from "./use-explainer-discussion.ts";

export function ExplainerDiscussionContent({
  displayed,
  discussion,
  inactive,
  searchMatch,
}: {
  displayed: ExplainerVersion;
  inactive: boolean;
  searchMatch?: string | undefined;
  discussion: ReturnType<typeof useExplainerDiscussion>;
}) {
  return (
    <div className={inactive ? "hidden" : "flex min-h-0 flex-1"}>
      <div className={inactive ? "hidden" : "relative flex min-h-0 min-w-0 flex-1"}>
        <ExplainerContentFrame
          html={displayed.html}
          version={displayed.version}
          inactive={inactive}
          searchMatch={searchMatch}
          {...discussion.frame}
          {...(discussion.locations && { marks: discussion.locations })}
        />
        {discussion.rect && discussion.anchor && (
          <SelectionOverlay
            rect={discussion.rect}
            composing={Boolean(discussion.activeDraft)}
            ask={discussion.startAsk}
            dismiss={discussion.dismiss}
            copy={() => {
              if (discussion.anchor)
                void navigator.clipboard.writeText(discussion.anchor.quote).catch(() => undefined);
            }}
          >
            <FollowUpComposer
              computers={discussion.directory}
              computer={discussion.target}
              choose={discussion.choose}
              trust={discussion.trust}
              pending={discussion.mutation.isPending}
              error={discussion.mutation.isError}
              send={discussion.send}
            />
          </SelectionOverlay>
        )}
      </div>
      {discussion.open && (
        <DiscussionRail
          items={discussion.items}
          computers={discussion.directory}
          marks={discussion.marks}
          close={discussion.close}
          withdraw={(item) => discussion.mutation.mutate({ kind: "withdraw", item })}
          failed={discussion.failed || (!discussion.activeDraft && discussion.mutation.isError)}
          pending={discussion.pending || discussion.mutation.isPending}
          renderRetarget={(item) =>
            discussion.retargeting?.followUpId === item.followUpId ? (
              <div className="flex w-full flex-wrap items-center gap-1">
                <ComputerPicker
                  computers={discussion.directory.filter(({ id }) => id !== item.environmentId)}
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
                  Change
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
                Change computer
              </Button>
            )
          }
        />
      )}
    </div>
  );
}
