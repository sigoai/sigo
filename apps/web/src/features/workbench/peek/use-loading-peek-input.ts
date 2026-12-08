import { isWebHostKey, webKeyboardHost } from "@sigo/keymap";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { isApple } from "../shortcuts.ts";
import type { ViewerConnection } from "../terminal-session-types.ts";

type PendingInput = { key: KeyboardEvent } | { text: string };

const browserHost = webKeyboardHost(navigator.userAgent);

export function useLoadingPeekInput(
  sheet: RefObject<HTMLElement | null> | undefined,
  viewport: RefObject<HTMLDivElement | null>,
  connection: RefObject<ViewerConnection | null>,
  loading: boolean,
  ready: boolean,
) {
  const pending = useRef<{ viewer: ViewerConnection; inputs: PendingInput[] } | undefined>(
    undefined,
  );

  useEffect(() => {
    const root = sheet?.current;
    if (!root || !loading) return;
    const inOutput = (event: Event) =>
      (event.target === root || event.target === viewport.current) &&
      !event.defaultPrevented &&
      !root.closest("[inert], [hidden]");

    function enqueue(input: PendingInput, event: Event) {
      const viewer = connection.current;
      if (!viewer?.visible || viewer.signal.aborted) return;
      if (pending.current?.viewer !== viewer) pending.current = { viewer, inputs: [] };
      pending.current.inputs.push(input);
      event.preventDefault();
      event.stopPropagation();
    }

    function key(event: KeyboardEvent) {
      if (
        !inOutput(event) ||
        event.isComposing ||
        event.metaKey ||
        (event.ctrlKey && !event.altKey && event.key.toLowerCase() === "v") ||
        event.key === "Tab" ||
        event.key === "Escape" ||
        isWebHostKey(event, isApple, browserHost)
      )
        return;
      enqueue({ key: event }, event);
    }

    function paste(event: ClipboardEvent) {
      if (!inOutput(event)) return;
      const text = event.clipboardData?.getData("text/plain");
      if (text) enqueue({ text }, event);
    }

    root.addEventListener("keydown", key);
    root.addEventListener("paste", paste);
    return () => {
      root.removeEventListener("keydown", key);
      root.removeEventListener("paste", paste);
    };
  }, [sheet, viewport, connection, loading]);

  useLayoutEffect(() => {
    if (loading) return;
    const queued = pending.current;
    pending.current = undefined;
    if (!ready || !queued) return;
    const viewer = connection.current;
    const focus = document.activeElement;
    if (
      viewer !== queued.viewer ||
      viewer.signal.aborted ||
      !viewer.visible ||
      !viewer.terminal ||
      (focus !== sheet?.current && focus !== viewport.current)
    )
      return;
    viewer.terminal.focus();
    for (const input of queued.inputs) {
      if ("key" in input) viewer.terminal.tapKey(input.key);
      else viewer.terminal.paste(input.text);
    }
  }, [sheet, viewport, connection, loading, ready]);
}
