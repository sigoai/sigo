import { Button, EmptyPage } from "../../ui/index.ts";
import { WorkspacesLoading } from "../workspaces/workspaces-status.tsx";
import type { DesktopHost } from "./desktop-host.ts";
import { useDesktopHostSnapshot } from "./use-desktop-host.ts";

const ABOUT = {
  workspaces: {
    art: "tasks",
    title: "One place for your team’s work",
    detail: "Sign in to see your Workspaces.",
  },
  explainers: {
    art: "page",
    title: "My Explainers",
    detail: "Sign in to see your Explainers.",
  },
} as const;

/** A page of the Workspaces place without an account (DeskNavigation `place=workspaces, state=signedOut`). */
export function DesktopSignedOutPage({
  about,
  service,
  desktopHost,
}: {
  readonly about: keyof typeof ABOUT;
  readonly service: URL;
  readonly desktopHost: DesktopHost;
}) {
  const snapshot = useDesktopHostSnapshot(desktopHost);
  // Native did not say yet whether somebody is signed in.
  if (snapshot?.status === "pending") return <WorkspacesLoading />;
  return (
    <EmptyPage {...ABOUT[about]}>
      <Button
        variant="primary"
        onClick={() => desktopHost.requestNativeSignIn("user_action", service.origin)}
      >
        Sign in
      </Button>
    </EmptyPage>
  );
}
