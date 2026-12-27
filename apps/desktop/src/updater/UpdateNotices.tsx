import { type Accessor, computed, effect, untracked } from "nsh";
import type { UpdaterSnapshot } from "sigo-native";

import { Notice, toast } from "../ui/index.ts";
import { openReleaseNotes, remember, runUpdateAction } from "./update-actions.ts";
import { requiredNotice } from "./update-words.ts";

/** Long enough to find the button in it (`DeskUpdateComplete.dc.html`). */
const DURATION_MS = 10_000;
const TOAST_ID = "desktop-update";

export interface UpdateNoticesProps {
  readonly updater: Accessor<UpdaterSnapshot>;
  /** A notice in a window that nobody looks at would be gone before it is read. */
  readonly mainWindowFocused: Accessor<boolean>;
}

/**
 * Says once that Sigo is updated, and once for each version that waits for the user
 * (`DeskUpdateComplete.dc.html`, rule M8). The notice leaves by itself; Settings and the menus keep
 * the action.
 */
export function UpdateNotices(props: UpdateNoticesProps) {
  const news = computed(() => {
    const { announce, justUpdated, requiredVersion } = props.updater();
    if (!props.mainWindowFocused()) return "none";
    if (justUpdated) return "updated";
    return announce && !requiredVersion ? "waiting" : "none";
  });

  effect(() => {
    const kind = news();
    if (kind === "none") return;
    const { state, currentVersion } = untracked(props.updater);
    if (kind === "updated") {
      toast({
        id: TOAST_ID,
        title: `Sigo is updated to ${currentVersion}`,
        description: "Your agents kept running",
        durationMs: DURATION_MS,
        action: { label: "Release notes", onPress: openReleaseNotes },
      });
      remember("updated");
    } else if (state.kind === "ready") {
      toast({
        id: TOAST_ID,
        title: `Sigo ${state.version} is ready`,
        description: "Your agents keep running",
        durationMs: DURATION_MS,
        action: { label: "Restart", onPress: () => void runUpdateAction("restart") },
      });
      remember("version");
    } else if (state.kind === "available") {
      const run = state.selfInstall ? "update" : "openPage";
      toast({
        id: TOAST_ID,
        title: `Sigo ${state.version} is available`,
        durationMs: DURATION_MS,
        action: { label: "Download", onPress: () => void runUpdateAction(run) },
      });
      remember("version");
    }
  });

  return null;
}

/** Stays until this version, which is too old to go on, is replaced (`DP-122`). */
export function UpdateRequiredNotice(props: { readonly updater: Accessor<UpdaterSnapshot> }) {
  const required = computed(() => props.updater().requiredVersion);
  const words = () => requiredNotice(props.updater());
  return (
    <>
      {() => {
        if (!required()) return null;
        return (
          <Notice
            testID="desktop-update-required"
            text={words()?.text ?? ""}
            detail={words()?.detail}
            busy={words()?.busy ?? false}
            action={requiredAction(words())}
          />
        );
      }}
    </>
  );
}

function requiredAction(words: ReturnType<typeof requiredNotice>) {
  const action = words?.action;
  return (
    action && {
      label: action.label,
      testID: "desktop-update-required-action",
      onPress: () => void runUpdateAction(action.run),
    }
  );
}
