import type { TerminalReference } from "@sigo/terminals/contract";

import { TerminalPane } from "./terminal-pane.tsx";

/** The page of one terminal. The route loads the workbench through this module. */
export default function TerminalPage(props: { reference: TerminalReference; title: string }) {
  return <TerminalPane {...props} />;
}
