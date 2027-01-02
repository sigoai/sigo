import { useNavigate } from "@tanstack/react-router";

import { DocumentCommentLinkContext } from "../documents/document-comment-navigation.ts";
import { WorkspaceDocumentsView } from "../documents/index.ts";
import { documentLink, type LinkedWorkspaceResource } from "./workspaces-links.ts";

export function LinkedWorkspaceDocuments({
  address,
  resource,
}: {
  address: string;
  resource: LinkedWorkspaceResource | undefined;
}) {
  const navigate = useNavigate();
  return (
    <DocumentCommentLinkContext value={resource?.commentId}>
      <WorkspaceDocumentsView
        selectedReference={resource?.id}
        onOpenDocument={(doc) => void navigate(documentLink(address, doc))}
        onCanonicalizeDocument={(_id, doc) =>
          void navigate({
            ...documentLink(address, doc, resource?.commentId),
            replace: true,
            state: true,
          })
        }
      />
    </DocumentCommentLinkContext>
  );
}
