// Workspace join sheet overlay: passes the current viewer and account-switch intent through to the sheet.
import type { ComponentProps } from "react";

import { WorkspaceJoinSheet } from "./workspace-join-sheet.tsx";

type WorkspaceJoinSheetProps = ComponentProps<typeof WorkspaceJoinSheet>;

export function WorkspaceJoinOverlay({
  service,
  target,
  viewer,
  onClose,
  onJoined,
  onUseAnotherAccount,
  onGoToInbox,
  onRequestSignIn,
  onLarkSignIn,
}: {
  readonly service: WorkspaceJoinSheetProps["service"];
  readonly target: WorkspaceJoinSheetProps["target"];
  readonly viewer: WorkspaceJoinSheetProps["viewer"];
  readonly onClose: WorkspaceJoinSheetProps["onClose"];
  readonly onJoined: WorkspaceJoinSheetProps["onJoined"];
  readonly onUseAnotherAccount: WorkspaceJoinSheetProps["onUseAnotherAccount"];
  readonly onGoToInbox: WorkspaceJoinSheetProps["onGoToInbox"];
  readonly onRequestSignIn: WorkspaceJoinSheetProps["onRequestSignIn"];
  readonly onLarkSignIn: WorkspaceJoinSheetProps["onLarkSignIn"];
}) {
  return (
    <WorkspaceJoinSheet
      service={service}
      target={target}
      viewer={viewer}
      onClose={onClose}
      onJoined={onJoined}
      onUseAnotherAccount={onUseAnotherAccount}
      onGoToInbox={onGoToInbox}
      onRequestSignIn={onRequestSignIn}
      onLarkSignIn={onLarkSignIn}
    />
  );
}
