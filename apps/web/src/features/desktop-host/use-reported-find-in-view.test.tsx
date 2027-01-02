import { act, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { useShortcut } from "../keyboard/shortcuts.ts";
import type { DesktopHost } from "./desktop-host.ts";
import { useReportedFindInView } from "./use-reported-find-in-view.ts";

function TaskListInFront() {
  useShortcut("find-in-view", () => {});
  return null;
}

test("native hears when a page with a Task list comes to the front, and when it leaves", () => {
  const reportFindInView = vi.fn();
  const desktopHost = { client: { reportFindInView } } as unknown as DesktopHost;
  function Page({ list }: { readonly list: boolean }) {
    useReportedFindInView(desktopHost);
    return list && <TaskListInFront />;
  }
  const page = render(<Page list={false} />);
  expect(reportFindInView.mock.calls).toEqual([[false]]);
  act(() => page.rerender(<Page list />));
  expect(reportFindInView).toHaveBeenLastCalledWith(true);
  act(() => page.rerender(<Page list={false} />));
  expect(reportFindInView.mock.calls).toEqual([[false], [true], [false]]);
});
