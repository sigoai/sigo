import { z } from "zod";

import { toast } from "../../ui/index.ts";
import type { TerminalPaneTargetHandle } from "../workbench/terminal-pane-targets.ts";
import {
  TerminalFileControlChange,
  type TerminalControlSnapshot,
} from "../workbench/terminal-session-types.ts";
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
  cancelScreenshot,
}: {
  files: readonly File[];
  paths: readonly string[];
  handle: TerminalPaneTargetHandle | undefined;
  expected: TerminalControlSnapshot | undefined;
  title: string;
  focus: () => void;
  stageScreenshot: (file: File, request: string) => Promise<unknown> | undefined;
  cancelScreenshot: (request: string) => void;
}): Promise<void> {
  const text = formatLocalFileDrop(paths);
  if (!text || !handle || !expected) {
    toast.error("File drop unavailable");
    return;
  }
  const reportTakeover = (control: TerminalControlSnapshot, id?: string | number): boolean => {
    if (control.owner !== "other") return false;
    const who = holderDisplayName(control.holder) ?? "Another device";
    toast.error(
      `${who} just took control of ${title}. Nothing was sent.`,
      id === undefined ? undefined : { id },
    );
    return true;
  };
  const binding = handle.bindFileUpload?.(expected, new AbortController().signal);
  if (!binding) {
    if (!reportTakeover(handle.getControlSnapshot())) toast.error("File drop unavailable");
    return;
  }
  const reportStageAbort = () => {
    const reason: unknown = binding.signal.reason;
    if (!(reason instanceof TerminalFileControlChange)) return;
    if (reportTakeover(binding.getControlSnapshot())) return;
    const id = toast.error("Terminal control changed. Nothing was sent.");
    void reason.control.then((control) => {
      if (control) reportTakeover(control, id);
    });
  };
  binding.signal.addEventListener("abort", reportStageAbort, { once: true });
  try {
    focus();
    const staged = files.map((file) => {
      if (binding.signal.aborted) return undefined;
      const request = crypto.randomUUID();
      const result = stageScreenshot(file, request);
      if (!result) return undefined;
      const cancel = () => cancelScreenshot(request);
      binding.signal.addEventListener("abort", cancel, { once: true });
      return result.finally(() => binding.signal.removeEventListener("abort", cancel));
    });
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
    binding.signal.removeEventListener("abort", reportStageAbort);
    const outcome = await binding.insert(formatted);
    if (outcome.status === "unknown") {
      toast.error("Insert outcome unknown. Check the terminal before retrying.");
    } else if (
      outcome.status === "aborted" &&
      !reportTakeover(binding.getControlSnapshot()) &&
      !binding.signal.aborted
    ) {
      toast.error("File drop unavailable");
    }
  } catch {
    if (!binding.signal.aborted) toast.error("File drop unavailable");
  } finally {
    binding.signal.removeEventListener("abort", reportStageAbort);
    binding.dispose();
  }
}
