import {
  WORKSPACE_ERROR_CODES,
  type AccessRequestTarget,
  type WorkspaceRole,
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
import { useEffect, useState } from "react";

import { LimitNotice } from "../../ui/index.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { WorkspaceNewDocumentButton } from "../documents/index.ts";
import { useExplainerAccess } from "../explainers/explainer-availability.ts";
import { WorkspaceExplainerView } from "../explainers/workspace-explainer-view.tsx";
import { eraseWorkspaceTaskStorage } from "../security/access-scopes.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { useRestoredFallback } from "../shell/restore-location.ts";
import {
  WorkspaceNewTaskButton,
  WorkspaceOfflineStatus,
  WorkspaceTabsPill,
  WorkspaceTasksCardContent,
} from "../tasks/index.ts";
import { useKnownMembers } from "./known-members.ts";
import { LinkedWorkspaceDocuments } from "./linked-workspace-documents.tsx";
import { NewWorkspaceDialog } from "./new-workspace-dialog.tsx";
import {
  WorkspaceNewProjectButton,
  WorkspaceProjectContent,
} from "./projects/workspace-project-content.tsx";
import { useKnownWorkspaces } from "./use-known-workspaces.ts";
import { useWorkspacesForeignLinks } from "./use-workspaces-foreign-links.ts";
import { workspaceFailureMessage } from "./workspace-copy.ts";
import { useVerificationAccess, VerificationNotice } from "./workspace-lark-verification.tsx";
import { WorkspaceNoAccessRemoved, WorkspaceNoAccessRequest } from "./workspace-no-access.tsx";
import { RecoveryButton, RecoveryGate } from "./workspace-recovery.tsx";
import { WorkspaceSettingsDialog } from "./workspace-settings-dialog.tsx";
import { WorkspaceSharePopover } from "./workspace-share-popover.tsx";
import { WorkspaceSwitcher, OnlyYou } from "./workspace-switcher.tsx";
import { workspaceTaskViewLink } from "./workspace-task-links.ts";
import { WorkspaceWaiting } from "./workspace-waiting.tsx";
import { useWorkspacesApi } from "./workspaces-api.ts";
import {
  WorkspacesForeignLoading,
  WorkspacesForeignProjectError,
} from "./workspaces-foreign-state.tsx";
import {
  closeTaskLink,
  closeWorkspacesLink,
  documentLink,
  shownWorkspaceId,
  projectLink,
  taskLink,
  WORKSPACES_OPEN,
  workspaceSettingsLink,
  workspacesLink,
  workspaceTabLink,
  type WorkspaceSettingsPage,
  type LinkedWorkspaceResource,
} from "./workspaces-links.ts";
import {
  applyWorkspaceRoleOverride,
  resolveWorkspacesViewStatus,
  WorkspacesLoading,
  WorkspacesStatus,
} from "./workspaces-status.tsx";
import { WorkspacesTasksSyncGate } from "./workspaces-tasks-sync-gate.tsx";

// Workspaces view over the workbench main area (decisions 0069 / 0076 / 0105): the Workspace top bar on the window ground and
// the inset card below it. When the currently open Workspace loses access (`NOT_FOUND`), the view switches to
// DeskWorkspaceNoAccess `removed` state without disclosing whether the member was removed or the Workspace was deleted.

interface WorkspacesViewProps {
  readonly requested: string;
  readonly settings: WorkspaceSettingsPage | undefined;
  readonly resource?: LinkedWorkspaceResource | undefined;
  readonly tab?: "projects" | "documents" | "explainers" | undefined;
  readonly sharedExplainer?: string | undefined;
  readonly taskLabel?: string | undefined;
  readonly taskStatus?: string | undefined;
  readonly taskView?: string | undefined;
}

export function WorkspacesView(props: WorkspacesViewProps) {
  const api = useWorkspacesApi();
  return api ? <SignedInWorkspacesView api={api} {...props} /> : null;
}

function SignedInWorkspacesView({
  api,
  requested,
  settings,
  resource,
  tab,
  sharedExplainer,
  ...taskSearch
}: WorkspacesViewProps & { readonly api: NonNullable<ReturnType<typeof useWorkspacesApi>> }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { service } = useAccountScope();
  const explainers = useExplainerAccess();
  const workspaces = useWorkspaces(api);
  const deleted = useDeletedWorkspaces(api);
  const restore = useRestoreWorkspace(api);
  const [creating, setCreating] = useState(false);
  const [newProjectWorkspace, setNewProjectWorkspace] = useState<string | null>(null);
  const [liveRoleOverride, setLiveRoleOverride] = useState<
    { readonly workspaceId: string; readonly role: WorkspaceRole } | undefined
  >(undefined);
  // Tracks the Workspace currently open in this view so a sudden removal (`NOT_FOUND`) still knows its name,
  // while voluntary delete/leave clears it so the view moves smoothly to the next Workspace.
  const [tracked, setTracked] = useState<
    { readonly id: string; readonly name: string } | undefined
  >(undefined);
  const { list, hasCachedList } = useKnownWorkspaces(api, workspaces);

  const currentId = shownWorkspaceId(requested, list);
  const current = list.find(({ id }) => id === currentId);
  const verification = useVerificationAccess();
  const access = verification.data?.find(
    (item) => item.id === (requested === WORKSPACES_OPEN ? currentId : requested),
  );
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

  const members = useKnownMembers(api, watchedId, membersQuery);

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
    detail.isError &&
    (workspaceErrorCode(detail.error) === WORKSPACE_ERROR_CODES.notFound ||
      workspaceErrorCode(detail.error) === WORKSPACE_ERROR_CODES.memberPaused);
  const trackedVanished =
    tracked !== undefined && workspaces.isSuccess && !list.some(({ id }) => id === tracked.id);

  useEffect(() => {
    if (!isForeignLink && (detailNotFound || trackedVanished) && tracked?.id) {
      void eraseWorkspaceTaskStorage(api.origin, tracked.id);
    }
  }, [isForeignLink, detailNotFound, trackedVanished, tracked?.id, api.origin]);

  let target: "there" | "gone" | undefined;
  if (isForeignLink || detailNotFound || trackedVanished) target = "gone";
  else if (current && workspaces.isSuccess && detail.isSuccess) target = "there";
  useRestoredFallback(target);

  const {
    foreignTaskKey,
    foreignProjectKey,
    foreignProjectErrorKey,
    foreignTaskCheckedKey,
    foreignProjectCheckedKey,
    retryForeignProject,
  } = useWorkspacesForeignLinks({ requested, resource, isForeignLink, service });

  if (access?.status === "paused") return <VerificationNotice access={access} />;
  if (isForeignLink && verification.isFetching && !verification.data) return <WorkspacesLoading />;
  if (isForeignLink) {
    if (foreignProjectKey && foreignProjectErrorKey === foreignProjectKey) {
      return <WorkspacesForeignProjectError onRetry={retryForeignProject} />;
    }
    if (
      (foreignTaskKey && foreignTaskCheckedKey !== foreignTaskKey) ||
      (foreignProjectKey && foreignProjectCheckedKey !== foreignProjectKey)
    ) {
      return <WorkspacesForeignLoading />;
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
          void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
          void queryClient.invalidateQueries({
            queryKey: workspacesQueryKeys.detail(api.origin, requested),
          });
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
  const activeWorkspace = applyWorkspaceRoleOverride(baseWorkspace, liveRoleOverride);
  const linkedDocument = resource?.kind === "document" ? resource : undefined;
  const projectReference = resource?.kind === "project" ? resource.id : undefined;
  const showDocuments = Boolean(linkedDocument || (!resource && tab === "documents"));
  const showProjects = Boolean(projectReference || (!resource && tab === "projects"));
  const showExplainers = explainers.enabled && !resource && tab === "explainers";
  const activeTab = showExplainers
    ? "Explainers"
    : showDocuments
      ? "Documents"
      : showProjects
        ? "Projects"
        : "Tasks";
  const paused = workspaces.fetchStatus === "paused";
  const status = resolveWorkspacesViewStatus({
    hasActiveWorkspace: Boolean(activeWorkspace),
    paused,
    isError: workspaces.isError,
    error: workspaces.error,
    online: onlineManager.isOnline(),
    isSuccess: workspaces.isSuccess,
  });

  const viewLink = workspaceTaskViewLink(activeWorkspace?.id, requested, taskSearch, navigate);
  const switcher =
    workspaces.isSuccess || hasCachedList ? (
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
    );
  const content = (
    <div data-slot="workspaces-view" className="workspaces-view flex-1">
      <header
        data-slot="workspace-top-bar"
        className="@container/workspace-bar flex h-11 min-w-0 items-center gap-1.5 pr-2.5 pl-3"
      >
        {switcher}
        {activeWorkspace?.memberCount === 1 && <OnlyYou />}
        {activeWorkspace && (
          <WorkspaceTabsPill
            workspaceName={activeWorkspace.name}
            explainersEnabled={explainers.enabled}
            tab={activeTab}
            onTabChange={(next) => {
              setNewProjectWorkspace(null);
              void navigate(workspaceTabLink(activeWorkspace.id, next));
            }}
          />
        )}
        {restore.isError &&
          workspaceErrorCode(restore.error) !== WORKSPACE_ERROR_CODES.limitReached && (
            <p role="alert" className="m-0 truncate text-label text-danger">
              {workspaceFailureMessage(restore.error, "restore")}
            </p>
          )}
        <span className="flex-1" />
        {activeWorkspace && <RecoveryButton />}
        {activeWorkspace && <WorkspaceOfflineStatus />}
        {activeWorkspace && (
          <WorkspaceSharePopover
            key={activeWorkspace.id}
            api={api}
            workspace={activeWorkspace}
            onManageMembers={() => void navigate(workspaceSettingsLink("members"))}
          />
        )}
        {activeWorkspace && activeTab === "Tasks" && <WorkspaceNewTaskButton />}
        {activeWorkspace && showProjects && !projectReference && (
          <WorkspaceNewProjectButton onClick={() => setNewProjectWorkspace(activeWorkspace.id)} />
        )}
        {activeWorkspace && showDocuments && (
          <WorkspaceNewDocumentButton
            onCreated={(created) => void navigate(documentLink(activeWorkspace.id, created))}
          />
        )}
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
      {access?.status === "pending" && <VerificationNotice access={access} />}
      <section
        id="workspace-content-panel"
        aria-label={activeWorkspace ? `${activeWorkspace.name} ${activeTab}` : "Workspaces"}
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
        {activeWorkspace && showExplainers && (
          <WorkspaceExplainerView
            key={activeWorkspace.id}
            workspace={activeWorkspace}
            entryId={sharedExplainer}
          />
        )}
        {activeWorkspace && showDocuments && (
          <LinkedWorkspaceDocuments
            key={activeWorkspace.id}
            workspaceId={activeWorkspace.id}
            resource={linkedDocument}
          />
        )}
        {activeWorkspace && showProjects && (
          <WorkspaceProjectContent
            key={activeWorkspace.id}
            reference={projectReference}
            newOpen={newProjectWorkspace === activeWorkspace.id}
            closeNew={() => setNewProjectWorkspace(null)}
            openNew={() => setNewProjectWorkspace(activeWorkspace.id)}
          />
        )}
        {activeWorkspace && activeTab === "Tasks" && (
          <WorkspaceTasksCardContent
            key={activeWorkspace.id}
            selectedTaskKey={resource?.kind === "task" ? resource.id : undefined}
            linkedCommentId={resource?.commentId}
            onOpenTask={(taskKey) => void navigate(taskLink(activeWorkspace.id, taskKey))}
            onOpenProject={(project) => void navigate(projectLink(activeWorkspace.id, project))}
            onCloseTask={() => void navigate(closeTaskLink())}
            onCanonicalizeTask={(workspaceId, taskKey) =>
              void navigate({
                ...taskLink(workspaceId, taskKey, resource?.commentId),
                replace: true,
              })
            }
          />
        )}
      </section>
      {/* A list goes on behind it. */}
      <WorkspaceWaiting floats={activeTab === "Tasks" && !resource} />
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
    <WorkspacesTasksSyncGate
      workspace={activeWorkspace}
      members={members}
      taskCreationEnabled={activeTab === "Tasks"}
      viewLink={viewLink}
      openTaskKey={resource?.kind === "task" ? resource.id : undefined}
      api={api}
      queryClient={queryClient}
      onManageLabels={() => void navigate(workspaceSettingsLink("labels"))}
      onRoleChanged={(nextRole) => {
        if (!activeWorkspace) return;
        setLiveRoleOverride({ workspaceId: activeWorkspace.id, role: nextRole });
        void queryClient.invalidateQueries({ queryKey: workspacesQueryKeys.list(api.origin) });
        void queryClient.invalidateQueries({
          queryKey: workspacesQueryKeys.detail(api.origin, activeWorkspace.id),
        });
      }}
    >
      <RecoveryGate active={!!activeWorkspace} switcher={switcher}>
        {content}
      </RecoveryGate>
    </WorkspacesTasksSyncGate>
  );
}
