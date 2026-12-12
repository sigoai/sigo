import { resolveTaskByIdentifier } from "@sigo/tasks/client";
import { parseTaskIdentifier } from "@sigo/tasks/contract";
import {
  WORKSPACE_ERROR_CODES,
  type AccessRequestTarget,
  type WorkspaceRole,
  type WorkspaceBrowserResource,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  workspacesQueryKeys,
  useDeletedWorkspaces,
  useRestoreWorkspace,
  useWorkspace,
  useWorkspaceMembers,
  useWorkspaces,
} from "@sigo/workspaces/headless";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { useEffect, useState } from "react";

import { LimitNotice } from "../../ui/index.ts";
import { createAccountTokenProvider } from "../account/account-credential.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { eraseWorkspaceTaskStorage } from "../security/access-scopes.ts";
import { settingsLink } from "../settings/settings-links.ts";
import {
  readCachedWorkspaces,
  writeCachedWorkspaces,
  WorkspaceNewTaskButton,
  WorkspaceOfflineStatus,
  WorkspaceTabsPill,
  WorkspaceTasksCardContent,
  WorkspaceTasksSyncProvider,
} from "../tasks/index.ts";
import { NewWorkspaceDialog } from "./new-workspace-dialog.tsx";
import { workspaceFailureMessage } from "./workspace-copy.ts";
import { WorkspaceNoAccessRemoved, WorkspaceNoAccessRequest } from "./workspace-no-access.tsx";
import { WorkspaceResourceReader } from "./workspace-resource-reader.tsx";
import { WorkspaceSettingsDialog } from "./workspace-settings-dialog.tsx";
import { WorkspaceSharePopover } from "./workspace-share-popover.tsx";
import { WorkspaceSwitcher } from "./workspace-switcher.tsx";
import { useWorkspacesApi } from "./workspaces-api.ts";
import {
  closeTaskLink,
  closeWorkspacesLink,
  shownWorkspaceId,
  taskLink,
  WORKSPACES_OPEN,
  workspaceSettingsLink,
  workspacesLink,
  type WorkspaceSettingsPage,
} from "./workspaces-links.ts";
import {
  workspacesErrorStatus,
  WorkspacesLoading,
  WorkspacesStatus,
  type WorkspacesStatusKind,
} from "./workspaces-status.tsx";

// Workspaces view over the workbench main area (decisions 0069 / 0076 / 0105): the Workspace top bar on the window ground and
// the inset card below it. When the currently open Workspace loses access (`NOT_FOUND`), the view switches to
// DeskWorkspaceNoAccess `removed` state without disclosing whether the member was removed or the Workspace was deleted.

export function WorkspacesView({
  requested,
  settings,
  resource,
}: {
  requested: string;
  /** Workspace settings page open over the view, if any. */
  settings: WorkspaceSettingsPage | undefined;
  /** Linked Task, Document, or Design inside the requested Workspace, if any. */
  resource?: WorkspaceBrowserResource | undefined;
}) {
  const api = useWorkspacesApi();
  if (!api) return null;
  return (
    <SignedInWorkspacesView
      api={api}
      requested={requested}
      settings={settings}
      resource={resource}
    />
  );
}

