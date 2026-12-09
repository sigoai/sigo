import {
  spaceErrorCode,
  useDeletedSpaces,
  useRestoreSpace,
  useSpaces,
} from "@sigo/spaces/headless";
import { useNavigate } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { useState } from "react";

import { Button, Skeleton } from "../../ui/index.ts";
import { NewSpaceDialog } from "./new-space-dialog.tsx";
import { SpaceSettingsDialog } from "./space-settings-dialog.tsx";
import { SpaceSwitcher } from "./space-switcher.tsx";
import { useSpacesApi } from "./spaces-api.ts";
import {
  shownSpaceId,
  spaceSettingsLink,
  spacesLink,
  type SpaceSettingsPage,
} from "./spaces-links.ts";

// Spaces view over the workbench main area (decisions 0069 / 0076): the Space top bar on the window ground and the inset
// card below it. This first slice shows the switcher and an empty Task list; tabs, members, and Tasks come later.

const RESTORE_FAILURES: Record<string, string> = {
  RESTORE_EXPIRED: "The restore window for this Space has ended.",
  SPACE_LIMIT_REACHED: "You already have 100 Spaces. Delete one before restoring another.",
  ENTITLEMENT_REQUIRED: "Restoring Spaces needs a subscription on this Service.",
  NOT_FOUND: "This Space no longer exists.",
};

function restoreFailure(error: unknown): string {
  const code = spaceErrorCode(error);
  return (code && RESTORE_FAILURES[code]) ?? "Could not restore the Space. Try again.";
}

export function SpacesView({
  requested,
  settings,
}: {
  requested: string;
  /** Space settings page open over the view, if any. */
  settings: SpaceSettingsPage | undefined;
}) {
  const api = useSpacesApi();
  if (!api) return null;
  return <SignedInSpacesView api={api} requested={requested} settings={settings} />;
}

function SignedInSpacesView({
  api,
  requested,
  settings,
}: {
  api: NonNullable<ReturnType<typeof useSpacesApi>>;
  requested: string;
  settings: SpaceSettingsPage | undefined;
}) {
  const navigate = useNavigate();
  const spaces = useSpaces(api);
  const deleted = useDeletedSpaces(api);
  const restore = useRestoreSpace(api);
  const [creating, setCreating] = useState(false);
  const list = spaces.data ?? [];
  const currentId = shownSpaceId(requested, list);
  const current = list.find(({ id }) => id === currentId);
  return (
    <div data-slot="spaces-view" className="spaces-view">
      <header data-slot="space-top-bar" className="flex h-13 items-center gap-1.5 pr-2.5 pl-3">
        <SpaceSwitcher
          spaces={list}
          current={current}
          deleted={deleted.data ?? []}
          onSelect={(id) => void navigate(spacesLink(id))}
          onRestore={(id) => restore.mutate({ id })}
          onNewSpace={() => setCreating(true)}
          onOpenSettings={() => void navigate(spaceSettingsLink())}
        />
        {current?.memberCount === 1 && (
          <span className="inline-flex flex-none items-center gap-1 pr-1.5 text-label text-fg-subtle">
            <Lock aria-hidden="true" className="size-3" />
            Only you
          </span>
        )}
        {restore.isError && (
          <p role="alert" className="m-0 truncate text-label text-danger">
            {restoreFailure(restore.error)}
          </p>
        )}
      </header>
      <section
        aria-label={current ? `${current.name} Tasks` : "Spaces"}
        className="ring-hairline mr-2 mb-2 ml-3 flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden rounded-panel bg-surface-card text-body text-fg-muted shadow-rest ring-line-hair"
      >
        {spaces.isPending && <Skeleton className="h-4 w-48" />}
        {spaces.isError && (
          <>
            <p role="alert">Could not load your Spaces.</p>
            <Button type="button" onClick={() => void spaces.refetch()}>
              Retry
            </Button>
          </>
        )}
        {spaces.isSuccess && !current && (
          <>
            <p>Spaces hold the Tasks you share with people.</p>
            <Button type="button" variant="accent" onClick={() => setCreating(true)}>
              New Space…
            </Button>
          </>
        )}
        {current && <p>No tasks in {current.name} yet.</p>}
      </section>
      {current && settings && (
        <SpaceSettingsDialog api={api} space={current} spaces={list} page={settings} />
      )}
      <NewSpaceDialog
        api={api}
        spaces={list}
        open={creating}
        onOpenChange={setCreating}
        onCreated={(space) => {
          setCreating(false);
          void navigate(spacesLink(space.id));
        }}
      />
    </div>
  );
}
