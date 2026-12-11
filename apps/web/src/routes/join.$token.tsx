import { createFileRoute } from "@tanstack/react-router";

import { AccountLoadError } from "../features/account/account-states.tsx";
import { WorkspaceJoinPage } from "../features/spaces/space-join-page.tsx";

// Public Space invitation preview and join route (board WebWorkspaceJoin, decision 0105, ADR-0052).
// Works signed out or signed in on both Web and Desktop (opened via `sh.sigo.desktop:/join/<token>` deep link).
export const Route = createFileRoute("/join/$token")({
  errorComponent: AccountLoadError,
  component: WorkspaceJoinPage,
});
