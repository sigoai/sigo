import { useSearch } from "@tanstack/react-router";

import { MissingService } from "../account/account-states.tsx";
import { selectedService } from "../account/service-choice.ts";
import { DesktopHostAuthPending } from "./desktop-host-auth-pending.tsx";
import type { DesktopHost } from "./desktop-host.ts";
import { DesktopHostSurface } from "./desktop-web-tab-pool.tsx";
import { useDesktopHostSnapshot } from "./use-desktop-host.ts";

/**
 * Every page in Desktop. The tabs stay mounted whatever address is in front. Only native ends the
 * account here: a Service that does not answer leaves the tabs as they are.
 */
export function DesktopHome({ desktopHost }: { readonly desktopHost: DesktopHost }) {
  const service = selectedService(useSearch({ strict: false }), desktopHost);
  const account = useDesktopHostSnapshot(desktopHost);
  if (!service) return <MissingService />;
  if (account?.status === "signed_out")
    return <DesktopHostAuthPending service={service} desktopHost={desktopHost} />;
  return <DesktopHostSurface desktopHost={desktopHost} service={service} />;
}
