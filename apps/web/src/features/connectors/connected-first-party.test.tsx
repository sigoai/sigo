import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { GrantSelector } from "./connected-first-party.tsx";
import { ConnectorAuthForm } from "./connector-auth-form.tsx";

describe("GrantSelector", () => {
  test("labels the access levels and shows the own-write switch only for write", async () => {
    const onChangeLevel = vi.fn();
    const props = {
      ownWriteAuto: true,
      disabled: false,
      onChangeLevel,
      onToggleOwnWriteAuto: vi.fn(),
    };
    const { rerender } = render(<GrantSelector level="read" {...props} />);

    const group = screen.getByRole("radiogroup", { name: "Access" });
    expect(group).toHaveTextContent("No access");
    expect(group).toHaveTextContent("Read and write");
    expect(screen.queryByRole("switch", { name: "Auto-approve own writes" })).toBeNull();

    await userEvent.click(screen.getByRole("radio", { name: "Read and write" }));
    expect(onChangeLevel).toHaveBeenCalledWith("write");

    rerender(<GrantSelector level="write" {...props} />);
    expect(screen.getByRole("switch", { name: "Auto-approve own writes" })).toBeChecked();
    expect(screen.getByText("External sends still need your approval")).toBeVisible();
  });

  test("toggling the own-write switch reports the new value", async () => {
    const onToggleOwnWriteAuto = vi.fn();
    render(
      <GrantSelector
        level="write"
        ownWriteAuto={true}
        disabled={false}
        onChangeLevel={vi.fn()}
        onToggleOwnWriteAuto={onToggleOwnWriteAuto}
      />,
    );
    await userEvent.click(screen.getByRole("switch", { name: "Auto-approve own writes" }));
    expect(onToggleOwnWriteAuto).toHaveBeenCalledWith(false);
  });
});

describe("ConnectorAuthForm", () => {
  function renderForm() {
    const handlers = { onOAuth: vi.fn(), onSaveToken: vi.fn(), onCancel: vi.fn() };
    render(
      <ConnectorAuthForm name="Linear" oauthPending={false} tokenPending={false} {...handlers} />,
    );
    return handlers;
  }

  test("leads with OAuth and hides the token fields until asked", async () => {
    const { onOAuth } = renderForm();
    expect(screen.queryByLabelText("API token")).toBeNull();
    expect(screen.queryByLabelText("API URL (optional)")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Connect with Linear" }));
    expect(onOAuth).toHaveBeenCalledWith("");
  });

  test("saves a trimmed token and API URL once the token fields are open", async () => {
    const { onSaveToken } = renderForm();
    await userEvent.click(screen.getByRole("button", { name: "Use an API token instead" }));

    const save = screen.getByRole("button", { name: "Save token" });
    expect(save).toBeDisabled();

    await userEvent.type(screen.getByLabelText("API token"), "  lin_api_123  ");
    await userEvent.type(screen.getByLabelText("API URL (optional)"), " https://linear.example ");
    await userEvent.click(save);
    expect(onSaveToken).toHaveBeenCalledWith("lin_api_123", "https://linear.example");
  });
});
