import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ComputerNotices } from "./workbench-computer-notices.tsx";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: unknown }) => children,
}));

function renderUpdatePrompt(update: EnvironmentUpdateRequired, desktop: boolean) {
  const errorText =
    update.action === "update_client" && !desktop
      ? "Reload this page to get the latest version of Sigo."
      : update.message;
  render(
    <ComputerNotices
      environment={
        {
          isPending: false,
          isError: true,
          isFetching: false,
          dataUpdatedAt: 0,
          refetch: vi.fn(),
        } as never
      }
      local
      localCore
      result={undefined}
      update={update}
      errorText={errorText}
      isTrusted={false}
      newDevices={{ data: undefined, dataUpdatedAt: 0 } as never}
      desktop={desktop}
      client={{} as never}
      logout={{ isPending: false, mutate: vi.fn() } as never}
      authorize={{ isPending: false, mutate: vi.fn() } as never}
      approve={{ isPending: false, isError: false, mutate: vi.fn() } as never}
      deny={{ isPending: false, isError: false, mutate: vi.fn() } as never}
      confirm={{ isPending: false, isError: false, mutate: vi.fn() } as never}
      revoke={{ isPending: false, isError: false, mutate: vi.fn() } as never}
    />,
  );
}

describe("ComputerNotices protocol update prompts", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the update client prompt for update_client errors on web", () => {
    const update = new EnvironmentUpdateRequired("update_client", "2.4.0");
    renderUpdatePrompt(update, false);
    expect(
      screen.getByText("Reload this page to get the latest version of Sigo."),
    ).toBeInTheDocument();
  });

  it("shows the update daemon prompt for update_daemon errors on desktop", () => {
    const update = new EnvironmentUpdateRequired("update_daemon", "0.9.0");
    renderUpdatePrompt(update, true);
    expect(screen.getByRole("heading", { name: "Update this computer" })).toBeInTheDocument();
    expect(
      screen.getByText("Update the Computer service (0.9.0) to connect from this device."),
    ).toBeInTheDocument();
  });
});
