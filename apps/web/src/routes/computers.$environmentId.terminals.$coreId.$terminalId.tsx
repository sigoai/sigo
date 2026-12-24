import { tabLabel, terminalReferenceSchema } from "@sigo/terminals/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { enforceShell } from "../features/environment/shell-guard.ts";
import { useEnvironment } from "../features/environment/use-environment.ts";

// The workbench and its wasm load only here. The Desktop build of this app leaves the module out
// (apps/web/vite.desktop.config.ts); `enforceShell` keeps its Web surfaces away from this page.
const TerminalPage = lazy(() => import("../features/workbench/terminal-page.tsx"));

/** One terminal (`/computers/$environmentId/terminals/$coreId/$terminalId`), in a browser only. */
function TerminalRoutePage() {
  const reference = Route.useParams();
  const { environment } = useEnvironment("terminals");
  // The layout shows approval, refusal and sign-out itself; the terminal waits for the directory.
  if (environment.data?.kind !== "directory") return null;
  const core = environment.data.directory.cores.find(({ coreId }) => coreId === reference.coreId);
  return (
    <Suspense fallback={null}>
      <TerminalPage
        key={JSON.stringify(reference)}
        reference={reference}
        title={tabLabel({ panes: [reference.terminalId] }, core?.terminals ?? [])}
      />
    </Suspense>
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

export const Route = createFileRoute("/computers/$environmentId/terminals/$coreId/$terminalId")({
  params: {
    parse: (raw) => terminalReferenceSchema.parse(raw),
    stringify: (params) => params,
  },
  beforeLoad: ({ context }) => enforceShell(context),
  component: TerminalRoutePage,
  errorComponent: TerminalRouteError,
});
