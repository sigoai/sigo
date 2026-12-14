import type { TerminalDirectory } from "@sigo/terminals/contract";

import type { AccessRefusal, WaitingApproval } from "./join.ts";

export type ComputerRefusal = AccessRefusal | "approval_denied";

export type ComputerAccess =
  | { kind: "ready"; directory: TerminalDirectory }
  | { kind: "waiting"; waiting: WaitingApproval }
  | { kind: "refused"; reason: ComputerRefusal };
