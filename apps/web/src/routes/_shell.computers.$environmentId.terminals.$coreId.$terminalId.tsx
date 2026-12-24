import { tabLabel, terminalReferenceSchema } from "@sigo/terminals/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";

import { HomeLink, PlaceUnavailable } from "../features/computers/place-unavailable.tsx";
import { computerLink } from "../features/environment/computer-links.ts";
import { enforceShell } from "../features/environment/shell-guard.ts";
import { useEnvironment } from "../features/environment/use-environment.ts";
import { useRestoredFallback } from "../features/shell/restore-location.ts";
import { buttonVariants, cn } from "../ui/index.ts";

// The workbench and its wasm load only here. The Desktop build of this app leaves the module out
// (apps/web/vite.desktop.config.ts); `enforceShell` keeps its Web surfaces away from this page.
const TerminalPage = lazy(() => import("../features/workbench/terminal-page.tsx"));

/** One terminal (`/computers/$environmentId/terminals/$coreId/$terminalId`), in a browser only. */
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
  useRestoredFallback(target);
  // Once shown, the terminal page explains itself how its terminal ended.
  const address = JSON.stringify(reference);
  const [shown, setShown] = useState<string>();
  if (target === "there" && shown !== address) setShown(address);
  // The layout shows approval, refusal and sign-out itself; the terminal waits for the directory.
  if (!directory) return null;
  if (target === "gone" && shown !== address) return <TerminalGone environmentId={environmentId} />;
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
  beforeLoad: ({ context }) => enforceShell(context),
  component: TerminalRoutePage,
  errorComponent: TerminalRouteError,
});
