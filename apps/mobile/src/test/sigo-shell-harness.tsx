// Shared shell harness for `MobileScreen` stack tests: renders the shell and reads its host tree.
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";

import { MobileScreen } from "../sigo.tsx";

export function renderShell(
  launch: Parameters<typeof MobileScreen>[0]["launch"] = {
    destination: undefined,
    fromLink: false,
  },
) {
  const queryClient = createTestQueryClient();
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  const render = () =>
    renderer.render(
      <QueryClientProvider client={queryClient}>
        <MobileScreen launch={launch} />
      </QueryClientProvider>,
    );
  act(() => render());
  return { renderer, rerender: () => act(() => render()) };
}

export function findAllText(renderer: ReturnType<typeof createRoot>): string[] {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === "string") {
      out.push(node);
      return;
    }
    if (!node || typeof node !== "object") return;
    const children = (node as { children?: readonly unknown[] }).children;
    if (Array.isArray(children)) {
      for (const child of children) walk(child);
    }
  };
  walk(renderer.container);
  return out;
}

export function accountHome(renderer: ReturnType<typeof createRoot>) {
  const node = renderer.container.queryAll((el) => el.type === "MockAccountHome")[0];
  if (!node) throw new Error("AccountHome not mounted");
  return node;
}

export function terminalObserver(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "MockTerminalObserver")[0];
}

export function terminalChat(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "MockTerminalChat")[0];
}

export function botChat(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "MockBotChatScreen")[0];
}

export function screenStacks(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "ScreenStack");
}

export function screenStackItems(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((el) => el.type === "ScreenStackItem");
}

/** System back button / swipe-back on the top pushed page: native pop reported through `onDismissed`. */
export function nativeBack(renderer: ReturnType<typeof createRoot>) {
  const top = screenStackItems(renderer).at(-1);
  act(() => (top?.props.onDismissed as () => void)());
}

export function dispatchBack(
  backHandlers: { handler: () => boolean; active: boolean }[],
): boolean {
  let handled = false;
  act(() => {
    for (const entry of backHandlers.toReversed()) {
      if (entry.active && entry.handler()) {
        handled = true;
        return;
      }
    }
  });
  return handled;
}
