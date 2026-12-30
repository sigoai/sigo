import type { WorkspaceRosterSnapshot } from "../application/workspace-store-port.ts";
import { WORKSPACE_RESTORE_WINDOW_MS, type WorkspaceRole } from "../contract.ts";
import {
  deleteMeta,
  KERNEL_PURGE_ALARM_OWNER,
  readIntMeta,
  readMeta,
  rosterRowSchema,
  writeMeta,
} from "./workspace-store-kernel-sql.ts";
import type { WorkspaceStoreKernelRuntime } from "./workspace-store-kernel-types.ts";

// Roster reconciliation: applies a pushed or D1-read roster snapshot, then runs post-commit lifecycle
// hooks and closes revoked sockets.

/**
 * Reconciles a pushed or D1-read roster snapshot into `WorkspaceStore`.
 * Commits roster + metadata + purge-alarm state atomically, then invokes post-commit lifecycle hooks
 * and closes revoked sockets.
 */
export async function applyRosterSnapshotToStore(
  runtime: WorkspaceStoreKernelRuntime,
  snapshot: WorkspaceRosterSnapshot,
  options?: { readonly init?: boolean },
): Promise<boolean> {
  runtime.ensureMigrated();
  const now = runtime.now();

  const diff = runtime.store.transaction((tx) => {
    const localVersion = readIntMeta(tx, "roster_version", 0);
    const isCold = readMeta(tx, "workspace_id") === undefined;
    if (!isCold && localVersion >= snapshot.rosterVersion) {
      return null;
    }

    const previousKey = readMeta(tx, "workspace_key") ?? snapshot.workspaceKey;
    const previousDeletedAt = readMeta(tx, "deleted_at");
    const wasDeleted = previousDeletedAt !== undefined;
    const isDeleted = snapshot.deletedAt !== null;

    const prevMembers = new Map<
      string,
      { readonly role: WorkspaceRole; readonly name: string | null }
    >();
    for (const raw of tx.all("SELECT account_id, role, display_name FROM ws_roster")) {
      const parsed = rosterRowSchema.parse(raw);
      prevMembers.set(parsed.account_id, {
        role: parsed.role,
        name: parsed.display_name ?? null,
      });
    }

    const nextMembers = new Map<
      string,
      { readonly role: WorkspaceRole; readonly name: string | null }
    >();
    const paused = new Set(snapshot.paused?.map((member) => member.accountId));
    for (const member of [...snapshot.members, ...(snapshot.paused ?? [])]) {
      const prevName = prevMembers.get(member.accountId)?.name ?? null;
      nextMembers.set(member.accountId, {
        role: member.role,
        name: member.name ?? prevName,
      });
    }

    const joined: Array<{ readonly accountId: string; readonly role: WorkspaceRole }> = [];
    const removed: Array<{
      readonly accountId: string;
      readonly previousRole: WorkspaceRole;
      readonly previousName: string | null;
    }> = [];
    const roleChanged: Array<{
      readonly accountId: string;
      readonly previousRole: WorkspaceRole;
      readonly nextRole: WorkspaceRole;
      readonly previousName: string | null;
    }> = [];

    for (const [accountId, nextMember] of nextMembers) {
      const previous = prevMembers.get(accountId);
      if (previous === undefined) {
        if (!isCold) joined.push({ accountId, role: nextMember.role });
      } else if (previous.role !== nextMember.role) {
        roleChanged.push({
          accountId,
          previousRole: previous.role,
          nextRole: nextMember.role,
          previousName: previous.name,
        });
      }
    }

    for (const [accountId, previous] of prevMembers) {
      if (!nextMembers.has(accountId)) {
        removed.push({
          accountId,
          previousRole: previous.role,
          previousName: previous.name,
        });
      }
    }

    writeMeta(tx, "workspace_id", snapshot.workspaceId);
    writeMeta(tx, "workspace_key", snapshot.workspaceKey);
    writeMeta(tx, "roster_version", String(snapshot.rosterVersion));
    if (snapshot.deletedAt !== null) {
      writeMeta(tx, "deleted_at", String(snapshot.deletedAt));
      runtime.sync.setAlarm(
        tx,
        KERNEL_PURGE_ALARM_OWNER,
        snapshot.deletedAt + WORKSPACE_RESTORE_WINDOW_MS,
      );
    } else {
      deleteMeta(tx, "deleted_at");
      runtime.sync.deleteAlarm(tx, KERNEL_PURGE_ALARM_OWNER);
    }

    tx.run("DELETE FROM ws_roster");
    for (const [accountId, member] of nextMembers) {
      tx.run(
        "INSERT INTO ws_roster (account_id, role, display_name, updated_at, paused) VALUES (?, ?, ?, ?, ?)",
        accountId,
        member.role,
        member.name,
        now,
        Number(paused.has(accountId)),
      );
    }

    return {
      wasCold: isCold,
      becameDeleted: !wasDeleted && isDeleted,
      becameRestored: wasDeleted && !isDeleted,
      keyChanged: !isCold && previousKey !== snapshot.workspaceKey,
      nextMembers,
      paused,
      joined,
      removed,
      roleChanged,
    };
  });

  if (!diff) return false;

  await runtime.sync.syncDurableAlarm();

  const hookCtx = runtime.createHookContext(now);

  if ((options?.init ?? true) && diff.wasCold && snapshot.deletedAt === null) {
    for (const mod of runtime.modules) {
      await mod.hooks?.onWorkspaceInitialized?.(hookCtx);
    }
  }

  if (diff.becameDeleted && snapshot.deletedAt !== null) {
    await runtime.onCloseAllSockets?.("workspace_deleted");
    for (const mod of runtime.modules) {
      await mod.hooks?.onWorkspaceDeleted?.(hookCtx, { deletedAt: snapshot.deletedAt });
    }
  } else if (diff.becameRestored) {
    for (const mod of runtime.modules) {
      await mod.hooks?.onWorkspaceRestored?.(hookCtx);
    }
  }

  for (const member of diff.joined) {
    for (const mod of runtime.modules) {
      await mod.hooks?.onMemberJoined?.(hookCtx, member);
    }
  }

  for (const accountId of diff.paused) {
    await runtime.onCloseMemberSockets?.(accountId, "member_paused");
    for (const mod of runtime.modules) {
      await mod.hooks?.onMemberPaused?.(hookCtx, { accountId });
    }
  }

  for (const member of diff.removed) {
    await runtime.onCloseMemberSockets?.(member.accountId, "member_removed");
    for (const mod of runtime.modules) {
      await mod.hooks?.onMemberRemoved?.(hookCtx, member);
    }
  }

  for (const change of diff.roleChanged) {
    for (const mod of runtime.modules) {
      await mod.hooks?.onMemberRoleChanged?.(hookCtx, change);
    }
  }

  if (diff.keyChanged || diff.joined.length || diff.removed.length || diff.roleChanged.length) {
    for (const [accountId, member] of diff.nextMembers) {
      if (diff.paused.has(accountId)) continue;
      runtime.onBroadcastRosterUpdated?.(accountId, {
        workspaceKey: snapshot.workspaceKey,
        role: member.role,
      });
    }
  }

  return true;
}
