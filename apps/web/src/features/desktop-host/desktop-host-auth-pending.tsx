import { Button } from "../../ui/index.ts";
import type { DesktopHost } from "./desktop-host.ts";
import { useDesktopHostSnapshot } from "./use-desktop-host.ts";

/**
 * Embedded Desktop host placeholder shown while no Account JWT is available yet.
 * Never renders a Web login form or third-party OAuth buttons; requests native sign-in over the bridge.
 */
export function DesktopHostAuthPending({
  service,
  desktopHost,
}: {
  readonly service: URL;
  readonly desktopHost: DesktopHost;
}) {
  const snapshot = useDesktopHostSnapshot(desktopHost);
  const pending = snapshot?.status === "pending";
  return (
    <main
      data-slot="desktop-host-auth-pending"
      className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-surface-ground px-6 text-center text-fg"
    >
      <p className="m-0 text-body font-medium text-fg">
        {pending ? "Connecting your Desktop account…" : "Sign in from Sigo Desktop to continue"}
      </p>
      <p className="m-0 max-w-96 text-label leading-4.5 text-fg-muted">
        Authentication is managed by the Desktop app. No browser sign-in is required here.
      </p>
      {!pending && (
        <Button
          type="button"
          variant="primary"
          size="small"
          onClick={() => desktopHost.requestNativeSignIn("user_action", service.origin)}
        >
          Sign in in Desktop
        </Button>
      )}
    </main>
  );
}
