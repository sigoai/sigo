import { createFileRoute, Link } from "@tanstack/react-router";

import { botParamsSchema } from "../features/bots/bot-links.ts";
import { workbenchLink } from "../features/workbench/workbench-links.ts";

/**
 * Nested Bot conversation route under `/computers/$environmentId` (ADR-0011).
 * `WorkbenchPage` renders `BotChatView` directly inside `DeskShell`'s persistent layer so
 * switching between Bots and Spaces never unmounts the sidebar or disconnects terminals.
 */
function BotRoutePage() {
  return null;
}

function BotRouteError() {
  const { environmentId } = Route.useParams();
  return (
    <main className="flex flex-col items-start gap-3">
      <h1>Invalid Bot link</h1>
      <p>The Bot address in this URL is not valid.</p>
      <Link {...workbenchLink(environmentId)}>Back to workbench</Link>
    </main>
  );
}

export const Route = createFileRoute("/computers/$environmentId/bots/$botId")({
  params: {
    parse: (raw) => botParamsSchema.parse(raw),
    stringify: (params) => params,
  },
  component: BotRoutePage,
  errorComponent: BotRouteError,
});
