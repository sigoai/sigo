import { chatFileSearch, type FilesTerminalResolveReply } from "@sigo/files/client";
import type { TerminalFile } from "@sigo/terminal-engine/bindings";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { use } from "react";

import type { ChatThreadProps } from "../../ui/index.ts";
import { usePeek } from "../peek/peek-slot.tsx";
import { joinPath } from "./file-paths.ts";
import { rememberFileRoot } from "./file-queries.ts";
import { SpaceFilesContext } from "./space-files.ts";

/** The files that the output of one terminal names. */
export interface TerminalFiles {
  /** Whether the computer has this file. */
  readonly exists: (file: TerminalFile, signal: AbortSignal) => Promise<boolean>;
  /** Shows it in a peek, at its line. */
  readonly open: (file: TerminalFile) => Promise<void>;
}

type OpenFile = NonNullable<ChatThreadProps["onOpenFile"]>;

/** Files named in a terminal or in its Chat. Undefined outside a Space, where nothing can show them. */
export function useNamedFiles(reference: TerminalReference) {
  const space = use(SpaceFilesContext);
  const queryClient = useQueryClient();
  const { open } = usePeek();
  if (!space) return undefined;
  const { files } = space;
  const { client } = files;
  const { environmentId, coreId } = reference;

  function show(reply: FilesTerminalResolveReply, line?: number): void {
    if (!reply.found) return;
    const { root, relativePath } = reply;
    if (!root?.rootPath || !relativePath) return;
    const file = { environmentId, coreId, path: joinPath(root.rootPath, relativePath) };
    rememberFileRoot(queryClient, files, file, { root, relativePath });
    open({ kind: "file", reference: file, line });
  }

  const terminal: TerminalFiles = {
    async exists(file, signal) {
      const reply = await client.resolveTerminalPath?.(reference, file, {
        mode: "check",
        priority: "pane",
        signal,
      });
      return reply?.found ?? false;
    },
    async open(file) {
      const reply = await client.resolveTerminalPath?.(reference, file, {
        mode: "open",
        priority: "peek",
      });
      // The number was part of the name.
      if (reply?.found) show(reply, reply.matchedLiteral ? undefined : file.line);
    },
  };

  /** Opens what a message of the agent names. A file that is gone says so in the peek. */
  function openNamed(cwd: string | undefined): OpenFile {
    return ({ file, line, diff }) => {
      if (file.startsWith("~/")) {
        const target = { kind: "path", value: file, rawValue: file } as const;
        void terminal.open(line === undefined ? target : { ...target, line });
        return;
      }
      if (!file.startsWith("/") && !cwd) return;
      const path = file.startsWith("/") ? file : joinPath(cwd ?? "", file);
      open({ kind: "file", reference: { environmentId, coreId, path }, line, changes: diff });
    };
  }

  return {
    files,
    terminal,
    openNamed,
    search: (cwd: string | undefined) => chatFileSearch(client, reference, cwd),
  };
}
