import type { FreshStart } from "@sigo/bots/headless";
import { render as renderView, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, test, vi } from "vitest";

import { ModalStackProvider } from "../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../ui/modal-stack-store.ts";
import { BotFreshStartDialog } from "./bot-fresh-start.tsx";

function render(ui: ReactElement) {
  const modalStackStore = createModalStackStore();
  return renderView(ui, {
    wrapper: ({ children }) => (
      <ModalStackProvider store={modalStackStore}>{children}</ModalStackProvider>
    ),
  });
}

function setup(state: Partial<FreshStart> = {}) {
  const freshStart: FreshStart = {
    pending: false,
    problem: null,
    waiting: false,
    reset: vi.fn(),
    start: vi.fn(),
    ...state,
  };
  const onClose = vi.fn();
  const onDone = vi.fn();
  const dialog = (next: FreshStart) => (
    <BotFreshStartDialog botName="Iris" freshStart={next} onClose={onClose} onDone={onDone} />
  );
  const view = render(dialog(freshStart));
  return {
    freshStart,
    onClose,
    onDone,
    update: (next: Partial<FreshStart>) => view.rerender(dialog({ ...freshStart, ...next })),
  };
}

const confirm = () => screen.getByRole<HTMLButtonElement>("button", { name: /Start|Try/ });

describe("BotFreshStartDialog", () => {
  test("says what the Bot forgets and what stays, and starts on a press", async () => {
    const { freshStart, onDone } = setup();
    const dialog = screen.getByRole("alertdialog", { name: "Start fresh with Iris?" });
    expect(dialog.textContent).toContain("forgets this conversation for good");
    expect(dialog.textContent).toContain("you still see the messages");
    expect(dialog.textContent).toContain("SOUL.md, MEMORY.md, skills and tasks stay");

    await userEvent.click(confirm());
    expect(freshStart.start).toHaveBeenCalledExactlyOnceWith(onDone);
  });

  test("waits for the Bot, says for what, and goes on without another try", async () => {
    const { freshStart, update } = setup({ waiting: true, problem: "deciding" });
    expect(screen.getByRole("status").textContent).toBe(
      "Iris is waiting for your decision. Approve or decline its request first.",
    );
    expect(confirm().disabled).toBe(true);

    update({ waiting: false, problem: null });
    expect(confirm().disabled).toBe(false);
    await userEvent.click(confirm());
    expect(freshStart.start).toHaveBeenCalledOnce();
  });

  test("an old Host daemon is named as the reason, and another try is possible", () => {
    setup({ problem: "outdated" });
    expect(screen.getByRole("alert").textContent).toBe(
      "Update Sigo on the computer that runs Iris first, then try again.",
    );
    expect(confirm().textContent).toBe("Try again");
    expect(confirm().disabled).toBe(false);
  });

  test("cannot be left while it starts", async () => {
    const { onClose, update } = setup({ pending: true });
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    update({ pending: false });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
