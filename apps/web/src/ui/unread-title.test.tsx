import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { UnreadTitle } from "./unread-title.tsx";

describe("UnreadTitle", () => {
  test("unread renders medium-weight primary text with screen-reader Unread label", () => {
    const { container } = render(<UnreadTitle unread>Fix sign-in</UnreadTitle>);
    const title = screen.getByText("Fix sign-in");

    expect(title).toHaveClass("font-medium", "text-fg");
    expect(title).not.toHaveClass("font-semibold");
    expect(title).not.toHaveClass("text-fg-muted");
    expect(title).toHaveTextContent(/^Fix sign-in$/);
    const hint = screen.getByText("Unread");
    expect(hint).toHaveClass("sr-only");
    expect(container).toHaveTextContent("Fix sign-inUnread");
  });

  test("read renders normal muted text without Unread label", () => {
    render(<UnreadTitle unread={false}>Fix sign-in</UnreadTitle>);

    expect(screen.getByText("Fix sign-in")).toHaveClass("font-normal", "text-fg-muted");
    expect(screen.queryByText("Unread")).toBeNull();
  });

  test("forwards data-slot for shell selectors", () => {
    const { container } = render(
      <UnreadTitle unread data-slot="inbox-title">
        ask
      </UnreadTitle>,
    );
    expect(container.querySelector('[data-slot="inbox-title"]')).toHaveTextContent(/^ask$/);
  });
});
