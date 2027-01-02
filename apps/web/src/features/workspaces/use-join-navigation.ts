import type { AccountProvider } from "@sigo/accounts/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import type { WorkspacesApi } from "@sigo/workspaces/headless";
import type { useNavigate } from "@tanstack/react-router";

import { saveReturnPath } from "../account/account-session.ts";
import { deriveInviteLinkJoinState, deriveWorkspaceJoinState } from "./workspace-join-state.ts";
import { workspacesLink } from "./workspaces-links.ts";

export function useJoinNavigation({
  api,
  service,
  locationPath,
  locationSearch,
  navigate,
}: {
  readonly api: WorkspacesApi;
  readonly service: URL;
  readonly locationPath: string;
  readonly locationSearch: string;
  readonly navigate: ReturnType<typeof useNavigate>;
}) {
  async function openWorkspace(workspaceId: string) {
    let address: string | undefined;
    try {
      ({ address } = await api.client.get({ id: workspaceId }));
    } catch {
      // The Workspaces page opens it from the list, or says what is wrong and offers a retry.
    }
    await navigate({
      ...workspacesLink(address),
      replace: true,
      ...(!address && { state: { workspaceId } }),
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
  metadata:
    | {
        readonly ok: boolean;
        readonly metadata?: { readonly providers: readonly AccountProvider[] };
      }
    | undefined,
): readonly AccountProvider[] {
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

export function joinedWorkspaceFrom(result: { readonly workspace: Workspace }) {
  return result.workspace;
}
