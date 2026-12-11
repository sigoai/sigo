import type {
  PreviewInvitationOutput,
  PreviewInviteLinkOutput,
  SpaceColor,
  SpaceInboxInvitationItem,
  SpaceInviteRole,
} from "@sigo/spaces/contract";

// Pure view-state derivation for IOSWorkspaceJoin (board IOSWorkspaceJoin, decision 0105, ADR-0052).

export interface MobileJoinSpaceSummary {
  readonly id: string;
  readonly name: string;
  readonly color: SpaceColor;
  readonly memberCount: number;
}

export interface MobileJoinViewerSummary {
  readonly email: string;
  readonly name: string;
}

export type MobileSpaceJoinTarget =
  | { readonly kind: "token"; readonly token: string; readonly source: "invitation" | "link" }
  | {
      readonly kind: "invitationId";
      readonly invitationId: string;
      readonly spaceId?: string;
      readonly spaceName?: string;
      readonly fallback?: SpaceInboxInvitationItem;
    }
  | { readonly kind: "removed"; readonly spaceName: string };

export type MobileSpaceJoinState =
  | {
      readonly kind: "signedOut";
      readonly source: "invitation";
      readonly space: MobileJoinSpaceSummary;
      readonly role: SpaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
    }
  | {
      readonly kind: "signedOut";
      readonly source: "link";
      readonly space: MobileJoinSpaceSummary;
      readonly role: SpaceInviteRole;
      readonly members: readonly { readonly name: string }[];
    }
  | {
      readonly kind: "ready";
      readonly source: "invitation";
      readonly space: MobileJoinSpaceSummary;
      readonly role: SpaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "ready";
      readonly source: "link";
      readonly space: MobileJoinSpaceSummary;
      readonly role: SpaceInviteRole;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "otherAccount";
      readonly space: MobileJoinSpaceSummary;
      readonly role: SpaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "upgrade";
      readonly source: "invitation";
      readonly space: MobileJoinSpaceSummary;
      readonly role: SpaceInviteRole;
      readonly inviterName: string;
      readonly invitedEmail: string;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
      readonly joinedSpaceName?: string;
    }
  | {
      readonly kind: "upgrade";
      readonly source: "link";
      readonly space: MobileJoinSpaceSummary;
      readonly role: SpaceInviteRole;
      readonly members: readonly { readonly name: string }[];
      readonly viewer: MobileJoinViewerSummary;
      readonly joinedSpaceName?: string;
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
      readonly spaceName: string;
    }
  | {
      readonly kind: "alreadyMember";
      readonly space: MobileJoinSpaceSummary;
      readonly viewer: MobileJoinViewerSummary;
    }
  | {
      readonly kind: "joined";
      readonly space: MobileJoinSpaceSummary;
    };

export function roleLabel(role: SpaceInviteRole): "Member" | "Guest" {
  return role === "guest" ? "Guest" : "Member";
}

export function deriveMobileInvitationState(
  preview: PreviewInvitationOutput,
  options: { readonly forceUpgrade?: boolean } = {},
): MobileSpaceJoinState {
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
        space: preview.space,
        viewer: preview.viewer,
      };
    case "pending": {
      if (!preview.viewer) {
        return {
          kind: "signedOut",
          source: "invitation",
          space: preview.space,
          role: preview.role,
          inviterName: preview.inviterName,
          invitedEmail: preview.invitedEmail,
          members: preview.members,
        };
      }
      if (preview.viewer.alreadyMember) {
        return {
          kind: "alreadyMember",
          space: preview.space,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
        };
      }
      if (options.forceUpgrade) {
        return {
          kind: "upgrade",
          source: "invitation",
          space: preview.space,
          role: preview.role,
          inviterName: preview.inviterName,
          invitedEmail: preview.invitedEmail,
          members: preview.members,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
          ...(preview.viewer.joinedSpaceName !== undefined && {
            joinedSpaceName: preview.viewer.joinedSpaceName,
          }),
        };
      }
      if (!preview.viewer.emailMatches) {
        return {
          kind: "otherAccount",
          space: preview.space,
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
          space: preview.space,
          role: preview.role,
          inviterName: preview.inviterName,
          invitedEmail: preview.invitedEmail,
          members: preview.members,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
          ...(preview.viewer.joinedSpaceName !== undefined && {
            joinedSpaceName: preview.viewer.joinedSpaceName,
          }),
        };
      }
      return {
        kind: "ready",
        source: "invitation",
        space: preview.space,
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
): MobileSpaceJoinState {
  switch (preview.status) {
    case "linkOff":
      return {
        kind: "linkOff",
        ...(preview.viewer && { viewer: preview.viewer }),
      };
    case "alreadyMember":
      return {
        kind: "alreadyMember",
        space: preview.space,
        viewer: preview.viewer,
      };
    case "active": {
      if (!preview.viewer) {
        return {
          kind: "signedOut",
          source: "link",
          space: preview.space,
          role: preview.role,
          members: preview.members,
        };
      }
      if (preview.viewer.alreadyMember) {
        return {
          kind: "alreadyMember",
          space: preview.space,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
        };
      }
      if (options.forceUpgrade || !preview.viewer.canJoin) {
        return {
          kind: "upgrade",
          source: "link",
          space: preview.space,
          role: preview.role,
          members: preview.members,
          viewer: { email: preview.viewer.email, name: preview.viewer.name },
          ...(preview.viewer.joinedSpaceName !== undefined && {
            joinedSpaceName: preview.viewer.joinedSpaceName,
          }),
        };
      }
      return {
        kind: "ready",
        source: "link",
        space: preview.space,
        role: preview.role,
        members: preview.members,
        viewer: { email: preview.viewer.email, name: preview.viewer.name },
      };
    }
  }
}

export function deriveInboxFallbackJoinState(
  item: SpaceInboxInvitationItem,
  viewer: MobileJoinViewerSummary,
  forceUpgrade = false,
): MobileSpaceJoinState {
  const space: MobileJoinSpaceSummary = {
    id: item.space.id,
    name: item.space.name,
    color: item.space.color,
    memberCount: 1,
  };
  const common = {
    source: "invitation" as const,
    space,
    role: item.role,
    inviterName: item.inviterName,
    invitedEmail: viewer.email,
    members: [{ name: item.inviterName }],
    viewer,
  };
  if (forceUpgrade || !item.canJoin) return { kind: "upgrade", ...common };
  return { kind: "ready", ...common };
}

export function spaceInitial(name: string): string {
  return name.trim().slice(0, 1).toLocaleUpperCase() || "S";
}

export function mobileJoinHeading(state: MobileSpaceJoinState): string {
  switch (state.kind) {
    case "signedOut":
    case "ready":
    case "upgrade":
      return state.source === "link"
        ? `You're invited to join ${state.space.name}`
        : `${state.inviterName} invited you to join ${state.space.name} as a ${roleLabel(state.role)}`;
    case "otherAccount":
      return `${state.inviterName} invited you to join ${state.space.name} as a ${roleLabel(state.role)}`;
    case "expired":
      return "This invitation expired";
    case "revoked":
      return "This invitation is no longer valid";
    case "linkOff":
      return "This invite link no longer works";
    case "removed":
      return `You no longer have access to ${state.spaceName}`;
    case "alreadyMember":
      return `You're already in ${state.space.name}`;
    case "joined":
      return `Welcome to ${state.space.name}`;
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
