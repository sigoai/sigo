import type { Page } from "@playwright/test";

import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  terminalDirectorySchema,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  TerminalRecordReader,
  type ControlRecord,
  type DownstreamRecord,
  type TerminalReference,
  type UpstreamRecord,
} from "../../contexts/terminals/src/contract.ts";
import {
  openTestStream,
  type EnvironmentTarget,
  type TestDevice,
  type TestEnvironmentChannel,
} from "./environment-client.ts";
import {
  connectProtoLoopbackDaemon,
  defaultProtoBackendRegistry,
  isProtoTestBackend,
  ProtoBackendNotImplementedError,
} from "./proto-backend/index.ts";

// Node-side terminal data channel client (ADR-0028, `/api/terminal/records`): acts as "another viewer" in acceptance tests,
// mounting terminals, taking control, and sending input through the real Host daemon (since SIGO-295, take control goes exclusively over this channel).

export interface RecordsChannel {
  records: DownstreamRecord[];
  readonly closed: Promise<void>;
  send(...upstream: UpstreamRecord[]): void;
  /** Terminal bytes received for a given mount. */
  output(mountId: number): Buffer;
  /** Wait for a specific take-control reply for a given mount. */
  control(mountId: number, takeId: number, timeout?: number): Promise<ControlRecord>;
  close(): void;
}

/** Shared record I/O wrapper: transport handles raw bytes while record codec and reply waiting live here. */
function recordsClient(transport: {
  send(bytes: Uint8Array): void;
  close(): void;
}): Omit<RecordsChannel, "closed"> & { receive(bytes: Uint8Array): void } {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  const waiters = new Set<() => void>();
  return {
    records,
    receive(bytes) {
      records.push(...reader.push(bytes));
      for (const wake of waiters) wake();
    },
    send(...upstream) {
      transport.send(encodeTerminalRecords(upstream));
    },
    output(mountId) {
      return Buffer.concat(
        records.flatMap((record) =>
          record.kind === "output" && record.mountId === mountId ? [record.data] : [],
        ),
      );
    },
    control(mountId, takeId, timeout = 10_000) {
      const find = () =>
        records.find(
          (record): record is ControlRecord =>
            record.kind === "control" && record.mountId === mountId && record.takeId === takeId,
        );
      return new Promise((resolve, reject) => {
        const check = () => {
          const found = find();
          if (!found) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(found);
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`等不到挂载 ${mountId} 的接管回执 ${takeId}`));
        }, timeout);
        waiters.add(check);
        check();
      });
    },
    close: () => transport.close(),
  };
}

/** Open the data channel on `origin` using `cookie` (Node's WebSocket supports Cookie and Origin headers). */
export async function openRecordsChannel(origin: string, cookie: string): Promise<RecordsChannel> {
  if (isProtoTestBackend()) {
    return defaultProtoBackendRegistry.openLocalRecords(origin, cookie);
  }
  const url = new URL(TERMINAL_RECORDS_PATH, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, {
    protocols: [TERMINAL_RECORDS_PROTOCOL],
    headers: { Cookie: cookie, Origin: origin },
  } as unknown as string[]);
  socket.binaryType = "arraybuffer";
  const client = recordsClient({
    send: (bytes) => socket.send(new Uint8Array(bytes)),
    close: () => socket.close(),
  });
  const closed = new Promise<void>((resolve) => {
    socket.addEventListener("close", () => resolve(), { once: true });
  });
  socket.addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer) client.receive(new Uint8Array(event.data));
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  return { ...client, closed };
}

/**
 * Open a remote computer's data channel through the Relay as a Trusted device (same tunnel as the Web data channel worker, SIGO-293): signs a fresh observe proof each time.
 * Returns the response status when opening fails (untrusted, revoked, etc.), and status 200 when opened. If `proof` is provided, use it verbatim without signing (for rejection scenarios).
 */
