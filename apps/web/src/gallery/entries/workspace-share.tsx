import {
  WorkspaceShareCard,
  WorkspaceShareTopBarControls,
} from "../../features/workspaces/workspace-share-card.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import {
  BASE_INVITE_HANDLERS,
  FAILED_ROWS,
  INVITE_LINK_OFF,
  INVITE_LINK_ON,
  MEMBER_ROWS,
  MEMBER_VIEW_MEMBERS,
  MIXED_CHIPS,
  noop,
  NOW,
  OWNER_MEMBERS,
  OWNER_ROWS,
  PENDING_REQUESTS,
  SENT_ROWS,
  SUGGESTIONS,
  TYPING_CHIPS,
} from "./workspace-share-fixtures.tsx";

// Workspace topbar Share popover (board DeskWorkspaceShare, decision 0105, SIGO-587, SIGO-588): owner, typing, chips,
// linkOn, member, and sent states plus the topbar avatar stack + Invite trigger. Feature view, so `covers` stays empty.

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
