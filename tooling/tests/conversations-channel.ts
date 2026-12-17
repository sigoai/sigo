import {
  CONVERSATIONS_CHANNEL_PATH,
  CONVERSATIONS_CHANNEL_PROTOCOL,
  decodeConversationsResponse,
  type ConversationsResponse,
} from "../../contexts/conversations/src/contract.ts";
import {
  openTestStream,
  type EnvironmentTarget,
  type TestDevice,
  type TestEnvironmentChannel,
} from "./environment-client.ts";
import { defaultProtoBackendRegistry, isProtoTestBackend } from "./proto-backend/index.ts";

// Node-side Chat channel helpers: Host daemon loopback WebSocket and the Relay streaming tunnel (ADR-0012, SIGO-490).

export const FAKE_CLAUDE_SESSION_ID = "00000000-0000-4000-8000-000000000001";

/**
 * Stand-in for Claude Code: writes the PID file and transcript like the real program, appends a record on `a`, 250
 * on `p`, draws its input box with a suggestion on `s`, and on `/clear` moves to a new conversation whose transcript
 * starts with the next message.
 * Arguments: home, fixture, session id, then optionally the reported `status.app` (default `claude-code`, what the
 * real program reports) and `no-pid-file` to skip the PID file, like an agent that has not started a session.
 */
export const FAKE_CLAUDE = String.raw`
import base64, json, os, shutil, sys, uuid
home, fixture, session = sys.argv[1], sys.argv[2], sys.argv[3]
app = sys.argv[4] if len(sys.argv) > 4 else 'claude-code'
os.makedirs(home + '/.claude/sessions', exist_ok=True)
os.makedirs(home + '/.claude/projects/-work-app', exist_ok=True)
transcript = home + '/.claude/projects/-work-app/' + session + '.jsonl'
shutil.copy(fixture, transcript)
if 'no-pid-file' not in sys.argv[5:]:
    with open(home + '/.claude/sessions/' + str(os.getpid()) + '.json', 'w') as f:
        json.dump({'pid': os.getpid(), 'sessionId': session, 'cwd': '/work/app'}, f)
def report(state):
    print('\x1b]7501;state=' + state + ':app=' + app + '\x1b\\', end='', flush=True)
def draw_prompt():
    rule = '\u2500' * 40
    print('\x1b[2J\x1b[H' + rule + '\n\u276f \n' + rule, flush=True)
report('idle')
draw_prompt()
typed = 0
for line in sys.stdin:
    if line.strip() == 'b':
        report('blocked:kind=question:msg=' + base64.b64encode('Push to origin?'.encode()).decode())
    elif line.strip() == 'u':
        print('\x1b[2J\x1b[HUpdate available! 2.1.345 -> 2.1.346\n\nRun claude update.\n\n\u276f 1. Update now\n  2. Skip\n\nEnter to confirm', flush=True)
    elif line.strip() == 't':
        print('\x1b[2J\x1b[HDo you trust the files in this folder?\n\n/work/app\n\n\u276f 1. Yes, proceed\n  2. No, exit\n\nEnter to confirm', flush=True)
    elif line.strip() == 'r':
        draw_prompt()
    elif line.strip() == 'w':
        # Starts working: one model message with the usage Claude writes on it.
        report('working')
        record = {'type': 'assistant', 'uuid': 'working-1', 'isSidechain': False,
                  'message': {'id': 'msg_working', 'role': 'assistant',
                              'content': [{'type': 'text', 'text': 'working on it'}],
                              'usage': {'output_tokens': 3200}}}
        with open(transcript, 'a') as f:
            f.write(json.dumps(record) + '\n')
    elif line.strip() == 'p':
        with open(transcript, 'a') as f:
            for n in range(1, 251):
                record = {'type': 'assistant', 'uuid': 'note-' + str(n), 'isSidechain': False,
                          'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'Earlier note ' + str(n)}]}}
                f.write(json.dumps(record) + '\n')
    elif line.strip() == 's':
        # Like Claude Code after some turns, its input box holds a suggestion for the next message (decision 0127).
        rule = '\u2500' * 40
        print('\n' + rule + '\n\u276f\u00a0run the tests\n' + rule, flush=True)
    elif line.strip() == '/clear':
        session = str(uuid.uuid4())
        transcript = home + '/.claude/projects/-work-app/' + session + '.jsonl'
        with open(home + '/.claude/sessions/' + str(os.getpid()) + '.json', 'w') as f:
            json.dump({'pid': os.getpid(), 'sessionId': session, 'cwd': '/work/app'}, f)
    elif line.strip() not in ('a', 'x'):
        # Any other line answers the request, and like Claude it lands in the transcript as the user's message.
        report('idle')
        if line.strip():
            typed += 1
            record = {'type': 'user', 'uuid': 'typed-' + str(typed), 'isSidechain': False,
                      'message': {'role': 'user', 'content': line.strip()}}
            with open(transcript, 'a') as f:
                f.write(json.dumps(record) + '\n')
    if line.strip() == 'a':
        record = {'type': 'assistant', 'uuid': 'appended-1', 'isSidechain': False,
                  'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'appended reply'}]}}
        with open(transcript, 'a') as f:
            f.write(json.dumps(record) + '\n')
    elif line.strip() == 'x':
        break
`;

