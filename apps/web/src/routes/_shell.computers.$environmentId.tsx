import { isRelayId } from "@sigo/relay/contract";
import { createFileRoute } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { MissingService } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { ComputerRouteBody } from "../features/computers/computer-surface.tsx";
import { BrokenComputerLink } from "../features/computers/place-unavailable.tsx";
import { useOptionalEnvironmentContext } from "../features/environment/environment-context.ts";

/**
 * One computer and what is on it (`/computers/$environmentId/*`). The shell above provides its
 * session.
 */
function ComputerLayoutPage() {
  const session = useOptionalEnvironmentContext();
  const { environmentId } = Route.useParams();
  if (!isRelayId(environmentId)) return <BrokenComputerLink />;
  return session ? <ComputerRouteBody /> : <MissingService />;
}

export const Route = createFileRoute("/_shell/computers/$environmentId")({
  beforeLoad: async ({ context, location, params, search }) => {
    // The page says that the link is broken; signing in would not repair it.
    if (!isRelayId(params.environmentId)) return;
    const service = selectedService(search, context.desktopHost);
    await requireAccount({
      queryClient: context.queryClient,
      service,
      location,
      desktopHost: context.desktopHost,
    });
  },
  component: ComputerLayoutPage,
});
