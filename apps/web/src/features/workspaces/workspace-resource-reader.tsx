import { documentEditPath, documentEditSnapshotSchema } from "@sigo/collab/schema";
import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import { GET_DOCUMENT_QUERY, workspaceDocumentSchema } from "@sigo/workspaces/contract";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useQuery } from "@tanstack/react-query";

import { Button } from "../../ui/index.ts";
import { createAccountTokenProvider } from "../account/account-credential.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { MarkdownPreview } from "../tasks/task-description-section.tsx";
import { WorkspacesLoading } from "./workspaces-status.tsx";

async function readResource(
  options: Parameters<typeof createWorkspaceHttpClient>[0],
  id: string,
  signal: AbortSignal,
) {
  const client = createWorkspaceHttpClient(options);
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
  return { ...document, markdown };
}

export function WorkspaceResourceReader({
  workspaceId,
  id,
  service,
  onBack,
}: {
  workspaceId: string;
  id: string;
  service: URL;
  onBack: () => void;
}) {
  const bridge = useDesktopBridge();
  const getToken = createAccountTokenProvider(service, bridge);
  const resource = useQuery({
    queryKey: [...workspacesQueryKeys.detail(service.origin, workspaceId), "page", id],
    gcTime: 0,
    queryFn: ({ signal }) =>
      readResource({ serviceOrigin: service.origin, workspaceId, getToken }, id, signal),
    retry: false,
  });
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
          Could not load this Document.
        </p>
      )}
      {resource.data === null && (
        <p role="status" className="px-5 text-fg-muted">
          This Document is unavailable.
        </p>
      )}
      {resource.data && (
        <article className="mx-auto flex w-full max-w-180 flex-col gap-3 px-6 py-8">
          <h1 className="m-0 text-title-lg font-semibold break-words text-fg">
            {resource.data.title}
          </h1>
          <MarkdownPreview
            markdown={resource.data.markdown}
            serviceOrigin={service.origin}
            getToken={getToken}
          />
        </article>
      )}
    </div>
  );
}
