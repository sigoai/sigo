// @vitest-environment node

import { describe, expect, test } from "vitest";

import {
  FIELD_SUFFIX_TRIGGER_CLASS,
  FLOATING_FIELD_SHELL_CLASS,
  fieldShellVariants,
} from "./field-shell.ts";

describe("field-shell", () => {
  test("默认井使用输入井 token 与聚焦边", () => {
    const className = fieldShellVariants();
    expect(className).toContain("bg-fill-regular");
    expect(className).toContain("border-line-well");
    expect(className).toContain("focus-within:border-line-well-focus");
    expect(className).toContain("data-[invalid=true]:focus-within:border-danger");
  });

  test("高度与密度档位可组合", () => {
    const className = fieldShellVariants({ size: "sm", density: "unit" });
    expect(className).toContain("h-6.5");
    expect(className).toContain("pr-1.5");
  });

  test("浮动井与后缀触发器保留可组合类名", () => {
    expect(FLOATING_FIELD_SHELL_CLASS).toContain("h-12");
    expect(FLOATING_FIELD_SHELL_CLASS).toContain("focus-within:bg-fill-strong");
    expect(FIELD_SUFFIX_TRIGGER_CLASS).toContain("text-fg");
  });
});
