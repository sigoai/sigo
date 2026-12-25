import { createFileRoute } from "@tanstack/react-router";

import { ComputerIndexView } from "../features/computers/computer-index-view.tsx";

export const Route = createFileRoute("/_shell/computers/$environmentId/")({
  component: ComputerIndexView,
});
