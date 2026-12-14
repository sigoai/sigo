// Logical `terminal.attach` channels multiplexed over a control session (session.ts).
import { CoreProtocolError, type CoreSessionError } from "./errors.ts";
import { FRAME_KIND, parseSizeControlFlag } from "./framing.ts";
import type {
  ActiveAttachChannel,
  CoreRpcCallOptions,
  CoreTerminalAttachOptions,
  CoreTerminalChannel,
  CoreTerminalChannelFrame,
} from "./session-types.ts";

/** Session operations a terminal attach needs without reaching into its private state. */
export interface AttachChannelIo {
  readonly framed: boolean;
  isOpen(): boolean;
  canWrite(): boolean;
  writableLength(): number;
  writeFrame(channel: number, kind: number, payload: Buffer): boolean;
  addClosing(channel: number): void;
  deleteClosing(channel: number): void;
  call(
    method: string,
    params: object,
    options: CoreRpcCallOptions,
    onResultSync?: (result: unknown) => void,
    ownsAllocatedChannel?: boolean,
  ): Promise<unknown>;
}

/** Owns framed terminal attach channels and their backpressure-aware frame queues. */
export class TerminalAttachments {
  readonly #io: AttachChannelIo;
  readonly #channels = new Map<number, ActiveAttachChannel>();

  constructor(io: AttachChannelIo) {
    this.#io = io;
  }

  handles(channel: number): boolean {
    return this.#channels.has(channel);
  }

  /** Route one framed attach message; returns false when the channel is not an attach channel. */
  handleFrame(channel: number, kind: number, payload: Buffer, closeKind: number): boolean {
    const attachChannel = this.#channels.get(channel);
    if (!attachChannel) return false;
    if (kind === FRAME_KIND.DATA || kind === FRAME_KIND.RESIZE || kind === FRAME_KIND.SIZE_CONTROL)
      attachChannel.pushFrame(kind, Buffer.from(payload));
    else if (kind === closeKind) attachChannel.onPeerClose();
    else if (kind === FRAME_KIND.CREDIT) {
      if (payload.length !== 4) {
        attachChannel.onProtocolError(
          new CoreProtocolError(
            `Invalid CREDIT frame length ${payload.length} on attach channel ${channel}.`,
          ),
        );
      }
    } else {
      attachChannel.onProtocolError(
        new CoreProtocolError(`Unsupported core viewer frame kind ${kind} on channel ${channel}.`),
      );
    }
    return true;
  }

  closeAll(error: CoreSessionError): void {
    for (const channel of this.#channels.values()) channel.onSessionTerminated(error);
    this.#channels.clear();
  }

  async attachTerminal(options: CoreTerminalAttachOptions): Promise<CoreTerminalChannel> {
    const io = this.#io;
    if (!io.framed) {
      throw new CoreProtocolError("Multiplexed terminal.attach requires a framed CoreRpcSession.");
    }
    const params = {
      terminal: options.address,
      cols: options.cols,
      rows: options.rows,
      observe: options.observe,
      resize_notifications: options.resizeNotifications,
      ...(options.sizeControl && { size_control: true, resumed: true }),
      ...(options.history !== undefined && options.history > 0 && { history: options.history }),
    };

    const frames: CoreTerminalChannelFrame[] = [];
    let waiter: (() => void) | undefined;
    let channelNumber = 0;
    let peerClosed = false;
    let localClosed = false;
    let failure: Error | undefined;
    const wake = () => {
      const current = waiter;
      waiter = undefined;
      current?.();
    };

    const closeLocal = (sendWireClose: boolean) => {
      if (localClosed) return;
      localClosed = true;
      if (channelNumber > 0 && this.#channels.get(channelNumber) === active) {
        this.#channels.delete(channelNumber);
      }
      if (sendWireClose && !peerClosed && channelNumber > 0 && io.isOpen() && io.canWrite()) {
        try {
          if (io.writeFrame(channelNumber, FRAME_KIND.CLOSE, Buffer.alloc(0))) {
            io.addClosing(channelNumber);
          }
        } catch {
          // Write failures are handled uniformly by underlying socket events.
        }
      }
      wake();
    };

    const active: ActiveAttachChannel = {
      pushFrame: (kind, data) => {
        if (localClosed || peerClosed || failure) return;
        frames.push({ kind, data });
        wake();
      },
      onPeerClose: () => {
        if (peerClosed) return;
        peerClosed = true;
        if (channelNumber > 0 && this.#channels.get(channelNumber) === active) {
          this.#channels.delete(channelNumber);
        }
        wake();
      },
      onProtocolError: (error) => {
        if (failure || localClosed) return;
        failure = error;
        closeLocal(true);
      },
      onSessionTerminated: (error) => {
        if (failure || localClosed || peerClosed) return;
        failure = error;
        wake();
      },
    };

    let attached:
      | {
          channel: number;
          terminal: Record<string, unknown>;
          resizeNotifications: boolean;
          sizeControl: boolean;
          automaticInput: boolean;
        }
      | undefined;

    await io.call(
      "terminal.attach",
      params,
      {
        ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
        ...(options.signal && { signal: options.signal }),
      },
      (result) => {
        if (
          typeof result !== "object" ||
          result === null ||
          !("channel" in result) ||
          typeof result.channel !== "number" ||
          !Number.isInteger(result.channel) ||
          result.channel < 1 ||
          result.channel > 0xffffffff ||
          !("terminal" in result) ||
          typeof result.terminal !== "object" ||
          result.terminal === null ||
          !("address" in result.terminal)
        ) {
          throw new CoreProtocolError("Unsupported core attach response.");
        }
        channelNumber = result.channel;
        let sizeControl: boolean;
        try {
          sizeControl = parseSizeControlFlag(
            "size_control" in result ? result.size_control : undefined,
          );
        } catch (error) {
          closeLocal(true);
          throw error;
        }
        const previous = this.#channels.get(channelNumber);
        previous?.onPeerClose();
        io.deleteClosing(channelNumber);
        this.#channels.set(channelNumber, active);
        attached = {
          channel: channelNumber,
          terminal: { ...result.terminal },
          resizeNotifications:
            "resize_notifications" in result && result.resize_notifications === true,
          sizeControl,
          automaticInput: "automatic_input" in result && result.automatic_input === true,
        };
      },
      true,
    );

    if (!attached) {
      throw new CoreProtocolError("Missing core attach reply.");
    }

    const isSessionOpen = () => io.isOpen();
    const ready = attached;

    return {
      channel: ready.channel,
      terminal: ready.terminal,
      resizeNotifications: ready.resizeNotifications,
      sizeControl: ready.sizeControl,
      automaticInput: ready.automaticInput,
      get state() {
        return localClosed || peerClosed || failure ? "closed" : "open";
      },
      async nextFrame() {
        for (;;) {
          const next = frames.shift();
          if (next) return next;
          if (failure) throw failure;
          if (peerClosed || localClosed) return undefined;
          await new Promise<void>((resolve) => {
            waiter = resolve;
          });
        }
      },
      writeFrame(kind, payload, writeOptions) {
        if (localClosed || peerClosed || failure) return false;
        if (!isSessionOpen() || !io.canWrite()) return false;
        if (writeOptions?.checkBackpressure && io.writableLength() > 65536) return false;
        io.writeFrame(ready.channel, kind, payload);
        return true;
      },
      close() {
        closeLocal(true);
      },
    };
  }
}
