import { openUrl } from "nsh";

import { toast } from "./Toast.tsx";

/**
 * Opens `url` outside Sigo, and says so when it did not open. `what` names it in that sentence.
 * macOS gets only the schemes that `capabilities.openUrl` in `nsh.json` lists.
 */
export async function openLink(url: string, what = "this page"): Promise<void> {
  const opened = await openUrl(url).then(
    (result) => result.opened,
    () => false,
  );
  if (!opened) toast({ title: `Could not open ${what}. Try again.`, tone: "danger" });
}
