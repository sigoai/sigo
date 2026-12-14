import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { useFilesRailOpen } from "../files/files-rail-state.ts";
import { DeskShell } from "./desk-shell.tsx";
import { usePeekShell } from "./peek/use-peek-shell.ts";
import { resolveWorkbenchRightRailProfile, useBotHomeRailOpen } from "./right-rail-state.ts";
import { writeStoredRightRailWidth, type RightRailProfile } from "./shell-motion.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

describe("resolveWorkbenchRightRailProfile", () => {
  test("selects files on Space with directory, bot-home on healthy Bot pages (even without directory), and none on Workspaces, noCore, legacy terminal, Bot failures, or sidebarless frames", () => {
    expect(
      resolveWorkbenchRightRailProfile({
        hasSidebar: true,
        coverViewOpen: false,
        legacyTerminalRoute: false,
        botPage: false,
        hasDirectory: true,
      }),
    ).toBe("files");

    expect(
      resolveWorkbenchRightRailProfile({
        hasSidebar: true,
        coverViewOpen: true,
        legacyTerminalRoute: false,
        botPage: false,
        hasDirectory: true,
      }),
    ).toBe("none");

    expect(
      resolveWorkbenchRightRailProfile({
        hasSidebar: true,
        coverViewOpen: false,
        legacyTerminalRoute: false,
        botPage: false,
        hasDirectory: false,
      }),
    ).toBe("none");

    expect(
      resolveWorkbenchRightRailProfile({
        hasSidebar: true,
        coverViewOpen: false,
        legacyTerminalRoute: true,
        botPage: false,
        hasDirectory: true,
      }),
    ).toBe("none");

    expect(
      resolveWorkbenchRightRailProfile({
        hasSidebar: true,
        coverViewOpen: false,
        legacyTerminalRoute: false,
        botPage: true,
        hasDirectory: true,
      }),
    ).toBe("bot-home");

    // Hibernated/offline Cloud or Local Bots have no live directory yet still expose Bot home.
    expect(
      resolveWorkbenchRightRailProfile({
        hasSidebar: true,
        coverViewOpen: false,
        legacyTerminalRoute: false,
        botPage: true,
        hasDirectory: false,
      }),
    ).toBe("bot-home");

    // Failed or missing Bot hides the right rail completely.
    expect(
      resolveWorkbenchRightRailProfile({
        hasSidebar: true,
        coverViewOpen: false,
        legacyTerminalRoute: false,
        botPage: true,
        botFailed: true,
        hasDirectory: true,
      }),
    ).toBe("none");

    expect(
      resolveWorkbenchRightRailProfile({
        hasSidebar: false,
        coverViewOpen: false,
        legacyTerminalRoute: false,
        botPage: false,
        hasDirectory: true,
      }),
    ).toBe("none");
  });
});

