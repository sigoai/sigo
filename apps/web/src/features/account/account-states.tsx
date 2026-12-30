import { accountQueryKeys } from "@sigo/accounts/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearch } from "@tanstack/react-router";

import { Alert, AlertDescription, Button } from "../../ui/index.ts";
import { selectedService } from "./service-choice.ts";

// Full-page states for account routes: no usable service in the URL, or unreachable account service (route guard / loader error state).

/** Missing or invalid `service` param and no official service configured at build time: Web only opens computers via Account and Relay, so guide the user to open Sigo from a service sign-in link. */
export function MissingService() {
  return (
    <main data-layout="sign-in" className="flex w-full flex-1 flex-col gap-3">
      <h1 className="m-0 text-headline font-semibold">Open Sigo</h1>
      <p className="m-0 text-body-lg">
        This link is missing a valid service parameter. Open Sigo from your service link, or run
        sigo computer link --device-code on a computer and open the URL it prints.
      </p>
    </main>
  );
}

/** Shown on desktop when opening another computer without a configured Sigo service. */
export function DesktopMissingService() {
  return (
    <main data-layout="sign-in" className="flex w-full flex-1 flex-col gap-3">
      <h1 className="m-0 text-headline font-semibold">Can't open this computer</h1>
      <p className="m-0 text-body-lg">
        Sigo on this computer has no service configured and can only open this computer. Other
        computers on your account open through a Sigo service relay.
      </p>
    </main>
  );
}

/**
 * Error state for account routes. Retrying clears the cached session, marks other queries stale,
 * and invalidates the router so guards re-check the session against the service.
 */
export function AccountLoadError() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const search = useSearch({ from: "__root__" });
  const service = selectedService(search);
  async function retry() {
    if (service) {
      queryClient.removeQueries({
        queryKey: accountQueryKeys.session(service.origin),
        exact: true,
      });
      await queryClient.invalidateQueries({ queryKey: accountQueryKeys.scope(service.origin) });
    }
    await router.invalidate();
  }
  return <AccountUnreachable onRetry={() => void retry()} />;
}

/** The Service did not answer a page that needs the account. */
export function AccountUnreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="flex flex-col items-start gap-3">
      <Alert variant="destructive">
        <AlertDescription>
          Could not reach the account service. Please try again later.
        </AlertDescription>
      </Alert>
      <Button type="button" variant="secondary" onClick={onRetry}>
        Retry
      </Button>
    </main>
  );
}
