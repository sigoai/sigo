import { LimitNotice } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// Plan limit notice (board LimitNotice, ADR-0046, ADR-0052, SIGO-590): covers every LimitNotice variant.

const noop = () => undefined;

function LimitNoticeGallery() {
  return (
    <div className="flex w-164 max-w-full flex-col gap-5">
      <GalleryState title="Workspaces limit (Free)" code="kind=workspaces">
        <LimitNotice kind="workspaces" onComparePlans={noop} onUpgrade={noop} />
      </GalleryState>

      <GalleryState title="Join as Member limit (Free)" code="kind=join">
        <LimitNotice kind="join" onComparePlans={noop} onUpgrade={noop} />
      </GalleryState>

      <GalleryState title="Guests are free" code="kind=guests">
        <LimitNotice kind="guests" />
      </GalleryState>

      <GalleryState title="Bots limit (Free)" code="kind=bots">
        <LimitNotice kind="bots" onComparePlans={noop} onUpgrade={noop} />
      </GalleryState>

      <GalleryState title="Pro limit (needs Max)" code="kind=needsMax">
        <LimitNotice kind="needsMax" onComparePlans={noop} onUpgrade={noop} />
      </GalleryState>

      <GalleryState title="Storage limit (Free)" code="kind=storage">
        <LimitNotice kind="storage" onComparePlans={noop} onUpgrade={noop} />
      </GalleryState>

      <GalleryState title="Version history (Free)" code="kind=history">
        <LimitNotice kind="history" onComparePlans={noop} onUpgrade={noop} />
      </GalleryState>

      <GalleryState title="Member of someone else's Workspace" code="kind=tasksMember">
        <LimitNotice kind="tasksMember" onAsk={noop} />
      </GalleryState>
    </div>
  );
}

export const limitNoticeEntries = {
  "limit-notice": { covers: [LimitNotice], render: LimitNoticeGallery },
} satisfies GalleryGroup;
