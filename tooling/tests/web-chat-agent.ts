import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// An isolated real core with stand-ins for Claude Code, for the specs of the Web workbench's Chat.

/**
 * Stand-in for Claude Code in raw mode, with an input box like its own. It writes the PID file and the transcript,
 * logs every message it is given, and does what the control file says: append transcript records, report a state, or
 * draw another screen. While it is blocked, the next key is the answer.
 */
const AGENT = String.raw`
import json, os, sys, threading, time, tty
root, session = sys.argv[1], sys.argv[2]
base = root + '/agents/' + session
os.makedirs(root + '/.claude/sessions', exist_ok=True)
os.makedirs(root + '/.claude/projects/-work-app', exist_ok=True)
transcript = root + '/.claude/projects/-work-app/' + session + '.jsonl'
with open(root + '/.claude/sessions/' + str(os.getpid()) + '.json', 'w') as f:
    json.dump({'pid': os.getpid(), 'sessionId': session, 'cwd': '/work/app', 'version': '2.1.345'}, f)

fd = sys.stdin.fileno()
tty.setraw(fd)
buf, blocked, seq, turn, busy = '', False, 0, 0, False

def append(records):
    with open(transcript, 'a') as f:
        f.write(''.join(json.dumps(record) + '\n' for record in records))

def log(name, value):
    with open(base + '.' + name, 'a') as f:
        f.write(json.dumps(value) + '\n')

def report(state):
    global blocked, turn, busy
    turn += 1
    busy = state.startswith('working:busy')
    state = state.replace('working:busy', 'working')
    blocked = state.startswith('blocked')
    os.write(1, ('\x1b]7501;state=' + state + ':app=claude-code\x1b\\').encode())

def finish(started):
    # A later report, such as a request, stands.
    if turn == started: report('idle')

def draw():
    rule = '\u2500' * 40
    os.write(1, ('\x1b[2J\x1b[H' + rule + '\r\n\u276f ' + buf + '\r\n' + rule + '\r\n').encode())

def control():
    done = 0
    while True:
        try:
            with open(base + '.control') as f: lines = f.read().split('\n')[:-1]
        except FileNotFoundError: lines = []
        for line in lines[done:]:
            order = json.loads(line)
            if 'append' in order: append(order['append'])
            if 'screen' in order: os.write(1, ('\x1b[2J\x1b[H' + order['screen'].replace('\n', '\r\n')).encode())
            if 'state' in order: report(order['state'])
        done = len(lines)
        time.sleep(0.02)

report('idle')
draw()
threading.Thread(target=control, daemon=True).start()
while True:
    raw = os.read(fd, 65536)
    if not raw: break
    for ch in raw.decode('utf-8', 'ignore').replace('\x1b[200~', '').replace('\x1b[201~', ''):
        if blocked:
            log('answers', ch)
            report('idle')
        elif ch == '\x15': buf = ''
        elif ch in '\r\n':
            text, buf = buf.strip(), ''
            if text:
                seq += 1
                log('messages', text)
                # In the middle of a turn it queues the message, and records it only when the test says so.
                if busy: continue
                command = '<command-name>' + text + '</command-name><command-args></command-args>'
                append([{'type': 'user', 'uuid': 'typed-' + str(seq), 'isSidechain': False,
                         'message': {'role': 'user', 'content': command if text[0] == '/' else text}}])
                # Core answers a send once the turn starts, and only after seconds when none does.
                report('working')
                threading.Timer(0.3, finish, [turn]).start()
        elif ch >= ' ': buf += ch
    if not blocked: draw()
`;

type Json = Readonly<Record<string, unknown>>;

export interface WebChatAgent {
  readonly address: string;
  readonly session: string;
  /** Every message its input received, in order. */
  messages(): string[];
  /** Every key that answered a request. */
  answers(): string[];
  append(...records: Json[]): void;
  /**
   * An `OSC 7501` state, such as `working` or `blocked:kind=permission:msg=<base64>`. In `working:busy` it queues
   * messages without a record.
   */
  report(state: string): void;
}

export const userRecord = (uuid: string, content: string): Json => ({
  type: "user",
  uuid,
  isSidechain: false,
  timestamp: new Date().toISOString(),
  message: { role: "user", content },
});

/** What Claude Code writes when a message that waited in its queue joins the turn. */
export const queuedRecord = (uuid: string, prompt: string): Json => ({
  type: "attachment",
  uuid,
  isSidechain: false,
  timestamp: new Date().toISOString(),
  attachment: { type: "queued_command", prompt, origin: { kind: "human" } },
});

export const agentRecord = (uuid: string, content: string | Json): Json => ({
  type: "assistant",
  uuid,
  isSidechain: false,
  timestamp: new Date().toISOString(),
  message: {
    id: `msg_${uuid}`,
    role: "assistant",
    content: [typeof content === "string" ? { type: "text", text: content } : content],
  },
});

export const toolResultRecord = (uuid: string, toolUseId: string, content: string): Json => ({
  type: "user",
  uuid,
  isSidechain: false,
  timestamp: new Date().toISOString(),
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: toolUseId, content }],
  },
});

export function startWebChatCore(root: string, hc: string) {
  const env = {
    ...process.env,
    HOME: root,
    HC_SOCKET: join(root, "core.sock"),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
  core("server", "start");
  mkdirSync(join(root, "agents"));
  writeFileSync(join(root, "agents", "agent.py"), AGENT);
  let started = 0;

  return {
    socketPath: env.HC_SOCKET,
    /** Starts an agent whose conversation begins with `history`, with these extra arguments for `hc run`. */
    agent(history: readonly Json[], ...runArgs: string[]): WebChatAgent {
      started += 1;
      const session = `00000000-0000-4000-8000-${String(started).padStart(12, "0")}`;
      const base = join(root, "agents", session);
      const projects = join(root, ".claude/projects/-work-app");
      mkdirSync(projects, { recursive: true });
      writeFileSync(
        join(projects, `${session}.jsonl`),
        history.map((record) => `${JSON.stringify(record)}\n`).join(""),
      );
      const { address } = JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          `agent-${started}`,
          ...runArgs,
          "python3",
          "-u",
          join(root, "agents", "agent.py"),
          root,
          session,
        ),
      ) as { address: string };
      const lines = (name: string) =>
        existsSync(`${base}.${name}`)
          ? readFileSync(`${base}.${name}`, "utf8")
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line) as string)
          : [];
      const order = (value: Json) =>
        appendFileSync(`${base}.control`, `${JSON.stringify(value)}\n`);
      return {
        address,
        session,
        messages: () => lines("messages"),
        answers: () => lines("answers"),
        append: (...records) => order({ append: records }),
        report: (state) => order({ state }),
      };
    },
    stop() {
      core("server", "stop");
    },
  };
}
