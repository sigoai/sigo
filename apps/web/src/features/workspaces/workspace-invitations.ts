import type {
  WorkspaceInvitation,
  WorkspaceInviteRole,
  WorkspaceMember,
} from "@sigo/workspaces/contract";
import { z } from "zod";

// Pure logic for Workspace email invitations UI (boards DeskWorkspaceMembers & DeskWorkspaceShare, decision 0105, SIGO-583):
// chip parsing & validation, expiry formatting with <24h attention highlight, and Pending filter search.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const emailSchema = z.email();

export type EmailChipKind = "valid" | "malformed" | "quota" | "alreadyMember";

export interface EmailChip {
  readonly raw: string;
  readonly normalized: string;
  readonly kind: EmailChipKind;
  readonly memberName?: string;
}

/** Type guard narrowing string values from Select/Radio controls to an assignable invite role. */
export function isInviteRole(value: string): value is WorkspaceInviteRole {
  return value === "member" || value === "guest";
}

/** Visible label inside an email chip (`name · Already in <Workspace>` for existing members, raw email otherwise). */
export function emailChipLabel(chip: EmailChip, workspaceName: string): string {
  if (chip.kind === "alreadyMember") {
    return `${chip.memberName ?? chip.raw} · Already in ${workspaceName}`;
  }
  return chip.raw;
}

/** Accessible label describing an email chip's validation or quota state. */
export function emailChipAriaLabel(chip: EmailChip, workspaceName: string): string {
  if (chip.kind === "malformed") return `${chip.raw}, not a valid email`;
  if (chip.kind === "quota") return `${chip.raw}, needs to upgrade to join as a Member`;
  return emailChipLabel(chip, workspaceName);
}

/** True when clicking Invite sends an invitation for this chip (over-quota chips still send, decision 0105). */
export function isSendableEmailChip(chip: EmailChip): boolean {
  return chip.kind === "valid" || chip.kind === "quota";
}

/**
 * Applies server join-quota pre-check results to email chips (decision 0105, SIGO-590).
 * Only `member` invitations can hit the join quota; switching to `guest` clears `quota` chips back to `valid`.
 */
export function applyQuotaToEmailChips(
  chips: readonly EmailChip[],
  quotaEmails: ReadonlySet<string>,
  role: WorkspaceInviteRole,
): EmailChip[] {
  return chips.map((chip) => {
    if (!isSendableEmailChip(chip)) return chip;
    const nextKind: EmailChipKind =
      role === "member" && quotaEmails.has(chip.normalized) ? "quota" : "valid";
    return chip.kind === nextKind ? chip : { ...chip, kind: nextKind };
  });
}

/** Splits pasted or typed email input on commas, semicolons, whitespace, and newlines. */
export function splitEmailTokens(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** Classifies a single email token against the Workspace's known members (when emails are visible to the Owner). */
export function classifyEmailChip(raw: string, members: readonly WorkspaceMember[]): EmailChip {
  const trimmed = raw.trim();
  const normalized = trimmed.toLowerCase();
  if (!emailSchema.safeParse(normalized).success) {
    return { raw: trimmed, normalized, kind: "malformed" };
  }
  const existing = members.find(
    (member) => member.email !== undefined && member.email.toLowerCase() === normalized,
  );
  if (existing) {
    return { raw: trimmed, normalized, kind: "alreadyMember", memberName: existing.name };
  }
  return { raw: trimmed, normalized, kind: "valid" };
}

/** Appends new tokens to an existing chip list without duplicating normalized addresses. */
export function appendEmailChips(
  current: readonly EmailChip[],
  rawText: string,
  members: readonly WorkspaceMember[],
): EmailChip[] {
  const tokens = splitEmailTokens(rawText);
  if (tokens.length === 0) return [...current];
  const seen = new Set(current.map((chip) => chip.normalized));
  const next = [...current];
  for (const token of tokens) {
    const chip = classifyEmailChip(token, members);
    if (seen.has(chip.normalized)) continue;
    seen.add(chip.normalized);
    next.push(chip);
  }
  return next;
}

/** True when an invitation expires in less than 24 hours and should be highlighted in `status-attention`. */
export function isInvitationExpiringSoon(expiresAt: number, now: number): boolean {
  return expiresAt - now < DAY_MS;
}

/** Formats `Expires in 6 days` or `Expires in 18 hours` (decision 0105, DeskWorkspaceMembers). */
export function invitationExpiryLabel(expiresAt: number, now: number): string {
  const remaining = Math.max(0, expiresAt - now);
  if (remaining < HOUR_MS) return "Expires in < 1 hour";
  if (remaining < DAY_MS) {
    const hours = Math.max(1, Math.floor(remaining / HOUR_MS));
    return `Expires in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const days = Math.max(1, Math.floor(remaining / DAY_MS));
  return `Expires in ${days} ${days === 1 ? "day" : "days"}`;
}

/** Filters pending invitations by invitee email or inviter name. */
export function filterInvitations(
  invitations: readonly WorkspaceInvitation[],
  query: string,
): WorkspaceInvitation[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...invitations];
  return invitations.filter((invitation) =>
    [invitation.email, invitation.invitedBy.name].some((text) =>
      text.toLocaleLowerCase().includes(needle),
    ),
  );
}

/** Compact elapsed time for Share popover request rows (`5m ago`, `2h ago`, `3d ago`, `just now`). */
export function compactTimeAgo(createdAt: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - createdAt) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / (24 * 60))}d ago`;
}

/** Spelled-out elapsed time for Members Pending access request rows (`2 hours ago`, `5 minutes ago`). */
export function verboseTimeAgo(createdAt: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - createdAt) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
