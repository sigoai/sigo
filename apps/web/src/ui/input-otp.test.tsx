import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "./input-otp.tsx";

function Otp({ onChange }: { onChange: (value: string) => void }) {
  return (
    <InputOTP maxLength={4} onChange={onChange} aria-label="One-time code">
      <InputOTPGroup>
        <InputOTPSlot index={0} />
        <InputOTPSlot index={1} />
      </InputOTPGroup>
      <InputOTPSeparator />
      <InputOTPGroup>
        <InputOTPSlot index={2} />
        <InputOTPSlot index={3} />
      </InputOTPGroup>
    </InputOTP>
  );
}

describe("InputOTP", () => {
  test("输入数字时回传完整值并渲染槽位", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = render(<Otp onChange={onChange} />);

    const input = container.querySelector("input");
    expect(input).not.toBeNull();
    if (!input) return;

    await user.type(input, "1234");

    expect(onChange).toHaveBeenLastCalledWith("1234");
    expect(container.querySelectorAll("[data-slot=input-otp-slot]")).toHaveLength(4);
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  test("disabled 时输入框禁用", () => {
    const { container } = render(
      <InputOTP maxLength={4} disabled aria-label="Disabled code">
        <InputOTPGroup>
          <InputOTPSlot index={0} />
        </InputOTPGroup>
      </InputOTP>,
    );

    expect(container.querySelector("input")).toBeDisabled();
  });
});
