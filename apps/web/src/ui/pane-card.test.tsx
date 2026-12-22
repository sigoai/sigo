import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { PaneCard, PaneCardFrame, PaneCardHeader } from "./pane-card.tsx";

function parts() {
  const card = document.querySelector('[data-slot="pane-card"]');
  const head = document.querySelector('[data-slot="pane-card-head"]');
  const content = document.querySelector('[data-slot="pane-card-content"]');
  return { card, head, content };
}

describe("PaneCard", () => {
  test("header leads with the agent mark and puts the status icon after title and subtitle", () => {
    render(
      <PaneCard
        status="active"
        focused
        title="SIGO-13 wrap-up"
        agent="claude"
        meta="claude · sigo-13"
      >
        x
      </PaneCard>,
    );
    const head = parts().head;
    const mark = screen.getByRole("img", { name: "Claude Code" });
    expect(mark).toHaveAttribute("data-agent", "claude");
    expect(mark.querySelector("svg")).not.toBeNull();
    const slots = Array.from(head?.querySelectorAll("[data-slot]") ?? []).map((node) =>
      node.getAttribute("data-slot"),
    );
    expect(slots.indexOf("pane-agent")).toBe(0);
    const title = screen.getByText("SIGO-13 wrap-up");
    const status = head?.querySelector('[data-slot="status-dot"]');
    expect(status).not.toBeNull();
    expect(
      title.compareDocumentPosition(status as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("only the title text handles a double click to rename", () => {
    const rename = vi.fn();
    const { container } = render(
      <PaneCard
        status="attention"
        focused
        title="Codex review"
        meta="Review worktree"
        menu={<button type="button">Pane menu</button>}
        onTitleDoubleClick={rename}
      >
        Terminal
      </PaneCard>,
    );
    fireEvent.doubleClick(screen.getByText("Review worktree"));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Pane menu" }));
    const status = container.querySelector('[data-slot="status-dot"]');
    expect(status).not.toBeNull();
    if (status) fireEvent.doubleClick(status);
    expect(rename).not.toHaveBeenCalled();

    fireEvent.doubleClick(screen.getByText("Codex review"));
    expect(rename).toHaveBeenCalledTimes(1);
  });

  test("plain terminal without an agent shows the shell mark", () => {
    render(
      <PaneCard status="idle" focused={false} title="zsh">
        x
      </PaneCard>,
    );
    const mark = screen.getByRole("img", { name: "Shell" });
    expect(mark).toHaveAttribute("data-agent", "shell");
    expect(mark.querySelector("svg")).not.toBeNull();
  });

  test("focused card uses surface-pane with no border or elevation-rest shadow and unstyled header", () => {
    render(
      <PaneCard
        status="active"
        focused
        title="SIGO-13 wrap-up"
        meta="claude · sigo-13"
        actions={<button type="button">Pane menu</button>}
      >
        Terminal content
      </PaneCard>,
    );
    const { card, head, content } = parts();

    expect(card).toHaveClass("bg-surface-pane", "rounded-panel", "z-1");
    expect(card).not.toHaveClass("shadow-rest", "shadow-lift", "ring-1", "ring-hairline");
    expect(card).toHaveAttribute("data-focused", "true");
    expect(head?.className).not.toMatch(/\bbg-/);
    expect(content?.className).not.toMatch(/opacity/);
    expect(screen.getByRole("region", { name: "SIGO-13 wrap-up terminal" })).toBe(card);
    expect(
      screen.getByRole("button", { name: /SIGO-13 wrap-up/, pressed: true }),
    ).toBeInTheDocument();
    expect(screen.getByText("claude · sigo-13")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pane menu" })).toBeInTheDocument();
  });

  test("unfocused card uses surface-pane-dim with no border or shadow and does not dim content", () => {
    render(
      <PaneCard status="idle" focused={false} title="zsh">
        Terminal content
      </PaneCard>,
    );
    const { card, content } = parts();

    expect(card).toHaveClass("bg-surface-pane-dim");
    expect(card).not.toHaveClass("bg-surface-pane", "shadow-rest", "ring-1", "ring-hairline");
    expect(content?.className).not.toMatch(/opacity/);
    expect(content).toHaveTextContent("Terminal content");
    expect(screen.getByRole("button", { name: "zsh", pressed: false })).toBeInTheDocument();
  });

  test("needs you status adds status-attention-ring only when unfocused (decisions 0116 / 0138)", () => {
    const { rerender } = render(
      <PaneCard status="attention" focused title="claude">
        x
      </PaneCard>,
    );
    expect(parts().card).not.toHaveClass(
      "ring-[1.5px]",
      "ring-status-attention-ring",
      "shadow-rest",
    );
    rerender(
      <PaneCard status="attention" focused={false} title="claude">
        x
      </PaneCard>,
    );
    expect(parts().card).toHaveClass("ring-[1.5px]", "ring-status-attention-ring");
    expect(parts().card).not.toHaveClass("shadow-rest");
  });

  test("solo visible card uses surface-pane-solo while preserving semantic focused state and suppressing attention ring", () => {
    render(
      <PaneCard status="attention" focused solo title="zsh">
        Terminal content
      </PaneCard>,
    );
    const { card } = parts();
    expect(card).toHaveClass("bg-surface-pane-solo", "rounded-panel");
    expect(card).not.toHaveClass(
      "bg-surface-pane",
      "bg-surface-pane-dim",
      "ring-status-attention-ring",
      "shadow-rest",
    );
    expect(card).toHaveAttribute("data-focused", "true");
    expect(card).toHaveAttribute("data-solo", "true");
    expect(screen.getByRole("button", { name: "zsh", pressed: true })).toBeInTheDocument();
  });

  test("exited process and offline computer mute the title and annotate aria-label", () => {
    const { rerender } = render(
      <PaneCard status="exited" focused={false} title="build">
        x
      </PaneCard>,
    );
    expect(
      screen.getByRole("region", { name: "build terminal, process exited" }),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-slot="pane-exited"]')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="pane-title"]')).toHaveClass("text-fg-muted");
    expect(parts().card).not.toHaveClass("ring-1");

    rerender(
      <PaneCard status="idle" focused={false} offline title="zsh" meta="vps-tokyo">
        x
      </PaneCard>,
    );
    expect(
      screen.getByRole("region", { name: "zsh terminal, computer offline" }),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-slot="pane-lost"]')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="pane-title"]')).toHaveClass("text-fg-muted");
  });

  test("places notice below header and footer after content", () => {
    render(
      <PaneCard
        status="attention"
        focused={false}
        title="claude"
        notice={<div data-testid="notice">Notice</div>}
        footer={<div data-testid="footer">Waiting for reply</div>}
      >
        Terminal content
      </PaneCard>,
    );
    const { card, head, content } = parts();
    expect(head?.nextElementSibling).toBe(screen.getByTestId("notice"));
    expect(card?.lastElementChild).toBe(screen.getByTestId("footer"));
    expect(content).not.toContainElement(screen.getByTestId("footer"));
  });

  test("renders drag grip and draggable header when draggable is true, including exited panes (Decision 0082)", () => {
    const { rerender } = render(
      <PaneCard status="idle" focused title="zsh" draggable>
        x
      </PaneCard>,
    );
    expect(parts().head).toHaveAttribute("data-draggable", "true");
    const grip = screen.getByRole("img", { name: "Drag to move pane" });
    // Six-dot drag-handle icon, not the three-dot glyph the pane menu uses.
    expect(grip.querySelector("svg.lucide-grip-horizontal")).not.toBeNull();
    expect(grip.querySelectorAll("circle")).toHaveLength(6);

    rerender(
      <PaneCard status="exited" focused={false} title="build" draggable>
        x
      </PaneCard>,
    );
    expect(parts().head).toHaveAttribute("data-draggable", "true");
    expect(screen.getByRole("img", { name: "Drag to move pane" })).toBeInTheDocument();

    rerender(
      <PaneCard status="idle" focused title="zsh">
        x
      </PaneCard>,
    );
    expect(parts().head).not.toHaveAttribute("data-draggable");
    expect(screen.queryByRole("img", { name: "Drag to move pane" })).toBeNull();
  });
});

describe("PaneCard terminal | chat body", () => {
  test("keeps header single-line without segmented switch", () => {
    render(
      <PaneCard
        status="idle"
        focused
        title="zsh"
        view="terminal"
        chatAvailable
        chat={<p>Chat body</p>}
        menu={<button type="button">Pane menu</button>}
      >
        x
      </PaneCard>,
    );
    expect(screen.queryByRole("group", { name: "View" })).toBeNull();
    expect(parts().head).not.toHaveClass("flex-wrap");
  });

  test("stays on terminal when chatAvailable is false", () => {
    render(
      <PaneCard
        status="idle"
        focused
        title="zsh"
        view="chat"
        chatAvailable={false}
        chat={<p>Chat body</p>}
      >
        Terminal content
      </PaneCard>,
    );
    expect(screen.getByText("Terminal content")).toBeInTheDocument();
    expect(screen.queryByText("Chat body")).toBeNull();
  });

  test("switches body to chat when chatAvailable is true and view is chat", () => {
    render(
      <PaneCard
        status="attention"
        focused
        title="claude"
        view="chat"
        chatAvailable
        chat={<p>Chat body</p>}
      >
        Terminal content
      </PaneCard>,
    );
    expect(screen.getByText("Chat body")).toBeInTheDocument();
    // The terminal stays mounted (no remount, no resize) but inert under Chat.
    expect(
      screen.getByText("Terminal content").closest('[data-slot="pane-card-content"]'),
    ).toHaveAttribute("inert");
    expect(parts().card).toHaveClass("bg-surface-pane", "rounded-panel");
    expect(parts().card).not.toHaveClass("ring-status-attention-ring", "shadow-rest");
    expect(document.querySelector('[data-slot="pane-card-chat"]')).toHaveClass("bg-surface-pane");
    expect(screen.getByRole("region", { name: "claude terminal" })).toBe(parts().card);
  });

  test("renders capsule Terminal | Chat switch with sliding thumb when chatAvailable and onView are provided", () => {
    const onView = vi.fn();
    const { rerender } = render(
      <PaneCard
        status="attention"
        focused
        title="claude"
        view="terminal"
        chatAvailable
        onView={onView}
        chat={<p>Chat body</p>}
      >
        Terminal content
      </PaneCard>,
    );
    expect(screen.getByRole("tablist", { name: "View" })).toBeInTheDocument();
    const terminalTab = screen.getByRole("tab", { name: "Terminal" });
    const chatTab = screen.getByRole("tab", { name: "Chat" });
    expect(terminalTab).toHaveAttribute("aria-selected", "true");
    expect(terminalTab.querySelector('[data-slot="segment-thumb"]')).not.toBeNull();
    expect(chatTab).toHaveAttribute("aria-selected", "false");
    expect(chatTab.querySelector('[data-slot="segment-thumb"]')).toBeNull();

    fireEvent.click(chatTab);
    expect(onView).toHaveBeenCalledWith("chat");

    rerender(
      <PaneCard
        status="attention"
        focused
        title="claude"
        view="chat"
        chatAvailable
        onView={onView}
        chat={<p>Chat body</p>}
      >
        Terminal content
      </PaneCard>,
    );
    expect(terminalTab.querySelector('[data-slot="segment-thumb"]')).toBeNull();
    expect(chatTab.querySelector('[data-slot="segment-thumb"]')).not.toBeNull();
  });
});

describe("PaneCardFrame and PaneCardHeader", () => {
  test("provides shared decision-0138 surface, solo, and draggable header shell for non-terminal panes", () => {
    const { rerender } = render(
      <PaneCardFrame
        {...({ "data-slot": "context-menu-trigger" } as Record<string, string>)}
        slot="file-pane-card"
        aria-label="workbench-layout.tsx file pane"
        focused
        dragging
      >
        <PaneCardHeader draggable>
          <h2>workbench-layout.tsx</h2>
        </PaneCardHeader>
        <div>Body</div>
      </PaneCardFrame>,
    );

    const frame = screen.getByRole("region", { name: "workbench-layout.tsx file pane" });
    expect(frame).toHaveAttribute("data-slot", "file-pane-card");
    expect(frame).toHaveAttribute("data-pane-frame", "");
    expect(frame).toHaveAttribute("data-focused", "true");
    expect(frame).toHaveAttribute("data-drag-source", "true");
    expect(frame).toHaveClass("bg-surface-pane", "rounded-panel", "z-1");
    expect(frame).not.toHaveClass("shadow-rest");
    expect(frame.querySelector('[data-slot="pane-card-head"]')).toHaveAttribute(
      "data-draggable",
      "true",
    );
    expect(screen.getByRole("img", { name: "Drag to move pane" })).toBeInTheDocument();

    rerender(
      <PaneCardFrame slot="file-pane-card" aria-label="workbench-layout.tsx file pane" focused solo>
        <PaneCardHeader>
          <h2>workbench-layout.tsx</h2>
        </PaneCardHeader>
      </PaneCardFrame>,
    );
    expect(frame).toHaveClass("bg-surface-pane-solo");
    expect(frame).toHaveAttribute("data-solo", "true");
  });
});
