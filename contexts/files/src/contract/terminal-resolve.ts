import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

import type { FilesRootInfo } from "./protocol.ts";

// Terminal path resolution frames on the Files channel (ADR-0038, SIGO-429):
// resolves a clicked/hovered terminal output path strictly on the target Environment
// (local host or remote `hc machine`) against the cell's per-row output directory (`directoryUri`).

export const FILES_TERMINAL_RESOLVE_DEADLINE_MS: number = 5_000;

export type FilesTerminalPathTarget =
  | {
      readonly kind: "path" | "file-uri";
      readonly value: string;
      readonly rawValue?: string | undefined;
    }
  | {
      readonly kind: "relative";
      readonly value: string;
      readonly rawValue?: string | undefined;
      readonly directoryUri: string;
    };

export const filesTerminalPathTargetSchema: z.ZodType<FilesTerminalPathTarget> =
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.enum(["path", "file-uri"]),
      value: z.string().min(1).max(4096),
      rawValue: z.string().min(1).max(4096).optional(),
    }),
    z.strictObject({
      kind: z.literal("relative"),
      value: z.string().min(1).max(4096),
      rawValue: z.string().min(1).max(4096).optional(),
      directoryUri: z.string().min(1).max(1000),
    }),
  ]);

export type FilesTerminalResolveMode = "check" | "open";

export const filesTerminalResolveModeSchema: z.ZodType<FilesTerminalResolveMode> = z.enum([
  "check",
  "open",
]);

export type FilesTerminalResolveRequest = {
  readonly id: number;
  readonly op: "terminal.resolve";
  readonly reference: TerminalReference;
  readonly target: FilesTerminalPathTarget;
  readonly mode?: FilesTerminalResolveMode | undefined;
};

export type FilesTerminalResolveResponse = {
  readonly id: number;
  readonly op: "terminal.resolve.ok";
  readonly found: boolean;
  readonly root?: FilesRootInfo | undefined;
  readonly relativePath?: string | undefined;
  /** True when `target.rawValue` matched a literal file on the Environment instead of stripping `:line` / `:line:col`. */
  readonly matchedLiteral?: boolean | undefined;
};
