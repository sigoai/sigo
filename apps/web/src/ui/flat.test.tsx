import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AlertDialog } from "./alert-dialog.tsx";
import { Dialog, DialogTrigger } from "./dialog.tsx";
import {
  FlatAlertDialogContent,
  FlatBadge,
  FlatButton,
  FlatDialogContent,
  FlatInputGroup,
  FlatNumberField,
  FlatTabsList,
  FlatToggleGroup,
} from "./flat.tsx";
import { InputGroupInput } from "./input-group.tsx";
import { Tabs, TabsTrigger } from "./tabs.tsx";
import { ToggleGroupItem } from "./toggle-group.tsx";

describe("flat wrappers", () => {
  it("FlatButton 保留按钮行为并压成 12 / 400 扁平静排", async () => {
    const user = userEvent.setup();
    let clicks = 0;
    render(<FlatButton onClick={() => (clicks += 1)}>Refresh</FlatButton>);

    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button.className).toContain("text-label");
    expect(button.className).toContain("font-normal");
    await user.click(button);
    expect(clicks).toBe(1);
  });

  it("FlatBadge 只改字号，不改徽标语义", () => {
    render(<FlatBadge color="green">Running</FlatBadge>);
    const badge = screen.getByText("Running");
    expect(badge.getAttribute("data-slot")).toBe("badge");
    expect(badge.className).toContain("text-label");
  });

  it("FlatNumberField / FlatInputGroup 压字号但保留输入行为", () => {
    const { container } = render(
      <>
        <FlatNumberField label="Size" value="" onChange={() => {}} />
        <FlatInputGroup>
          <InputGroupInput aria-label="Code" />
        </FlatInputGroup>
      </>,
    );
    const numberRoot = screen.getByText("Size").parentElement;
    expect(numberRoot?.className).toContain("[&_input]:text-label");
    expect(screen.getByLabelText("Size").className).toContain("text-body");
    const groupRoot = container.querySelector('[data-slot="input-group"]');
    expect(groupRoot?.className).toContain("[&_[data-slot=input-group-control]]:text-label");
  });

  it("FlatTabsList / FlatToggleGroup 的子件仍是选中语义", () => {
    render(
      <>
        <Tabs defaultValue="one">
          <FlatTabsList>
            <TabsTrigger value="one">One</TabsTrigger>
            <TabsTrigger value="two">Two</TabsTrigger>
          </FlatTabsList>
        </Tabs>
        <FlatToggleGroup type="single" defaultValue="a">
          <ToggleGroupItem value="a">A</ToggleGroupItem>
        </FlatToggleGroup>
      </>,
    );
    expect(screen.getByRole("tab", { name: "One" }).getAttribute("data-state")).toBe("active");
    expect(screen.getByRole("radio", { name: "A" }).getAttribute("data-state")).toBe("on");
  });

  it("FlatDialogContent / FlatAlertDialogContent 用后代选择器压标题与描述", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <Dialog>
        <DialogTrigger>Open dialog</DialogTrigger>
        <FlatDialogContent />
      </Dialog>,
    );
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.className).toContain("[&_[data-slot=dialog-title]]:text-headline");
    expect(dialog.className).toContain("[&_[data-slot=dialog-description]]:text-label");
    unmount();

    render(
      <AlertDialog open>
        <FlatAlertDialogContent />
      </AlertDialog>,
    );
    const alert = await screen.findByRole("alertdialog");
    expect(alert.className).toContain("[&_[data-slot=alert-dialog-title]]:text-headline");
  });
});
