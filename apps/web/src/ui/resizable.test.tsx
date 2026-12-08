import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./resizable.tsx";

describe("Resizable", () => {
  it("分组、面板与分隔条按可访问分隔语义渲染", () => {
    const { container } = render(
      <ResizablePanelGroup orientation="horizontal" aria-label="Workspace split">
        <ResizablePanel defaultSize={50}>
          <p>left</p>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={50}>
          <p>right</p>
        </ResizablePanel>
      </ResizablePanelGroup>,
    );

    expect(container.querySelector("[data-slot=resizable-panel-group]")).not.toBeNull();
    expect(container.querySelectorAll("[data-slot=resizable-panel]")).toHaveLength(2);
    expect(screen.getByText("left")).toBeInTheDocument();
    expect(screen.getByText("right")).toBeInTheDocument();
    expect(screen.getByRole("separator")).toHaveAttribute("data-slot", "resizable-handle");
  });
});