describe("per-profile right-rail open persistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  test("persists files and bot-home open states independently across store mounts", () => {
    const stores = createWorkbenchStores();
    const first = renderHook(
      () => ({
        files: useFilesRailOpen(),
        botHome: useBotHomeRailOpen(),
      }),
      {
        wrapper: ({ children }) => (
          <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>
        ),
      },
    );

    expect(first.result.current.files.open).toBe(false);
    expect(first.result.current.botHome.open).toBe(false);

    act(() => first.result.current.files.setOpen(true));
    expect(first.result.current.files.open).toBe(true);
    expect(first.result.current.botHome.open).toBe(false);
    expect(window.localStorage.getItem("sigo:files-rail-open")).toBe("true");
    expect(window.localStorage.getItem("sigo:bot-home-rail-open")).toBeNull();

    act(() => first.result.current.botHome.toggle());
    expect(first.result.current.botHome.open).toBe(true);
    expect(window.localStorage.getItem("sigo:bot-home-rail-open")).toBe("true");
    first.unmount();

    const remount = renderHook(
      () => ({
        files: useFilesRailOpen(),
        botHome: useBotHomeRailOpen(),
      }),
      {
        wrapper: ({ children }) => (
          <WorkbenchStoresProvider stores={createWorkbenchStores()}>
            {children}
          </WorkbenchStoresProvider>
        ),
      },
    );
    expect(remount.result.current.files.open).toBe(true);
    expect(remount.result.current.botHome.open).toBe(true);

    act(() => remount.result.current.files.setOpen(false));
    expect(remount.result.current.files.open).toBe(false);
    expect(remount.result.current.botHome.open).toBe(true);
  });

  test("hiding right rail on none surfaces preserves saved files open state and width on return", () => {
    writeStoredRightRailWidth("files", 352);
    const stores = createWorkbenchStores();

    function FrameHarness({
      coverViewOpen,
      hasDirectory = true,
      legacyTerminalRoute = false,
    }: {
      coverViewOpen: boolean;
      hasDirectory?: boolean;
      legacyTerminalRoute?: boolean;
    }) {
      const { open: filesOpen, setOpen: setFilesOpen } = useFilesRailOpen();
      const profile: RightRailProfile = resolveWorkbenchRightRailProfile({
        hasSidebar: true,
        coverViewOpen,
        legacyTerminalRoute,
        botPage: false,
        hasDirectory,
      });
      const rightRailOpen = profile === "files" ? filesOpen : false;
      return (
        <DeskShell
          sidebar={
            <aside className="workbench-sidebar" aria-label="Sidebar">
              <div className="workbench-sidebar-inner" />
            </aside>
          }
          sidebarCollapsed={false}
          rightRail={
            <aside
              className="workbench-right-rail-surface"
              data-slot="files-rail"
              hidden={profile !== "files"}
              inert={profile !== "files"}
            >
              <span>Files content</span>
            </aside>
          }
          rightRailProfile={profile}
          rightRailOpen={rightRailOpen}
          onRightRailOpenChange={setFilesOpen}
          rightAnchor={
            profile === "files" ? (
              <button
                type="button"
                data-right-rail-toggle=""
                onClick={() => setFilesOpen(!filesOpen)}
              >
                {filesOpen ? "Hide files" : "Show files"}
              </button>
            ) : null
          }
        >
          <div className="workbench-tabs" />
          <div className="workbench-panes" />
        </DeskShell>
      );
    }

    const view = render(
      <WorkbenchStoresProvider stores={stores}>
        <FrameHarness coverViewOpen={false} />
      </WorkbenchStoresProvider>,
    );
    const shell = view.container.querySelector<HTMLElement>(".workbench-shell")!;

    // Open Files in Space.
    fireEvent.click(view.getByRole("button", { name: "Show files" }));
    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(window.localStorage.getItem("sigo:files-rail-open")).toBe("true");
    expect(shell.style.getPropertyValue("--shell-right-width")).toBe("352px");

    // Enter Workspaces -> right rail + top-right anchor hide, saved files open state untouched.
    view.rerender(
      <WorkbenchStoresProvider stores={stores}>
        <FrameHarness coverViewOpen={true} />
      </WorkbenchStoresProvider>,
    );
    expect(shell).not.toHaveAttribute("data-right-rail");
    expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
    expect(view.queryByRole("button", { name: /files/i })).toBeNull();
    expect(window.localStorage.getItem("sigo:files-rail-open")).toBe("true");

    // Enter noCore & legacy terminal redirect -> remain hidden without touching preference.
    view.rerender(
      <WorkbenchStoresProvider stores={stores}>
        <FrameHarness coverViewOpen={false} hasDirectory={false} />
      </WorkbenchStoresProvider>,
    );
    expect(shell).not.toHaveAttribute("data-right-rail");
    expect(view.queryByRole("button", { name: /files/i })).toBeNull();

    view.rerender(
      <WorkbenchStoresProvider stores={stores}>
        <FrameHarness coverViewOpen={false} legacyTerminalRoute={true} />
      </WorkbenchStoresProvider>,
    );
    expect(shell).not.toHaveAttribute("data-right-rail");

    // Return to Space -> Files restores open at its saved 352px width immediately.
    view.rerender(
      <WorkbenchStoresProvider stores={stores}>
        <FrameHarness coverViewOpen={false} hasDirectory={true} legacyTerminalRoute={false} />
      </WorkbenchStoresProvider>,
    );
    expect(shell).toHaveAttribute("data-right-rail", "open");
    expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
    expect(shell.style.getPropertyValue("--shell-right-width")).toBe("352px");
    expect(view.getByRole("button", { name: "Hide files" })).toBeInTheDocument();
  });

  test("usePeekShell tracks right-rail geometry accurately across profile switches and resizes", () => {
    writeStoredRightRailWidth("files", 300);
    writeStoredRightRailWidth("bot-home", 380);
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1440);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);

    function PeekProbe({ railOpen }: { railOpen: boolean }) {
      const { sheetRef, geometry } = usePeekShell({
        sidebarCollapsed: false,
        railOpen,
        placement: {
          kind: "anchored",
          preferredWidth: 500,
          minVisibleGridWidth: 160,
          minHeight: 120,
          outset: 0,
        },
        keepOpenSelectors: [],
        onDismiss: () => undefined,
      });
      return (
        <div
          ref={(node) => {
            sheetRef.current = node;
          }}
          data-testid="peek-probe"
          data-left={geometry.left}
          data-width={geometry.width}
        />
      );
    }

    function PeekHarness({ profile, railOpen }: { profile: RightRailProfile; railOpen: boolean }) {
      return (
        <DeskShell
          sidebar={
            <aside className="workbench-sidebar" aria-label="Sidebar">
              <div className="workbench-sidebar-inner" />
            </aside>
          }
          sidebarCollapsed={false}
          rightRailProfile={profile}
          rightRailOpen={railOpen}
        >
          <div className="workbench-tabs" />
          <div className="workbench-panes">
            <PeekProbe railOpen={profile !== "none" && railOpen} />
          </div>
        </DeskShell>
      );
    }

    const view = render(<PeekHarness profile="files" railOpen={true} />);
    const probe = view.getByTestId("peek-probe");
    // 1440 - 300 (files width) - 6 (inset) - 500 (preferred width) = 634
    expect(probe).toHaveAttribute("data-left", "634");
    expect(probe).toHaveAttribute("data-width", "500");

    // Switching to bot-home (380px) updates Peek geometry immediately.
    view.rerender(<PeekHarness profile="bot-home" railOpen={true} />);
    // 1440 - 380 (bot-home width) - 6 (inset) - 500 = 554
    expect(probe).toHaveAttribute("data-left", "554");

    // Switching to none (0px) expands Peek back to the window right edge.
    view.rerender(<PeekHarness profile="none" railOpen={false} />);
    // 1440 - 0 - 6 - 500 = 934
    expect(probe).toHaveAttribute("data-left", "934");
    vi.restoreAllMocks();
  });
});
