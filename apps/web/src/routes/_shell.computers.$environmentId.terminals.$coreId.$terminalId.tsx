import { tabLabel, terminalReferenceSchema } from "@sigo/terminals/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { enforceShell } from "../features/environment/shell-guard.ts";
import { useEnvironment } from "../features/environment/use-environment.ts";
import { useRestoredFallback } from "../features/shell/restore-location.ts";

// The workbench and its wasm load only here. The Desktop build of this app leaves the module out
// (apps/web/vite.desktop.config.ts); `enforceShell` keeps its Web surfaces away from this page.
const TerminalPage = lazy(() => import("../features/workbench/terminal-page.tsx"));

/** One terminal (`/computers/$environmentId/terminals/$coreId/$terminalId`), in a browser only. */
function TerminalRoutePage() {
  const reference = Route.useParams();
  const { environment } = useEnvironment("terminals");
  const live =
    environment.data?.kind === "directory" &&
    environment.isSuccess &&
    environment.offlineSnapshotAt === undefined;
  const directory = environment.data?.kind === "directory" ? environment.data.directory : undefined;
  const core = directory?.cores.find(({ coreId }) => coreId === reference.coreId);
  const listed = core?.terminals.some(({ terminalId }) => terminalId === reference.terminalId);
  let target: "there" | "gone" | undefined;
  if (live) target = listed ? "there" : "gone";
  useRestoredFallback(target);
  // The layout shows approval, refusal and sign-out itself; the terminal waits for the directory.
  if (!directory) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col py-2 pe-2 in-data-[sidebar=folded]:ps-2 in-data-[sidebar=folded]:pt-0 in-data-[sidebar=over]:ps-2 in-data-[sidebar=over]:pt-0">
      <div className="ring-hairline flex min-h-0 flex-1 flex-col overflow-hidden rounded-card bg-surface-card ring-line">
        <Suspense fallback={null}>
          <TerminalPage
            key={JSON.stringify(reference)}
            reference={reference}
            title={tabLabel({ panes: [reference.terminalId] }, core?.terminals ?? [])}
          />
        </Suspense>
      </div>
    </div>
  );
}

function TerminalRouteError() {
  return (
    <main className="flex flex-col items-start gap-3">
      <h1>Invalid terminal link</h1>
      <p>The terminal address in this URL is not valid.</p>
      <Link to="/">Back to My computers</Link>
    </main>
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
