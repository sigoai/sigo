import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import { layoutReceiptSchema, type LayoutSnapshot } from "@sigo/layout/contract";
import { closingTerminals } from "@sigo/layout/server";
import { TerminalControl } from "@sigo/terminals/server";
import { describe, expect, test, vi } from "vitest";

import { handleWorkbenchApi, TerminalReruns } from "../src/workbench.ts";
import { memoryDocuments } from "./memory-documents.ts";

// Terminal cleanup after closing a Pane/Tab (SIGO-197 review H1/H3/H5): process only terminals in
// the target Tab, release only addresses no longer present in the document after writing, still clean up
// if the caller disconnects, and require control permission to end a terminal.

const pane = (id: string, terminal: string) => ({
  id,
  type: "block" as const,
  content: { terminal },
});
const tab = (id: string, ...terminals: string[]) => ({
  id,
  name: id,
  root:
    terminals.length === 1
      ? pane(`p-${id}`, terminals[0]!)
      : {
          id: `g-${id}`,
          type: "row" as const,
          children: terminals.map((terminal, index) => pane(`p-${id}-${index}`, terminal)),
        },
});

function seed(): LayoutSnapshot {
  return {
    spaces: [
      { id: "sp-a", name: "sigo", folder: "", tabs: [tab("tb-a", "t1"), tab("tb-b", "t2")] },
    ],
  };
}

