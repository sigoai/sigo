import { WORKSPACE_ERROR_CODES } from "@sigo/workspaces/contract";
import type {
  PreviewInvitationOutput,
  PreviewInviteLinkOutput,
  WorkspaceColor,
  WorkspaceInboxInvitationItem,
  WorkspaceInviteRole,
} from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";

// Pure view-state derivation for IOSWorkspaceJoin (board IOSWorkspaceJoin, decision 0105, ADR-0052).

export interface MobileJoinWorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly color: WorkspaceColor;
  readonly memberCount: number;
}

export interface MobileJoinViewerSummary {
  readonly email: string;
  readonly name: string;
}

export type MobileWorkspaceJoinTarget =
  | { readonly kind: "token"; readonly token: string; readonly source: "invitation" | "link" }
  | {
      readonly kind: "invitationId";
      readonly invitationId: string;
      readonly workspaceId?: string;
      readonly workspaceName?: string;
      readonly fallback?: WorkspaceInboxInvitationItem;
    }
  | { readonly kind: "removed"; readonly workspaceName: string };

export type MobileWorkspaceJoinState =
  | {
      readonly kind: "signedOut";
      readonly source: "invitation";
      readonly workspace: MobileJoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
    }
  | {
      readonly kind: "signedOut";
      readonly source: "link";
      readonly workspace: MobileJoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly members: readonly { readonly name: string }[];
    }
  | {
      readonly kind: "ready";
      readonly source: "invitation";
      readonly workspace: MobileJoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "ready";
      readonly source: "link";
      readonly workspace: MobileJoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "otherAccount";
      readonly workspace: MobileJoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "upgrade";
      readonly source: "invitation";
      readonly workspace: MobileJoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
      readonly joinedWorkspaceName?: string;
    }
  | {
      readonly kind: "upgrade";
      readonly source: "link";
      readonly workspace: MobileJoinWorkspaceSummary;
      readonly role: WorkspaceInviteRole;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
      readonly joinedWorkspaceName?: string;
    }
  | {
      readonly kind: "expired";
      readonly inviterName: string;
      readonly viewer?: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "revoked";
      readonly viewer?: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "linkOff";
      readonly viewer?: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "removed";
      readonly workspaceName: string;
    }
  | {
      readonly kind: "alreadyMember";
      readonly workspace: MobileJoinWorkspaceSummary;
      readonly viewer: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "joined";
      readonly workspace: MobileJoinWorkspaceSummary;
    };

export function roleLabel(role: WorkspaceInviteRole): "Member" | "Guest" {
  return role === "guest" ? "Guest" : "Member";
}

export function deriveMobileInvitationState(
  preview: PreviewInvitationOutput,
  options: { readonly forceUpgrade?: boolean } = {},
): MobileWorkspaceJoinState {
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
      if (options.forceUpgrade) {
        return {
          kind: "upgrade",
          source: "invitation",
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
          source: "invitation",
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

export function deriveMobileInviteLinkState(
  preview: PreviewInviteLinkOutput,
  options: { readonly forceUpgrade?: boolean } = {},
): MobileWorkspaceJoinState {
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
      if (options.forceUpgrade || !preview.viewer.canJoin) {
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

export function deriveInboxFallbackJoinState(
  item: WorkspaceInboxInvitationItem,
  viewer: MobileJoinViewerSummary,
  forceUpgrade = false,
): MobileWorkspaceJoinState {
  const workspace: MobileJoinWorkspaceSummary = {
    id: item.workspace.id,
    name: item.workspace.name,
    color: item.workspace.color,
    memberCount: 1,
  };
  const common = {
    source: "invitation" as const,
    workspace,
    role: item.role,
    inviterName: item.inviterName,
    invitedEmail: viewer.email,
    members: [{ name: item.inviterName }],
    viewer,
  };
  if (forceUpgrade || !item.canJoin) return { kind: "upgrade", ...common };
  return { kind: "ready", ...common };
}

export function workspaceInitial(name: string): string {
  return name.trim().slice(0, 1).toLocaleUpperCase() || "S";
}

export function mobileJoinHeading(state: MobileWorkspaceJoinState): string {
  switch (state.kind) {
    case "signedOut":
    case "ready":
    case "upgrade":
      return state.source === "link"
        ? `You're invited to join ${state.workspace.name}`
        : `${state.inviterName} invited you to join ${state.workspace.name} as a ${roleLabel(state.role)}`;
    case "otherAccount":
      return `${state.inviterName} invited you to join ${state.workspace.name} as a ${roleLabel(state.role)}`;
    case "expired":
      return "This invitation expired";
    case "revoked":
      return "This invitation is no longer valid";
    case "linkOff":
      return "This invite link no longer works";
    case "removed":
      return `You no longer have access to ${state.workspaceName}`;
    case "alreadyMember":
      return `You're already in ${state.workspace.name}`;
    case "joined":
      return `Welcome to ${state.workspace.name}`;
  }
}

export interface AvatarSlot {
  readonly id: string;
  readonly label: string;
  readonly overflow: boolean;
}

export function mobileAvatarSlots(
  members: readonly { readonly name: string }[],
  memberCount: number,
): readonly AvatarSlot[] {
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

export function mobilePresenceSummary(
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

export function joinFailureMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.invitationExpired:
      return "This invitation has expired.";
    case WORKSPACE_ERROR_CODES.invitationRevoked:
    case WORKSPACE_ERROR_CODES.invitationAlreadyAccepted:
      return "This invitation is no longer valid.";
    case WORKSPACE_ERROR_CODES.inviteLinkInvalid:
      return "This invite link no longer works.";
    case WORKSPACE_ERROR_CODES.memberLimitReached:
      return "This Workspace has reached its limit of 200 people.";
    case WORKSPACE_ERROR_CODES.joinLimitReached:
      return "On Free, you can join one other Workspace as a Member.";
    default:
      return "Could not join this Workspace. Please try again.";
  }
}

export function requestAccessErrorMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.accessRequestRateLimited:
      return "You can only request access to this Workspace once every 24 hours.";
    case WORKSPACE_ERROR_CODES.accessRequestAlreadyPending:
      return "Your access request is already pending.";
    case WORKSPACE_ERROR_CODES.notFound:
      return "This Workspace is no longer available.";
    default:
      return "Could not request access. Please try again.";
  }
}
