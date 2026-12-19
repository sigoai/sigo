import { isRelayId } from "@sigo/relay/contract";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { MissingService } from "../features/account/account-states.tsx";
import { BrowserAccountServiceContext } from "../features/account/account-transport.ts";
import { selectedService } from "../features/account/service-choice.ts";
import { BotChatView } from "../features/bots/bot-chat-view.tsx";
import { botParamsSchema } from "../features/bots/bot-links.ts";
import { DesktopBotSurface } from "../features/desktop-host/desktop-environment-views.tsx";
import { useDesktopHost } from "../features/desktop-host/use-desktop-host.ts";
import {
  EnvironmentContext,
  environmentSessionForRoute,
} from "../features/environment/environment-context.ts";

/**
 * Standalone Bot conversation route (`/computers/$environmentId/bots/$botId`).
 * Connects to the owning Computer over the Relay Secure Channel in browser Web,
 * or over the Rust Environment carrier when hosted inside a Desktop Web surface.
 */
function BotRoutePage() {
  const { environmentId, botId } = Route.useParams();
  const search = Route.useSearch();
  const context = Route.useRouteContext();
  const desktopHost = useDesktopHost();
  const service = selectedService(search, desktopHost);
  if (!service) return <MissingService />;
  if (desktopHost) {
    return <DesktopBotSurface service={service} botId={botId} environmentId={environmentId} />;
  }
  const session = environmentSessionForRoute(context, service, environmentId);
  if (!session) return <MissingService />;
  return (
    <BrowserAccountServiceContext value={service}>
      <EnvironmentContext value={session}>
        <div className="absolute inset-0 flex flex-col bg-surface-ground text-fg">
          <BotChatView environmentId={environmentId} botId={botId} leading={null} />
        </div>
      </EnvironmentContext>
    </BrowserAccountServiceContext>
  );
}

function BotRouteError() {
  return (
    <main className="flex flex-col items-start gap-3">
      <h1>Invalid Bot link</h1>
      <p>The Bot address in this URL is not valid.</p>
      <Link to="/">Back to My computers</Link>
    </main>
  );
}

export const Route = createFileRoute("/computers/$environmentId/bots/$botId")({
  params: {
    parse: (raw) => ({
      environmentId: raw.environmentId,
      ...botParamsSchema.parse({ botId: raw.botId }),
    }),
    stringify: (params) => params,
  },
  beforeLoad: async ({ context, location, params, search }) => {
    if (!isRelayId(params.environmentId)) throw redirect({ to: "/", search: {}, replace: true });
    const service = selectedService(search, context.desktopHost);
    await requireAccount({
      queryClient: context.queryClient,
      service,
      location,
      desktopHost: context.desktopHost,
    });
  },
  component: BotRoutePage,
  errorComponent: BotRouteError,
});
