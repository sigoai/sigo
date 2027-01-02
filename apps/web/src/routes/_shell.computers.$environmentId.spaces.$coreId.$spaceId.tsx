import { createFileRoute } from "@tanstack/react-router";

import { ComputerIndexView } from "../features/computers/computer-index-view.tsx";
import { spaceParamsSchema, spaceSearchSchema } from "../features/environment/computer-links.ts";
import { enforceShell } from "../features/environment/shell-guard.ts";

export const Route = createFileRoute("/_shell/computers/$environmentId/spaces/$coreId/$spaceId")({
  params: {
    parse: (raw) => spaceParamsSchema.parse(raw),
    stringify: (params) => params,
  },
  validateSearch: spaceSearchSchema,
  beforeLoad: ({ context }) => enforceShell(context),
  component: ComputerIndexView,
});
