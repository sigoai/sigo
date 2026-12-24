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

test.each([
  ["[https://bank.example/login](https://evil.example/x)", "https://evil.example/x"],
  ["[bank.example](https://evil.example/)", "https://evil.example/"],
  ["[Sign in at **bank.example** now](https://evil.example/)", "https://evil.example/"],
  ["[github.com/sigo/app](https://github.com/other/app)", "https://github.com/other/app"],
  ["[help@bank.example](mailto:help@evil.example)", "mailto:help@evil.example"],
  ["[Guide](https://bank.example@evil.example/)", "https://bank.example@evil.example/"],
  ["[\u0430pple.example](https://\u0430pple.example/)", "https://xn--pple-43d.example/"],
  // Zero-width and bidi characters do not hide an address.
  ["[ba\u200bnk.exam\u2060ple](https://evil.example/)", "https://evil.example/"],
])("a link that shows another address also shows where it goes: %s", (text, destination) => {
  render(<ReplyMarkdown text={text} />);
  expect(screen.getByRole("link")).toHaveTextContent(`(${destination})`);
});

test.each([
  "[Guide](https://example.test/guide)",
  "[example.test](https://www.example.test/guide)",
  "[https://example.test/guide](https://example.test/guide/)",
  "https://example.test/guide?q=1",
  "[Team@example.test](mailto:team@example.test)",
])("a link that says where it goes stays as written: %s", (text) => {
  render(<ReplyMarkdown text={text} />);
  expect(screen.getByRole("link").textContent).not.toContain("(");
});

test("a link's text cannot be reordered or carry invisible characters", () => {
  render(
    <ReplyMarkdown text={"\u202e[a\u202eb\u2066c\u200bd **e\u200ff**](https://example.test)"} />,
  );
  const link = screen.getByRole("link");
  expect(link.textContent).toBe("abcd ef");
  expect(link).toHaveClass("[unicode-bidi:isolate]");
});

test("joined emoji in a link stay whole", () => {
  const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
  render(<ReplyMarkdown text={`[${family}](https://example.test)`} />);
  expect(screen.getByRole("link").textContent).toBe(family);
});
