// Account home Workspace props: keeps the shared-container identifiers inside Workspace code (ADR-0056).
import type { ComponentProps } from "react";

import type { AccountHome } from "../account/account-home.tsx";

type AccountHomeProps = ComponentProps<typeof AccountHome>;
type Container = { readonly id: string; readonly name: string };

export function accountHomeContainerProps(input: {
  readonly active: Container | undefined;
  readonly onJoined: (container: Container) => void;
  readonly onOpenJoin: AccountHomeProps["onOpenWorkspaceJoin"];
  readonly onRemoved: AccountHomeProps["onActiveWorkspaceRemoved"];
}): Pick<
  AccountHomeProps,
  "activeWorkspace" | "onWorkspaceJoined" | "onOpenWorkspaceJoin" | "onActiveWorkspaceRemoved"
> {
  return {
    activeWorkspace: input.active,
    onWorkspaceJoined: input.onJoined,
    onOpenWorkspaceJoin: input.onOpenJoin,
    onActiveWorkspaceRemoved: input.onRemoved,
  };
}
