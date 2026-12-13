import {
  directoryBackupKey,
  type ContainerMachinePort,
  type DirectoryBackupPort,
  type StoredStateRow,
} from "./cloud-environment-controller-types.ts";

/** Accrued active runtime seconds since the last metered anchor, or an explicit idempotent delta. */
export function computeElapsedSeconds(
  current: StoredStateRow,
  now: number,
  explicitDelta?: number,
): number {
  if (explicitDelta !== undefined) return Math.max(0, Math.floor(explicitDelta));
  if (current.state !== "running") return 0;
  const anchor = current.lastMeteredAt ?? current.startedAt;
  if (anchor === null || now <= anchor) return 0;
  return Math.floor((now - anchor) / 1000);
}

/** Flushes a running container's state to R2, stops it, and returns the new backup key and sequence. */
export async function flushDirectoryBackup(
  container: ContainerMachinePort,
  backups: DirectoryBackupPort,
  environmentId: string,
  current: StoredStateRow,
): Promise<{ key: string | null; seq: number }> {
  let nextBackupKey = current.activeBackupKey;
  let nextBackupSeq = current.backupSeq;
  if (current.containerInstanceId) {
    const alive = await container.isRunning(current.containerInstanceId);
    if (alive) {
      const backup = await container.createDirectoryBackup(current.containerInstanceId);
      nextBackupSeq = current.backupSeq + 1;
      nextBackupKey = directoryBackupKey(environmentId, nextBackupSeq);
      await backups.put(nextBackupKey, backup.payload);
      await container.stop(current.containerInstanceId);
    }
  }
  return { key: nextBackupKey, seq: nextBackupSeq };
}
