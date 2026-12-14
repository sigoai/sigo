// Terminal observer entry: binds a terminal link to the observing session and renders it in the phone or iPad pane.
import { useObserverControls } from "./terminal-observer-controls.tsx";
import type { TerminalObserverProps } from "./terminal-observer-props.ts";
import { TerminalObserverScreen } from "./terminal-observer-screen.tsx";
import { useObserverSession } from "./terminal-observer-session.ts";

export type { TerminalObserverProps } from "./terminal-observer-props.ts";

export function TerminalObserver(props: TerminalObserverProps) {
  const session = useObserverSession(props);
  const controls = useObserverControls(props, session);
  return <TerminalObserverScreen props={props} session={session} controls={controls} />;
}
