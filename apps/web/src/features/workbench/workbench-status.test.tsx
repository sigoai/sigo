import type { TerminalDirectory } from "@sigo/terminals/contract";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { WorkbenchTabStatus } from "./workbench-status.tsx";

function makeDirectory(overrides: Partial<TerminalDirectory> = {}): TerminalDirectory {
  return {
    environmentId: "env-1",
    name: "Mac",
    cores: [],
    ...overrides,
  };
}

describe("WorkbenchTabStatus", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  test("renders nothing when no viewers, fresh directory, and no dev instance", () => {
    const { container } = render(
      <WorkbenchTabStatus directory={makeDirectory({ freshness: "fresh" })} />,
    );
    expect(container.firstChild).toBeNull();
  });

  test("renders observer presence chip when other devices are observing", () => {
    const { container } = render(
      <WorkbenchTabStatus
        directory={makeDirectory({ freshness: "fresh" })}
        viewers={["iPhone", "iPad"]}
      />,
    );
    const chip = container.querySelector('[data-slot="viewer-presence"]');
    expect(chip).toHaveTextContent("iPhone and iPad are observing");
    expect(chip).toHaveAttribute("title", "iPhone, iPad");
    expect(container.querySelector("footer")).toBeNull();
  });

  test("renders Directory syncing status when directory is stale or syncing", () => {
    const { container, rerender } = render(
      <WorkbenchTabStatus directory={makeDirectory({ freshness: "stale" })} />,
    );
    const indicator = screen.getByRole("status");
    expect(indicator).toHaveAttribute("data-slot", "status-directory-freshness");
    expect(indicator).toHaveAttribute("data-freshness", "stale");
    expect(indicator).toHaveTextContent("Directory syncing");

    rerender(<WorkbenchTabStatus directory={makeDirectory({ freshness: "fresh" })} />);
    expect(container.firstChild).toBeNull();
  });

  test("renders dev instance badge with branch tooltip when Vite dev env is set", async () => {
    vi.stubEnv("VITE_SIGO_DEV_INSTANCE", "sigo-ui");
    vi.stubEnv("VITE_SIGO_DEV_BRANCH", "feat/no-footer");
    vi.resetModules();
    const { WorkbenchTabStatus: DevTabStatus } = await import("./workbench-status.tsx");

    const { container } = render(
      <DevTabStatus directory={makeDirectory({ freshness: "fresh" })} />,
    );
    const badge = container.querySelector('[data-slot="status-dev-instance"]');
    expect(badge).toHaveTextContent("Dev · sigo-ui");
    expect(badge).toHaveAttribute("title", "feat/no-footer");
  });
});
