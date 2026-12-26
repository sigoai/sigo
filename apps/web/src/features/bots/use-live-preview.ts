import type { LivePreviewTarget } from "@sigo/bots/headless";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import type { useBotConversation } from "./bots-api.ts";
import { launchAuthenticatedPreview } from "./live-preview-launch.ts";

/** Opens Live Previews: a browser tab, or a window of the Desktop app. */
export function useLivePreview({
  environmentId,
  botId,
  workbench,
  desktopHost,
  openPreview,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly workbench: EnvironmentSession;
  readonly desktopHost: DesktopHost | undefined;
  readonly openPreview: Pick<ReturnType<typeof useBotConversation>["openPreview"], "mutate">;
}) {
  const [busyAttemptId, setBusyAttemptId] = useState<string>();

  function open({ attemptId, preview }: LivePreviewTarget) {
    const wake = preview.asleep;
    if (desktopHost) {
      desktopHost.openLivePreview({ environmentId, botId, attemptId, title: preview.title, wake });
      return;
    }
    if (busyAttemptId !== undefined) return;
    setBusyAttemptId(attemptId);
    openPreview.mutate(
      { attemptId, wake },
      {
        onSuccess(res) {
          setBusyAttemptId(undefined);
          if (res.ok) {
            void launchAuthenticatedPreview({ grant: res, environmentId, workbench }).catch(() => {
              toast.error("Could not open Live Preview.");
            });
          } else if (res.reason === "not_previewable") {
            toast.info(res.note ?? "This change is not previewable.");
          } else {
            toast.error(res.note ?? "Could not open Live Preview.");
          }
        },
        onError() {
          setBusyAttemptId(undefined);
          toast.error("Could not open Live Preview. Please try again.");
        },
      },
    );
  }

  return { busyAttemptId, open };
}
