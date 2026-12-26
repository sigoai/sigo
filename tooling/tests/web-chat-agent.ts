import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// An isolated real core with stand-ins for Claude Code, for the specs of the Web workbench's Chat.

/**
 * Stand-in for Claude Code in raw mode, with an input box like its own. It writes the PID file and the transcript,
 * logs every message it is given, and does what the control file says: append transcript records, report a state, or
 * ask something. Then it draws the options as Claude Code does, the arrows move its cursor, and Enter picks one.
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
buf, asked, at, seq, turn, busy = '', None, 0, 0, 0, False

def append(records):
    with open(transcript, 'a') as f:
        f.write(''.join(json.dumps(record) + '\n' for record in records))

def log(name, value):
    with open(base + '.' + name, 'a') as f:
        f.write(json.dumps(value) + '\n')

def report(state):
    global turn, busy
    turn += 1
    busy = state.startswith('working:busy')
    state = state.replace('working:busy', 'working')
    os.write(1, ('\x1b]7501;state=' + state + ':app=claude-code\x1b\\').encode())

def finish(started):
    # A later report, such as a request, stands.
    if turn == started: report('idle')

def draw():
    rule = '\u2500' * 40
    lines = [rule, '\u276f ' + buf, rule]
    if asked:
        command = asked.get('command')
        dashes = '\u254c' * 40
        lines = [rule, ' Bash command', dashes, ' ' + command, dashes] if command else [rule, '  Ask  Branch   Submit']
        lines.append(' ' + asked['question'])
        for index, option in enumerate(asked['options']):
            lines.append((' \u276f ' if index == at else '   ') + str(index + 1) + '. ' + option['label'])
            if option.get('description'): lines.append('      ' + option['description'])
        lines.append(' \u2191/\u2193 to navigate \u00b7 enter to select \u00b7 esc to cancel')
    os.write(1, ('\x1b[2J\x1b[H' + '\r\n'.join(lines) + '\r\n').encode())

def control():
    global asked, at
    done = 0
    while True:
        try:
            with open(base + '.control') as f: lines = f.read().split('\n')[:-1]
        except FileNotFoundError: lines = []
        for line in lines[done:]:
            order = json.loads(line)
            if 'append' in order: append(order['append'])
            if 'ask' in order:
                asked, at = order['ask'], 0
                draw()
            if 'state' in order: report(order['state'])
        done = len(lines)
        time.sleep(0.02)

report('idle')
draw()
threading.Thread(target=control, daemon=True).start()
while True:
    raw = os.read(fd, 65536)
    if not raw: break
    keys = raw.decode('utf-8', 'ignore').replace('\x1b[200~', '').replace('\x1b[201~', '')
    for up, down in (('\x1b[A', '\x1b[B'), ('\x1bOA', '\x1bOB')): keys = keys.replace(up, '\x01').replace(down, '\x02')
    for ch in keys:
        if asked:
            if ch in '\x01\x02': at = (at + (1 if ch == '\x02' else -1)) % len(asked['options'])
            elif ch == '\r':
                log('answers', asked['options'][at]['label'])
                asked = None
                report('idle')
        elif ch == '\x15': buf = ''
        elif ch in '\r\n':
            text, buf = buf.strip(), ''
            if text:
                seq += 1
                log('messages', text)
                # In the middle of a turn the message waits; the test says when it joins.
                if busy:
                    append([{'type': 'queue-operation', 'operation': 'enqueue', 'content': text}])
                    continue
                command = '<command-name>' + text + '</command-name><command-args></command-args>'
                append([{'type': 'user', 'uuid': 'typed-' + str(seq), 'isSidechain': False,
                         'message': {'role': 'user', 'content': command if text[0] == '/' else text}}])
                # Core answers a send once the turn starts, and only after seconds when none does.
                report('working')
                threading.Timer(0.3, finish, [turn]).start()
        elif ch >= ' ': buf += ch
    draw()
`;

/** The `claude` that the Host daemon asks for its commands and skills (ADR-0099): it answers the first line it reads.
 * With a file beside it that ends in `.fails` it cannot start. */
const CLAUDE = `#!/bin/sh
[ -e "$0.fails" ] && exit 1
read -r question
echo '${JSON.stringify({
  type: "control_response",
  response: {
    response: {
      commands: [
        { name: "compact", description: "Free up context", argumentHint: "[words]", builtin: true },
        { name: "context", description: "Show current context usage", builtin: true },
        { name: "design", description: "Draw a screen", source: "project" },
        { name: "research", description: "Search many sources", source: "user" },
        { name: "acme:review", description: "Review a change" },
      ],
    },
  },
})}'
cat > /dev/null
`;

type Json = Readonly<Record<string, unknown>>;

export interface WebChatAgent {
  readonly address: string;
  readonly session: string;
  /** Every message its input received, in order. */
  messages(): string[];
  /** The label of every option that was picked. */
  answers(): string[];
  append(...records: Json[]): void;
  /** An `OSC 7501` state, such as `working`. In `working:busy` it queues messages. */
  report(state: string): void;
  /** Asks, and waits for an answer. A `next` question follows the last one within the same request. */
  ask(question: WebChatQuestion, next?: "next"): void;
}

export interface WebChatQuestion {
  readonly question: string;
  readonly options: readonly { readonly label: string; readonly description?: string }[];
  /** It asks for permission to run this, which leaves no record. */
  readonly command?: string;
}

/** What Claude Code reports for every request, whatever it asks. */
const SAID = Buffer.from("Claude Code needs your attention").toString("base64");

export const userRecord = (uuid: string, content: string): Json => ({
  type: "user",
  uuid,
  isSidechain: false,
  timestamp: new Date().toISOString(),
  message: { role: "user", content },
});

/** What Claude Code writes when a message that waited in its queue joins the turn. */
export const joinedRecords = (uuid: string, prompt: string): readonly Json[] => [
  { type: "queue-operation", operation: "remove", content: prompt },
  {
    type: "attachment",
    uuid,
    isSidechain: false,
    timestamp: new Date().toISOString(),
    attachment: { type: "queued_command", prompt, origin: { kind: "human" } },
  },
];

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
  const programs = join(root, "bin");
  mkdirSync(programs);
  writeFileSync(join(programs, "claude"), CLAUDE);
  chmodSync(join(programs, "claude"), 0o755);
  let started = 0;
  let asks = 0;

  return {
    socketPath: env.HC_SOCKET,
    /** For the Host daemon, so that it finds this `claude` and not one of the machine. */
    hostEnv: { PATH: `${programs}:${process.env["PATH"] ?? ""}` },
    /** From now on the agent's list cannot be read, or can again. */
    failCommands(fails: boolean) {
      const mark = join(programs, "claude.fails");
      if (fails) writeFileSync(mark, "");
      else rmSync(mark, { force: true });
    },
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
        ask(question, next) {
          const { command, options } = question;
          asks += 1;
          order({
            ...(!command && {
              append: [
                agentRecord(`ask-${asks}`, {
                  type: "tool_use",
                  id: `ask-${asks}`,
                  name: "AskUserQuestion",
                  input: {
                    questions: [
                      {
                        question: question.question,
                        header: "Branch",
                        multiSelect: false,
                        options: options.map(({ label, description = "" }) => ({
                          label,
                          description,
                        })),
                      },
                    ],
                  },
                }),
              ],
            }),
            ask: question,
            ...(!next && {
              state: `blocked:kind=${command ? "permission" : "question"}:msg=${SAID}`,
            }),
          });
        },
      };
    },
    stop() {
      core("server", "stop");
    },
  };
}
