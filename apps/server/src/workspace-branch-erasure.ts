import { workspaceIdOf, type GrantNamespace } from "./workspace-admission.ts";
import type { RecoveryBindings } from "./workspace-recovery.ts";

export async function disposeRooms(env: RecoveryBindings, sql: SqlStorage, binding: string) {
  for (const { room } of sql
    .exec<{ room: string }>("SELECT room FROM routed_rooms WHERE binding=?", binding)
    .toArray()) {
    await env.COLLAB_ROOM.getByName(binding + "/" + room).disposeRetired();
  }
}

// The retired branch shares R2 objects with the replacement. Running ordinary
// Workspace purge hooks here would destroy those files.
export async function eraseRetired(ctx: DurableObjectState, grants: GrantNamespace) {
  const binding = ctx.id.name?.split("/")[0];
  if (!binding) throw new Error("Unknown Workspace branch");
  const id = workspaceIdOf(binding);
  if (!(await grants.getByName(id).canDispose(id, binding)))
    throw new Error("Workspace branch not retired");
  for (const socket of ctx.getWebSockets()) socket.close(4404, "workspace_deleted");
  await ctx.storage.deleteAlarm();
  await ctx.storage.deleteAll();
  if (
    ctx.storage.sql
      .exec(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT GLOB '_*' AND name NOT GLOB 'sqlite_*' LIMIT 1",
      )
      .toArray().length
  )
    throw new Error("Workspace branch cleanup incomplete");
}
