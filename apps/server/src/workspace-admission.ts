import type { WebCors } from "@sigo/accounts/server";
import { WORKSPACE_RECOVERY_HEADER, WORKSPACE_RECOVERY_QUERY } from "@sigo/workspaces/contract";

import type { WorkspaceGrants } from "./workspace-grants.ts";
import type { WorkspaceRoute } from "./workspace-recovery.ts";
export type GrantNamespace = DurableObjectNamespace<WorkspaceGrants>;

export async function withWorkspaceRequest(
  grants: GrantNamespace,
  request: Request,
  cors: WebCors,
  id: string,
  run: (bindingId: string) => Promise<Response>,
  contractVersion?: number,
) {
  const journal = grants.getByName(id);
  const route = await journal.recovery(id, { type: "status" });
  const reject = (status: number, error: string) =>
    cors.apply(
      request,
      Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } }),
    );
  if (!route || route.phase !== "open") return reject(503, "workspace_recovering");
  const header = request.headers.get(WORKSPACE_RECOVERY_HEADER);
  const query = new URL(request.url).searchParams.getAll(WORKSPACE_RECOVERY_QUERY);
  if (query.length > 1 || (header !== null && query.length > 0 && query[0] !== header))
    return reject(400, "invalid_recovery_generation");
  const generation = header ?? query[0];
  const switched = route.recoveryGeneration !== 1 || route.bindingId !== id;
  if (
    (switched &&
      (generation === undefined || (contractVersion !== undefined && contractVersion < 6))) ||
    (contractVersion !== undefined && contractVersion >= 6 && generation === undefined)
  )
    return reject(426, "upgrade_required");
  if (generation !== undefined && generation !== String(route.recoveryGeneration))
    return reject(409, "recovery_generation_changed");
  // Every effect is fenced by its owning object. Check the response too, including
  // reads from R2 that need no object admission.
  const response = await run(route.bindingId);
  const after = await journal.recovery(id, { type: "status" });
  if (
    after?.phase !== "open" ||
    after.bindingId !== route.bindingId ||
    after.recoveryGeneration !== route.recoveryGeneration
  )
    return reject(503, "workspace_recovering");
  return response;
}

// A ticket is live from before the admission RPC is sent until the writer has
// stopped. A replacement object cannot run an old instance's continuation.
const writers = new WeakMap<DurableObjectState, Set<string>>();
export function hasWriter(ctx: DurableObjectState, ticket: string) {
  return writers.get(ctx)?.has(ticket) ?? false;
}

export function workspaceIdOf(bindingId: string) {
  const index = bindingId.indexOf("~");
  return index < 0 ? bindingId : bindingId.slice(0, index);
}

export async function withObjectAdmission<T>(
  ctx: DurableObjectState,
  grants: GrantNamespace,
  run: (route: WorkspaceRoute) => Promise<T>,
) {
  const name = ctx.id.name;
  if (!name || (await ctx.storage.get("sealed-operation"))) throw new Error("Workspace isolated");
  const split = name.indexOf("/");
  const bindingId = split < 0 ? name : name.slice(0, split);
  const roomId = split < 0 ? undefined : name.slice(split + 1);
  if (!bindingId) throw new Error("Missing Workspace binding");
  const id = workspaceIdOf(bindingId);
  const journal = grants.getByName(id);
  const ticket = crypto.randomUUID();
  const active = writers.get(ctx) ?? new Set<string>();
  writers.set(ctx, active);
  active.add(ticket);
  try {
    const route = await journal.recovery(id, { type: "admit", ticket, bindingId, roomId });
    if (
      !route ||
      !("ticket" in route) ||
      route.ticket !== ticket ||
      ctx.storage.kv.get("sealed-operation")
    )
      throw new Error("Workspace isolated");
    return await run(route);
  } finally {
    active.delete(ticket);
    await journal.recovery(id, { type: "release", ticket });
  }
}

export async function activeStore(
  namespace: DurableObjectNamespace<import("./workspace-store.ts").WorkspaceStore>,
  grants: GrantNamespace,
  id: string,
) {
  const route = await grants.getByName(id).recovery(id, { type: "status" });
  if (route?.phase !== "open") throw new Error("Workspace isolated");
  return namespace.getByName(route.bindingId);
}
