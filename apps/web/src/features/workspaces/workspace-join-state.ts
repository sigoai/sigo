import type {
  PreviewInvitationOutput,
  PreviewInviteLinkOutput,
  WorkspaceColor,
  WorkspaceInviteRole,
} from "@sigo/workspaces/contract";

import { ROLE_LABEL } from "./workspace-members.ts";

// Pure view-state derivation for `/join/$token` (board WebWorkspaceJoin, decision 0105, SIGO-583 & SIGO-588).

export interface JoinWorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly color: WorkspaceColor;
  readonly memberCount: number;
}

export interface JoinViewerSummary {
  readonly email: string;
  readonly name: string;
}

export type WorkspaceJoinState =
  | {
      readonly kind: "signedOut";
      readonly source: "invitation";
      readonly workspace: JoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
    }
  | {
      readonly kind: "signedOut";
      readonly source: "link";
      readonly workspace: JoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly members: readonly { readonly name: string }[];
    }
  | {
      readonly kind: "ready";
      readonly source: "invitation";
      readonly workspace: JoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: JoinViewerSummary;
    }
  | {
      readonly kind: "ready";
      readonly source: "link";
      readonly workspace: JoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: JoinViewerSummary;
    }
  | {
      readonly kind: "otherAccount";
      readonly workspace: JoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: JoinViewerSummary;
    }
  | {
      readonly kind: "upgrade";
      readonly source?: "invitation";
      readonly workspace: JoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: JoinViewerSummary;
      readonly joinedWorkspaceName?: string;
    }
  | {
      readonly kind: "upgrade";
      readonly source: "link";
      readonly workspace: JoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: JoinViewerSummary;
      readonly joinedWorkspaceName?: string;
    }
  | {
      readonly kind: "expired";
      readonly inviterName: string;
      readonly viewer?: JoinViewerSummary;
    }
  | {
      readonly kind: "revoked";
      readonly viewer?: JoinViewerSummary;
    }
  | {
      readonly kind: "linkOff";
      readonly viewer?: JoinViewerSummary;
    }
  | {
      readonly kind: "alreadyMember";
      readonly workspace: JoinWorkspaceSummary;
      readonly viewer: JoinViewerSummary;
    }
  | {
      readonly kind: "joined";
      readonly workspace: JoinWorkspaceSummary;
      readonly viewer: JoinViewerSummary;
    };

export function deriveWorkspaceJoinState(
  preview: PreviewInvitationOutput,
  joinedWorkspace?: JoinWorkspaceSummary,
  forceUpgrade = false,
): WorkspaceJoinState {
  if (joinedWorkspace && preview.viewer) {
    return {
      kind: "joined",
      workspace: joinedWorkspace,
      viewer: { email: preview.viewer.email, name: preview.viewer.name },
    };
  }
  switch (preview.status) {
    case "expired":
      return {
        kind: "expired",
        inviterName: preview.inviterName,
        ...(preview.viewer && { viewer: preview.viewer }),
      };
    case "revoked":
      return {
        kind: "revoked",
        ...(preview.viewer && { viewer: preview.viewer }),
      };
    case "alreadyMember":
      return {
        kind: "alreadyMember",
        workspace: preview.workspace,
        viewer: preview.viewer,
      };
    case "pending": {
      if (!preview.viewer) {
        return {
          kind: "signedOut",
          source: "invitation",
          workspace: preview.workspace,
          role: preview.role,
          inviterName: preview.inviterName,
          invitedEmail: preview.invitedEmail,
          members: preview.members,
        };
      }
      if (preview.viewer.alreadyMember) {
        return {
          kind: "alreadyMember",
          workspace: preview.workspace,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
        };
      }
      if (forceUpgrade) {
        return {
          kind: "upgrade",
          workspace: preview.workspace,
          role: preview.role,
          inviterName: preview.inviterName,
          invitedEmail: preview.invitedEmail,
          members: preview.members,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
          ...(preview.viewer.joinedWorkspaceName !== undefined && {
            joinedWorkspaceName: preview.viewer.joinedWorkspaceName,
          }),
        };
      }
      if (!preview.viewer.emailMatches) {
        return {
          kind: "otherAccount",
          workspace: preview.workspace,
          role: preview.role,
          inviterName: preview.inviterName,
          invitedEmail: preview.invitedEmail,
          members: preview.members,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
        };
      }
      if (!preview.viewer.canJoin) {
        return {
          kind: "upgrade",
          workspace: preview.workspace,
          role: preview.role,
          inviterName: preview.inviterName,
          invitedEmail: preview.invitedEmail,
          members: preview.members,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
          ...(preview.viewer.joinedWorkspaceName !== undefined && {
            joinedWorkspaceName: preview.viewer.joinedWorkspaceName,
          }),
        };
      }
      return {
        kind: "ready",
        source: "invitation",
        workspace: preview.workspace,
        role: preview.role,
        inviterName: preview.inviterName,
        invitedEmail: preview.invitedEmail,
        members: preview.members,
        viewer: { email: preview.viewer.email, name: preview.viewer.name },
      };
    }
  }
}

