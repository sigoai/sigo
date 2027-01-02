// Workspace test factory (ADR-0052): the one place server tests put people into Workspaces and seed Workspaces the API cannot
// reach (bulk limits, deleted rows). Membership rows are written the way the membership operations write them (role,
// `via`, `invited_by`, and a `joined` event), so tests can move to the invitation and join APIs without changing callers.
import { randomUUID } from "node:crypto";

import {
  workspaceAddressFrom,
  type WorkspaceMemberVia,
  type WorkspaceRole,
} from "@sigo/workspaces/contract";

import type { TestAccount } from "./accounts.ts";
import { certifyBaseline, certifyGrantChange } from "./grant-fixtures.ts";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
}

interface D1Like {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
}

export type TestMemberRole = Exclude<WorkspaceRole, "owner">;
export type TestMemberVia = Exclude<WorkspaceMemberVia, "created">;

export interface AddWorkspaceMemberOptions {
  readonly role?: TestMemberRole;
  readonly via?: TestMemberVia;
  readonly invitedBy?: TestAccount;
  readonly joinedAt?: number;
}

function joinedEvent(
  d1: D1Like,
  workspaceId: unknown,
  accountId: string,
  role: string,
  via: string,
  actorAccountId: string | null,
  at: number,
) {
  return d1
    .prepare(
      "INSERT INTO workspace_member_events (id, workspace_id, kind, actor_account_id, subject_account_id, role, via, created_at) VALUES (?, ?, 'joined', ?, ?, ?, ?, ?)",
    )
    .bind(randomUUID(), workspaceId, actorAccountId, accountId, role, via, at);
}

/** Adds `account` to the Workspace as a Member (default) or Guest, joined via invitation unless told otherwise. */
export async function addWorkspaceMember(
  d1: D1Like,
  workspaceId: unknown,
  account: TestAccount,
  options: AddWorkspaceMemberOptions = {},
): Promise<void> {
  const role = options.role ?? "member";
  const via = options.via ?? "invitation";
  const joinedAt = options.joinedAt ?? Date.now();
  const invitedBy = options.invitedBy?.accountId ?? null;
  await certifyGrantChange(d1, workspaceId, () =>
    d1.batch([
      d1
        .prepare(
          "INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, invited_by, via) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(workspaceId, account.accountId, role, joinedAt, invitedBy, via),
      d1
        .prepare("UPDATE workspaces SET roster_version = roster_version + 1 WHERE id = ?")
        .bind(workspaceId),
      joinedEvent(d1, workspaceId, account.accountId, role, via, invitedBy, joinedAt),
    ]),
  );
}

export interface SeedWorkspaceInput {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly address?: string;
  readonly deletedAt?: number;
}

/** Seeds Workspaces owned by `owner` with their Owner memberships, bypassing the API (and its limits) entirely. */
export async function seedWorkspaces(
  d1: D1Like,
  owner: TestAccount,
  seeds: readonly SeedWorkspaceInput[],
  options: { readonly withOwnerMembership?: boolean } = {},
): Promise<void> {
  const now = Date.now();
  const withMembership = options.withOwnerMembership ?? true;
  await d1.batch(
    seeds.flatMap(({ id, name, key, deletedAt, address }) => [
      d1
        .prepare(
          "INSERT INTO workspaces (id, owner_account_id, name, key, address, color, version, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, 'tile-1', 1, ?, ?, ?)",
        )
        .bind(
          id,
          owner.accountId,
          name,
          key,
          address ?? workspaceAddressFrom(name, key) ?? key.toLowerCase(),
          now,
          now,
          deletedAt ?? null,
        ),
      ...(withMembership
        ? [
            d1
              .prepare(
                "INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, invited_by, via) VALUES (?, ?, 'owner', ?, NULL, 'created')",
              )
              .bind(id, owner.accountId, now),
            joinedEvent(d1, id, owner.accountId, "owner", "created", owner.accountId, now),
          ]
        : []),
    ]),
  );
  if (withMembership) await Promise.all(seeds.map(({ id }) => certifyBaseline(d1, id)));
}
