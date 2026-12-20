import { isRelayId } from "@sigo/relay/contract";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { MissingService } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { BotChatView } from "../features/bots/bot-chat-view.tsx";
import { botParamsSchema } from "../features/bots/bot-links.ts";
import { DesktopBotSurface } from "../features/desktop-host/desktop-environment-views.tsx";
import { useDesktopHost } from "../features/desktop-host/use-desktop-host.ts";

/**
 * Bot conversation route (`/computers/$environmentId/bots/$botId`).
 * - In Desktop (`host: "desktop"`), renders `DesktopBotSurface` with zero Web chrome.
 * - In browser Web, renders `BotChatView` inside the parent `/computers/$environmentId` BrowserShell.
 */
function BotRoutePage() {
  const { environmentId, botId } = Route.useParams();
  const search = Route.useSearch();
  const desktopHost = useDesktopHost();
  const service = selectedService(search, desktopHost);
  if (!service) return <MissingService />;
  if (desktopHost) {
    return <DesktopBotSurface service={service} botId={botId} environmentId={environmentId} />;
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-surface-ground text-fg">
      <BotChatView environmentId={environmentId} botId={botId} leading={null} />
    </div>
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
    parse: (raw) => botParamsSchema.parse({ botId: raw.botId }),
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
