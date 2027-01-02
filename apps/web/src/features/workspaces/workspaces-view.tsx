import type { Page } from "@sigo/commands";
import { WORKSPACE_ERROR_CODES, type WorkspaceRole } from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  workspacesQueryKeys,
  useDeletedWorkspaces,
  useRestoreWorkspace,
} from "@sigo/workspaces/headless";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { LimitNotice } from "../../ui/index.ts";
import { AddressSettledContext } from "../desktop-host/page-on-screen.ts";
import { WorkspaceNewDocumentButton } from "../documents/index.ts";
import { useExplainerAccess } from "../explainers/explainer-availability.ts";
import { WorkspaceExplainerView } from "../explainers/workspace-explainer-view.tsx";
import { eraseWorkspaceTaskStorage } from "../security/access-scopes.ts";
import { settingsLink } from "../settings/settings-links.ts";
import {
  WorkspaceNewTaskButton,
  WorkspaceOfflineStatus,
  WorkspaceTabsPill,
  WorkspaceTasksCardContent,
} from "../tasks/index.ts";
import {
  useTaskFindScope,
  useTaskListCapture,
  useTaskListPosition,
} from "../tasks/task-list-history.ts";
import { LinkedWorkspaceDocuments } from "./linked-workspace-documents.tsx";
import { NewWorkspaceDialog } from "./new-workspace-dialog.tsx";
import {
  WorkspaceNewProjectButton,
  WorkspaceProjectContent,
} from "./projects/workspace-project-content.tsx";
import { useWorkspaceResolution } from "./use-workspace-resolution.ts";
import { workspaceFailureMessage } from "./workspace-copy.ts";
import { VerificationNotice } from "./workspace-lark-verification.tsx";
import { WorkspaceNoAccessRemoved } from "./workspace-no-access.tsx";
import { useWorkspaceLocation } from "./workspace-page-location.ts";
import { RecoveryButton, RecoveryGate } from "./workspace-recovery.tsx";
import { WorkspaceSettingsDialog } from "./workspace-settings-dialog.tsx";
import { WorkspaceSharePopover } from "./workspace-share-popover.tsx";
import { WorkspaceSwitcher, OnlyYou } from "./workspace-switcher.tsx";
import { workspaceTaskViewLink } from "./workspace-task-links.ts";
import { WorkspaceWaiting } from "./workspace-waiting.tsx";
import { useWorkspacesApi } from "./workspaces-api.ts";
import { WorkspacesForeignLink } from "./workspaces-foreign-state.tsx";
import {
  documentLink,
  pageLink,
  projectLink,
  taskLink,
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
  readonly requested: string | undefined;
  readonly page?: Extract<Page, { address: string } | { kind: "workspaces" }>;
  readonly settings: WorkspaceSettingsPage | undefined;
  readonly resource?: LinkedWorkspaceResource | undefined;
  readonly tab?: "projects" | "documents" | "explainers" | undefined;
  readonly sharedExplainer?: string | undefined;
  readonly taskLabel?: string | undefined;
  readonly taskStatus?: string | undefined;
  readonly taskView?: string | undefined;
  /** The text of `Find in view`. */
  readonly find?: string | undefined;
}

export function WorkspacesView(props: WorkspacesViewProps) {
  const api = useWorkspacesApi();
  return api ? <SignedInWorkspacesView api={api} {...props} /> : null;
}

