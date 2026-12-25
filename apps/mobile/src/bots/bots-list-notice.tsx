// What the Bots list and the iPad sidebar section show while no Bot is known and the list is not confirmed empty.
import type { BotListStatus } from "@sigo/bots/headless";

import { DegradedNotice, ListEmpty, SkeletonList } from "../ui/index.ts";

export function BotsListNotice({
  status,
  onRetry,
  compact = false,
}: {
  readonly status: Exclude<BotListStatus, "ready">;
  readonly onRetry: () => void;
  /** Rows of the iPad sidebar section. */
  readonly compact?: boolean;
}) {
  if (status === "loading")
    return (
      <SkeletonList
        testID="bots-loading"
        accessibilityLabel="Loading Bots"
        count={compact ? 1 : 3}
        className="gap-2"
        itemClassName={compact ? "h-[34px] w-full rounded-lg" : "h-[76px] w-full rounded-card"}
      />
    );
  if (status === "locked")
    return <ListEmpty testID="bots-locked" text="Open a computer to see its Bots" />;
  return (
    <DegradedNotice testID="bots-failed" message="Could not load your Bots" onRetry={onRetry} />
  );
}