export async function openDeviceRecords(
  target: EnvironmentTarget,
  device: TestDevice | null,
  session: TestEnvironmentChannel | null,
  proof?: unknown,
): Promise<{ status: number; channel?: RecordsChannel }> {
  if (isProtoTestBackend()) {
    throw new ProtoBackendNotImplementedError("openDeviceRecords", TERMINAL_RECORDS_PATH);
  }
  const stream = await openTestStream(
    target,
    device,
    session,
    TERMINAL_RECORDS_PATH,
    "interactive-terminal",
    proof,
  );

  if (stream.head.status !== 200) {
    stream.close();
    return { status: stream.head.status };
  }
  let sending = Promise.resolve();
  const client = recordsClient({
    send(bytes) {
      sending = sending.then(() => stream.send(bytes)).catch(() => undefined);
    },
    close() {
      stream.close();
    },
  });
  const closed = (async () => {
    try {
      for await (const chunk of stream.body) client.receive(chunk);
    } catch {
      // Secure channel stream closed or disconnected.
    }
  })();
  return { status: 200, channel: { ...client, closed } };
}

/** Page's BrowserContext cookies for the page origin (Local owner session). */
export async function pageCookie(page: Page): Promise<string> {
  const origin = new URL(page.url()).origin;
  return (await page.context().cookies(origin))
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
}

/** Resolve a terminal address to a full reference via the same-origin terminal directory. */
export async function referenceFor(page: Page, address: string): Promise<TerminalReference> {
  if (isProtoTestBackend()) {
    const origin = new URL(page.url()).origin;
    const cookie = await pageCookie(page);
    const client = await connectProtoLoopbackDaemon(origin, cookie);
    try {
      const catalog = await client.listCatalog();
      const target = catalog.targets.find((candidate) =>
        candidate.terminals.some((item) => item.address === address),
      );
      if (!target) throw new Error("Target terminal not found in isolated core.");
      return { environmentId: catalog.environmentId, coreId: target.id, address };
    } finally {
      client.close();
    }
  }
  const body: unknown = await page.evaluate(async () => {
    const response = await fetch("/api/terminals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!response.ok) throw new Error("读取终端目录失败 " + response.status);
    return response.json();
  });
  const directory = terminalDirectorySchema.parse(body);
  const core = directory.cores.find((candidate) =>
    candidate.terminals.some((item) => item.address === address),
  );
  if (!core) throw new Error("隔离 core 中找不到目标终端");
  return { environmentId: directory.environmentId, coreId: core.coreId, address };
}

/**
 * Open a second data channel with the page's session, mount the terminal, and take control at 75x23 to verify foreground loss of control.
 * Returns the control reply and channel; call `close()` when done (equivalent to that viewer leaving).
 */
export async function takeFromOtherViewer(
  page: Page,
  address: string,
  grid = { cols: 75, rows: 23 },
): Promise<{ control: ControlRecord; channel: RecordsChannel }> {
  const reference = await referenceFor(page, address);
  const channel = await openRecordsChannel(new URL(page.url()).origin, await pageCookie(page));
  try {
    channel.send(
      { kind: "mount", mountId: 1, visible: true, reference },
      { kind: "take", mountId: 1, takeId: 1, ...grid },
    );
    return { control: await channel.control(1, 1), channel };
  } catch (error) {
    channel.close();
    throw error;
  }
}

/**
 * Open a second data channel with the page's session and mount the terminal in the background (not visible, no take control) to watch input ownership: `current()` returns
 * the holder and epoch of the latest control record (epoch increments monotonically per mount by 1 on each ownership change). Call `close()` when done.
 */
export async function watchControl(page: Page, address: string) {
  const reference = await referenceFor(page, address);
  const channel = await openRecordsChannel(new URL(page.url()).origin, await pageCookie(page));
  channel.send({ kind: "mount", mountId: 1, visible: false, reference });
  try {
    await channel.control(1, 0);
  } catch (error) {
    channel.close();
    throw error;
  }
  return {
    current() {
      const control = channel.records.findLast(
        (record): record is ControlRecord => record.kind === "control" && record.mountId === 1,
      );
      if (!control) throw new Error("还没有控制记录");
      return {
        owner: control.owner,
        epoch: control.epoch,
        holder: control.owner === "other" ? control.holder : undefined,
      };
    },
    close: () => channel.close(),
  };
}
