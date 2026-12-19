import { render } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { DesktopHostContext } from "../desktop-host/use-desktop-host.ts";
import { SettingsDialog } from "./settings-dialog.tsx";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useSearch: () => "appearance",
  };
});

describe("SettingsDialog under host: desktop (Decision 0158)", () => {
  test("renders nothing when DesktopHostContext is active", () => {
    const fakeHost = {
      subscribe: () => () => undefined,
      getSnapshot: () => ({
        phase: "signedOut" as const,
        serviceOrigin: "https://api.sigo.ai",
        canManagePersonalAccessTokens: false,
      }),
    } as unknown as DesktopHost;
    const { container } = render(
      <DesktopHostContext value={fakeHost}>
        <SettingsDialog />
      </DesktopHostContext>,
    );
    expect(container.firstChild).toBeNull();
  });
});