describe("closingTerminals", () => {
  test("close-tab 只取这个标签里的终端，不碰同一 Space 的其它标签", () => {
    expect(closingTerminals(seed(), { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a" })).toEqual(
      ["t1"],
    );
  });

  test("close-pane 只取目标窗格的终端", () => {
    const document = {
      spaces: [{ id: "sp-a", name: "sigo", folder: "", tabs: [tab("tb-a", "t1", "t2")] }],
    } as LayoutSnapshot;
    expect(
      closingTerminals(document, {
        kind: "close-pane",
        spaceId: "sp-a",
        tabId: "tb-a",
        paneId: "p-tb-a-0",
      }),
    ).toEqual(["t1"]);
  });
});

interface ReleaseFakes {
  labels: { address: string; labels: Record<string, string> }[];
  kills: string[];
  active: () => boolean;
  mayControl: () => boolean;
  document?: LayoutSnapshot;
  failAddress?: string;
  failWrite?: boolean;
  configureLayout?: (layout: ReturnType<typeof memoryDocuments>) => void;
}

async function close(
  intent: Record<string, unknown>,
  {
    labels,
    kills,
    active,
    mayControl,
    document,
    failAddress,
    failWrite,
    configureLayout,
  }: ReleaseFakes,
) {
  const layout = memoryDocuments(document ?? seed());
  configureLayout?.(layout);
  const documents = layout.documents;
  if (failWrite)
    documents.write = async () => {
      throw new Error("write failed");
    };
  const fake = {
    coreId: "core-1",
    name: "core",
    directory: { cores: [] },
    documents: () => documents,
    terminal: async () => undefined,
    observe: () => {
      throw new Error("unused");
    },
    run: async () => "t9",
    kill: async (address: string) => {
      kills.push(address);
      if (address === failAddress) throw new Error("kill failed");
    },
    label: async (address: string, value: Record<string, string>) => {
      labels.push({ address, labels: value });
      if (address === failAddress) throw new Error("label failed");
    },
    screen: async () => undefined,
    openActive: () => {
      throw new Error("unused");
    },
    input: async () => {},
  } as unknown as CoreSession;
  const coreSessions = new CoreSessions([]);
  vi.spyOn(coreSessions, "find").mockResolvedValue(fake);
  const response = await handleWorkbenchApi(
    {
      method: "POST",
      path: "/api/layout/edit",
      json: async () => ({ coreId: "core-1", version: 1, intent }),
    },
    {
      coreSessions,
      environmentId: "env-1",
      terminalControl: new TerminalControl(coreSessions, "env-1"),
      reruns: new TerminalReruns(coreSessions, "env-1"),
    },
    {
      controlScopeId: "scope",
      mayControl,
      holder: () => ({ kind: "computer" }),
      active,
      authorize: () => undefined,
      watch: () => () => {},
    },
  );
  return {
    status: response.status,
    body: await response.json(),
    layout,
    labels,
    kills,
  };
}

describe("关窗格/标签后的收尾", () => {
  test("旧布局回执仍可读取，多个终端部分结束失败不掩盖已写入布局", async () => {
    const document: LayoutSnapshot = {
      spaces: [{ id: "sp-a", tabs: [tab("tb-a", "t1", "t2", "t1")] }],
    };
    const result = await close(
      { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "end" },
      {
        labels: [],
        kills: [],
        active: () => true,
        mayControl: () => true,
        document,
        failAddress: "t2",
      },
    );
    expect(result.status).toBe(200);
    expect(result.kills).toEqual(["t1", "t2"]);
    const failure = { address: "t2", operation: "end", reason: "unconfirmed" };
    expect(result.body).toMatchObject({ obsolete: false, releaseFailures: [failure] });
    expect(result.layout.current().value.spaces).toEqual([]);
    const parsed = layoutReceiptSchema.parse(result.body);
    expect(parsed.releaseFailures).toEqual([failure]);
    expect(
      layoutReceiptSchema.parse({ snapshot: parsed.snapshot, obsolete: false }).releaseFailures,
    ).toBeUndefined();
  });

  test("布局写失败不结束终端", async () => {
    const result = await close(
      { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "end" },
      { labels: [], kills: [], active: () => true, mayControl: () => true, failWrite: true },
    );
    expect(result.status).toBe(503);
    expect(result.kills).toEqual([]);
    expect(result.layout.current().version).toBe(1);
  });

  test("读到 A 后 CAS 写入遇同一窗格已换成 B：回 409，不结束任何终端", async () => {
    const result = await close(
      { kind: "close-pane", spaceId: "sp-a", tabId: "tb-a", paneId: "p-tb-a", disposition: "end" },
      {
        labels: [],
        kills: [],
        active: () => true,
        mayControl: () => true,
        configureLayout: ({ beforeWrite }) =>
          beforeWrite.push((value) => ({
            spaces: value.spaces.map((space) => ({
              ...space,
              tabs: [tab("tb-a", "t3"), ...space.tabs.slice(1)],
            })),
          })),
      },
    );
    expect(result.status).toBe(409);
    expect(result.body).toEqual(result.layout.current());
    expect(result.kills).toEqual([]);
  });

  test.each(["still_in_layout", "unconfirmed"] as const)(
    "结束前重新核对失败或发现终端仍在布局中：%s",
    async (reason) => {
      const result = await close(
        {
          kind: "close-pane",
          spaceId: "sp-a",
          tabId: "tb-a",
          paneId: "p-tb-a",
          disposition: "end",
        },
        {
          labels: [],
          kills: [],
          active: () => true,
          mayControl: () => true,
          configureLayout: (layout) => {
            const read = layout.documents.read;
            layout.afterWrite.push((value) => {
              if (reason === "unconfirmed") {
                layout.documents.read = async (name) => {
                  layout.documents.read = read;
                  throw new Error(`重读布局失败：${name}`);
                };
                return value;
              }
              return {
                spaces: value.spaces.map((space) => ({
                  ...space,
                  tabs: [...space.tabs, tab("tb-again", "t1")],
                })),
              };
            });
          },
        },
      );
      expect(result.status).toBe(200);
      expect(result.kills).toEqual([]);
      expect(result.body).toMatchObject({
        snapshot: { version: 3, value: { spaces: [{ tabs: [{ id: "tb-b" }] }] } },
        releaseFailures: [{ address: "t1", operation: "end", reason }],
      });
    },
  );

  test("保留运行时清共享标签失败按地址返回，布局仍已提交", async () => {
    const result = await close(
      { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "keep" },
      { labels: [], kills: [], active: () => true, mayControl: () => true, failAddress: "t1" },
    );
    expect(result.status).toBe(200);
    expect(result.kills).toEqual([]);
    expect(result.body).toMatchObject({
      releaseFailures: [{ address: "t1", operation: "label", reason: "unconfirmed" }],
    });
    expect(result.layout.current().value.spaces[0]?.tabs.map(({ id }) => id)).toEqual(["tb-b"]);
  });
  test("keep 关标签 A：只清 A 的终端，标签 B 的终端留在文档、标签不变", async () => {
    const labels: ReleaseFakes["labels"] = [];
    const kills: string[] = [];
    const result = await close(
      { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "keep" },
      { labels, kills, active: () => true, mayControl: () => true },
    );
    expect(result.status).toBe(200);
    expect(kills).toEqual([]);
    expect(labels).toEqual([
      {
        address: "t1",
        labels: { "herdr.space": "", "herdr.tab": "", "sigo.name": "" },
      },
    ]);
    const value = result.layout.current().value;
    expect(value.spaces[0]?.tabs.map(({ id }) => id)).toEqual(["tb-b"]);
    expect(JSON.stringify(value)).toContain('"terminal":"t2"');
  });

  test("end 关标签 A：只结束 A 的终端", async () => {
    const result = await close(
      { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "end" },
      { labels: [], kills: [], active: () => true, mayControl: () => true },
    );
    expect(result.status).toBe(200);
    expect(result.kills).toEqual(["t1"]);
    expect(result.labels).toEqual([]);
  });

  test("同一终端还 split 在别的窗格：清标签只作用于已不再被引用的终端", async () => {
    const layout = memoryDocuments({
      spaces: [
        {
          id: "sp-a",
          name: "sigo",
          folder: "",
          tabs: [tab("tb-a", "t1"), tab("tb-b", "t1", "t2")],
        },
      ],
    });
    const labels: ReleaseFakes["labels"] = [];
    const kills: string[] = [];
    const fake = {
      coreId: "core-1",
      name: "core",
      directory: { cores: [] },
      documents: () => layout.documents,
      terminal: async () => undefined,
      run: async () => "t9",
      kill: async (address: string) => {
        kills.push(address);
      },
      label: async (address: string, value: Record<string, string>) => {
        labels.push({ address, labels: value });
      },
    } as unknown as CoreSession;
    const coreSessions = new CoreSessions([]);
    vi.spyOn(coreSessions, "find").mockResolvedValue(fake);
    const response = await handleWorkbenchApi(
      {
        method: "POST",
        path: "/api/layout/edit",
        json: async () => ({
          coreId: "core-1",
          version: 1,
          intent: { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "keep" },
        }),
      },
      {
        coreSessions,
        environmentId: "env-1",
        terminalControl: new TerminalControl(coreSessions, "env-1"),
        reruns: new TerminalReruns(coreSessions, "env-1"),
      },
      {
        controlScopeId: "scope",
        mayControl: () => true,
        holder: () => ({ kind: "computer" }),
        active: () => true,
        authorize: () => undefined,
        watch: () => () => {},
      },
    );
    expect(response.status).toBe(200);
    // t1 is still in a Pane of tb-b: keep its labels and do not end it; t2 is untouched.
    expect(labels).toEqual([]);
    expect(kills).toEqual([]);
  });

  test("写入后另一客户端把同一终端 split 回来：重读最新文档，不清共享标签（SIGO-195 review C4）", async () => {
    const layout = memoryDocuments(seed());
    // After this close write succeeded, another client immediately put t1 back in a new Tab.
    layout.afterWrite.push((value) => ({
      spaces: value.spaces.map((space) => ({
        ...space,
        tabs: [...space.tabs, tab("tb-again", "t1")],
      })),
    }));
    const labels: ReleaseFakes["labels"] = [];
    const kills: string[] = [];
    const fake = {
      coreId: "core-1",
      name: "core",
      directory: { cores: [] },
      documents: () => layout.documents,
      terminal: async () => undefined,
      run: async () => "t9",
      kill: async (address: string) => {
        kills.push(address);
      },
      label: async (address: string, value: Record<string, string>) => {
        labels.push({ address, labels: value });
      },
    } as unknown as CoreSession;
    const coreSessions = new CoreSessions([]);
    vi.spyOn(coreSessions, "find").mockResolvedValue(fake);
    const response = await handleWorkbenchApi(
      {
        method: "POST",
        path: "/api/layout/edit",
        json: async () => ({
          coreId: "core-1",
          version: 1,
          intent: { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "keep" },
        }),
      },
      {
        coreSessions,
        environmentId: "env-1",
        terminalControl: new TerminalControl(coreSessions, "env-1"),
        reruns: new TerminalReruns(coreSessions, "env-1"),
      },
      {
        controlScopeId: "scope",
        mayControl: () => true,
        holder: () => ({ kind: "computer" }),
        active: () => true,
        authorize: () => undefined,
        watch: () => () => {},
      },
    );
    expect(response.status).toBe(200);
    // t1 reappeared in the latest document: keep its labels and process.
    expect(labels).toEqual([]);
    expect(kills).toEqual([]);
  });

  test("布局已写成功后请求方断开（access 失效）：仍然清掉标签", async () => {
    let calls = 0;
    const labels: ReleaseFakes["labels"] = [];
    const kills: string[] = [];
    const result = await close(
      { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "keep" },
      {
        labels,
        kills,
        // First check (request start) is valid; subsequent check after write is already invalid.
        active: () => calls++ === 0,
        mayControl: () => true,
      },
    );
    expect(result.status).toBe(401);
    expect(labels.map(({ address }) => address)).toEqual(["t1"]);
    expect(result.layout.current().value.spaces[0]?.tabs.map(({ id }) => id)).toEqual(["tb-b"]);
  });

  test("end 需要接管权限：无权限回 403，布局和终端都不动", async () => {
    const labels: ReleaseFakes["labels"] = [];
    const kills: string[] = [];
    const result = await close(
      { kind: "close-tab", spaceId: "sp-a", tabId: "tb-a", disposition: "end" },
      { labels, kills, active: () => true, mayControl: () => false },
    );
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "control_denied" });
    expect(kills).toEqual([]);
    expect(result.layout.current().version).toBe(1);
  });
});
