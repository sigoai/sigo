import { type Accessor, effect, signal, Storage } from "nsh";
import type { ComputersSnapshot } from "sigo-native";

import { dismissToast, toast } from "../ui/index.ts";

/** The computer that already said it lost its place, by environment ID. */
const SAID_STORAGE_KEY = "sigo.computer.place-lost";
const TOAST_ID = "computer-place-lost";
/** Two sentences and a decision take longer to read than an ordinary notice. */
const DURATION_MS = 15_000;

function ignore() {
  // Without storage this run still says it once.
}

/**
 * Says once in the main window that another Sigo took the place of this computer in the account, also across restarts
 * (decision 0185). Signing in on a computer whose place is taken opens Devices instead, where the question is.
 */
export function ComputerPlaceNotice(props: {
  readonly computers: Accessor<ComputersSnapshot>;
  /** A notice in a window that nobody looks at would be gone before it is read. */
  readonly mainWindowFocused: Accessor<boolean>;
  readonly onOpenDevices: () => void;
}) {
  // Undefined until storage answered.
  const said = signal<string | undefined>(undefined);
  let openedAtSignIn = false;
  void Storage.getItem(SAID_STORAGE_KEY)
    .then((environmentId) => said.set(environmentId ?? ""))
    .catch(() => said.set(""));

  const remember = (environmentId: string) => {
    if (said() === environmentId) return;
    said.set(environmentId);
    void Storage.setItem(SAID_STORAGE_KEY, environmentId).catch(ignore);
  };

  effect(() => {
    if (said() === undefined) return;
    const { conflict, computers, signedIn } = props.computers();
    const own = computers.find((computer) => computer.isSelf);
    if (!conflict?.atSignIn) openedAtSignIn = false;
    if (!own || !signedIn) return;

    if (conflict?.atSignIn) {
      remember(own.environmentId);
      if (openedAtSignIn) return;
      openedAtSignIn = true;
      props.onOpenDevices();
    } else if (conflict?.replaced) {
      if (said() === own.environmentId || !props.mainWindowFocused()) return;
      remember(own.environmentId);
      toast({
        id: TOAST_ID,
        title: "This computer is not in your account",
        description: "Another Sigo on it took its place. Terminals here keep working.",
        durationMs: DURATION_MS,
        action: { label: "Open Settings", onPress: props.onOpenDevices },
      });
    } else if (!conflict && own.generation) {
      // The Service lists it again, so losing the place another time is news.
      remember("");
      dismissToast(TOAST_ID);
    }
  });

  return null;
}