function SignedInWorkspacesView({
  api,
  requested,
  settings,
  resource,
}: {
  api: NonNullable<ReturnType<typeof useWorkspacesApi>>;
  requested: string;
  settings: WorkspaceSettingsPage | undefined;
  resource: WorkspaceBrowserResource | undefined;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { service } = useAccountScope();
  const bridge = useDesktopBridge();
  const workspaces = useWorkspaces(api);
  const deleted = useDeletedWorkspaces(api);
  const restore = useRestoreWorkspace(api);
  const [creating, setCreating] = useState(false);
  const [foreignTaskCheckedKey, setForeignTaskCheckedKey] = useState<string | null>(null);
  const [liveRoleOverride, setLiveRoleOverride] = useState<
    { readonly workspaceId: string; readonly role: WorkspaceRole } | undefined
  >(undefined);
  // Tracks the Workspace currently open in this view so a sudden removal (`NOT_FOUND`) still knows its name,
  // while voluntary delete/leave clears it so the view moves smoothly to the next Workspace.
  const [tracked, setTracked] = useState<
    { readonly id: string; readonly name: string } | undefined
  >(undefined);
  const cachedList = readCachedWorkspaces(api.origin);
  const list = workspaces.data ?? cachedList ?? [];
  const hasCachedList = !workspaces.isSuccess && cachedList !== undefined && cachedList.length > 0;

  useEffect(() => {
    if (workspaces.isSuccess && workspaces.data) {
      writeCachedWorkspaces(api.origin, workspaces.data);
    }
  }, [api.origin, workspaces.isSuccess, workspaces.data]);

  const currentId = shownWorkspaceId(requested, list);
  const current = list.find(({ id }) => id === currentId);
  const isForeignLink =
    requested !== WORKSPACES_OPEN && workspaces.isSuccess && !current && tracked?.id !== requested;

  if (current && (tracked?.id !== current.id || tracked.name !== current.name)) {
    // Only follow `current` when we have not already been watching another Workspace that vanished from `list`.
    const watchedStillListed = !tracked || list.some(({ id }) => id === tracked.id);
    if (watchedStillListed) {
      setTracked({ id: current.id, name: current.name });
    }
  }

  const watchedId = isForeignLink ? undefined : (tracked?.id ?? current?.id);
  const detail = useWorkspace(api, watchedId ?? "", { enabled: Boolean(watchedId) });
  const membersQuery = useWorkspaceMembers(api, watchedId ?? "", { enabled: Boolean(watchedId) });

  useEffect(() => {
    if (!watchedId) return;
    // TanStack Query v5 only listens to `visibilitychange`; desktop/web window focus also refetches (ADR-0052).
    const onFocus = () => {
      void detail.refetch();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [watchedId, detail]);

  const detailNotFound =
    detail.isError && workspaceErrorCode(detail.error) === WORKSPACE_ERROR_CODES.notFound;
  const trackedVanished =
    tracked !== undefined && workspaces.isSuccess && !list.some(({ id }) => id === tracked.id);

  useEffect(() => {
    if (!isForeignLink && (detailNotFound || trackedVanished) && tracked?.id) {
      void eraseWorkspaceTaskStorage(api.origin, tracked.id);
    }
  }, [isForeignLink, detailNotFound, trackedVanished, tracked?.id, api.origin]);

  const foreignTaskKey =
    isForeignLink && resource?.kind === "task" && parseTaskIdentifier(resource.id) !== null
      ? `${requested}\n${resource.id}`
      : null;

  // Stale Workspace ID + Task link (`?workspaces=<staleId>&task=OLD-41`): resolve via D1 key aliases
  // before falling back to WorkspaceNoAccessRequest so members redirect canonically while non-members
  // still see the exact same no-access screen as a nonexistent Workspace (Decision 0124).
  useEffect(() => {
    if (!foreignTaskKey || !resource || resource.kind !== "task" || !service) return;
    let cancelled = false;
    const targetIdentifier = resource.id;

    void resolveTaskByIdentifier({
      serviceOrigin: service.origin,
      getToken: createAccountTokenProvider(service, bridge),
      identifier: targetIdentifier,
      workspaceId: requested,
    })
      .then((resolved) => {
        if (cancelled) return;
        if (resolved) {
          void navigate({
            ...taskLink(resolved.workspaceId, resolved.identifier),
            replace: true,
          });
          return;
        }
        setForeignTaskCheckedKey(foreignTaskKey);
      })
      .catch(() => {
        if (!cancelled) setForeignTaskCheckedKey(foreignTaskKey);
      });

    return () => {
      cancelled = true;
    };
  }, [bridge, foreignTaskKey, navigate, requested, resource, service]);

  if (isForeignLink) {
    if (foreignTaskKey && foreignTaskCheckedKey !== foreignTaskKey) {
      return (
        <div data-slot="workspaces-view" className="workspaces-view">
          <section className="ring-hairline mr-2 mb-2 ml-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel bg-surface-card text-body text-fg-muted shadow-rest ring-line-hair">
            <WorkspacesLoading />
          </section>
        </div>
      );
    }
    const target: AccessRequestTarget =
      resource && resource.kind !== "project"
        ? { kind: resource.kind, workspaceId: requested, resourceId: resource.id }
        : { kind: "workspace", workspaceId: requested };
    return (
      <WorkspaceNoAccessRequest
        api={api}
        target={target}
        onAccessGranted={() => {
          void Promise.all([
            queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) }),
            queryClient.invalidateQueries({
              queryKey: workspacesQueryKeys.detail(api.origin, requested),
            }),
          ]);
        }}
      />
    );
  }

  if (detailNotFound || trackedVanished) {
    return (
      <WorkspaceNoAccessRemoved
        workspaceName={tracked?.name ?? detail.data?.name ?? current?.name}
        onGoToInbox={() => {
          setTracked(undefined);
          void navigate(closeWorkspacesLink());
        }}
      />
    );
  }

  const baseWorkspace = detail.data && detail.data.id === current?.id ? detail.data : current;
  const effectiveLiveRole =
    baseWorkspace && liveRoleOverride?.workspaceId === baseWorkspace.id
      ? liveRoleOverride.role
      : undefined;
  const activeWorkspace =
    baseWorkspace && effectiveLiveRole && effectiveLiveRole !== baseWorkspace.role
      ? {
          ...baseWorkspace,
          role: effectiveLiveRole,
          canInvite:
            effectiveLiveRole === "owner" ||
            (effectiveLiveRole === "member" && baseWorkspace.membersCanInvite),
        }
      : baseWorkspace;
  const linkedReader =
    resource?.kind === "page" || resource?.kind === "project" ? resource : undefined;
  const members = membersQuery.data ?? [];
  const paused = workspaces.fetchStatus === "paused";
  const status: WorkspacesStatusKind | undefined = activeWorkspace
    ? undefined
    : paused
      ? "offline"
      : workspaces.isError
        ? workspacesErrorStatus(workspaces.error, onlineManager.isOnline())
        : workspaces.isSuccess && !activeWorkspace
          ? "noWorkspaces"
          : undefined;

  const content = (
    <div data-slot="workspaces-view" className="workspaces-view">
      <header data-slot="workspace-top-bar" className="flex h-13 items-center gap-1.5 pr-2.5 pl-3">
        {workspaces.isSuccess || hasCachedList ? (
          <WorkspaceSwitcher
            workspaces={list}
            current={activeWorkspace}
            deleted={deleted.data ?? []}
            onSelect={(id) => {
              const next = list.find((item) => item.id === id);
              setTracked(next ? { id: next.id, name: next.name } : undefined);
              void navigate(workspacesLink(id));
            }}
            onRestore={(id) => restore.mutate({ id })}
            onNewWorkspace={() => setCreating(true)}
            onOpenSettings={() => void navigate(workspaceSettingsLink())}
          />
        ) : (
          // Until the list loads there is nothing to switch to, so the top bar shows a plain title instead.
          <h1 className="m-0 px-2 text-body-lg font-semibold text-fg">Workspaces</h1>
        )}
        {activeWorkspace?.memberCount === 1 && (
          <span className="inline-flex flex-none items-center gap-1 pr-1.5 text-label text-fg-subtle">
            <Lock aria-hidden="true" className="size-3" />
            Only you
          </span>
        )}
        {activeWorkspace && (
          <WorkspaceTabsPill
            workspaceName={activeWorkspace.name}
            tab={linkedReader?.kind === "page" ? "Documents" : linkedReader ? "Project" : "Tasks"}
          />
        )}
        {restore.isError &&
          workspaceErrorCode(restore.error) !== WORKSPACE_ERROR_CODES.limitReached && (
            <p role="alert" className="m-0 truncate text-label text-danger">
              {workspaceFailureMessage(restore.error, "restore")}
            </p>
          )}
        <span className="flex-1" />
        {activeWorkspace && <WorkspaceOfflineStatus />}
        {activeWorkspace && (
          <WorkspaceSharePopover
            key={activeWorkspace.id}
            api={api}
            workspace={activeWorkspace}
            onManageMembers={() => void navigate(workspaceSettingsLink("members"))}
          />
        )}
        {activeWorkspace && !linkedReader && <WorkspaceNewTaskButton />}
      </header>
      {restore.isError &&
        workspaceErrorCode(restore.error) === WORKSPACE_ERROR_CODES.limitReached && (
          <div className="mr-2 mb-2 ml-3">
            <LimitNotice
              kind="workspaces"
              onComparePlans={() => void navigate(settingsLink("plan"))}
              onUpgrade={() => void navigate(settingsLink("plan"))}
            />
          </div>
        )}
      <section
        aria-label={
          activeWorkspace
            ? `${activeWorkspace.name} ${linkedReader?.kind === "page" ? "Documents" : linkedReader ? "Project" : "Tasks"}`
            : "Workspaces"
        }
        className="ring-hairline mr-2 mb-2 ml-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel bg-surface-card text-body text-fg-muted shadow-rest ring-line-hair"
      >
        {workspaces.isPending && !paused && !activeWorkspace && <WorkspacesLoading />}
        {status && (
          <WorkspacesStatus
            kind={status}
            retrying={workspaces.isFetching}
            onRetry={() => void workspaces.refetch()}
            onNewWorkspace={() => setCreating(true)}
          />
        )}
        {activeWorkspace && linkedReader && service && (
          <WorkspaceResourceReader
            key={`${activeWorkspace.id}:${linkedReader.kind}:${linkedReader.id}`}
            workspaceId={activeWorkspace.id}
            kind={linkedReader.kind === "page" ? "page" : "project"}
            id={linkedReader.id}
            service={service}
            members={membersQuery.data}
            onBack={() => void navigate(workspacesLink(activeWorkspace.id))}
          />
        )}
        {activeWorkspace && !linkedReader && (
          <WorkspaceTasksCardContent
            key={activeWorkspace.id}
            selectedTaskKey={resource?.kind === "task" ? resource.id : undefined}
            onOpenTask={(taskKey) => void navigate(taskLink(activeWorkspace.id, taskKey))}
            onCloseTask={() => void navigate(closeTaskLink())}
            onCanonicalizeTask={(workspaceId, taskKey) =>
              void navigate({ ...taskLink(workspaceId, taskKey), replace: true })
            }
          />
        )}
      </section>
      {activeWorkspace && settings && (
        <WorkspaceSettingsDialog
          api={api}
          workspace={activeWorkspace}
          workspaces={list}
          page={settings}
          onWorkspaceExit={() => {
            void eraseWorkspaceTaskStorage(api.origin, activeWorkspace.id);
            setTracked(undefined);
          }}
        />
      )}
      <NewWorkspaceDialog
        api={api}
        workspaces={list}
        open={creating}
        onOpenChange={setCreating}
        onCreated={(workspace) => {
          setCreating(false);
          setTracked({ id: workspace.id, name: workspace.name });
          void navigate(workspacesLink(workspace.id));
        }}
      />
    </div>
  );

  return (
    <WorkspaceTasksSyncProvider
      workspace={activeWorkspace}
      members={members}
      onRoleChanged={(nextRole) => {
        if (!activeWorkspace) return;
        setLiveRoleOverride({ workspaceId: activeWorkspace.id, role: nextRole });
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
        void queryClient.invalidateQueries({
          queryKey: workspacesQueryKeys.detail(api.origin, activeWorkspace.id),
        });
      }}
      onAccessRevoked={() => {
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
        if (activeWorkspace) {
          void queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.detail(api.origin, activeWorkspace.id),
          });
        }
      }}
    >
      {content}
    </WorkspaceTasksSyncProvider>
  );
}
