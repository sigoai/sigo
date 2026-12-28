import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";

import { CommentBody } from "./comment-body.tsx";

test("shows what people and agents write in Markdown", () => {
  const { container } = render(
    <CommentBody
      markdown={[
        "## Cause",
        "",
        "The **click** is lost, see `pointerup` and the [trace](https://example.test/trace).",
        "",
        "1. Open the form",
        "2. Press Pay",
        "",
        "- [x] Reproduced",
        "- [ ] Fixed",
        "",
        "> Keep Chrome unchanged",
        "",
        "| Browser | Result |",
        "| --- | --- |",
        "| Safari 17 | Fails |",
        "",
        "```sh",
        "pnpm test",
        "```",
      ].join("\n")}
    />,
  );

  expect(screen.getByRole("heading", { level: 2, name: "Cause" })).toBeInTheDocument();
  expect(screen.getByText("click").tagName).toBe("STRONG");
  expect(screen.getByText("pointerup").tagName).toBe("CODE");
  expect(screen.getByRole("link", { name: "trace" })).toHaveAttribute(
    "href",
    "https://example.test/trace",
  );
  expect(screen.getByRole("checkbox", { name: "Reproduced" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Fixed" })).not.toBeChecked();
  expect(container.querySelector("ol")?.children).toHaveLength(2);
  expect(container.querySelector("blockquote")).toHaveTextContent("Keep Chrome unchanged");
  const table = screen.getByRole("table");
  expect(within(table).getByRole("columnheader", { name: "Browser" })).toBeInTheDocument();
  expect(within(table).getByRole("cell", { name: "Fails" })).toBeInTheDocument();
  expect(container.querySelector("pre")).toHaveTextContent("pnpm test");
  expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
});

test("reads the blocks that only the editor writes", () => {
  render(
    <CommentBody
      markdown={[
        "<details>",
        "<summary>Log</summary>",
        "",
        "Exit code 1",
        "</details>",
        "",
        "> [!WARNING]",
        "> Do not deploy",
        "",
        "Ask [@Mei](sigo://member/mei)",
      ].join("\n")}
    />,
  );

  expect(screen.getByText("Log").tagName).toBe("SUMMARY");
  expect(screen.getByText("Exit code 1")).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Warning" })).toBeInTheDocument();
  expect(screen.getByText("Do not deploy")).toBeInTheDocument();
  expect(screen.queryByText("[!WARNING]")).not.toBeInTheDocument();
  expect(screen.getByText("@Mei")).toBeInTheDocument();
});

test("does not run, load, or hide what a comment brings with it", () => {
  const { container } = render(
    <CommentBody
      markdown={[
        "[press](javascript:alert(1))",
        "",
        "![the screen](https://tracker.test/pixel.png)",
        "",
        "<script>alert(1)</script>",
        "",
        "[goog**le.com**](https://evil.test/login)",
      ].join("\n")}
    />,
  );

  expect(screen.getByText("press").closest("a")).toBeNull();
  // Loading an image tells its server who reads the comment. The link leaves that to the reader.
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("link", { name: "the screen" })).toHaveAttribute(
    "href",
    "https://tracker.test/pixel.png",
  );
  expect(container.querySelector("script")).toBeNull();
  expect(
    screen.getByRole("link", { name: "google.com (https://evil.test/login)" }),
  ).toBeInTheDocument();
});

test("keeps the language of a comment and its line breaks", () => {
  const { container } = render(
    <CommentBody markdown={"已在 **17.2** 上确认。  \n17.1 没问题。"} />,
  );
  expect(container).toHaveTextContent("已在 17.2 上确认。17.1 没问题。");
  expect(container.querySelector("br")).not.toBeNull();
});

test("a list of comments creates no editor", () => {
  const { container } = render(
    <>
      {["One", "Two", "Three"].map((markdown) => (
        <CommentBody key={markdown} markdown={markdown} />
      ))}
    </>,
  );
  expect(container).toHaveTextContent("OneTwoThree");
  expect(container.querySelector("[contenteditable], .ProseMirror")).toBeNull();
});
