// Space test factory (ADR-0052): the one place server tests put people into Spaces and seed Spaces the API cannot
// reach (bulk limits, deleted rows). Membership rows are written the way the membership operations write them (role,
// `via`, `invited_by`, and a `joined` event), so tests can move to the invitation and join APIs without changing callers.
import { randomUUID } from "node:crypto";

import type { SpaceMemberVia, SpaceRole } from "@sigo/spaces/contract";

import type { TestAccount } from "./accounts.ts";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
}

interface D1Like {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
}

export type TestMemberRole = Exclude<SpaceRole, "owner">;
export type TestMemberVia = Exclude<SpaceMemberVia, "created">;

export interface AddSpaceMemberOptions {
  readonly role?: TestMemberRole;
  readonly via?: TestMemberVia;
  readonly invitedBy?: TestAccount;
  readonly joinedAt?: number;
}

function joinedEvent(
  d1: D1Like,
  spaceId: unknown,
  accountId: string,
  role: string,
  via: string,
  actorAccountId: string | null,
  at: number,
) {
  return d1
    .prepare(
      "INSERT INTO space_member_events (id, space_id, kind, actor_account_id, subject_account_id, role, via, created_at) VALUES (?, ?, 'joined', ?, ?, ?, ?, ?)",
    )
    .bind(randomUUID(), spaceId, actorAccountId, accountId, role, via, at);
}

/** Adds `account` to the Space as a Member (default) or Guest, joined via invitation unless told otherwise. */
export async function addSpaceMember(
  d1: D1Like,
  spaceId: unknown,
  account: TestAccount,
  options: AddSpaceMemberOptions = {},
): Promise<void> {
  const role = options.role ?? "member";
  const via = options.via ?? "invitation";
  const joinedAt = options.joinedAt ?? Date.now();
  const invitedBy = options.invitedBy?.accountId ?? null;
  await d1.batch([
    d1
      .prepare(
        "INSERT INTO space_memberships (space_id, account_id, role, joined_at, invited_by, via) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(spaceId, account.accountId, role, joinedAt, invitedBy, via),
    joinedEvent(d1, spaceId, account.accountId, role, via, invitedBy, joinedAt),
  ]);
}

export interface SeedSpaceInput {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly deletedAt?: number;
}

/** Seeds Spaces owned by `owner` with their Owner memberships, bypassing the API (and its limits) entirely. */
export async function seedSpaces(
  d1: D1Like,
  owner: TestAccount,
  seeds: readonly SeedSpaceInput[],
  options: { readonly withOwnerMembership?: boolean } = {},
): Promise<void> {
  const now = Date.now();
  const withMembership = options.withOwnerMembership ?? true;
  await d1.batch(
    seeds.flatMap(({ id, name, key, deletedAt }) => [
      d1
        .prepare(
          "INSERT INTO spaces (id, owner_account_id, name, key, color, version, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, 'tile-1', 1, ?, ?, ?)",
        )
        .bind(id, owner.accountId, name, key, now, now, deletedAt ?? null),
      ...(withMembership
        ? [
            d1
              .prepare(
                "INSERT INTO space_memberships (space_id, account_id, role, joined_at, invited_by, via) VALUES (?, ?, 'owner', ?, NULL, 'created')",
              )
              .bind(id, owner.accountId, now),
            joinedEvent(d1, id, owner.accountId, "owner", "created", owner.accountId, now),
          ]
        : []),
    ]),
  );
}