export function deriveInviteLinkJoinState(
  preview: PreviewInviteLinkOutput,
  joinedWorkspace?: JoinWorkspaceSummary,
  forceUpgrade = false,
): WorkspaceJoinState {
  if (joinedWorkspace && preview.viewer) {
    return {
      kind: "joined",
      workspace: joinedWorkspace,
      viewer: { email: preview.viewer.email, name: preview.viewer.name },
    };
  }
  switch (preview.status) {
    case "linkOff":
      return {
        kind: "linkOff",
        ...(preview.viewer && { viewer: preview.viewer }),
      };
    case "alreadyMember":
      return {
        kind: "alreadyMember",
        workspace: preview.workspace,
        viewer: preview.viewer,
      };
    case "active": {
      if (!preview.viewer) {
        return {
          kind: "signedOut",
          source: "link",
          workspace: preview.workspace,
          role: preview.role,
          members: preview.members,
        };
      }
      if (preview.viewer.alreadyMember) {
        return {
          kind: "alreadyMember",
          workspace: preview.workspace,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
        };
      }
      if (forceUpgrade || !preview.viewer.canJoin) {
        return {
          kind: "upgrade",
          source: "link",
          workspace: preview.workspace,
          role: preview.role,
          members: preview.members,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
          ...(preview.viewer.joinedWorkspaceName !== undefined && {
            joinedWorkspaceName: preview.viewer.joinedWorkspaceName,
          }),
        };
      }
      return {
        kind: "ready",
        source: "link",
        workspace: preview.workspace,
        role: preview.role,
        members: preview.members,
        viewer: { email: preview.viewer.email, name: preview.viewer.name },
      };
    }
  }
}

export function invitationHeading(
  inviterName: string,
  workspaceName: string,
  role: WorkspaceInviteRole,
): string {
  return `${inviterName} invited you to join ${workspaceName} as a ${ROLE_LABEL[role]}`;
}

export function inviteLinkHeading(workspaceName: string): string {
  return `You're invited to join ${workspaceName}`;
}

/** Formats the avatar stack (up to 4 slots, with `+N` overflow) for `WebWorkspaceJoin`. */
export function memberAvatarSlots(
  members: readonly { readonly name: string }[],
  memberCount: number,
): readonly { readonly id: string; readonly label: string; readonly overflow: boolean }[] {
  if (memberCount > 4) {
    const shown = members.slice(0, 3);
    const remaining = Math.max(1, memberCount - shown.length);
    return [
      ...shown.map(({ name }, slot) => ({
        id: `member-${slot}-${name}`,
        label: name.trim().slice(0, 1).toLocaleUpperCase() || "?",
        overflow: false,
      })),
      { id: "overflow", label: `+${remaining}`, overflow: true },
    ];
  }
  return members.slice(0, 4).map(({ name }, slot) => ({
    id: `member-${slot}-${name}`,
    label: name.trim().slice(0, 1).toLocaleUpperCase() || "?",
    overflow: false,
  }));
}

/** Formats `Leen, Ken, and 3 others are here` for `WebWorkspaceJoin`. */
export function memberPresenceSummary(
  members: readonly { readonly name: string }[],
  memberCount: number,
): string {
  const first = members[0]?.name;
  const second = members[1]?.name;
  if (!first) return memberCount === 1 ? "1 person is here" : `${memberCount} people are here`;
  if (memberCount <= 1 || !second) return `${first} is here`;
  if (memberCount === 2) return `${first} and ${second} are here`;
  const others = memberCount - 2;
  return `${first}, ${second}, and ${others} ${others === 1 ? "other" : "others"} are here`;
}
