import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { use } from "react";

import { usePageLocation } from "../shell/use-page-location.ts";
import { DocumentCommentLinkContext } from "./document-comment-navigation.ts";
import { displayDocumentTitle } from "./document-tree-model.ts";

export function useDocumentLocation(
  workspace: Workspace,
  document: WorkspaceDocumentListItem | undefined,
) {
  const comment = use(DocumentCommentLinkContext);
  usePageLocation(
    document
      ? `${displayDocumentTitle(document.title)} - ${workspace.name}`
      : `Documents - ${workspace.name}`,
    document
      ? {
          kind: "workspace",
          workspaceId: workspace.id,
          page: { kind: "document", document: document.id, comment },
        }
      : undefined,
  );
}
