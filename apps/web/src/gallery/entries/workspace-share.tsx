import type {
  WorkspaceAccessRequest,
  WorkspaceCollaborator,
  WorkspaceInvitation,
  WorkspaceMember,
} from "@sigo/workspaces/contract";

import type { EmailChip } from "../../features/workspaces/workspace-invitations.ts";
import { WorkspaceInviteLinkFooter } from "../../features/workspaces/workspace-invite-link.tsx";
import {
  WorkspaceShareCard,
  WorkspaceShareTopBarControls,
} from "../../features/workspaces/workspace-share-card.tsx";
import { buildSharePeopleRows } from "../../features/workspaces/workspace-share.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_NOW } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

// Workspace topbar Share popover (board DeskWorkspaceShare, decision 0105, SIGO-587, SIGO-588): owner, typing, chips,
// linkOn, member, and sent states plus the topbar avatar stack + Invite trigger. Feature view, so `covers` stays empty.

const NOW = GALLERY_NOW.getTime();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const noop = () => undefined;

const PENDING_REQUESTS: readonly WorkspaceAccessRequest[] = [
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

const OWNER_MEMBERS: readonly WorkspaceMember[] = [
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

const MEMBER_VIEW_MEMBERS: readonly WorkspaceMember[] = OWNER_MEMBERS.map(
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

const SUGGESTIONS: readonly WorkspaceCollaborator[] = [
  { accountId: "c-joy", name: "Joy Chen", email: "joy.chen@example.com" },
  { accountId: "c-jordan", name: "Jordan Lee", email: "jordan@example.com" },
  { accountId: "c-jose", name: "José Ortiz", email: "jose.ortiz@example.com" },
];

const TYPING_CHIPS: readonly EmailChip[] = [
  { raw: "jonas@example.com", normalized: "jonas@example.com", kind: "valid" },
];

const MIXED_CHIPS: readonly EmailChip[] = [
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

const BASE_INVITE_HANDLERS = {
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

const INVITE_LINK_OFF = (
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

const INVITE_LINK_ON = (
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

const OWNER_ROWS = buildSharePeopleRows({
  members: OWNER_MEMBERS,
  invitations: EXISTING_INVITATIONS,
  now: NOW,
});

const MEMBER_ROWS = buildSharePeopleRows({
  members: MEMBER_VIEW_MEMBERS,
  invitations: [],
  now: NOW,
});

const SENT_ROWS = buildSharePeopleRows({
  members: OWNER_MEMBERS,
  invitations: SENT_INVITATIONS,
  freshEmails: new Set(["jonas@example.com", "joy.chen@example.com", "priya@example.com"]),
  now: NOW,
});

const FAILED_ROWS = buildSharePeopleRows({
  members: OWNER_MEMBERS,
  invitations: EXISTING_INVITATIONS,
  failed: [{ email: "bounce@example.com", role: "member", message: "Could not send email" }],
  now: NOW,
});

function WorkspaceShareGallery() {
  return (
    <>
      <GalleryState title="Topbar controls" code="WorkspaceShareTopBarControls">
        <div className="flex items-center gap-4 rounded-card bg-surface-ground px-3 py-2">
          <WorkspaceShareTopBarControls
            members={OWNER_MEMBERS}
            memberCount={OWNER_MEMBERS.length}
            canInvite
            open={false}
            onOpen={noop}
          />
          <WorkspaceShareTopBarControls
            members={OWNER_MEMBERS}
            memberCount={OWNER_MEMBERS.length}
            canInvite
            open
            onOpen={noop}
          />
          <WorkspaceShareTopBarControls
            members={MEMBER_VIEW_MEMBERS}
            memberCount={MEMBER_VIEW_MEMBERS.length}
            canInvite={false}
            open={false}
            onOpen={noop}
          />
        </div>
      </GalleryState>

      <GalleryState title="Owner" code="state=owner">
        <WorkspaceShareCard
          workspaceName="Payments"
          isOwner
          canInvite
          inviteRow={{
            ...BASE_INVITE_HANDLERS,
            chips: [],
            draft: "",
            suggestions: [],
            showSuggestions: false,
            canSubmit: false,
          }}
          rows={OWNER_ROWS}
          expanded={false}
          inviteLinkFooter={INVITE_LINK_OFF}
          onExpandAll={noop}
          onManageMembers={noop}
        />
      </GalleryState>

      <GalleryState title="Invite link enabled" code="state=linkOn">
        <WorkspaceShareCard
          workspaceName="Payments"
          isOwner
          canInvite
          inviteRow={{
            ...BASE_INVITE_HANDLERS,
            chips: [],
            draft: "",
            suggestions: [],
            showSuggestions: false,
            canSubmit: false,
          }}
          rows={OWNER_ROWS}
          expanded={false}
          inviteLinkFooter={INVITE_LINK_ON}
          onExpandAll={noop}
          onManageMembers={noop}
        />
      </GalleryState>

      <GalleryState title="Typing suggestions" code="state=typing">
        <WorkspaceShareCard
          workspaceName="Payments"
          isOwner
          canInvite
          inviteRow={{
            ...BASE_INVITE_HANDLERS,
            chips: TYPING_CHIPS,
            draft: "jo",
            suggestions: SUGGESTIONS,
            showSuggestions: true,
            focusedVisual: true,
            canSubmit: true,
          }}
          rows={OWNER_ROWS}
          expanded={false}
          inviteLinkFooter={INVITE_LINK_OFF}
          onExpandAll={noop}
          onManageMembers={noop}
        />
      </GalleryState>

      <GalleryState title="Chips validation and quota" code="state=chips">
        <WorkspaceShareCard
          workspaceName="Payments"
          isOwner
          canInvite
          inviteRow={{
            ...BASE_INVITE_HANDLERS,
            chips: MIXED_CHIPS,
            draft: "",
            suggestions: [],
            showSuggestions: false,
            focusedVisual: true,
            canSubmit: true,
          }}
          rows={OWNER_ROWS}
          expanded={false}
          inviteLinkFooter={INVITE_LINK_OFF}
          onExpandAll={noop}
          onManageMembers={noop}
        />
      </GalleryState>

      <GalleryState title="Pending access requests" code="state=requests">
        <WorkspaceShareCard
          workspaceName="Payments"
          isOwner
          canInvite
          inviteRow={{
            ...BASE_INVITE_HANDLERS,
            chips: [],
            draft: "",
            suggestions: [],
            showSuggestions: false,
            canSubmit: false,
          }}
          requests={PENDING_REQUESTS}
          now={NOW}
          rows={OWNER_ROWS}
          expanded={false}
          inviteLinkFooter={INVITE_LINK_OFF}
          onExpandAll={noop}
          onManageMembers={noop}
        />
      </GalleryState>

      <GalleryState title="Member view" code="state=member">
        <WorkspaceShareCard
          workspaceName="Payments"
          isOwner={false}
          canInvite
          inviteRow={{
            ...BASE_INVITE_HANDLERS,
            chips: [],
            draft: "",
            suggestions: [],
            showSuggestions: false,
            canSubmit: false,
          }}
          rows={MEMBER_ROWS}
          expanded={false}
          onExpandAll={noop}
          onManageMembers={noop}
        />
      </GalleryState>

      <GalleryState title="Sent and collapsed" code="state=sent">
        <WorkspaceShareCard
          workspaceName="Payments"
          isOwner
          canInvite
          inviteRow={{
            ...BASE_INVITE_HANDLERS,
            chips: [],
            draft: "",
            suggestions: [],
            showSuggestions: false,
            canSubmit: false,
          }}
          rows={SENT_ROWS}
          expanded={false}
          inviteLinkFooter={INVITE_LINK_OFF}
          onExpandAll={noop}
          onManageMembers={noop}
        />
      </GalleryState>

      <GalleryState title="Failed delivery retry" code="failed">
        <WorkspaceShareCard
          workspaceName="Payments"
          isOwner
          canInvite
          inviteRow={{
            ...BASE_INVITE_HANDLERS,
            chips: [],
            draft: "",
            suggestions: [],
            showSuggestions: false,
            canSubmit: false,
          }}
          rows={FAILED_ROWS}
          expanded={false}
          inviteLinkFooter={INVITE_LINK_OFF}
          onExpandAll={noop}
          onManageMembers={noop}
        />
      </GalleryState>
    </>
  );
}

export const workspaceShareEntries = {
  "workspace-share": { covers: [], render: WorkspaceShareGallery },
} satisfies GalleryGroup;
