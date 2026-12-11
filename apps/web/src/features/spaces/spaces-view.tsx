import { SPACE_ERROR_CODES, type AccessRequestTarget } from "@sigo/spaces/contract";
import {
  spaceErrorCode,
  spacesQueryKeys,
  useDeletedSpaces,
  useRestoreSpace,
  useSpace,
  useSpaces,
} from "@sigo/spaces/headless";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { useEffect, useState } from "react";

import { LimitNotice } from "../../ui/index.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { NewSpaceDialog } from "./new-space-dialog.tsx";
import { spaceFailureMessage } from "./space-copy.ts";
import { SpaceNoAccessRemoved, SpaceNoAccessRequest } from "./space-no-access.tsx";
import { SpaceSettingsDialog } from "./space-settings-dialog.tsx";
import { SpaceSharePopover } from "./space-share-popover.tsx";
import { SpaceSwitcher } from "./space-switcher.tsx";
import { useSpacesApi } from "./spaces-api.ts";
import {
  closeSpacesLink,
  shownSpaceId,
  SPACES_OPEN,
  spaceSettingsLink,
  spacesLink,
  type SpaceSettingsPage,
} from "./spaces-links.ts";
import {
  spacesErrorStatus,
  SpacesLoading,
  SpacesStatus,
  type SpacesStatusKind,
} from "./spaces-status.tsx";

// Spaces view over the workbench main area (decisions 0069 / 0076 / 0105): the Space top bar on the window ground and
// the inset card below it. When the currently open Space loses access (`NOT_FOUND`), the view switches to
// DeskWorkspaceNoAccess `removed` state without disclosing whether the member was removed or the Space was deleted.

export interface LinkedSpaceResource {
  readonly kind: "task" | "page" | "design";
  readonly id: string;
}

export function SpacesView({
  requested,
  settings,
  resource,
}: {
  requested: string;
  /** Space settings page open over the view, if any. */
  settings: SpaceSettingsPage | undefined;
  /** Linked Task, Page, or Design inside the requested Space, if any. */
  resource?: LinkedSpaceResource | undefined;
}) {
  const api = useSpacesApi();
  if (!api) return null;
  return (
    <SignedInSpacesView api={api} requested={requested} settings={settings} resource={resource} />
  );
}

