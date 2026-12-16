import type { TerminalReference } from "@sigo/terminals/contract";

import type { FilePeekTarget } from "../../files/file-peek-state.ts";

export type PeekTarget =
  | { readonly kind: "explainer"; readonly id: string; readonly reference: TerminalReference }
  | { readonly kind: "file"; readonly target: FilePeekTarget }
  | { readonly kind: "terminal"; readonly reference: TerminalReference };
