import { findWorkspace } from "@sigo/workspaces/server";
import { z } from "zod";

import { readBoundedText } from "./cloud-api-support.ts";
import type { SharingDeps } from "./explainer-shared-access.ts";
import type { WorkspaceExplainerEntry } from "./workspace-explainer-sharing.ts";

const code = (status: number, value: string) => Response.json({ code: value }, { status });
const gone = () => code(404, "NOT_SHARED");
const changeSchema = z.strictObject({ projectId: z.uuid().nullable().optional() });

export async function handleRetainedExplainer(
  request: Request,
  deps: SharingDeps,
  workspaceId: string,
  entry: WorkspaceExplainerEntry,
  rosterVersion: number,
): Promise<Response> {
  const { accountId } = deps;
  const { entryId, version, title, updatedAt, projectId, retainedAuthorName } = entry;
  const workspace = deps.workspaceStore.getByName(workspaceId);
  const member = () => findWorkspace(deps.db, accountId, workspaceId);
  const access = { workspaceId, accountId, rosterVersion, entryId };
  if (request.method === "POST") {
    if ((await member())?.role !== "owner") return code(403, "FORBIDDEN");
    const payload = await readBoundedText(request, 4096);
    if (payload === undefined) return code(413, "REQUEST_TOO_LARGE");
    let raw: unknown;
    try {
      raw = JSON.parse(payload);
    } catch {
      return code(400, "INVALID_REQUEST");
    }
    const parsed = changeSchema.safeParse(raw);
    if (!parsed.success) return code(400, "INVALID_REQUEST");
    const change =
      parsed.data.projectId === undefined
        ? ({ remove: true } as const)
        : { projectId: parsed.data.projectId };
    return (await workspace.changeExplainerCopy({ ...access, change }))
      ? new Response(null, { status: 204 })
      : gone();
  }
  if (request.method !== "GET") return code(405, "METHOD_NOT_ALLOWED");
  const params = new URL(request.url).searchParams;
  const width = params.get("thumbnail");
  const selected = params.get("version");
  const known = params.get("known");
  const knownCopy = params.get("copy") === "1";
  const validVersion = z.coerce.number().int().positive();
  if (
    (known !== null && (selected !== null || !validVersion.safeParse(known).success)) ||
    (selected !== null && !validVersion.safeParse(selected).success)
  )
    return code(400, "INVALID_VERSION");
  if (selected !== null && Number(selected) !== version) return gone();
  if (width !== null && (selected === null || (width !== "desktop" && width !== "phone")))
    return code(400, "INVALID_REQUEST");
  const object = await workspace.explainerCopyObject({
    ...access,
    version,
    ...(width && { width }),
  });
  if (!object || !(await member())) return gone();
  if (object === "unavailable") return code(503, "STORAGE_UNAVAILABLE");
  if ("png" in object) return Response.json(object);
  if (knownCopy && Number(known) === version && params.get("project") === (projectId ?? ""))
    return new Response(null, { status: 204 });
  return Response.json({
    ...object,
    workspaceId,
    entryId,
    projectId,
    title,
    updatedAt,
    version,
    latestVersion: version,
    authorName: retainedAuthorName || "Workspace member",
    formerMember: true,
  });
}
