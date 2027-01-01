import { CircleCheck, Eye, Pencil } from "lucide-react";

import { Button } from "../../../ui/index.ts";
import { CollabBodyEditor } from "../../tasks/task-collab-description-editor.tsx";
import { MarkdownPreview } from "../../tasks/task-description-section.tsx";
import type { useEarlierVersions } from "../versions/use-earlier-versions.tsx";
import { ProjectActivity } from "./project-activity.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";

interface BriefProps extends Pick<ProjectDetailSlotProps, "project" | "workspaceContext"> {
  history: ReturnType<typeof useEarlierVersions>;
  editing: boolean;
  edit: () => void;
}

function ProjectBrief({ project, workspaceContext, history, editing, edit }: BriefProps) {
  const {
    canMutate,
    currentAccountId,
    getAuthToken,
    isOffline,
    members,
    serviceOrigin,
    workspace,
  } = workspaceContext;
  const liveEditor = (editing && canMutate) || history.open;
  const name = members.find((member) => member.accountId === currentAccountId)?.name ?? "Member";

  return (
    <section
      aria-label="Project brief"
      className="flex w-full max-w-170 min-w-0 flex-1 flex-col gap-3"
    >
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h2 className="m-0 text-label font-semibold text-fg-subtle">Brief</h2>
        {canMutate && !liveEditor && (
          <Button variant="ghost" size="small" onClick={edit}>
            <Pencil aria-hidden="true" />
            Edit brief
          </Button>
        )}
      </div>
      {liveEditor ? (
        <CollabBodyEditor
          body={{ kind: "brief", projectId: project.id, markdown: project.briefMarkdown }}
          workspaceId={workspace.id}
          serviceOrigin={serviceOrigin}
          isOffline={isOffline}
          readOnly={!canMutate}
          preview={history.preview}
          onSessionChange={history.setRoom}
          onActiveRoomChange={workspaceContext.setCollabRoomActive}
          currentUser={{ accountId: currentAccountId, name }}
          getToken={getAuthToken}
        />
      ) : (
        <MarkdownPreview
          markdown={project.briefMarkdown}
          serviceOrigin={serviceOrigin}
          getToken={getAuthToken}
          empty={<p className="m-0 text-body text-fg-subtle">No brief yet.</p>}
        />
      )}
      <p className="m-0 flex items-center gap-1.5 pt-1 text-label text-fg-subtle">
        <Eye aria-hidden="true" className="size-3.5 shrink-0" />
        Bots working this Project's Tasks read this brief.
      </p>
    </section>
  );
}

export function ProjectOverviewSlot(props: BriefProps) {
  return (
    <div className="flex flex-col gap-7 pt-5 pb-6 @min-[68rem]:flex-row @min-[68rem]:gap-12">
      <ProjectBrief {...props} />
      <ProjectActivity projectId={props.project.id} workspaceContext={props.workspaceContext} />
    </div>
  );
}

export function ProjectCompletionBanner({
  metrics,
  project,
  workspaceContext,
  updateProject,
}: ProjectDetailSlotProps) {
  const { completed, total } = metrics.progress;
  if (
    total === 0 ||
    completed !== total ||
    project.status === "completed" ||
    project.status === "canceled"
  ) {
    return null;
  }

  const { canMutate, currentAccountId } = workspaceContext;
  const canComplete =
    canMutate && currentAccountId !== null && currentAccountId === project.leadAccountId;
  return (
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-2.5 rounded-inner bg-status-done-dim py-1.5 pr-1.5 pl-3">
      <span role="status" className="inline-flex items-center gap-2.5 text-body text-fg">
        <CircleCheck aria-hidden="true" className="size-3.5 text-status-done" />
        All outcomes are met.
      </span>
      {canComplete && (
        <Button
          size="small"
          variant="secondary"
          onClick={() => updateProject({ status: "completed" })}
        >
          Complete project
        </Button>
      )}
    </div>
  );
}
