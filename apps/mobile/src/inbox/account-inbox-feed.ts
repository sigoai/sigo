import type { AccountInboxStore, ComputerInbox as InboxProjection } from "@sigo/environment/client";
import type { TerminalInbox } from "@sigo/terminals/contract";

export type { AccountComputer } from "@sigo/environment/client";

export type AccountInboxFeed = AccountInboxStore<TerminalInbox>;
export type ComputerInbox = InboxProjection<TerminalInbox>;
