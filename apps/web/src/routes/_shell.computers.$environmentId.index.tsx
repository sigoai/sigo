import { createFileRoute } from "@tanstack/react-router";

import { ComputerIndexView } from "../features/computers/computer-index-view.tsx";
import { WebWorkbenchClosedPage } from "../features/web-workbench-closed/web-workbench-closed-page.tsx";
import { webWorkbenchClosed } from "../features/web-workbench-closed/web-workbench-closed.ts";

function ComputerIndexPage() {
  return webWorkbenchClosed() ? <WebWorkbenchClosedPage /> : <ComputerIndexView />;
}

export const Route = createFileRoute("/_shell/computers/$environmentId/")({
  component: ComputerIndexPage,
});
