import { z } from "zod";

import { toast } from "../../ui/index.ts";
import type { TerminalPaneTargetHandle } from "../workbench/terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import { holderDisplayName } from "./files-send-to-terminal.ts";
import { formatLocalFileDrop } from "./local-file-drop.ts";

export async function insertDesktopFileDrop({
  files,
  paths,
  handle,
  expected,
  title,
  focus,
  stageScreenshot,
}: {
  files: readonly File[];
  paths: readonly string[];
  handle: TerminalPaneTargetHandle | undefined;
  expected: TerminalControlSnapshot | undefined;
  title: string;
  focus: () => void;
  stageScreenshot: (file: File) => Promise<unknown> | undefined;
}): Promise<void> {
  const text = formatLocalFileDrop(paths);
  if (!text || !handle || !expected) {
    toast.error("File drop unavailable");
    return;
  }
  const binding = handle.bindFileUpload?.(expected, new AbortController().signal);
  if (!binding) {
    const control = handle.getControlSnapshot();
    if (control.owner === "other") {
      const who = holderDisplayName(control.holder) ?? "Another device";
      toast.error(`${who} just took control of ${title}. Nothing was sent.`);
    } else toast.error("File drop unavailable");
    return;
  }
  try {
    focus();
    const staged = files.map(stageScreenshot);
    let formatted = text;
    if (staged.some((path) => path !== undefined)) {
      const values = await Promise.all(
        staged.map((path, index) => path ?? Promise.resolve(paths[index])),
      );
      if (binding.signal.aborted) return;
      const parsed = z.array(z.string()).safeParse(values);
      const replacement = parsed.success && formatLocalFileDrop(parsed.data);
      if (!replacement) {
        toast.error("File drop unavailable");
        return;
      }
      formatted = replacement;
    }
    const outcome = await binding.insert(formatted);
    if (outcome.status === "unknown") {
      toast.error("Insert outcome unknown. Check the terminal before retrying.");
    } else if (outcome.status === "aborted" && !binding.signal.aborted) {
      toast.error("File drop unavailable");
    }
  } catch {
    if (!binding.signal.aborted) toast.error("File drop unavailable");
  } finally {
    binding.dispose();
  }
}
