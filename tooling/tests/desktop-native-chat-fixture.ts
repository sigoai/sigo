import { z } from "zod";

export const FAKE_CLAUDE_SESSION_ID = "00000000-0000-4000-8000-000000000001";

/**
 * Stand-in for Claude Code speaking real `~/.claude/sessions/<pid>.json`, project JSONL
 * transcripts, OSC 7501 agent status, normal/draft/trust/permission screens, and PTY stdin input.
 */
export const NATIVE_CHAT_AGENT = String.raw`
import base64, json, os, re, shutil, sys, termios, tty

home, fixture, session = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(home + '/.claude/sessions', exist_ok=True)
os.makedirs(home + '/.claude/projects/-work-app', exist_ok=True)
transcript = home + '/.claude/projects/-work-app/' + session + '.jsonl'
shutil.copy(fixture, transcript)
with open(home + '/.claude/sessions/' + str(os.getpid()) + '.json', 'w') as f:
    json.dump({'pid': os.getpid(), 'sessionId': session, 'cwd': '/work/app'}, f)

def report(state):
    print('\x1b]7501;state=' + state + ':app=claude-code\x1b\\', end='', flush=True)

def draw_prompt(draft='', gap=' '):
    # The cursor stands in the field, as with Claude Code.
    rule = '\u2500' * 24
    print('\x1b[2J\x1b[H' + rule + '\n\u276f' + gap + '\x1b7' + draft + '\n' + rule + '\x1b8', end='', flush=True)

def strip_ansi_and_ctrl(raw):
    # Strip bracketed paste wrappers and line-clear control bytes sent by replace_draft.
    cleaned = raw.replace('\x1b[200~', '').replace('\x1b[201~', '')
    cleaned = re.sub(r'\x1b\[[0-9;]*[A-Za-z~]', '', cleaned)
    cleaned = re.sub(r'[\x00-\x1f\x7f]', '', cleaned)
    return cleaned.strip()

def draw_permission():
    # As Claude Code draws it: Chat shows a request only when the whole dialog is on the screen.
    rule, dashes = '\u2500' * 24, '\u254c' * 24
    rows = [(' \u276f ' if at == perm_at else '   ') + name for at, name in enumerate(['1. Yes', '2. No'])]
    print('\x1b[2J\x1b[H' + rule + '\n Bash command\n Run the tests\n\n' + dashes + '\n cargo test\n' + dashes
        + '\n\n Do you want to proceed?\n' + '\n'.join(rows) + '\n\n Esc to cancel', flush=True)

report('idle')
draw_prompt()
append_n = 0
typed_n = 0
awaiting_perm = False
perm_at = 0

fd = sys.stdin.fileno()
old_attrs = termios.tcgetattr(fd)
tty.setcbreak(fd)
buf = bytearray()

try:
    while True:
        ch = os.read(fd, 1)
        if not ch:
            break
        if ch == b'\x15' and not awaiting_perm:
            buf.clear()
            draw_prompt()
            continue
        if awaiting_perm and ch in (b'A', b'B') and buf[-2:] in (b'\x1b[', b'\x1bO'):
            perm_at = 0 if ch == b'A' else 1
            buf.clear()
            draw_permission()
            continue
        if awaiting_perm and ch in (b'1', b'2', b'\r', b'\n'):
            choice = ch.decode('ascii') if ch in (b'1', b'2') else str(perm_at + 1)
            awaiting_perm = False
            buf.clear()
            report('idle')
            draw_prompt()
            reply = 'permission confirmed choice ' + choice
            rec = {
                'type': 'assistant',
                'uuid': 'perm-confirmed-' + choice,
                'isSidechain': False,
                'message': {
                    'id': 'msg_perm_' + choice,
                    'role': 'assistant',
                    'content': [{'type': 'text', 'text': reply}],
                },
            }
            with open(transcript, 'a') as f:
                f.write(json.dumps(rec) + '\n')
            continue
        if ch not in (b'\r', b'\n'):
            buf.extend(ch)
            continue
        line = strip_ansi_and_ctrl(buf.decode('utf-8', errors='replace'))
        buf.clear()
        if not line:
            continue
        if line == 'a':
            append_n += 1
            fence = chr(96) * 3
            rec = {
                'type': 'assistant',
                'uuid': 'appended-' + str(append_n),
                'isSidechain': False,
                'message': {
                    'id': 'msg_appended_' + str(append_n),
                    'role': 'assistant',
                    'content': [{
                        'type': 'text',
                        'text': 'appended reply #' + str(append_n) + '\n\n' + fence + 'rust\nfn chat_ok() -> bool { true }\n' + fence,
                    }],
                },
            }
            with open(transcript, 'a') as f:
                f.write(json.dumps(rec) + '\n')
        elif line == 'b':
            awaiting_perm = True
            perm_at = 0
            msg_b64 = base64.b64encode('Allow cargo test?'.encode()).decode()
            report('blocked:kind=permission:msg=' + msg_b64)
            draw_permission()
        elif line == 't':
            print('\x1b[2J\x1b[HDo you trust the files in this folder?\n\n/work/app\n\n\u276f 1. Yes, proceed\n  2. No, exit\n\nEnter to confirm', flush=True)
        elif line == 'd':
            draw_prompt('unsent terminal draft')
        elif line == 'r':
            report('idle')
            draw_prompt()
        elif line == 'n':
            # Ends a turn with a suggestion for the next message, which Claude Code draws dim, after
            # a no-break space.
            draw_prompt('\x1b[2mrun the tests\x1b[0m', '\u00a0')
            rec = {
                'type': 'assistant',
                'uuid': 'suggesting-turn',
                'isSidechain': False,
                'message': {
                    'id': 'msg_suggesting_turn',
                    'role': 'assistant',
                    'content': [{'type': 'text', 'text': 'The build is fixed.'}],
                },
            }
            with open(transcript, 'a') as f:
                f.write(json.dumps(rec) + '\n')
        elif line == 'w':
            # Works from here on; the stop key only lands in buf, so Stop has no effect.
            report('working')
        elif line == 'x':
            break
        else:
            report('idle')
            draw_prompt()
            typed_n += 1
            rec = {
                'type': 'user',
                'uuid': 'typed-' + str(typed_n),
                'isSidechain': False,
                'message': {'role': 'user', 'content': line},
            }
            with open(transcript, 'a') as f:
                f.write(json.dumps(rec) + '\n')
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, old_attrs)
`;

