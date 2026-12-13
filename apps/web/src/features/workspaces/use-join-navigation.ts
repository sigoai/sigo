import type { AccountProvider } from "@sigo/accounts/contract";
import type { WorkspaceColor } from "@sigo/workspaces/contract";

import type { useNavigate } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";

import { accountEnvironmentsQuery, saveReturnPath } from "../account/account-session.ts";
import { deriveInviteLinkJoinState, deriveWorkspaceJoinState } from "./workspace-join-state.ts";

export function useJoinNavigation({
  service,
  localEnvironmentId,
  locationPath,
  locationSearch,
  navigate,
  queryClient,
}: {
  readonly service: URL;
  readonly localEnvironmentId: string | undefined;
  readonly locationPath: string;
  readonly locationSearch: string;
  readonly navigate: ReturnType<typeof useNavigate>;
  readonly queryClient: QueryClient;
}) {
  async function openWorkspace(workspaceId: string) {
    if (localEnvironmentId) {
      await navigate({
        to: "/computers/$environmentId",
        params: { environmentId: localEnvironmentId },
        search: { workspaces: workspaceId },
        replace: true,
      });
      return;
    }
    try {
      const envs = await queryClient.ensureQueryData(accountEnvironmentsQuery(service));
      const first = envs.environments[0];
      if (first) {
        await navigate({
          to: "/computers/$environmentId",
          params: { environmentId: first.id },
          search: { workspaces: workspaceId },
          replace: true,
        });
        return;
      }
    } catch {
      // Fall back to My computers when environments cannot be read.
    }
    await navigate({ to: "/", search: {}, replace: true });
  }

  async function openPlanUpgrade() {
    // Save this `/join/<token>` path and push history so returning after upgrading brings the person back for one-click Join.
    saveReturnPath(service, `${locationPath}${locationSearch}`);
    if (localEnvironmentId) {
      await navigate({
        to: "/computers/$environmentId",
        params: { environmentId: localEnvironmentId },
        search: { settings: "plan" },
      });
      return;
    }
    try {
      const envs = await queryClient.ensureQueryData(accountEnvironmentsQuery(service));
      const first = envs.environments[0];
      if (first) {
        await navigate({
          to: "/computers/$environmentId",
          params: { environmentId: first.id },
          search: { settings: "plan" },
        });
        return;
      }
    } catch {
      // Fall back to home with Plan settings when environments cannot be read.
    }
    await navigate({ to: "/", search: { settings: "plan" } });
  }

  async function leaveJoinPage() {
    if (localEnvironmentId) {
      await navigate({
        to: "/computers/$environmentId",
        params: { environmentId: localEnvironmentId },
        search: {},
        replace: true,
      });
      return;
    }
    await navigate({ to: "/", search: {}, replace: true });
  }

  return { openWorkspace, openPlanUpgrade, leaveJoinPage };
}

export function joinAuthRevision(
  isDesktop: boolean,
  desktopData: { readonly kind: string; readonly account?: { readonly email: string } } | undefined,
  browserUserId: string | undefined,
): string {
  if (isDesktop) {
    return desktopData?.kind === "signed_in"
      ? (desktopData.account?.email ?? "signed-out")
      : "signed-out";
  }
  return browserUserId ?? "signed-out";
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
