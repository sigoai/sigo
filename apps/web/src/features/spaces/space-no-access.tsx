import { Lock } from "lucide-react";

import { Button } from "../../ui/index.ts";

// DeskSpaceNoAccess `removed` state (decision 0105, ADR-0052): shown when membership ends while the Space is open.
// Does not disclose whether the person was removed or the Space was deleted.

export function SpaceNoAccessRemoved({
  spaceName,
  onGoToInbox,
}: {
  spaceName: string | undefined;
  onGoToInbox: () => void;
}) {
  const title = spaceName
    ? `You no longer have access to ${spaceName}`
    : "You no longer have access";
  const mainLabel = spaceName ? `No access to ${spaceName}` : "No access";
  return (
    <div data-slot="spaces-view" className="spaces-view">
      {/* Empty top-bar spacer matching DeskSpaceNoAccess: no Space top bar once access ends. */}
      <div aria-hidden="true" className="h-13 flex-none" />
      <main
        aria-label={mainLabel}
        className="ring-hairline m-0 mr-2 mb-2 ml-3 flex min-h-0 max-w-none flex-1 items-center justify-center overflow-hidden rounded-panel bg-surface-card p-0 shadow-rest ring-line-hair"
      >
        <section
          aria-labelledby="space-no-access-title"
          className="flex w-100 max-w-full flex-col items-center gap-4 px-6 pb-18 text-center"
        >
          <span
            aria-hidden="true"
            className="grid size-12 place-items-center rounded-capsule bg-fill-regular text-fg-muted"
          >
            <Lock className="size-5.5" />
          </span>
          <h1 id="space-no-access-title" className="m-0 text-title-lg font-semibold text-fg">
            {title}
          </h1>
          <Button
            type="button"
            variant="accent"
            className="h-8.5 rounded-capsule px-4.5 font-semibold"
            onClick={onGoToInbox}
          >
            Go to Inbox
          </Button>
        </section>
      </main>
    </div>
  );
}
