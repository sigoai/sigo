// Pure logic for preflight validation, macOS TCC responsible app tracing, and IME gating.
import { execFileSync } from "node:child_process";

import { z } from "zod";

export const preflightSchema = z.object({
  type: z.literal("preflight"),
  screenCapture: z.boolean(),
  accessibility: z.boolean(),
  postEvents: z.boolean(),
  inputSourceId: z.string(),
  isAsciiLayout: z.boolean(),
});

export type PreflightResult = z.infer<typeof preflightSchema>;

export type ResponsibleApp = {
  appPath: string;
  bundleId: string | null;
};

export type ProcessEntry = {
  ppid: number;
  command: string;
};

const APP_BUNDLE_PATTERN = /^(.*?\.app)\/Contents\//;
const PS_LINE_PATTERN = /^\s*(\d+)\s+(.+)$/;

export function extractAppBundlePath(command: string): string | null {
  const match = APP_BUNDLE_PATTERN.exec(command.trim());
  return match?.[1] ?? null;
}

export function parsePsLine(line: string): ProcessEntry | null {
  const match = PS_LINE_PATTERN.exec(line);
  if (!match?.[1] || !match[2]) return null;
  const ppid = Number.parseInt(match[1], 10);
  if (!Number.isInteger(ppid) || ppid < 0) return null;
  return { ppid, command: match[2].trim() };
}

export function findResponsibleAppPath(
  startPid: number,
  readProc: (pid: number) => ProcessEntry | null,
  maxDepth = 32,
): string | null {
  const visited = new Set<number>();
  let pid = startPid;
  for (let depth = 0; depth < maxDepth && pid > 1 && !visited.has(pid); depth++) {
    visited.add(pid);
    const entry = readProc(pid);
    if (!entry) return null;
    const appPath = extractAppBundlePath(entry.command);
    if (appPath) return appPath;
    pid = entry.ppid;
  }
  return null;
}

function readProcessFromOs(pid: number): ProcessEntry | null {
  try {
    const out = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return parsePsLine(out.trim());
  } catch {
    // The process has exited or we lack permission to read parent process info; stop tracing upward.
    return null;
  }
}

function readBundleIdFromApp(appPath: string): string | null {
  try {
    const id = execFileSync(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :CFBundleIdentifier", `${appPath}/Contents/Info.plist`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return id.length > 0 ? id : null;
  } catch {
    // Keep only the path when Info.plist is missing or omits CFBundleIdentifier.
    return null;
  }
}

export function detectResponsibleApp(startPid = process.pid): ResponsibleApp | null {
  const appPath = findResponsibleAppPath(startPid, readProcessFromOs);
  if (!appPath) return null;
  return { appPath, bundleId: readBundleIdFromApp(appPath) };
}

export function permissionHints(
  p: PreflightResult,
  responsibleApp: ResponsibleApp | null,
): string[] {
  const hints: string[] = [];
  if (!p.screenCapture) {
    hints.push(
      "缺屏幕录制权限：系统设置 → 隐私与安全性 → 屏幕与系统音频录制，勾上运行本命令的终端或宿主应用",
    );
  }
  if (!p.accessibility || !p.postEvents) {
    hints.push(
      "缺辅助功能权限：系统设置 → 隐私与安全性 → 辅助功能，勾上运行本命令的终端或宿主应用",
    );
  }
  if (hints.length > 0) {
    if (responsibleApp) {
      const idNote = responsibleApp.bundleId ? `（${responsibleApp.bundleId}）` : "";
      hints.push(`当前 TCC 负责应用：${responsibleApp.appPath}${idNote}`);
    }
    hints.push(
      "可运行 `node tooling/bench/key-to-pixel/cli.ts preflight --prompt` 主动触发 macOS 授权弹窗",
    );
  }
  return hints;
}

export function imeGateError(p: PreflightResult, allowIme: boolean): string | null {
  if (p.isAsciiLayout || allowIme) return null;
  return `当前输入法为非 ASCII 布局（${p.inputSourceId}），按键注入可能触发候选窗污染采样；请先切到英文/ABC 布局，或显式加 --allow-ime 继续`;
}
