import { Clipboard } from "nsh";

import { toast } from "./Toast.tsx";

/**
 * Copies `text`, and says so when it did not work. `what` names it in that sentence: `the path`.
 * Resolves to whether it was copied.
 */
export async function copyText(text: string, what: string, done?: string): Promise<boolean> {
  try {
    await Clipboard.writeText(text);
  } catch {
    toast({ title: `Could not copy ${what}. Try again.`, tone: "danger" });
    return false;
  }
  if (done) toast({ title: done });
  return true;
}
