import type { WorkspaceRole } from "../contract.ts";

// In-process control port from the D1 control plane (`sigo-server`) into each Workspace's `WorkspaceStore` Durable Object
// (ADR-0059). Membership, role, and Workspace lifecycle mutations commit in D1 first and then push the updated snapshot
// through this port before the API returns.

export interface WorkspaceRosterMember {
  readonly accountId: string;
  readonly role: WorkspaceRole;
  readonly name?: string | undefined;
}

export interface WorkspaceRosterSnapshot {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly rosterVersion: number;
  readonly deletedAt: number | null;
  readonly members: readonly WorkspaceRosterMember[];
  readonly paused?: readonly WorkspaceRosterMember[];
}

export interface WorkspaceStorePort {
  beginPurge(
    workspaceId: string,
    accountId: string | undefined,
    operationId: string,
  ): Promise<string | null>;
  finishPurge(workspaceId: string, token: string): Promise<void>;
  /** Initializes a newly created Workspace's Durable Object with its initial roster and metadata. */
  initWorkspace(snapshot: WorkspaceRosterSnapshot): Promise<void>;
  /** Pushes an updated member roster, role set, or Workspace key after a D1 control-plane commit. */
  pushRoster(snapshot: WorkspaceRosterSnapshot): Promise<void>;
  /** Notifies the Durable Object that its Workspace was soft-deleted so it rejects connections and schedules purge. */
  notifyWorkspaceDeleted(snapshot: WorkspaceRosterSnapshot): Promise<void>;
  /** Notifies the Durable Object that its Workspace was restored so it cancels purge and resumes connections. */
  notifyWorkspaceRestored(snapshot: WorkspaceRosterSnapshot): Promise<void>;
  /** Permanently purges the Durable Object's storage after the Workspace is purged from D1. */
  notifyWorkspacePurged(workspaceId: string): Promise<void>;
}
