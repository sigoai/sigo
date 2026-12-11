import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  HERDR_PROGRAMS,
  loadProgramResolver,
  mergeProgramTables,
  programResolver,
} from "@sigo/terminals/server";
import { afterEach, describe, expect, it } from "vitest";

// Expected values are taken from herdr-app `src/programs.rs` rules and `defaults/programs.json` display names.
const programOf = programResolver(HERDR_PROGRAMS);

describe("terminalProgram（与 herdr-app programs::resolve 一致）", () => {
  it("agent 上报的 app 按表里的别名认", () => {
    expect(programOf("claude-code", ["/bin/zsh", "-l"])).toEqual({
      key: "claude",
      name: "Claude Code",
      agent: true,
    });
    expect(programOf("opencode", [])).toEqual({ key: "opencode", name: "OpenCode", agent: true });
  });

  it("表里没有的 app 仍算 agent，显示 app 原名", () => {
    expect(programOf("my-bot", [])).toEqual({ key: "agent", name: "my-bot", agent: true });
  });

  it("shell 显示自己的名字，不是 Shell", () => {
    expect(programOf(null, ["/bin/zsh", "-l"])).toEqual({
      key: "shell",
      name: "zsh",
      agent: false,
    });
    expect(programOf(undefined, ["-zsh"])).toEqual({ key: "shell", name: "zsh", agent: false });
  });

  it("认得的程序按表里的显示名，认不出的显示可执行文件名", () => {
    expect(programOf(null, ["claude", "--resume"])).toEqual({
      key: "claude",
      name: "Claude Code",
      agent: false,
    });
    expect(programOf(null, ["/usr/local/bin/my-own-tool"]).name).toBe("my-own-tool");
  });

  it("穿过解释器和 herdr-app 的 shell 包装找到真正的程序", () => {
    expect(programOf(null, ["npx", "--yes", "claude"]).key).toBe("claude");
    expect(
      programOf(null, ["/bin/zsh", "-lic", '"$@"; exec "$0" -i', "zsh", "codex", "--no-daemon"])
        .name,
    ).toBe("Codex");
    expect(programOf(null, ["pwsh", "-NoExit", "-Command", "& 'codex' 'it''s'"]).name).toBe(
      "Codex",
    );
  });

  it("没有 argv 时是 Shell", () => {
    expect(programOf(null, [])).toEqual({ key: "shell", name: "Shell", agent: false });
  });

  it("Cursor 的 CLI 叫 agent：别名胜过通用的 agent 项", () => {
    expect(programOf("agent", []).key).toBe("cursor");
  });
});

describe("mergeProgramTables", () => {
  it("用户表逐项覆盖并追加 shell", () => {
    const merged = programResolver(
      mergeProgramTables(HERDR_PROGRAMS, {
        shells: ["mysh"],
        programs: { claude: { name: "克劳德" }, mytool: { name: "My Tool", match: ["mt"] } },
      }),
    );
    expect(merged("claude-code", []).name).toBe("克劳德");
    expect(merged(null, ["mt"]).name).toBe("My Tool");
    expect(merged(null, ["mysh"])).toEqual({ key: "shell", name: "mysh", agent: false });
  });

  it("用户表里的 null 当没写（同 serde Option）", () => {
    const merged = programResolver(
      mergeProgramTables(HERDR_PROGRAMS, { shells: null, programs: { claude: { name: null } } }),
    );
    expect(merged("claude-code", []).name).toBe("Claude Code");
  });

  it("超长的 agent 名截到线上字段上限", () => {
    expect(programOf("x".repeat(300), []).name).toHaveLength(256);
  });

  it("用户表不合法时只用内置表", () => {
    const merged = programResolver(mergeProgramTables(HERDR_PROGRAMS, { programs: 3 }));
    expect(merged("claude-code", []).name).toBe("Claude Code");
  });
});

describe("loadProgramResolver 读 herdr-app 主目录", () => {
  let home: string | undefined;
  afterEach(async () => {
    if (home) await rm(home, { recursive: true, force: true });
  });

  it("HERDR_APP_HOME 下的 programs.json 叠在内置表上；坏 JSON 退回内置表", async () => {
    home = await mkdtemp(join(tmpdir(), "sigo-programs-"));
    await writeFile(
      join(home, "programs.json"),
      JSON.stringify({ programs: { vim: { name: "Vim!" } } }),
    );
    expect((await loadProgramResolver({ HERDR_APP_HOME: home }))(null, ["vim"]).name).toBe("Vim!");
    await writeFile(join(home, "programs.json"), "{");
    expect((await loadProgramResolver({ HERDR_APP_HOME: home }))(null, ["vim"]).name).toBe("Vim");
  });
});
