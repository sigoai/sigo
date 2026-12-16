import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { ExplainerPublicationConsentCard } from "./explainer-publication-consent-card.tsx";

it("keeps terminal focus when a first publication asks the owner for consent", async () => {
  const user = userEvent.setup();
  const onDecide = vi.fn();
  const page = render(<textarea aria-label="Terminal input" />);
  const terminal = screen.getByRole("textbox", { name: "Terminal input" });
  terminal.focus();
  page.rerender(
    <>
      <textarea aria-label="Terminal input" />
      <ExplainerPublicationConsentCard title="Network design" platform="Mac" onDecide={onDecide} />
    </>,
  );
  expect(terminal).toHaveFocus();
  expect(screen.getByRole("region", { name: "Keep Explainers on Sigo?" })).toBeVisible();
  expect(screen.getByText(/They are not end-to-end encrypted/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Keep on this Mac" }));
  expect(onDecide).toHaveBeenCalledWith("keep-local");
});
