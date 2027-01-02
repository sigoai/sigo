import { readBotPlace } from "@sigo/bots/contract";
import { isRelayId } from "@sigo/relay/contract";
import { createFileRoute, Link, useLocation } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { MissingService } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { botParamsSchema, botSearchSchema } from "../features/bots/bot-links.ts";
import { BotPage } from "../features/bots/bot-page.tsx";
import { DesktopBotSurface } from "../features/desktop-host/desktop-environment-views.tsx";
import { useDesktopHost } from "../features/desktop-host/use-desktop-host.ts";

/**
 * Bot conversation route (`/computers/$environmentId/bots/$botId`).
 * - In Desktop (`host: "desktop"`), renders `DesktopBotSurface` with zero Web chrome.
 * - In browser Web, renders `BotPage` inside the Web shell.
 */
function BotRoutePage() {
  const { environmentId, botId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  // The router coerces JSON-like search values. Read the original string for opaque IDs.
  const place = readBotPlace(useLocation({ select: ({ searchStr }) => searchStr }));
  // An ID that the router wrote is read back as it was given; one that looks like JSON only the address has as text.
  const conversation = search.conversation ?? place.conversation;
  const desktopHost = useDesktopHost();
  const service = selectedService(search, desktopHost);
  if (!service) return <MissingService />;
  if (desktopHost) {
    return <DesktopBotSurface service={service} botId={botId} environmentId={environmentId} />;
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-surface-ground text-fg">
      <BotPage
        environmentId={environmentId}
        botId={botId}
        decision={place.decision}
        address={{
          id: conversation,
          go: (id, how = "push") =>
            void navigate({
              search: ({ conversation: _open, decision: asked, ...rest }) => ({
                ...rest,
                ...(how === "card" && { decision: asked }),
                ...(id !== undefined && { conversation: id }),
              }),
              state: true,
              replace: how !== "push",
            }),
        }}
        request={{
          connectors: search.connectors,
          outside: search.outside,
          task: place.task,
          message: place.message,
          onTaken: () =>
            void navigate({
              search: ({
                connectors: _shown,
                outside: _outside,
                task: _task,
                message: _message,
                ...rest
              }) => rest,
              state: true,
              replace: true,
            }),
        }}
      />
    </div>
  );
}

function BotRouteError() {
  return (
    <main className="flex flex-col items-start gap-3">
      <h1>Invalid Bot link</h1>
      <p>The Bot address in this URL is not valid.</p>
      <Link to="/" search={{ settings: "devices" }}>
        Open Devices
      </Link>
    </main>
  );
}

export const Route = createFileRoute("/_shell/computers/$environmentId/bots/$botId")({
  params: {
    parse: (raw) => botParamsSchema.parse({ botId: raw.botId }),
    stringify: (params) => params,
  },
  validateSearch: botSearchSchema,
  beforeLoad: async ({ context, location, params, search }) => {
    // The computer route above answers a broken link.
    if (!isRelayId(params.environmentId)) return;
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
