import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ListFoldedContext } from "../shell/list-folded.ts";
import { WorkspacePageName } from "./workspace-page-name.tsx";
import { workspacePages, type WorkspacePage } from "./workspace-pages.ts";

const root = document.documentElement;

afterEach(() => root.removeAttribute("style"));

function pageName(onOpenPage: (page: WorkspacePage) => void = () => undefined) {
  return (
    <WorkspacePageName
      workspaceName="Payments"
      page="Tasks"
      pages={workspacePages(true)}
      onOpenPage={onOpenPage}
    />
  );
}

const menuButton = () => screen.queryByRole("button", { name: "Tasks, other pages of Payments" });

test("only names the page while the list beside it is open", () => {
  render(<ListFoldedContext value={false}>{pageName()}</ListFoldedContext>);
  expect(screen.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
  expect(menuButton()).toBeNull();
});

test("leaves the heading to what is open", () => {
  render(
    <WorkspacePageName
      workspaceName="Payments"
      page="Projects"
      pages={workspacePages(true)}
      titled
      onOpenPage={() => undefined}
    />,
  );
  expect(screen.getByText("Projects")).toBeVisible();
  expect(screen.queryByRole("heading")).toBeNull();
});

test("opens every page from its name while the list is folded", async () => {
  const onOpenPage = vi.fn<(page: WorkspacePage) => void>();
  render(<ListFoldedContext value>{pageName(onOpenPage)}</ListFoldedContext>);
  const button = menuButton();
  expect(button).toBeVisible();
  fireEvent.keyDown(button!, { key: "Enter" });
  const items = await screen.findAllByRole("menuitemradio");
  expect(items.map((item) => item.textContent)).toEqual([
    "Tasks",
    "Projects",
    "Documents",
    "Explainers",
  ]);
  expect(items[0]).toBeChecked();
  fireEvent.click(items[3]!);
  expect(onOpenPage).toHaveBeenCalledWith("Explainers");
});

test("follows the native list, which leaves room for the window controls while it is folded", async () => {
  render(pageName());
  expect(menuButton()).toBeNull();
  await act(async () => root.style.setProperty("--sigo-native-header-inset", "50px"));
  expect(menuButton()).toBeVisible();
  await act(async () => root.style.setProperty("--sigo-native-header-inset", "0px"));
  expect(menuButton()).toBeNull();
});

test("a Service without Explainers has no page for them", () => {
  expect(workspacePages(false)).toEqual(["Tasks", "Projects", "Documents"]);
});
