import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";

import { hashInvitationToken } from "../domain/invitation-token.ts";
import {
  workspaceAccessRequests,
  workspaceInvitations,
  workspaceInviteLinks,
} from "../infrastructure/schema.ts";
import type { WorkspacesContext } from "./router-context.ts";

export interface WorkspaceGrantPort {
  current(id: string, accountId?: string): Promise<boolean | "paused">;
  begin(
    id: string,
    operation: string,
    actor: string | null,
    subject?: string,
  ): Promise<string | null>;
  finish(id: string, token: string, applied?: boolean): Promise<void>;
}

export async function invitationWorkspace(
  { db }: WorkspacesContext,
  input: { token?: string | undefined; invitationId?: string | undefined },
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: workspaceInvitations.workspaceId })
    .from(workspaceInvitations)
    .where(
      input.token !== undefined
        ? eq(workspaceInvitations.tokenHash, await hashInvitationToken(input.token))
        : eq(workspaceInvitations.id, input.invitationId ?? ""),
    );
  return row?.id;
}

export async function requestWorkspace(
  { db }: WorkspacesContext,
  requestId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: workspaceAccessRequests.workspaceId })
    .from(workspaceAccessRequests)
    .where(eq(workspaceAccessRequests.id, requestId));
  return row?.id;
}

export async function linkWorkspace(
  { db }: WorkspacesContext,
  token: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: workspaceInviteLinks.workspaceId })
    .from(workspaceInviteLinks)
    .where(eq(workspaceInviteLinks.tokenHash, await hashInvitationToken(token)));
  return row?.id;
}

export async function requireGrants(
  context: WorkspacesContext,
  id: string | undefined,
): Promise<void> {
  if (!id) return;
  const current = await context.grants(id).current(id, context.accountId);
  if (!current) throw new ORPCError("NOT_FOUND");
  if (current === "paused")
    throw new ORPCError("MEMBER_PAUSED", { status: 404, message: "Workspace access paused." });
}

export async function verifiedRows<T>(
  context: WorkspacesContext,
  rows: readonly T[],
  workspace: (row: T) => string,
): Promise<T[]> {
  const { grants } = context;
  const allowed = await Promise.all(
    rows.map((row) => grants(workspace(row)).current(workspace(row), context.accountId)),
  );
  return rows.filter((_, i) => allowed[i] === true);
}

// An exception leaves a pending intent. Only a known outcome may release the fence.
export async function grantChange<T extends { readonly ok: boolean }>(
  context: WorkspacesContext,
  id: string | undefined,
  operation: string,
  write: () => Promise<T>,
  subject?: string,
): Promise<T> {
  if (!id)
    throw new ORPCError(operation === "joinByInviteLink" ? "INVITE_LINK_INVALID" : "NOT_FOUND", {
      status: operation === "joinByInviteLink" ? 410 : 404,
    });
  const journal = context.grants(id);
  let token = await journal.begin(id, operation, context.accountId ?? null, subject);
  for (let retry = 0; token === "busy" && retry < 6; retry++) {
    await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** retry));
    token = await journal.begin(id, operation, context.accountId ?? null, subject);
  }
  if (!token || token === "busy") throw new ORPCError("NOT_FOUND");
  const result = await write();
  await journal.finish(id, token, result.ok);
  return result;
}
