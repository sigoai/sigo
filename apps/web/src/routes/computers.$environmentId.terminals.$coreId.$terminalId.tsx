import { createFileRoute } from "@tanstack/react-router";

import { TerminalLinkEntry } from "../features/terminals/terminal-link-entry.tsx";
import { TerminalLinkError } from "../features/terminals/terminal-link-error.tsx";
import { terminalParamsSchema } from "../features/terminals/terminal-links.ts";

// The parent workbench owns account and computer access. The nested route consumes a shared link.
export const Route = createFileRoute("/computers/$environmentId/terminals/$coreId/$terminalId")({
  params: {
    parse: (raw) => terminalParamsSchema.parse(raw),
    stringify: (params) => params,
  },
  component: TerminalLinkEntry,
  errorComponent: TerminalLinkError,
});
