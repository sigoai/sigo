import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
} from "./field.tsx";
import { Input } from "./input.tsx";

describe("Field", () => {
  test("label、描述与错误提示关联到控件", () => {
    render(
      <Field data-invalid="true">
        <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
        <Input id="workspace-name" aria-describedby="workspace-help" aria-invalid />
        <FieldDescription id="workspace-help">Shown in the sidebar.</FieldDescription>
        <FieldError>Name is required.</FieldError>
      </Field>,
    );

    expect(screen.getByLabelText("Workspace name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Shown in the sidebar.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Name is required.");
  });

  test("多个不同错误渲染为列表，重复消息去重", () => {
    render(
      <FieldError
        errors={[{ message: "Too short" }, { message: "Too short" }, { message: "Must be unique" }]}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Too short");
    expect(alert).toHaveTextContent("Must be unique");
    expect(alert.querySelectorAll("li")).toHaveLength(2);
  });

  test("无内容时不渲染错误节点", () => {
    const { container } = render(<FieldError />);
    expect(container).toBeEmptyDOMElement();
  });

  test("分隔线保留 separator 语义并可带文字", () => {
    render(<FieldSeparator>or</FieldSeparator>);
    expect(screen.getByRole("separator")).toBeInTheDocument();
    expect(screen.getByText("or")).toBeInTheDocument();
  });

  test("fieldset 与 legend 保留分组语义", () => {
    render(
      <FieldSet>
        <FieldLegend>Terminal settings</FieldLegend>
      </FieldSet>,
    );

    expect(screen.getByRole("group")).toContainElement(
      screen.getByText("Terminal settings", { selector: "legend" }),
    );
  });
});