/**
 * Stand-in for Codex (`--no-daemon`) speaking real `~/.codex/sessions/rollout-*.jsonl`,
 * OSC 7501 `app=codex` agent status, Codex 0.177+ approval prompts, and PTY stdin input.
 */
export const NATIVE_CODEX_AGENT = String.raw`
import base64, json, os, pathlib, re, sys, termios, tty

home = pathlib.Path(sys.argv[1])
sessions = home / ".codex" / "sessions"
sessions.mkdir(parents=True, exist_ok=True)
rollout = sessions / "rollout-2026-12-19T10-00-00-codex.jsonl"
rollout_fd = open(rollout, "w+", encoding="utf-8")

def write_line(obj):
    rollout_fd.write(json.dumps(obj) + "\n")
    rollout_fd.flush()

write_line({
    "type": "session_meta",
    "payload": {"id": "codex-native-sess-1", "cwd": str(home), "cli_version": "0.180.0"},
})
write_line({
    "type": "event_msg",
    "payload": {
        "type": "item_completed",
        "item": {
            "type": "UserMessage",
            "id": "codex-u0",
            "content": [{"type": "text", "text": "Inspect Codex rollout"}],
        },
    },
})
write_line({
    "type": "event_msg",
    "payload": {
        "type": "item_completed",
        "item": {
            "type": "AgentMessage",
            "id": "codex-a0",
            "content": [{"type": "Text", "text": "Codex ready for native Chat."}],
        },
    },
})

def report(state):
    print("\x1b]7501;state=" + state + ":app=codex\x1b\\", end="", flush=True)

def strip_ansi_and_ctrl(raw):
    cleaned = raw.replace("\x1b[200~", "").replace("\x1b[201~", "")
    cleaned = re.sub(r"\x1b\[[0-9;]*[A-Za-z~]", "", cleaned)
    cleaned = re.sub(r"[\x00-\x1f\x7f]", "", cleaned)
    return cleaned.strip()

def show_prompt():
    sys.stdout.write("\x1b[2J\x1b[H")
    sys.stdout.write("Codex CLI 0.180.0\n\n")
    sys.stdout.write("\u203a \n")
    sys.stdout.flush()

def show_permission():
    sys.stdout.write("\x1b[2J\x1b[H")
    sys.stdout.write("Would you like to run the following command?\n\n")
    sys.stdout.write("  $ cargo test --workspace\n\n")
    names = ["1. Yes, proceed", "2. No, and tell Codex what to do differently"]
    for at, name in enumerate(names):
        sys.stdout.write(("\u203a " if at == perm_at else "  ") + name + "\n")
    sys.stdout.write("\n")
    sys.stdout.write("Press enter to confirm or esc to cancel\n")
    sys.stdout.flush()

report("idle")
show_prompt()

waiting_perm = False
perm_at = 0
seq = 0
in_fd = sys.stdin.fileno()
old_attrs = termios.tcgetattr(in_fd)
tty.setcbreak(in_fd)
buf = bytearray()

try:
    while True:
        ch = os.read(in_fd, 1)
        if not ch:
            break
        if waiting_perm and ch in (b"A", b"B") and buf[-2:] in (b"\x1b[", b"\x1bO"):
            perm_at = 0 if ch == b"A" else 1
            buf.clear()
            show_permission()
            continue
        if waiting_perm and ch in (b"1", b"2", b"\r", b"\n"):
            choice = ch.decode("ascii") if ch in (b"1", b"2") else str(perm_at + 1)
            waiting_perm = False
            buf.clear()
            seq += 1
            reply = "codex permission confirmed choice " + choice
            write_line({
                "type": "event_msg",
                "payload": {
                    "type": "item_completed",
                    "item": {
                        "type": "AgentMessage",
                        "id": f"codex-perm-{seq}",
                        "content": [{"type": "Text", "text": reply}],
                    },
                },
            })
            report("idle")
            show_prompt()
            sys.stdout.write(reply + "\n")
            sys.stdout.flush()
            continue
        if ch not in (b"\r", b"\n"):
            buf.extend(ch)
            continue
        line = strip_ansi_and_ctrl(buf.decode("utf-8", errors="replace"))
        buf.clear()
        if not line:
            continue
        if line == "b":
            waiting_perm = True
            perm_at = 0
            show_permission()
            msg_b64 = base64.b64encode("Allow Codex cargo test?".encode()).decode()
            report("blocked:kind=permission:msg=" + msg_b64)
        else:
            seq += 1
            write_line({
                "type": "event_msg",
                "payload": {
                    "type": "item_completed",
                    "item": {
                        "type": "UserMessage",
                        "id": f"codex-u-{seq}",
                        "content": [{"type": "text", "text": line}],
                    },
                },
            })
            reply = f"codex echoed: {line}"
            write_line({
                "type": "event_msg",
                "payload": {
                    "type": "item_completed",
                    "item": {
                        "type": "AgentMessage",
                        "id": f"codex-a-{seq}",
                        "content": [{"type": "Text", "text": reply}],
                    },
                },
            })
            show_prompt()
            sys.stdout.write(reply + "\n")
            sys.stdout.flush()
finally:
    termios.tcsetattr(in_fd, termios.TCSADRAIN, old_attrs)
`;

