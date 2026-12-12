export interface WorkspaceReplicaScope {
  readonly service: string;
  readonly accountId: string;
  readonly receiptId?: string;
}

export function workspaceScopeKey({ service, accountId }: WorkspaceReplicaScope): string {
  return JSON.stringify([service, accountId]);
}

export const replicaDatabaseFile = "workspace-replica.sqlite";