export interface TestConversationsChannel {
  /** Every server message received so far, in order. */
  readonly frames: readonly ConversationsResponse[];
  send(frame: unknown): void;
  close(): void;
}

export async function openLoopbackConversationsChannel(
  origin: string,
  cookie: string | undefined,
): Promise<{ status: number; channel?: TestConversationsChannel }> {
  if (isProtoTestBackend()) {
    return (await defaultProtoBackendRegistry.openLoopbackConversations(origin, cookie)) as {
      status: number;
      channel?: TestConversationsChannel;
    };
  }
  const url = new URL(CONVERSATIONS_CHANNEL_PATH, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, {
    protocols: [CONVERSATIONS_CHANNEL_PROTOCOL],
    headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
  } as unknown as string[]);
  socket.binaryType = "arraybuffer";
  const frames: ConversationsResponse[] = [];
  socket.addEventListener("message", (event) => {
    const data = event.data;
    const frame = decodeConversationsResponse(
      data instanceof ArrayBuffer ? new Uint8Array(data) : String(data),
    );
    if (!frame) throw new Error("Chat channel sent an invalid frame.");
    frames.push(frame);
  });
  const opened = await new Promise<boolean>((resolve) => {
    socket.addEventListener("open", () => resolve(true), { once: true });
    socket.addEventListener("error", () => resolve(false), { once: true });
    socket.addEventListener("close", () => resolve(false), { once: true });
  });
  if (!opened) return { status: 403 };
  return {
    status: 200,
    channel: {
      frames,
      send: (frame) => socket.send(new TextEncoder().encode(JSON.stringify(frame))),
      close: () => socket.close(),
    },
  };
}

/** Open the Chat channel over the Relay end-to-end encrypted streaming tunnel as a Trusted device. */
export async function openRelayConversationsChannel(
  target: EnvironmentTarget,
  device: TestDevice | null,
  session: TestEnvironmentChannel | null,
  proof?: unknown,
): Promise<{ status: number; channel?: TestConversationsChannel & { ended: Promise<void> } }> {
  if (isProtoTestBackend()) {
    return (await defaultProtoBackendRegistry.openRelayConversations(
      target,
      device,
      session,
      proof,
    )) as { status: number; channel?: TestConversationsChannel & { ended: Promise<void> } };
  }
  const stream = await openTestStream(
    target,
    device,
    session,
    CONVERSATIONS_CHANNEL_PATH,
    "metadata",
    proof,
  );

  if (stream.head.status !== 200) {
    stream.close();
    return { status: stream.head.status };
  }
  const frames: ConversationsResponse[] = [];
  const decoder = new TextDecoder();
  const ended = (async () => {
    try {
      for await (const chunk of stream.body) {
        const frame = decodeConversationsResponse(decoder.decode(chunk));
        if (!frame) throw new Error("Chat channel sent an invalid frame.");
        frames.push(frame);
      }
    } catch {
      // Secure channel stream closed or interrupted.
    }
  })();
  let sendChain = Promise.resolve();
  return {
    status: 200,
    channel: {
      frames,
      ended,
      send: (frame) => {
        const bytes = new TextEncoder().encode(JSON.stringify(frame));
        sendChain = sendChain.then(() => stream.send(bytes)).catch(() => undefined);
      },
      close: () => {
        stream.close();
      },
    },
  };
}
