import { tabLabel, terminalReferenceSchema } from "@sigo/terminals/contract";
import { createFileRoute, Link, Navigate, redirect, useLocation } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";

import { selectedService } from "../features/account/service-choice.ts";
import { HomeLink, PlaceUnavailable } from "../features/computers/place-unavailable.tsx";
import { computerLink } from "../features/environment/computer-links.ts";
import {
  environmentSessionForRoute,
  useEnvironmentContext,
} from "../features/environment/environment-context.ts";
import { readFollowedLayout } from "../features/environment/layout-watch.ts";
import { enforceShell } from "../features/environment/shell-guard.ts";
import { terminalPlace, terminalPlaceLink } from "../features/environment/terminal-place.ts";
import { useComputerPlaces } from "../features/environment/use-computer-places.ts";
import { useEnvironment } from "../features/environment/use-environment.ts";
import { useRestoredFallback } from "../features/shell/restore-location.ts";
import { buttonVariants, cn } from "../ui/index.ts";

// The workbench and its wasm load only here. The Desktop build of this app leaves the module out
// (apps/web/vite.desktop.config.ts); `enforceShell` keeps its Web surfaces away from this page.
const TerminalPage = lazy(() => import("../features/workbench/terminal-page.tsx"));

/**
 * The address of one terminal (`/computers/$environmentId/terminals/$coreId/$terminalId`), in a
 * browser only. It leads to the tab that shows the terminal; one that no Space shows has this page.
 */
function TerminalRoutePage() {
  const reference = Route.useParams();
  const { environmentId } = reference;
  const { environment } = useEnvironment("terminals");
  const live =
    environment.data?.kind === "directory" &&
    environment.isSuccess &&
    environment.offlineSnapshotAt === undefined;
  const directory = environment.data?.kind === "directory" ? environment.data.directory : undefined;
  const core = directory?.cores.find(({ coreId }) => coreId === reference.coreId);
  const listed = core?.terminals.some(({ terminalId }) => terminalId === reference.terminalId);
  let target: "there" | "gone" | undefined;
  // While a core is still being read, a missing terminal may only be missing from the list.
  const settled = [directory, core].every((part) => (part?.freshness ?? "fresh") === "fresh");
  if (live && listed) target = "there";
  else if (live && settled) target = "gone";
  const { client } = useEnvironmentContext();
  const { layouts } = useComputerPlaces(client, directory);
  const layout = layouts?.[reference.coreId]?.value;
  const restored = useLocation({ select: ({ state }) => state.restored });
  // Once shown, the terminal page explains itself how its terminal ended.
  const address = JSON.stringify(reference);
  const [shown, setShown] = useState<string>();
  const place =
    target === "there" && shown !== address
      ? terminalPlace(layout, reference.terminalId)
      : undefined;
  if (target === "there" && layout !== undefined && !place && shown !== address) setShown(address);
  // The page of the Space completes the return to a last place.
  useRestoredFallback(place ? undefined : target);
  // The layout shows approval, refusal and sign-out itself; the terminal waits for the directory.
  if (!directory) return null;
  if (target === "gone" && shown !== address) return <TerminalGone environmentId={environmentId} />;
  if (place) return <Navigate {...terminalPlaceLink(reference, place, restored)} />;
  // Its Space may still arrive, and moving a terminal that already shows would open it twice.
  if (target === "there" && !layouts) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col py-2 pe-2 in-data-[sidebar=folded]:ps-2 in-data-[sidebar=folded]:pt-0 in-data-[sidebar=over]:ps-2 in-data-[sidebar=over]:pt-0">
      <div className="ring-hairline flex min-h-0 flex-1 flex-col overflow-hidden rounded-card bg-surface-card ring-line">
        <Suspense fallback={null}>
          <TerminalPage
            key={address}
            reference={reference}
            title={tabLabel({ panes: [reference.terminalId] }, core?.terminals ?? [])}
          />
        </Suspense>
      </div>
    </div>
  );
}

function TerminalGone({ environmentId }: { environmentId: string }) {
  return (
    <PlaceUnavailable
      heading="This terminal is no longer open"
      detail="The computer has no terminal at this address. Its program may have ended, or its remote machine is not connected."
    >
      <Link
        {...computerLink(environmentId)}
        className={cn(buttonVariants({ variant: "primary" }), "no-underline!")}
      >
        Show open terminals
      </Link>
      <HomeLink />
    </PlaceUnavailable>
  );
}

function TerminalRouteError() {
  return (
    <PlaceUnavailable
      heading="This link does not work"
      detail="The terminal address in it is not valid. Copy the whole link again, or choose the terminal on its computer."
    >
      <HomeLink />
    </PlaceUnavailable>
  );
}

export const Route = createFileRoute(
  "/_shell/computers/$environmentId/terminals/$coreId/$terminalId",
)({
  params: {
    parse: (raw) => terminalReferenceSchema.parse(raw),
    stringify: (params) => params,
  },
  beforeLoad: ({ context, params, search, location }) => {
    enforceShell(context);
    // Where the page already knows the tab, the Space in front stays and keeps its connections.
    const service = selectedService(search);
    const session = environmentSessionForRoute(context, service, params.environmentId);
    const layout =
      session && readFollowedLayout(context.queryClient, session.client, params.coreId);
    const place = terminalPlace(layout?.value, params.terminalId);
    if (place) throw redirect(terminalPlaceLink(params, place, location.state.restored));
  },
  component: TerminalRoutePage,
  errorComponent: TerminalRouteError,
});