function SignedInSpacesView({
  api,
  requested,
  settings,
  resource,
}: {
  api: NonNullable<ReturnType<typeof useSpacesApi>>;
  requested: string;
  settings: SpaceSettingsPage | undefined;
  resource: LinkedSpaceResource | undefined;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const spaces = useSpaces(api);
  const deleted = useDeletedSpaces(api);
  const restore = useRestoreSpace(api);
  const [creating, setCreating] = useState(false);
  // Tracks the Space currently open in this view so a sudden removal (`NOT_FOUND`) still knows its name,
  // while voluntary delete/leave clears it so the view moves smoothly to the next Space.
  const [tracked, setTracked] = useState<
    { readonly id: string; readonly name: string } | undefined
  >(undefined);
  const list = spaces.data ?? [];
  const currentId = shownSpaceId(requested, list);
  const current = list.find(({ id }) => id === currentId);
  const isForeignLink =
    requested !== SPACES_OPEN && spaces.isSuccess && !current && tracked?.id !== requested;

  if (current && (tracked?.id !== current.id || tracked.name !== current.name)) {
    // Only follow `current` when we have not already been watching another Space that vanished from `list`.
    const watchedStillListed = !tracked || list.some(({ id }) => id === tracked.id);
    if (watchedStillListed) {
      setTracked({ id: current.id, name: current.name });
    }
  }

  const watchedId = isForeignLink ? undefined : (tracked?.id ?? current?.id);
  const detail = useSpace(api, watchedId ?? "", { enabled: Boolean(watchedId) });

  useEffect(() => {
    if (!watchedId) return;
    // TanStack Query v5 only listens to `visibilitychange`; desktop/web window focus also refetches (ADR-0052).
    const onFocus = () => {
      void detail.refetch();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [watchedId, detail]);

  if (isForeignLink) {
    const target: AccessRequestTarget = resource
      ? { kind: resource.kind, spaceId: requested, resourceId: resource.id }
      : { kind: "space", spaceId: requested };
    return (
      <SpaceNoAccessRequest
        api={api}
        target={target}
        onAccessGranted={() => {
          void Promise.all([
            queryClient.invalidateQueries({ queryKey: spacesQueryKeys.list(api.origin) }),
            queryClient.invalidateQueries({
              queryKey: spacesQueryKeys.detail(api.origin, requested),
            }),
          ]);
        }}
      />
    );
  }

  const detailNotFound =
    detail.isError && spaceErrorCode(detail.error) === SPACE_ERROR_CODES.notFound;
  const trackedVanished =
    tracked !== undefined && spaces.isSuccess && !list.some(({ id }) => id === tracked.id);

  if (detailNotFound || trackedVanished) {
    return (
      <SpaceNoAccessRemoved
        spaceName={tracked?.name ?? detail.data?.name ?? current?.name}
        onGoToInbox={() => {
          setTracked(undefined);
          void navigate(closeSpacesLink());
        }}
      />
    );
  }

  const activeSpace = detail.data && detail.data.id === current?.id ? detail.data : current;
  const paused = spaces.fetchStatus === "paused";
  const status: SpacesStatusKind | undefined = paused
    ? "offline"
    : spaces.isError
      ? spacesErrorStatus(spaces.error, onlineManager.isOnline())
      : spaces.isSuccess && !activeSpace
        ? "noSpaces"
        : undefined;

  return (
    <div data-slot="spaces-view" className="spaces-view">
      <header data-slot="space-top-bar" className="flex h-13 items-center gap-1.5 pr-2.5 pl-3">
        {spaces.isSuccess ? (
          <SpaceSwitcher
            spaces={list}
            current={activeSpace}
            deleted={deleted.data ?? []}
            onSelect={(id) => {
              const next = list.find((item) => item.id === id);
              setTracked(next ? { id: next.id, name: next.name } : undefined);
              void navigate(spacesLink(id));
            }}
            onRestore={(id) => restore.mutate({ id })}
            onNewSpace={() => setCreating(true)}
            onOpenSettings={() => void navigate(spaceSettingsLink())}
          />
        ) : (
          // Until the list loads there is nothing to switch to, so the top bar shows a plain title instead.
          <h1 className="m-0 px-2 text-body-lg font-semibold text-fg">Spaces</h1>
        )}
        {activeSpace?.memberCount === 1 && (
          <span className="inline-flex flex-none items-center gap-1 pr-1.5 text-label text-fg-subtle">
            <Lock aria-hidden="true" className="size-3" />
            Only you
          </span>
        )}
        {restore.isError && spaceErrorCode(restore.error) !== SPACE_ERROR_CODES.limitReached && (
          <p role="alert" className="m-0 truncate text-label text-danger">
            {spaceFailureMessage(restore.error, "restore")}
          </p>
        )}
        {activeSpace && (
          <SpaceSharePopover
            key={activeSpace.id}
            api={api}
            space={activeSpace}
            onManageMembers={() => void navigate(spaceSettingsLink("members"))}
          />
        )}
      </header>
      {restore.isError && spaceErrorCode(restore.error) === SPACE_ERROR_CODES.limitReached && (
        <div className="mr-2 mb-2 ml-3">
          <LimitNotice
            kind="spaces"
            onComparePlans={() => void navigate(settingsLink("plan"))}
            onUpgrade={() => void navigate(settingsLink("plan"))}
          />
        </div>
      )}
      <section
        aria-label={activeSpace ? `${activeSpace.name} Tasks` : "Spaces"}
        className="ring-hairline mr-2 mb-2 ml-3 flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden rounded-panel bg-surface-card text-body text-fg-muted shadow-rest ring-line-hair"
      >
        {spaces.isPending && !paused && <SpacesLoading />}
        {status && (
          <SpacesStatus
            kind={status}
            retrying={spaces.isFetching}
            onRetry={() => void spaces.refetch()}
            onNewSpace={() => setCreating(true)}
          />
        )}
        {activeSpace && <p>No tasks in {activeSpace.name} yet.</p>}
      </section>
      {activeSpace && settings && (
        <SpaceSettingsDialog
          api={api}
          space={activeSpace}
          spaces={list}
          page={settings}
          onSpaceExit={() => setTracked(undefined)}
        />
      )}
      <NewSpaceDialog
        api={api}
        spaces={list}
        open={creating}
        onOpenChange={setCreating}
        onCreated={(space) => {
          setCreating(false);
          setTracked({ id: space.id, name: space.name });
          void navigate(spacesLink(space.id));
        }}
      />
    </div>
  );
}
