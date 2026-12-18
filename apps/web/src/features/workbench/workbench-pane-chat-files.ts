import { useCallback } from "react";

import { toast, type ChatToolOpen } from "../../ui/index.ts";
import { requestOpenFilePeek } from "../files/file-pane-requests.ts";
import { createTerminalFileLinkAction } from "../files/terminal-file-links.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

// Chat's Open file / Open diff take the terminal's own file-link path, resolved on the terminal's computer.

interface ChatFileOpenerInput {
  readonly client: Parameters<typeof createTerminalFileLinkAction>[0]["client"];
  readonly desktopBridge: Parameters<typeof createTerminalFileLinkAction>[0]["desktopBridge"];
  readonly reference: { environmentId: string; coreId: string; terminalId: string };
  readonly computerName: string | undefined;
  readonly title: () => string;
  readonly stores: WorkbenchStores;
  readonly cwd: () => string | undefined;
}

export function useChatFileOpener(input: ChatFileOpenerInput) {
  const { client, desktopBridge, reference, computerName, title, stores, cwd } = input;
  return useCallback(
    (open: ChatToolOpen) => {
      const directory = cwd();
      const file = open.file.startsWith("/")
        ? open.file
        : directory && `${directory.replace(/\/$/, "")}/${open.file}`;
      if (!file) return;
      const openLink = createTerminalFileLinkAction({
        client,
        desktopBridge,
        reference,
        computerName: computerName ?? undefined,
        terminalTitle: title,
        openPeek: (target) =>
          requestOpenFilePeek(stores, open.diff ? { ...target, defaultView: "diff" } : target),
      });
      const link = {
        target: { kind: "path", value: file },
        row: 0,
        startCol: 0,
        endCol: 0,
      } as const;
      void openLink("open", open.line ? { ...link, line: open.line } : link).then((opened) => {
        if (!opened) toast.error("That file is not on this computer anymore");
      });
    },
    [client, desktopBridge, reference, computerName, title, stores, cwd],
  );
}
