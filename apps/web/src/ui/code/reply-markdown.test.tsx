import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ReplyMarkdown } from "./reply-markdown.tsx";

const reply = [
  "# Checkout summary",
  "",
  "- **Fixed** the `pointerup` handler.",
  "",
  "| Browser | Result |",
  "| --- | --- |",
  "| Safari | Passed |",
  "",
  "```ts",
  "const fixed = true;",
  "```",
  "",
  "[Guide](https://example.test/guide) [Local](http://example.test) [Mail](mailto:team@example.test)",
  "",
  "[bad scheme](ftp://example.test) [relative](/internal) [unsafe](javascript:alert%281%29)",
  "",
  "![remote image](https://example.test/secret.png)",
  "",
  '<img src="https://example.test/raw.png"><button>Raw button</button>',
].join("\n");

test.each([false, true])("renders safe Markdown (live=%s)", (live) => {
  const { container } = render(<ReplyMarkdown text={reply} live={live} />);
  expect(screen.getByRole("heading", { name: "Checkout summary" })).toBeVisible();
  expect(screen.getByRole("listitem")).toHaveTextContent("Fixed the pointerup handler.");
  expect(screen.getByText("Fixed").closest("strong")).toBeVisible();
  expect(screen.getByText("pointerup").tagName).toBe("CODE");
  expect(screen.getByRole("table")).toBeVisible();
  expect(screen.getByRole("cell", { name: "Passed" })).toBeVisible();
  expect(screen.getByText("const fixed = true;").closest("pre")).toHaveAttribute(
    "data-slot",
    "markdown-code-block",
  );
  expect(screen.getByRole("link", { name: "Guide" })).toHaveAttribute(
    "href",
    "https://example.test/guide",
  );
  expect(screen.getByRole("link", { name: "Local" })).toHaveAttribute(
    "href",
    "http://example.test/",
  );
  expect(screen.getByRole("link", { name: "Mail" })).toHaveAttribute(
    "href",
    "mailto:team@example.test",
  );
  expect(screen.getAllByRole("link")).toHaveLength(3);
  expect(screen.getByText("bad scheme")).toBeVisible();
  expect(screen.getByText("relative")).toBeVisible();
  expect(container.querySelector("img, iframe")).toBeNull();
  expect(screen.queryByRole("button", { name: "Raw button" })).toBeNull();
});

test("keeps unfinished fenced source visible as code", () => {
  const { rerender } = render(<ReplyMarkdown live text={"```ts\nconst value = 1"} />);
  expect(screen.getByText("const value = 1").closest("pre")).toBeVisible();
  rerender(<ReplyMarkdown live text={"```ts\nconst value = 1;\n```"} />);
  expect(screen.getByText("const value = 1;").closest("pre")).toBeVisible();
});

test("copies a code block's own text and says so", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<ReplyMarkdown text={"Run:\n\n```sh\npnpm check\npnpm test\n```"} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Copied" })).toBeVisible());
  expect(writeText).toHaveBeenCalledWith("pnpm check\npnpm test");
  vi.unstubAllGlobals();
});
