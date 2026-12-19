import type { AccountProvider } from "@sigo/accounts/contract";
import type { WorkspaceColor } from "@sigo/workspaces/contract";
import type { useNavigate } from "@tanstack/react-router";

import { saveReturnPath } from "../account/account-session.ts";
import { deriveInviteLinkJoinState, deriveWorkspaceJoinState } from "./workspace-join-state.ts";

export function useJoinNavigation({
  service,
  locationPath,
  locationSearch,
  navigate,
}: {
  readonly service: URL;
  readonly locationPath: string;
  readonly locationSearch: string;
  readonly navigate: ReturnType<typeof useNavigate>;
}) {
  async function openWorkspace(workspaceId: string) {
    await navigate({
      to: "/",
      search: { workspaces: workspaceId },
      replace: true,
    });
  }

  async function openPlanUpgrade() {
    // Save this `/join/<token>` path and push history so returning after upgrading brings the person back for one-click Join.
    saveReturnPath(service, `${locationPath}${locationSearch}`);
    await navigate({ to: "/", search: { settings: "plan" } });
  }

  async function leaveJoinPage() {
    await navigate({ to: "/", search: {}, replace: true });
  }

  return { openWorkspace, openPlanUpgrade, leaveJoinPage };
}

export function joinAuthRevision(
  browserUserId: string | undefined,
  desktopAccountId?: string,
): string {
  return desktopAccountId ?? browserUserId ?? "signed-out";
}

export function isJoinTokenDead(
  isLink: boolean,
  linkStatus: string | undefined,
  invitationStatus: string | undefined,
): boolean {
  return isLink
    ? linkStatus === "linkOff"
    : invitationStatus === "expired" || invitationStatus === "revoked";
}

export function joinProviders(
  isDesktop: boolean,
  metadata:
    | {
        readonly ok: boolean;
        readonly metadata?: { readonly providers: readonly AccountProvider[] };
      }
    | undefined,
): readonly AccountProvider[] {
  if (isDesktop) return ["github", "google"];
  return metadata?.ok ? (metadata.metadata?.providers ?? []) : [];
}

export function resolveJoinViewState(
  isLink: boolean,
  link: Parameters<typeof deriveInviteLinkJoinState>[0] | undefined,
  invitation: Parameters<typeof deriveWorkspaceJoinState>[0] | undefined,
  joinedWorkspace: Parameters<typeof deriveInviteLinkJoinState>[1],
  joinLimitHit: boolean,
): ReturnType<typeof deriveWorkspaceJoinState> | undefined {
  if (isLink) {
    return link ? deriveInviteLinkJoinState(link, joinedWorkspace, joinLimitHit) : undefined;
  }
  return invitation
    ? deriveWorkspaceJoinState(invitation, joinedWorkspace, joinLimitHit)
    : undefined;
}

export function joinedWorkspaceFrom(result: {
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    readonly color: WorkspaceColor;
    readonly memberCount: number;
  };
}) {
  return result.workspace;
}
