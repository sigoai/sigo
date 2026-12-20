import { createFileRoute } from "@tanstack/react-router";

import { ComputerIndexView } from "../features/computers/computer-surface.tsx";

export const Route = createFileRoute("/computers/$environmentId/")({
  component: ComputerIndexView,
});
