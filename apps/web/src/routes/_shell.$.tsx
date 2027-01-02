import { dropForeignQuery, parsePageAddress } from "@sigo/commands";
import { createFileRoute, notFound } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { AccountLoadError, MissingService } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import {
  SharedPage,
  isSharedPage,
  pageSearchSchema,
} from "../features/workspaces/workspace-page.tsx";

// The shared grammar owns the path and query. A single route keeps the Workspace and its
// sync session mounted across the list, details and dialogs.
export const Route = createFileRoute("/_shell/$")({
  validateSearch: pageSearchSchema,
  beforeLoad: async ({ context, search, location }) => {
    const page = parsePageAddress(dropForeignQuery(location.href));
    const shared = isSharedPage(page) ? page : undefined;
    // A tab of Desktop also shows pages that the browser has no route for.
    if (!shared && !context.desktopHost) throw notFound();
    const service = selectedService(search, context.desktopHost);
    await requireAccount({
      queryClient: context.queryClient,
      service,
      location,
      desktopHost: context.desktopHost,
    });
    return { page: shared };
  },
  errorComponent: AccountLoadError,
  component: SharedRoute,
});

function SharedRoute() {
  const { page } = Route.useRouteContext();
  const service = selectedService(Route.useSearch());
  if (!service) return <MissingService />;
  return page ? <SharedPage page={page} /> : null;
}
