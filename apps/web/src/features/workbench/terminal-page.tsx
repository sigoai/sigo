import type { TerminalReference } from "@sigo/terminals/contract";

import { AgentTerminalPane } from "../conversations/agent-terminal-pane.tsx";

/** The page of one terminal. The route loads the workbench through this module. */
export default function TerminalPage(props: { reference: TerminalReference; title: string }) {
  return <AgentTerminalPane {...props} />;
}
