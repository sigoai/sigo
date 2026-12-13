import { isRelayId } from "@sigo/relay/contract";
import { terminalReferenceSchema, type TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

const id = z.string().min(1).max(256);
const name = z.string().nullish();

const pane = z.object({
  id,
  name,
  terminalAddress: id,
});
const space = z.object({
  id,
  name,
  checkoutDirectory: z.string().max(4096).optional(),
  tabs: z.array(z.object({ id, name, panes: z.array(pane) })),
});

export const cliWorkbenchTerminalSchema: z.ZodObject<{
  name: z.ZodString;
  title: z.ZodString;
  address: z.ZodString;
  state: z.ZodEnum<{ live: "live"; finished: "finished" }>;
}> = z.object({
  name: z.string(),
  title: z.string(),
  address: id,
  state: z.enum(["live", "finished"]),
});

const target = z.object({
  id,
  name: z.string().optional(),
  socketPath: z.string().max(4096).optional(),
  status: z.enum(["ready", "offline", "layout_unavailable"]),
  spaces: z.array(space),
  terminals: z.array(cliWorkbenchTerminalSchema),
});

export const CLI_WORKBENCH_FEATURE = "cli-workbench";
export const CLI_WORKBENCH_CATALOG_PATH = "/api/cli/workbench/catalog";
export const CLI_WORKBENCH_SCREEN_PATH = "/api/cli/workbench/screen";

export type CliWorkbenchOperation =
  | { kind: "catalog" }
  | { kind: "screen"; reference: TerminalReference };

export interface CliWorkbenchCatalog {
  kind: "catalog";
  environmentId: string;
  name: string;
  targets: {
    id: string;
    name?: string | undefined;
    socketPath?: string | undefined;
    status: "ready" | "offline" | "layout_unavailable";
    spaces: {
      id: string;
      name?: string | null | undefined;
      checkoutDirectory?: string | undefined;
      tabs: {
        id: string;
        name?: string | null | undefined;
        panes: { id: string; name?: string | null | undefined; terminalAddress: string }[];
      }[];
    }[];
    terminals: z.infer<typeof cliWorkbenchTerminalSchema>[];
  }[];
}

export type CliWorkbenchReply =
  | CliWorkbenchCatalog
  | { kind: "screen"; text: string }
  | { kind: "unavailable"; reason: "core_unavailable" | "terminal_unavailable" };

export const cliWorkbenchOperationSchema: z.ZodType<CliWorkbenchOperation> = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("catalog") }),
    z.strictObject({ kind: z.literal("screen"), reference: terminalReferenceSchema }),
  ],
);

export const cliWorkbenchReplySchema: z.ZodType<CliWorkbenchReply> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("catalog"),
    environmentId: z.string().refine(isRelayId),
    name: z.string(),
    targets: z.array(target),
  }),
  z.object({ kind: z.literal("screen"), text: z.string() }),
  z.object({
    kind: z.literal("unavailable"),
    reason: z.enum(["core_unavailable", "terminal_unavailable"]),
  }),
]);
