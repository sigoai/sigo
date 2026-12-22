import { useState } from "react";

import { refusalMessages } from "./account/computer-screen.tsx";
import type { ComputerRefusal } from "./environment/open-computer.ts";
import { Button, Callout, FormScrollView } from "./ui/index.ts";

/** Terminal page body while the computer refuses this phone: why, and one checked reconnect at a time. */
export function TerminalRefused({
  refusal,
  pasteNotice,
  onReconnect,
}: {
  readonly refusal: ComputerRefusal;
  readonly pasteNotice: string;
  /** Resolves when access is restored or refused again; rejects when the computer could not be reached. */
  readonly onReconnect: () => Promise<void>;
}) {
  const [reconnecting, setReconnecting] = useState(false);
  const [failed, setFailed] = useState(false);

  async function reconnect() {
    setReconnecting(true);
    setFailed(false);
    try {
      await onReconnect();
    } catch {
      setFailed(true);
    } finally {
      setReconnecting(false);
    }
  }

  return (
    <FormScrollView contentContainerClassName="gap-3 p-4">
      <Callout tone="destructive" alert testID="terminal-refused">
        {refusalMessages[refusal]}
      </Callout>
      {pasteNotice && (
        <Callout tone="warning" alert testID="terminal-paste-notice">
          {pasteNotice}
        </Callout>
      )}
      {failed && (
        <Callout tone="warning" alert testID="terminal-reconnect-failed">
          Could not reach this computer. Check that it is online and try again.
        </Callout>
      )}
      <Button variant="ghost" loading={reconnecting} onPress={() => void reconnect()}>
        Reconnect
      </Button>
    </FormScrollView>
  );
}
