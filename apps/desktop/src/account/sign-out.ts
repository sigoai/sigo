import { SigoAccount, SigoWebSurface } from "sigo-native";

import { confirmAlert } from "../ui/index.ts";

/** What signing out deletes besides the session, as Web and Mobile say it. Nobody else has these messages. */
export function signOutDeletes(count: number): string | undefined {
  if (count === 0) return undefined;
  return count === 1
    ? "1 message that waits on this Mac is deleted."
    : `${count} messages that wait on this Mac are deleted.`;
}

/** Signs out from wherever the person asks for it. It asks first when messages to a Bot would be lost. */
export async function signOut(): Promise<void> {
  const deletes = signOutDeletes((await SigoWebSurface.snapshot())().keptMessages);
  if (deletes !== undefined) {
    const goesOn = await confirmAlert({
      title: "Sign out?",
      description: deletes,
      confirmLabel: "Sign out",
      destructive: true,
    });
    if (!goesOn) return;
  }
  await SigoAccount.signOut();
}
