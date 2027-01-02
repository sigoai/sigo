import { render } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";

import { usePageTitle } from "./page-title.ts";

function Page({ title }: { title: string }) {
  usePageTitle(title);
  return null;
}

function Section({ title, page }: { title: string; page?: string | undefined }) {
  usePageTitle(title, "section");
  return page ? <Page title={page} /> : null;
}

beforeEach(() => {
  document.title = "Sigo";
});

it("shows the page over its section, also when both change at once", () => {
  const view = render(<Section title="Projects - Payments" />);
  expect(document.title).toBe("Projects - Payments");
  view.rerender(<Section title="Tasks - Payments" page="Alpha - Payments" />);
  expect(document.title).toBe("Alpha - Payments");
  view.rerender(<Section title="Tasks - Ledger" page="Alpha - Ledger" />);
  expect(document.title).toBe("Alpha - Ledger");
  view.rerender(<Section title="Tasks - Ledger" />);
  expect(document.title).toBe("Tasks - Ledger");
});

it("leaves no name of a Workspace behind", () => {
  const view = render(<Section title="Tasks - Payments" page="PAY-1 Fix payment - Payments" />);
  view.unmount();
  expect(document.title).toBe("Sigo");
});