function SignedInWorkspacesView({
  api,
  requested,
  page,
  settings,
  resource,
  tab,
  sharedExplainer,
  ...taskSearch
}: WorkspacesViewProps & { readonly api: NonNullable<ReturnType<typeof useWorkspacesApi>> }) {
  const navigate = useNavigate();
  const { history } = useRouter();
  const queryClient = useQueryClient();
  const explainers = useExplainerAccess();
  const deleted = useDeletedWorkspaces(api);
  const restore = useRestoreWorkspace(api);
  const [creating, setCreating] = useState(false);
  const [switcherMenu, setSwitcherMenu] = useState({ open: false, openedAt: 0 });
  const [newProjectWorkspace, setNewProjectWorkspace] = useState<string | null>(null);
  const [liveRoleOverride, setLiveRoleOverride] = useState<
    { readonly workspaceId: string; readonly role: WorkspaceRole } | undefined
  >(undefined);
  const {
    access,
    baseWorkspace,
    members,
    list,
    hasCachedList,
    workspaces,
    isForeignLink,
    lookup,
    offline,
    checkingAccess,
    removed,
    removedName,
    clearTracked,
    watchedId,
  } = useWorkspaceResolution(api, requested);
  const position = useTaskListPosition(watchedId ?? "");
  const remember = useTaskListCapture(watchedId ?? "");
  const findScope = useTaskFindScope();
  const activeWorkspace = applyWorkspaceRoleOverride(baseWorkspace, liveRoleOverride);
  const pausedAccess = access?.status === "paused" ? access : undefined;
  const settled = useWorkspaceLocation(page, removed || pausedAccess ? undefined : activeWorkspace);
  // Without a requested Workspace the switcher stays, so that someone who cannot verify can still make or restore one.
  if (pausedAccess && requested) return <VerificationNotice access={pausedAccess} />;
  if (checkingAccess) return <WorkspacesLoading />;
  if (isForeignLink) return <WorkspacesForeignLink api={api} lookup={lookup} offline={offline} />;

  if (removed) {
    return (
      <WorkspaceNoAccessRemoved
        workspaceName={removedName}
        onGoToWorkspaces={() => {
          clearTracked();
          void navigate(workspacesLink());
        }}
      />
    );
  }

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

  const viewLink = workspaceTaskViewLink(
    activeWorkspace?.address,
    { ...taskSearch, findScope },
    navigate,
    position,
    remember,
  );
  const switcher =
    workspaces.isSuccess || hasCachedList ? (
      <WorkspaceSwitcher
        workspaces={list}
        current={activeWorkspace}
        deleted={deleted.data ?? []}
        onSelect={(id) => {
          const next = list.find((item) => item.id === id);
          if (next) void navigate(workspacesLink(next.address));
        }}
        onRestore={(id) => restore.mutate({ id })}
        onNewWorkspace={() => setCreating(true)}
        onOpenSettings={() => void navigate(workspaceSettingsLink())}
        menu={switcherMenu}
        onMenuChange={setSwitcherMenu}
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
              void navigate(workspaceTabLink(activeWorkspace.address, next));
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
        {activeWorkspace &&
          showProjects &&
          !projectReference &&
          newProjectWorkspace !== activeWorkspace.id && (
            <WorkspaceNewProjectButton onClick={() => setNewProjectWorkspace(activeWorkspace.id)} />
          )}
        {activeWorkspace && showDocuments && (
          <WorkspaceNewDocumentButton
            onCreated={(created) => void navigate(documentLink(activeWorkspace.address, created))}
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
        className="ring-hairline isolate mr-2 mb-2 ml-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel bg-surface-card text-body text-fg-muted shadow-rest ring-line-hair"
      >
        {workspaces.isPending && !paused && !activeWorkspace && <WorkspacesLoading />}
        {pausedAccess && <VerificationNotice access={pausedAccess} />}
        {status && !pausedAccess && (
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
            address={activeWorkspace.address}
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
            onOpenTask={(taskKey) => {
              const taskList = history.location.state.taskList;
              void navigate({
                ...taskLink(activeWorkspace.address, taskKey),
                state: {
                  taskList: taskList && {
                    ...taskList,
                    label: taskSearch.taskLabel,
                    status: taskSearch.taskStatus,
                  },
                },
              });
            }}
            onStepToTask={(taskKey) =>
              void navigate({
                ...taskLink(activeWorkspace.address, taskKey),
                // The list that the first one was opened from is still the one to go back to.
                state: { taskList: history.location.state.taskList },
                replace: true,
              })
            }
            onOpenProject={(project) =>
              void navigate(projectLink(activeWorkspace.address, project))
            }
            onCloseTask={() =>
              void navigate({
                ...pageLink({
                  kind: "tasks",
                  address: activeWorkspace.address,
                  view: position?.label || position?.status ? undefined : position?.view,
                  label: position?.label,
                  status: position?.status,
                  find: position?.find,
                }),
                state: { taskList: position, taskFind: position?.findScope },
              })
            }
            onCanonicalizeTask={(workspaceId, taskKey) =>
              void navigate({
                ...taskLink(
                  list.find((item) => item.id === workspaceId)?.address ?? activeWorkspace.address,
                  taskKey,
                  resource?.commentId,
                ),
                state: true,
                replace: true,
              })
            }
          />
        )}
      </section>
      {/* Keep the entire content panel, including its controls, below the floating card. */}
      <WorkspaceWaiting floats={activeTab === "Tasks" && !resource} />
      {activeWorkspace && settings && (
        <WorkspaceSettingsDialog
          api={api}
          workspace={activeWorkspace}
          workspaces={list}
          page={settings}
          onWorkspaceExit={() => {
            void eraseWorkspaceTaskStorage(api.origin, activeWorkspace.id);
            clearTracked();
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
          void navigate(workspacesLink(workspace.address));
        }}
      />
    </div>
  );

  return (
    <AddressSettledContext value={settled}>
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
    </AddressSettledContext>
  );
}
