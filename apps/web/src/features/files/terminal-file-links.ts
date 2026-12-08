import type { FilesTerminalPathTarget } from "@sigo/files/contract";
import type { TerminalFileAction, TerminalFileLink } from "@sigo/terminal-view";
import type { TerminalReference } from "@sigo/terminals/contract";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { requestOpenFilePeek } from "./file-pane-requests.ts";
import type { FilePeekTarget } from "./file-peek-state.ts";
import { getFilesChannelClient } from "./files-channel-registry.ts";

// Client-side terminal file link handler backed by the Environment's Files channel (ADR-0038, SIGO-429):
// resolves hovered and Cmd/Ctrl-clicked terminal paths strictly on the target Environment (local, Relay,
// or Remote machine) and opens FilePeek at the target line without ever touching the viewing device's fs.

export interface TerminalFileLinkActionOptions {
  readonly client: EnvironmentClient;
  readonly desktopBridge?: DesktopWorkbench | undefined;
  readonly reference: TerminalReference;
  readonly computerName?: string | (() => string | undefined) | undefined;
  readonly terminalTitle: () => string | undefined;
  readonly openPeek?: ((target: FilePeekTarget) => boolean) | undefined;
}

export function createTerminalFileLinkAction(
  options: TerminalFileLinkActionOptions,
): TerminalFileAction {
  const { client, desktopBridge, reference, computerName, terminalTitle } = options;
  const openPeek = options.openPeek ?? requestOpenFilePeek;

  return async (
    action: "check" | "open",
    link: TerminalFileLink,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    if (signal?.aborted) return false;
    const channelClient = getFilesChannelClient(client, desktopBridge);
    if (!channelClient.resolveTerminalPath) return false;

    const target: FilesTerminalPathTarget =
      link.rawValue !== undefined ? { ...link.target, rawValue: link.rawValue } : link.target;

    let resolved;
    try {
      resolved = await channelClient.resolveTerminalPath(reference, target, {
        mode: action,
        priority: action === "open" ? "peek" : "prefetch",
        ...(signal ? { signal } : {}),
      });
    } catch {
      // Cancelled, timed out, or Environment temporarily unreachable: treat as unresolved.
      return false;
    }

    if (signal?.aborted || !resolved.found) return false;
    if (action === "check") return true;
    if (!resolved.root || !resolved.relativePath) return false;

    const title = terminalTitle()?.trim();
    const resolvedComputerName = (
      typeof computerName === "function" ? computerName() : computerName
    )?.trim();
    const targetLine = resolved.matchedLiteral ? undefined : link.line;
    return openPeek({
      environmentId: reference.environmentId,
      rootHandle: resolved.root.handle,
      rootName: resolved.root.name,
      rootPath: resolved.root.rootPath,
      path: resolved.relativePath,
      revision: resolved.root.revision,
      ...(resolvedComputerName ? { computerName: resolvedComputerName } : {}),
      isRemoteComputer: client.target.via === "relay" || resolved.root.isRemoteMachine,
      origin: "terminal",
      ...(title ? { sourceTerminalTitle: title } : {}),
      sourceTerminal: reference,
      ...(targetLine !== undefined ? { targetLine } : {}),
    });
  };
}
