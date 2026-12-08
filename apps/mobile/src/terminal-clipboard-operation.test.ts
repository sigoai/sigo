import { ImagePasteFailure, terminalImageNotice } from "@sigo/terminals/client";
import { expect, it, vi } from "vitest";

import type { ChannelControl } from "./terminal-channel.ts";
import { startTerminalClipboard, type TerminalImagePaste } from "./terminal-clipboard-operation.ts";

vi.mock("react-native-quick-base64", () => ({
  toByteArray: (data: string) => Uint8Array.from(Buffer.from(data, "base64")),
}));

const control: ChannelControl = { owner: "none", epoch: 1, viewers: [] };
const image = { kind: "image", type: "image/png", data: "AQID" } as const;

function operation(paste: TerminalImagePaste | undefined, ready = true) {
  const lifetime = new AbortController();
  const report = vi.fn();
  const onText = vi.fn();
  const clipboard = startTerminalClipboard({
    lifetime: lifetime.signal,
    control,
    paste,
    ready: () => ready,
    ownsFeedback: () => true,
    report,
    onText,
  });
  return { clipboard, lifetime, report, onText };
}

it("图片经数据通道粘贴一次（字节与类型原样交出），普通文本只交给草稿", async () => {
  const paste = vi.fn<TerminalImagePaste>(async (_image, _signal, onCommit) => {
    onCommit();
    return "written";
  });
  const { clipboard: text, onText } = operation(paste);
  await text.complete({ kind: "text", text: "中文" });
  expect(onText).toHaveBeenCalledExactlyOnceWith("中文");
  expect(paste).not.toHaveBeenCalled();

  const { clipboard, report } = operation(paste);
  await clipboard.complete(image);
  await clipboard.complete(image);
  expect(paste).toHaveBeenCalledOnce();
  expect(paste.mock.calls[0]?.[0]).toEqual({ type: "image/png", data: Uint8Array.of(1, 2, 3) });
  expect(report).toHaveBeenCalledExactlyOnceWith("");
});

it("连接不能粘贴图片或画面没就绪时不发出", async () => {
  const paste = vi.fn<TerminalImagePaste>();
  const unavailable = operation(undefined);
  await unavailable.clipboard.complete(image);
  expect(unavailable.report).toHaveBeenCalledExactlyOnceWith(terminalImageNotice.unavailable);

  const notReady = operation(paste, false);
  await notReady.clipboard.complete(image);
  expect(notReady.report).toHaveBeenCalledExactlyOnceWith(terminalImageNotice.changed);

  expect(paste).not.toHaveBeenCalled();
});

it("提交前输入权落到别处即取消；本机自己的接管推进代次不取消", async () => {
  const { clipboard } = operation(vi.fn());
  clipboard.controlChanged({ owner: "self", epoch: 2, viewers: [] });
  expect(clipboard.signal.aborted).toBe(false);
  clipboard.controlChanged({ owner: "other", holder: { kind: "computer" }, epoch: 3, viewers: [] });
  expect(clipboard.signal.aborted).toBe(true);
});

it("开始发送图片记录后断开时提示结果未知，只报一次且不重试", async () => {
  const committed = Promise.withResolvers<void>();
  const result = Promise.withResolvers<"written">();
  const paste = vi.fn<TerminalImagePaste>(async (_image, _signal, onCommit) => {
    onCommit();
    committed.resolve();
    return result.promise;
  });
  const { clipboard, lifetime, report } = operation(paste);
  const pending = clipboard.complete(image);
  await committed.promise;
  lifetime.abort();
  expect(report).toHaveBeenCalledExactlyOnceWith(terminalImageNotice.unknown);
  result.reject(new Error("连接已断开"));
  await pending;
  expect(paste).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledExactlyOnceWith(terminalImageNotice.unknown);
});

it.each([
  ["written", ""],
  ["unsent", terminalImageNotice.unsent],
] as const)("中止后收到明确结果 %s 时更新反馈", async (outcome, message) => {
  const committed = Promise.withResolvers<void>();
  const result = Promise.withResolvers<typeof outcome>();
  const paste = vi.fn<TerminalImagePaste>(async (_image, _signal, onCommit) => {
    onCommit();
    committed.resolve();
    return result.promise;
  });
  const { clipboard, lifetime, report } = operation(paste);
  const pending = clipboard.complete(image);
  await committed.promise;
  lifetime.abort();
  result.resolve(outcome);
  await pending;
  expect(report.mock.calls).toEqual([[terminalImageNotice.unknown], [message]]);
});

it("上传或路径失败按 ImagePasteFailure 的文案反馈", async () => {
  const paste = vi.fn<TerminalImagePaste>(async () => {
    throw new ImagePasteFailure(terminalImageNotice.changed);
  });
  const { clipboard, report } = operation(paste);
  await clipboard.complete(image);
  expect(report).toHaveBeenCalledExactlyOnceWith(terminalImageNotice.changed);
});

it("查看流结束时通知原生读取取消，迟到的文本或图片不会提交", async () => {
  const paste = vi.fn<TerminalImagePaste>();
  const { clipboard, lifetime, onText } = operation(paste);
  const cancelRead = vi.fn();
  clipboard.signal.addEventListener("abort", cancelRead, { once: true });
  lifetime.abort();
  await clipboard.complete({ kind: "text", text: "迟到" });
  await clipboard.complete(image);
  expect(cancelRead).toHaveBeenCalledOnce();
  expect(onText).not.toHaveBeenCalled();
  expect(paste).not.toHaveBeenCalled();
});
