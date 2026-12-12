import { documentEditPath, documentEditSnapshotSchema } from "@sigo/collab/schema";
import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import {
  GET_DOCUMENT_QUERY,
  PROJECTS_COLLECTION,
  PROJECT_STATUS_LABELS,
  workspaceDocumentSchema,
  workspaceProjectSchema,
  type WorkspaceMember,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, FolderGit2, GitBranch, ListChecks, UserRound } from "lucide-react";

import { Button } from "../../ui/index.ts";
import { createAccountTokenProvider } from "../account/account-credential.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { MarkdownPreview } from "../tasks/task-description-section.tsx";
import { WorkspacesLoading } from "./workspaces-status.tsx";

async function readResource(
  options: Parameters<typeof createWorkspaceHttpClient>[0],
  kind: "page" | "project",
  id: string,
  signal: AbortSignal,
) {
  const client = createWorkspaceHttpClient(options);
  if (kind === "page") {
    const response = await client.query({ type: GET_DOCUMENT_QUERY, payload: id }, { signal });
    const document = workspaceDocumentSchema.nullable().parse(response.result);
    if (!document || document.id !== id) return null;
    // The Workspace projection can lag a saved Document edit. Read the live body from its room.
    const body = await fetch(
      new URL(documentEditPath(options.workspaceId, id), options.serviceOrigin),
      {
        headers: { Authorization: `Bearer ${await options.getToken()}` },
        redirect: "error",
        signal,
      },
    );
    if (body.status === 404) return null;
    if (!body.ok) throw new Error("The Document body is unavailable.");
    const { markdown } = documentEditSnapshotSchema.parse(await body.json());
    return { kind, document: { ...document, markdown } } as const;
  }
  const response = await client.pull({ sinceSeq: 0 }, { signal });
  if (response.mode !== "snapshot") throw new Error("A Workspace snapshot is required.");
  const items = response.collections.find(
    ({ collection }) => collection === PROJECTS_COLLECTION,
  )?.items;
  const projects = items?.map((item) => workspaceProjectSchema.parse(item));
  const project = projects?.find((entry) => entry.id === id);
  return project ? ({ kind, project } as const) : null;
}

function ProjectOverview({
  project,
  members,
}: {
  project: WorkspaceProject;
  members: readonly WorkspaceMember[] | undefined;
}) {
  const lead =
    members && project.leadAccountId
      ? (members.find(({ accountId }) => accountId === project.leadAccountId)?.name ??
        "Former member")
      : null;
  const metadata = [
    { label: "Status", value: PROJECT_STATUS_LABELS[project.status], Icon: ListChecks },
    { label: "Lead", value: lead, Icon: UserRound },
    { label: "Target date", value: project.targetDate, Icon: CalendarDays },
    ...project.repositories.map((value) => ({ label: "Repository", value, Icon: GitBranch })),
  ];
  return (
    <article className="flex max-w-170 flex-col gap-4 px-5 py-4">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-inner bg-fill-regular text-fg-muted">
          <FolderGit2 aria-hidden="true" className="size-4.5" />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="m-0 text-title-lg font-semibold break-words text-fg">{project.name}</h1>
          {project.summary && (
            <p className="m-0 text-body-lg break-words text-fg-muted">{project.summary}</p>
          )}
        </div>
      </div>
      <dl className="m-0 flex flex-wrap gap-1.5">
        {metadata.map(
          ({ Icon, label, value }) =>
            value && (
              <div
                key={label + value}
                className="flex min-w-0 items-center gap-1.5 rounded-capsule bg-fill-regular px-2 py-1 text-body text-fg"
              >
                <dt className="sr-only">{label}</dt>
                <Icon aria-hidden="true" className="size-3.5 shrink-0 text-fg-subtle" />
                <dd className="m-0 min-w-0 break-words">{value}</dd>
              </div>
            ),
        )}
      </dl>
    </article>
  );
}

export function WorkspaceResourceReader({
  workspaceId,
  kind,
  id,
  service,
  members,
  onBack,
}: {
  workspaceId: string;
  kind: "page" | "project";
  id: string;
  service: URL;
  members: readonly WorkspaceMember[] | undefined;
  onBack: () => void;
}) {
  const bridge = useDesktopBridge();
  const getToken = createAccountTokenProvider(service, bridge);
  const resource = useQuery({
    queryKey: [...workspacesQueryKeys.detail(service.origin, workspaceId), kind, id],
    gcTime: 0,
    queryFn: ({ signal }) =>
      readResource({ serviceOrigin: service.origin, workspaceId, getToken }, kind, id, signal),
    retry: false,
  });
  const label = kind === "page" ? "Document" : "Project";
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex shrink-0 border-b border-line-hair px-3 py-2">
        <Button type="button" size="small" variant="ghost" onClick={onBack}>
          Back to Tasks
        </Button>
      </div>
      {resource.isPending && <WorkspacesLoading />}
      {resource.isError && (
        <p role="alert" className="px-5 text-fg-muted">
          Could not load this {label}.
        </p>
      )}
      {resource.data === null && (
        <p role="status" className="px-5 text-fg-muted">
          This {label} is unavailable.
        </p>
      )}
      {resource.isSuccess && resource.data?.kind === "page" && (
        <article className="mx-auto flex w-full max-w-180 flex-col gap-3 px-6 py-8">
          <h1 className="m-0 text-title-lg font-semibold break-words text-fg">
            {resource.data.document.title}
          </h1>
          <MarkdownPreview
            markdown={resource.data.document.markdown}
            serviceOrigin={service.origin}
            getToken={getToken}
          />
        </article>
      )}
      {resource.isSuccess && resource.data?.kind === "project" && (
        <ProjectOverview project={resource.data.project} members={members} />
      )}
    </div>
  );
}
