import { workspaceMemberSchema, type WorkspaceMember } from "@sigo/workspaces/contract";
import type { useWorkspaceMembers } from "@sigo/workspaces/headless";
import { useEffect } from "react";
import { z } from "zod";

// The members of a Workspace as this device knew them last, so that a comment can name them and Tasks keep the
// names of their people without a connection. It goes with the Workspace and with the account, like the list of
// Workspaces (`sigo:workspaces-cache:v1:*`).

const MEMBERS_CACHE_PREFIX = "sigo:workspace-members-cache:v1:";

function knownMembersKey(serviceOrigin: string, workspaceId: string): string {
  return `sigo:workspace-members-cache:v1:${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}`;
}

const membersSchema = z.array(workspaceMemberSchema);

function readKnownMembers(
  serviceOrigin: string,
  workspaceId: string,
): readonly WorkspaceMember[] | undefined {
  try {
    const raw = localStorage.getItem(knownMembersKey(serviceOrigin, workspaceId));
    return raw ? membersSchema.safeParse(JSON.parse(raw)).data : undefined;
  } catch {
    // Storage is blocked or the value is damaged: the Service says who the members are.
    return undefined;
  }
}

export function writeKnownMembers(
  serviceOrigin: string,
  workspaceId: string,
  members: readonly WorkspaceMember[],
): void {
  try {
    localStorage.setItem(knownMembersKey(serviceOrigin, workspaceId), JSON.stringify(members));
  } catch {
    // Storage is full or blocked: the members are known while the page is open.
  }
}

/** Forgets the members of one Workspace, or of all of them on sign-out. */
export function clearKnownMembers(serviceOrigin: string, workspaceId?: string): void {
  const prefix = `${MEMBERS_CACHE_PREFIX}${encodeURIComponent(serviceOrigin)}:`;
  const only = workspaceId === undefined ? undefined : knownMembersKey(serviceOrigin, workspaceId);
  try {
    const keys = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "");
    for (const key of keys)
      if (only === undefined ? key.startsWith(prefix) : key === only) localStorage.removeItem(key);
  } catch {
    // Storage is blocked, so nothing was kept.
  }
}

const NOBODY: readonly WorkspaceMember[] = [];

/** The members of a Workspace: those of the Service, else those this device knew last. */
export function useKnownMembers(
  api: { readonly origin: string },
  workspaceId: string | undefined,
  { data }: Pick<ReturnType<typeof useWorkspaceMembers>, "data">,
): readonly WorkspaceMember[] {
  useEffect(() => {
    if (workspaceId && data) writeKnownMembers(api.origin, workspaceId, data);
  }, [api.origin, workspaceId, data]);
  if (data) return data;
  return (workspaceId && readKnownMembers(api.origin, workspaceId)) || NOBODY;
}
