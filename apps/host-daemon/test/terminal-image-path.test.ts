import { describe, expect, it } from "vitest";

import { terminalImagePathArgument } from "../src/terminal-image-path.ts";

describe("图片路径按目标机路径格式引用", () => {
  it.each([
    ["/home/图片 文件's/image.png", "'/home/图片 文件'\\''s/image.png'"],
    ["C:\\Users\\图片 文件\\image.png", '"C:\\Users\\图片 文件\\image.png"'],
    ["\\\\box\\share\\图片 文件\\image.png", '"\\\\box\\share\\图片 文件\\image.png"'],
  ])("引用绝对路径 %s", (path, argument) => {
    expect(terminalImagePathArgument(path)).toBe(argument);
  });

  it.each([
    ["PowerShell.EXE", "C:\\work\\$draft\\图片 文件's.png", "'C:\\work\\$draft\\图片 文件''s.png'"],
    ["pwsh", "\\\\box\\share\\$draft\\‘图片’.png", "'\\\\box\\share\\$draft\\‘‘图片’’.png'"],
    ["cmd.exe", "C:\\work\\$draft\\图片 文件.png", '"C:\\work\\$draft\\图片 文件.png"'],
  ])("按前台 %s 的引号规则处理 %s", (shell, path, argument) => {
    expect(terminalImagePathArgument(path, shell)).toBe(argument);
  });

  it.each([
    ["OpenCode.exe", "C:\\work\\$draft\\image.png"],
    [undefined, "C:\\work\\`draft\\image.png"],
    ["cmd.exe", "C:\\work\\%draft%\\image.png"],
    ["cmd.exe", "C:\\work\\!draft!\\image.png"],
  ])("前台 %s 无法确认该路径的字面语义时拒绝 %s", (shell, path) => {
    expect(terminalImagePathArgument(path, shell)).toBeUndefined();
  });

  it.each(["", "../relative.png", "C:relative.png", "/bad\npath.png", 'C:\\bad"path.png'])(
    "拒绝无效路径 %s",
    (path) => {
      expect(terminalImagePathArgument(path)).toBeUndefined();
    },
  );
});
