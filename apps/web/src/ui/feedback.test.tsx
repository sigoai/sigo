import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Alert, AlertDescription } from "./alert.tsx";
import { keepOpenOnToastInteraction, TOASTER_SELECTOR } from "./lib/toast-layer.ts";
import { toast, Toaster } from "./sonner.tsx";
import { submitToast } from "./submit-toast.tsx";

afterEach(() => {
  act(() => toast.dismiss());
});

describe("Alert", () => {
  test("可关闭告警暴露命名关闭按钮并回调", async () => {
    const user = userEvent.setup();
    const dismiss = vi.fn();
    render(
      <Alert variant="destructive" onDismiss={dismiss} dismissLabel="Dismiss terminal error">
        <AlertDescription>Could not confirm the terminal size.</AlertDescription>
      </Alert>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Could not confirm the terminal size.");
    await user.click(screen.getByRole("button", { name: "Dismiss terminal error" }));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  test("未提供 onDismiss 时不渲染关闭按钮", () => {
    render(
      <Alert>
        <AlertDescription>Environment unavailable</AlertDescription>
      </Alert>,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});

describe("Toaster", () => {
  test("展示 toast 文案并暴露稳定容器名", async () => {
    render(<Toaster />);
    act(() => {
      toast.success("Access revoked");
    });

    expect(await screen.findByText("Access revoked")).toBeVisible();
    const toaster = document.querySelector(TOASTER_SELECTOR);
    expect(toaster).not.toBeNull();
    expect(toaster?.closest("section")).toHaveAccessibleName("Notifications");
  });

  test("关闭按钮移除单条 toast", async () => {
    const user = userEvent.setup();
    render(<Toaster />);
    act(() => {
      toast.message("Layout saved");
    });
    expect(await screen.findByText("Layout saved")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Close message" }));
    await waitFor(() => expect(screen.queryByText("Layout saved")).not.toBeInTheDocument());
  });
});

describe("submitToast", () => {
  test("成功结果按 resolve 的 tone 落地", async () => {
    render(<Toaster />);
    const result = await submitToast({
      loading: "Saving layout",
      run: async () => ({ status: "saved" as const }),
      resolve: () => ({ tone: "success", message: "Layout saved" }),
    });

    expect(result).toEqual({ status: "saved" });
    expect(await screen.findByText("Layout saved")).toBeVisible();
  });

  test("逻辑失败结果用 error tone 展示", async () => {
    render(<Toaster />);
    await submitToast({
      loading: "Saving layout",
      run: async () => ({ status: "conflict" as const }),
      resolve: () => ({ tone: "error", message: "Layout changed elsewhere" }),
    });

    expect(await screen.findByText("Layout changed elsewhere")).toBeVisible();
  });

  test("抛出的异常走 resolveError；返回 null 时静默清理", async () => {
    render(<Toaster />);
    const result = await submitToast({
      loading: "Saving layout",
      run: async () => {
        throw new Error("network down");
      },
      resolve: () => ({ tone: "success", message: "unused" }),
      resolveError: () => null,
    });

    expect(result).toBeUndefined();
    await waitFor(() => expect(screen.queryByText("Saving layout")).not.toBeInTheDocument());
    expect(screen.queryByText("network down")).not.toBeInTheDocument();
  });
});

describe("toast-layer", () => {
  function outsideEvent(target: EventTarget) {
    return { target, preventDefault: vi.fn() };
  }

  test("toast 内的交互不当作点弹窗外部", () => {
    const toaster = document.createElement("div");
    toaster.setAttribute("data-sonner-toaster", "");
    const button = document.createElement("button");
    toaster.appendChild(button);
    document.body.appendChild(toaster);
    const handler = vi.fn();

    const event = outsideEvent(button);
    keepOpenOnToastInteraction(handler)(event);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    toaster.remove();
  });

  test("普通外部点击保持原语义", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    const event = outsideEvent(outside);

    keepOpenOnToastInteraction()(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
    outside.remove();
  });
});
