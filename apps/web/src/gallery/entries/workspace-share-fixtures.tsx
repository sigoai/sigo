import type {
  WorkspaceAccessRequest,
  WorkspaceCollaborator,
  WorkspaceInvitation,
  WorkspaceMember,
} from "@sigo/workspaces/contract";

import type { EmailChip } from "../../features/workspaces/workspace-invitations.ts";
import { WorkspaceInviteLinkFooter } from "../../features/workspaces/workspace-invite-link.tsx";
import { buildSharePeopleRows } from "../../features/workspaces/workspace-share.ts";
import { GALLERY_NOW } from "../fixtures.ts";

// Static data behind the Workspace Share gallery states, kept apart from the rendering module.

export const NOW = GALLERY_NOW.getTime();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const noop = () => undefined;

export const PENDING_REQUESTS: readonly WorkspaceAccessRequest[] = [
  {
    id: "req-raj",
    workspaceId: "s-pay",
    accountId: "a-raj",
    requesterName: "Raj Patel",
    requesterEmail: "raj@example.com",
    message: null,
    createdAt: NOW - 5 * MINUTE,
  },
  {
    id: "req-nora",
    workspaceId: "s-pay",
    accountId: "a-nora",
    requesterName: "Nora Kim",
    requesterEmail: "nora.kim@example.com",
    message: null,
    createdAt: NOW - 2 * HOUR,
  },
];

export const OWNER_MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "a-leen",
    name: "Leen",
    email: "leen@example.com",
    role: "owner",
    via: "created",
    joinedAt: NOW - 60 * DAY,
    you: true,
  },
  {
    accountId: "a-ana",
    name: "Ana",
    email: "ana@example.com",
    role: "member",
    via: "link",
    joinedAt: NOW - 10 * DAY,
    you: false,
  },
  {
    accountId: "a-ken",
    name: "Ken",
    email: "ken.sato@example.com",
    role: "member",
    via: "request",
    joinedAt: NOW - 20 * DAY,
    you: false,
  },
  {
    accountId: "a-mei",
    name: "Mei",
    email: "mei@example.com",
    role: "member",
    via: "invitation",
    joinedAt: NOW - 40 * DAY,
    you: false,
  },
  {
    accountId: "a-sam",
    name: "Sam",
    email: "sam.rivera@example.com",
    role: "guest",
    via: "invitation",
    joinedAt: NOW - 5 * DAY,
    you: false,
  },
];

export const MEMBER_VIEW_MEMBERS: readonly WorkspaceMember[] = OWNER_MEMBERS.map(
  ({ email: _email, ...member }) => ({
    ...member,
    you: member.accountId === "a-mei",
  }),
);

const EXISTING_INVITATIONS: readonly WorkspaceInvitation[] = [
  {
    id: "inv-tom",
    workspaceId: "s-pay",
    email: "tom@example.com",
    role: "member",
    invitedBy: { accountId: "a-leen", name: "Leen" },
    createdAt: NOW - DAY,
    expiresAt: NOW + 6 * DAY + HOUR,
    canRevoke: true,
  },
];

const SENT_INVITATIONS: readonly WorkspaceInvitation[] = [
  {
    id: "inv-jonas",
    workspaceId: "s-pay",
    email: "jonas@example.com",
    role: "member",
    invitedBy: { accountId: "a-leen", name: "Leen" },
    createdAt: NOW,
    expiresAt: NOW + 7 * DAY,
    canRevoke: true,
  },
  {
    id: "inv-joy",
    workspaceId: "s-pay",
    email: "joy.chen@example.com",
    role: "member",
    invitedBy: { accountId: "a-leen", name: "Leen" },
    createdAt: NOW - 1000,
    expiresAt: NOW + 7 * DAY,
    canRevoke: true,
  },
  {
    id: "inv-priya",
    workspaceId: "s-pay",
    email: "priya@example.com",
    role: "member",
    invitedBy: { accountId: "a-leen", name: "Leen" },
    createdAt: NOW - 2000,
    expiresAt: NOW + 7 * DAY,
    canRevoke: true,
  },
  ...EXISTING_INVITATIONS,
];

export const SUGGESTIONS: readonly WorkspaceCollaborator[] = [
  { accountId: "c-joy", name: "Joy Chen", email: "joy.chen@example.com" },
  { accountId: "c-jordan", name: "Jordan Lee", email: "jordan@example.com" },
  { accountId: "c-jose", name: "José Ortiz", email: "jose.ortiz@example.com" },
];

export const TYPING_CHIPS: readonly EmailChip[] = [
  { raw: "jonas@example.com", normalized: "jonas@example.com", kind: "valid" },
];

export const MIXED_CHIPS: readonly EmailChip[] = [
  { raw: "jonas@example.com", normalized: "jonas@example.com", kind: "valid" },
  { raw: "joy.chen@exmaple", normalized: "joy.chen@exmaple", kind: "malformed" },
  { raw: "priya@example.com", normalized: "priya@example.com", kind: "quota" },
  {
    raw: "ken.sato@example.com",
    normalized: "ken.sato@example.com",
    kind: "alreadyMember",
    memberName: "Ken",
  },
];

export const BASE_INVITE_HANDLERS = {
  role: "member" as const,
  activeSuggestionIndex: 0,
  onDraftChange: noop,
  onDraftKeyDown: noop,
  onDraftPaste: noop,
  onRemoveChip: noop,
  onPickSuggestion: noop,
  onRoleChange: noop,
  onInviteAsGuest: noop,
  onSubmit: noop,
};

export const INVITE_LINK_OFF = (
  <WorkspaceInviteLinkFooter
    enabled={false}
    role="member"
    expires="never"
    onToggle={noop}
    onChangeRole={noop}
    onChangeExpiry={noop}
    onCopyLink={noop}
    onRequestReset={noop}
  />
);

export const INVITE_LINK_ON = (
  <WorkspaceInviteLinkFooter
    enabled
    role="member"
    expires="never"
    onToggle={noop}
    onChangeRole={noop}
    onChangeExpiry={noop}
    onCopyLink={noop}
    onRequestReset={noop}
  />
);

export const OWNER_ROWS = buildSharePeopleRows({
  members: OWNER_MEMBERS,
  invitations: EXISTING_INVITATIONS,
  now: NOW,
});

export const MEMBER_ROWS = buildSharePeopleRows({
  members: MEMBER_VIEW_MEMBERS,
  invitations: [],
  now: NOW,
});

export const SENT_ROWS = buildSharePeopleRows({
  members: OWNER_MEMBERS,
  invitations: SENT_INVITATIONS,
  freshEmails: new Set(["jonas@example.com", "joy.chen@example.com", "priya@example.com"]),
  now: NOW,
});

export const FAILED_ROWS = buildSharePeopleRows({
  members: OWNER_MEMBERS,
  invitations: EXISTING_INVITATIONS,
  failed: [{ email: "bounce@example.com", role: "member", message: "Could not send email" }],
  now: NOW,
});
