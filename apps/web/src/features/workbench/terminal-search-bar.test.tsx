import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { TerminalSearchBar } from "./terminal-search-bar.tsx";

function searchProps() {
  return {
    query: "Err",
    available: true,
    caseSensitive: true,
    canStep: false,
    result: undefined,
    close: vi.fn(),
    changeCase: vi.fn(),
    search: vi.fn(),
    setQuery: vi.fn(),
    step: vi.fn(),
    retryPage: vi.fn(),
  };
}

test("preserves search draft and focus when search becomes temporarily unavailable", () => {
  const props = searchProps();
  const { rerender } = render(<TerminalSearchBar {...props} />);
  const input = screen.getByRole("searchbox", { name: "Find terminal content" });
  expect(input).toHaveFocus();
  rerender(<TerminalSearchBar {...props} available={false} />);
  expect(input).toHaveAttribute("readonly");
  expect(input).toHaveFocus();
  expect(input).toHaveValue("Err");
  rerender(<TerminalSearchBar {...props} />);
  expect(input).not.toHaveAttribute("readonly");
  expect(input).toHaveFocus();
});

test("reports truncated results for basic hosts and loaded pages with retry for paged hosts", () => {
  const props = searchProps();
  const result = { query: "Err", index: 0, total: 1004, range: { start: 0, end: 1000 } };
  const { rerender } = render(
    <TerminalSearchBar {...props} result={{ ...result, status: "ready" }} />,
  );
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent(
    "Item 1, can step through 1000 of 1004 items; results truncated.",
  );
  rerender(<TerminalSearchBar {...props} result={{ ...result, status: "ready", paged: true }} />);
  expect(status).toHaveTextContent("Item 1 of 1004; 1000 items loaded on the current page.");
  rerender(
    <TerminalSearchBar
      {...props}
      result={{ ...result, status: "page-error", paged: true, targetIndex: 1003 }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry loading matches" }));
  expect(props.retryPage).toHaveBeenCalledOnce();
  rerender(<TerminalSearchBar {...props} result={{ ...result, status: "error", index: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry search" }));
  expect(props.search).toHaveBeenCalledWith("Err");
  expect(screen.getByRole("searchbox")).toHaveFocus();
});

test("focuses close and disables case/step controls when search mounts unavailable", () => {
  const props = searchProps();
  render(<TerminalSearchBar {...props} available={false} canStep={false} />);

  const close = screen.getByRole("button", { name: "Close search" });
  expect(close).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent(
    "Search is not supported in the current terminal.",
  );

  const matchCase = screen.getByRole("button", { name: "Match case" });
  const prev = screen.getByRole("button", { name: "Previous match" });
  const next = screen.getByRole("button", { name: "Next match" });
  expect(matchCase).toHaveAttribute("aria-disabled", "true");
  expect(prev).toHaveAttribute("aria-disabled", "true");
  expect(next).toHaveAttribute("aria-disabled", "true");

  fireEvent.click(matchCase);
  fireEvent.click(prev);
  fireEvent.click(next);
  expect(props.changeCase).not.toHaveBeenCalled();
  expect(props.step).not.toHaveBeenCalled();
});

test("steps matches when enabled and surfaces sync/refresh states with retry", () => {
  const props = searchProps();
  const base = { query: "Err", index: 0, total: 2, range: { start: 0, end: 2 } };
  const { rerender } = render(
    <TerminalSearchBar {...props} canStep result={{ ...base, status: "ready" }} />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Previous match" }));
  fireEvent.click(screen.getByRole("button", { name: "Next match" }));
  expect(props.step).toHaveBeenNthCalledWith(1, -1);
  expect(props.step).toHaveBeenNthCalledWith(2, 1);

  rerender(
    <TerminalSearchBar {...props} result={{ ...base, status: "ready", waitingForScreen: true }} />,
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "Waiting for the terminal screen to update…",
  );

  rerender(<TerminalSearchBar {...props} result={{ ...base, status: "ready", refreshed: true }} />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "Terminal output changed; restarted from item 1. Item 1 of 2",
  );

  rerender(<TerminalSearchBar {...props} result={{ ...base, status: "refresh-error" }} />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "The terminal screen is still changing. Try the search again.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry search" }));
  expect(props.search).toHaveBeenCalledWith("Err");
});
