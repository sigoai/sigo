import type { TerminalReference } from "@sigo/terminals/contract";

import { AgentTerminalPane } from "../conversations/agent-terminal-pane.tsx";
import { TerminalLendMenu } from "../lending/terminal-lend-menu.tsx";
import { useWorkbenchTitle } from "./use-workbench-title.ts";

/** The page of one terminal. The route loads the workbench through this module. */
export default function TerminalPage(props: { reference: TerminalReference; title: string }) {
  useWorkbenchTitle(props.title);
  return (
    <AgentTerminalPane {...props} actions={<TerminalLendMenu reference={props.reference} />} />
  );
}