const chatRequestSchema = z.looseObject({
  id: z.string(),
  command: z.string(),
  questions: z.array(
    z.looseObject({
      id: z.string(),
      options: z.array(z.looseObject({ id: z.string(), label: z.string() })),
    }),
  ),
});
export type NativeChatRequest = z.infer<typeof chatRequestSchema>;

/** `chat.snapshot`: the Chat state of the Host daemon, as the app draws it (ADR-0102). */
export const chatSnapshotSchema = z
  .object({
    rows: z.array(
      z.looseObject({
        id: z.string(),
        kind: z.looseObject({ value: z.looseObject({ text: z.string().default("") }) }).nullable(),
      }),
    ),
    view: z.looseObject({
      connection: z.string(),
      state: z
        .looseObject({
          status: z
            .looseObject({
              phase: z
                .looseObject({
                  case: z.string(),
                  value: z.looseObject({ request: chatRequestSchema.nullish() }),
                })
                .nullable(),
            })
            .nullable(),
        })
        .nullable(),
    }),
  })
  .transform(({ rows, view }) => {
    const phase = view.state?.status?.phase;
    return {
      connection: view.connection,
      phase: phase?.case ?? "",
      request: phase?.value.request ?? null,
      rows: rows.map(({ id, kind }) => ({ id, text: kind?.value.text ?? "" })),
    };
  });

/** `chat.send` and `chat.answer`: why it did not go in, or null. */
export const chatRefusalSchema = z.object({
  refusal: z.object({ code: z.number(), text: z.string(), draft: z.string() }).nullable(),
});

export const viewModeResultSchema = z.object({
  mode: z.enum(["terminal", "chat"]),
  persisted: z.boolean(),
  terminalId: z.string().nullable(),
});

export const setViewModeResultSchema = z.object({
  ok: z.literal(true),
  paneId: z.string(),
  mode: z.enum(["terminal", "chat"]),
  toggleElapsedMs: z.number(),
});
