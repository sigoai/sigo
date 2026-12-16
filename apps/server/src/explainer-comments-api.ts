import {
  explainerCommentCommandSchema,
  type ExplainerHistoryDays,
} from "@sigo/explainers/contract";

import { readBoundedText } from "./cloud-api-support.ts";
import type { ExplainerStore } from "./explainer-store.ts";
import type { WorkspaceExplainerEntry } from "./workspace-explainer-sharing.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

const code = (status: number, value: string) => Response.json({ code: value }, { status });
const gone = () => code(404, "NOT_SHARED");

export async function handleExplainerComments(
  request: Request,
  context: {
    workspace: DurableObjectStub<WorkspaceStore>;
    owner: DurableObjectStub<ExplainerStore>;
    entry: WorkspaceExplainerEntry;
    access: { workspaceId: string; entryId: string; accountId: string; rosterVersion: number };
    isCurrentMember: (accountId: string) => Promise<boolean>;
    historyDays: (accountId: string) => Promise<ExplainerHistoryDays>;
    liveAuthor: () => Promise<string | undefined>;
  },
): Promise<Response> {
  const { owner, entry, access, workspace, isCurrentMember, historyDays, liveAuthor } = context;
  const retained = entry.copyState === "retained";
  if (!retained && !(await liveAuthor())) return gone();
  if (request.method === "GET") {
    const comments = await workspace.explainerComments(access);
    if (
      !comments ||
      typeof comments === "string" ||
      !(await isCurrentMember(access.accountId)) ||
      (!retained &&
        (!(await liveAuthor()) ||
          !(await owner.sharedSummary(entry.id, access.workspaceId, access.entryId))))
    )
      return gone();
    return Response.json(comments);
  }
  if (request.method !== "POST") return code(405, "METHOD_NOT_ALLOWED");
  const body = await readBoundedText(request, 48 * 1024);
  if (body === undefined) return code(413, "REQUEST_TOO_LARGE");
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return code(400, "INVALID_REQUEST");
  }
  const command = explainerCommentCommandSchema.safeParse(value);
  if (!command.success) return code(400, "INVALID_REQUEST");
  if (!(await isCurrentMember(access.accountId))) return gone();
  const result = retained
    ? await workspace.explainerComments({
        ...access,
        write: { authorId: entry.authorId, command: command.data },
      })
    : await owner.mutateSharedComments({
        ...access,
        id: entry.id,
        command: command.data,
        historyDays: command.data.kind === "create" ? await historyDays(entry.authorId) : null,
      });
  if (result === "unavailable") return code(503, "STORAGE_UNAVAILABLE");
  if (result === "conflict") return code(409, "CONFLICT");
  if (result === "forbidden") return code(403, "FORBIDDEN");
  if (result !== "updated" && result !== "unchanged") return gone();
  return new Response(null, { status: 204 });
}
