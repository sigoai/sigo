import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { ButtonGroup, ButtonGroupSeparator, ButtonGroupText } from "./button-group.tsx";
import { Button } from "./button.tsx";
import { Kbd, KbdGroup } from "./kbd.tsx";
import { Separator } from "./separator.tsx";

describe("Kbd", () => {
  test("渲染键名并保留 kbd 语义", () => {
    render(
      <KbdGroup>
        <Kbd>Shift</Kbd>+<Kbd>Escape</Kbd>
      </KbdGroup>,
    );
    const group = document.querySelector('[data-slot="kbd-group"]');
    expect(group).toHaveTextContent("Shift+Escape");
    const keys = document.querySelectorAll('[data-slot="kbd"]');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toHaveTextContent("Shift");
    expect(keys[1]).toHaveTextContent("Escape");
    expect(keys[0]).toHaveAttribute("data-variant", "default");
  });

  test("supports capsule and plain variants", () => {
    render(
      <div>
        <Kbd variant="capsule">Cmd+K</Kbd>
        <Kbd variant="plain">⌘↵</Kbd>
      </div>,
    );
    const keys = document.querySelectorAll('[data-slot="kbd"]');
    expect(keys[0]).toHaveAttribute("data-variant", "capsule");
    expect(keys[0]).toHaveClass("rounded-capsule", "bg-fill-strong");
    expect(keys[1]).toHaveAttribute("data-variant", "plain");
    expect(keys[1]).toHaveClass("bg-transparent", "text-current");
  });
});

describe("Separator", () => {
  test("非装饰分隔线暴露 separator 角色与方向", () => {
    render(<Separator decorative={false} orientation="vertical" />);
    expect(screen.getByRole("separator")).toHaveAttribute("aria-orientation", "vertical");
  });

  test("装饰分隔线不进入可访问树", () => {
    render(<Separator />);
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="separator"]')).toHaveAttribute("role", "none");
  });
});

describe("ButtonGroup", () => {
  test("组合按钮暴露 group 角色与方向", () => {
    render(
      <ButtonGroup orientation="vertical" aria-label="Pane actions">
        <Button>Split right</Button>
        <Button>Close pane</Button>
      </ButtonGroup>,
    );
    const group = screen.getByRole("group", { name: "Pane actions" });
    expect(group).toHaveAttribute("data-orientation", "vertical");
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  test("支持说明文本与竖向分隔线", () => {
    render(
      <ButtonGroup>
        <ButtonGroupText>Layout</ButtonGroupText>
        <ButtonGroupSeparator />
      </ButtonGroup>,
    );
    expect(screen.getByText("Layout")).toBeVisible();
    expect(document.querySelector('[data-slot="button-group-separator"]')).not.toBeNull();
  });
});
