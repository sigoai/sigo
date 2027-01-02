#!/usr/bin/env python3
"""Every agent program on the PATH of the test bench (`mod.rs` beside this file).

As `claude` it is the fake agent: an interactive Claude Code that follows a script. As `codex app-server` and
`claude --print` it is the fake Bot brain: each turn answers with a script. `claude --print` takes one for each line of
its input until that ends, and `codex app-server` those of all its threads (`codex_app_server.py`). Like the real ones, a brain knows only the tools of the
MCP server that its command line or its thread names, and is refused every tool that was not allowed there. Under any other name, and without a script, it refuses.
"""

import base64
import codecs
import datetime
import glob
import http.client
import json
import os
import queue
import re
import select
import signal
import subprocess
import sys
import termios
import threading
import time
import tty
import urllib.parse
import uuid

import codex_app_server

NAME = os.path.basename(__file__)
BENCH = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLAUDE_VERSION = "2.1.358"
RULE = "\u2500" * 40
DASHES = "\u254c" * 40
MARK = "\u276f"


def refuse(why):
    with open(os.path.join(BENCH, "refused"), "a") as log:
        log.write(json.dumps({"program": NAME, "args": sys.argv[1:], "why": why}) + "\n")
    sys.exit(f"test bench: {NAME}: {why}")


def claim(folder, fits):
    """Takes the oldest script that fits. Its file name without `.json` starts the names of its other files."""
    folder = os.path.join(BENCH, folder)
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if not name.endswith(".json"):
            continue
        try:
            with open(path) as file:
                script = json.load(file)
            if fits(script):
                os.rename(path, path[: -len(".json")] + ".claimed")
                return path[: -len(".json")], script
        except FileNotFoundError:
            continue  # Another process took it.
    return None


def wait_for(path, stopped=lambda: False):
    while not os.path.exists(path):
        if stopped():
            return
        time.sleep(0.02)
    os.remove(path)


class Log:
    def __init__(self, base):
        self.path = base + ".jsonl"

    def __call__(self, event, **facts):
        with open(self.path, "a") as log:
            log.write(json.dumps({"event": event, **facts}) + "\n")


class Keyboard:
    """What reaches the terminal, as `("key", name)`, `("char", one)` and `("paste", text)`."""

    TOKENS = re.compile(
        r"\x1b\[200~(?P<paste>.*?)\x1b\[201~|(?P<arrow>\x1b[\[O][ABCD])|(?P<other>\x1b\[[0-9;?]*[ -/]*[@-~])|(?P<one>.)",
        re.DOTALL,
    )
    ARROWS = {"A": "up", "B": "down", "C": "right", "D": "left"}
    KEYS = {"\r": "enter", "\n": "enter", "\t": "tab", "\x1b": "esc", "\x7f": "backspace", "\x15": "ctrl+u"}

    def __init__(self):
        self.decoder = codecs.getincrementaldecoder("utf-8")("replace")

    def read(self):
        text = self.more()
        # A key or a paste can arrive in two parts.
        while text.endswith("\x1b") and select.select([0], [], [], 0.05)[0]:
            text += self.more()
        while text.rfind("\x1b[200~") > text.rfind("\x1b[201~"):
            text += self.more()
        for token in self.TOKENS.finditer(text):
            if token["paste"] is not None:
                yield "paste", token["paste"]
            elif token["arrow"]:
                yield "key", self.ARROWS[token["arrow"][-1]]
            elif token["one"]:
                key = self.KEYS.get(token["one"])
                yield ("key", key) if key else ("char", token["one"])

    def more(self):
        read = os.read(0, 65536)
        if not read:
            sys.exit(0)
        return self.decoder.decode(read)


class Agent:
    def __init__(self, base):
        self.log = Log(base)
        self.wake = base + ".wake"
        self.session = str(uuid.uuid4())
        self.keyboard = Keyboard()
        self.said = []
        self.settings, self.prompt = {}, ""
        self.fills, self.draft = False, ""
        args = iter(sys.argv[1:])
        for arg in args:
            if arg == "--settings":
                self.settings = json.loads(next(args))
            elif not arg.startswith("-"):
                self.prompt = arg
        self.told = self.prompt  # The latest message with report commands.
        home = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
        project = os.path.join(home, "projects", re.sub(r"[^A-Za-z0-9]", "-", os.getcwd()))
        os.makedirs(project, exist_ok=True)
        os.makedirs(os.path.join(home, "sessions"), exist_ok=True)
        self.transcript = os.path.join(project, self.session + ".jsonl")
        session = {"pid": os.getpid(), "sessionId": self.session, "cwd": os.getcwd()}
        session.update(version=CLAUDE_VERSION, startedAt=int(time.time() * 1000))
        with open(os.path.join(home, "sessions", f"{os.getpid()}.json"), "w") as file:
            json.dump(session, file)

    def run(self, steps):
        tty.setraw(0, termios.TCSANOW)
        sys.stdout.write("\x1b[?2004h")
        self.log("started", args=sys.argv[1:], prompt=self.prompt, cwd=os.getcwd(), pid=os.getpid())
        if self.prompt:
            self.record("user", self.prompt)
            self.said.append(f"{MARK} {self.prompt}")
        self.reports("working")
        self.draw_field()
        for step in steps:
            getattr(self, "do_" + step.pop("do"))(**step)
        while True:
            self.do_stop()

    # What Sigo reads: the state, the transcript and the screen.

    def reports(self, state, kind=None, msg=None):
        parts = ["app=claude-code", "state=" + state]
        if kind:
            parts.append("kind=" + kind)
        if msg:
            parts.append("msg=" + base64.b64encode(msg.encode()).decode())
        sys.stdout.write("\x1b]7501;" + ":".join(parts) + "\x1b\\")
        sys.stdout.flush()

    def record(self, role, content):
        now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")
        entry = {"type": role, "uuid": str(uuid.uuid4()), "sessionId": self.session, "cwd": os.getcwd()}
        entry.update(isSidechain=False, version=CLAUDE_VERSION, timestamp=now.replace("+00:00", "Z"))
        entry["message"] = {"role": role, "content": content}
        if role == "assistant":
            entry["message"]["id"] = "msg_" + uuid.uuid4().hex
        with open(self.transcript, "a") as file:
            file.write(json.dumps(entry) + "\n")

    def uses(self, tool, tool_input):
        use = "toolu_" + uuid.uuid4().hex
        self.record("assistant", [{"type": "tool_use", "id": use, "name": tool, "input": tool_input}])
        return use

    def used(self, use, result, is_error=False):
        result = {"type": "tool_result", "tool_use_id": use, "content": result, "is_error": is_error}
        self.record("user", [result])

    def draw(self, lines, cursor=None):
        above = [line for said in self.said[-3:] for line in (*said.splitlines()[-4:], "")]
        if self.fills:
            columns, rows = os.get_terminal_size(0)
            above = [self.colors(row, columns) for row in range(rows - len(lines))]
        sys.stdout.write("\x1b[2J\x1b[H" + "\r\n".join(above + lines))
        if cursor:
            # Counted from the last line: a line above can take several rows of the terminal.
            row, column = cursor
            up = len(lines) - row
            columns = os.get_terminal_size(0).columns or 80
            sys.stdout.write((f"\x1b[{up}A" if up else "") + f"\x1b[{(column - 1) % columns + 1}G")
        sys.stdout.flush()

    def colors(self, row, columns):
        """A row that takes many bytes: every character has its own color and three bytes."""
        cells = (f"\x1b[38;2;{row};{at};9m\u4fee\u2502" for at in range(columns // 3))
        return "".join(cells) + "\x1b[0m"

    def redraw(self, *_):
        """What Claude Code does in a new size. The text comes a moment after the field."""
        draft = self.draft
        self.draw_field()
        time.sleep(0.05)
        self.draw_field(draft)

    def draw_field(self, draft=""):
        self.draft = draft
        self.draw([RULE, f"{MARK}\u00a0{draft}", RULE, "  ? for shortcuts"], cursor=(2, 3 + len(draft)))

    # The steps of a script.

    def do_say(self, text):
        self.record("assistant", [{"type": "text", "text": text}])
        self.said.append("\u23fa " + text)
        self.draw_field()
        self.log("said", text=text)

    def do_edit(self, path, content):
        use = self.uses("Write", {"file_path": os.path.abspath(path), "content": content})
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(path, "w") as file:
            file.write(content)
        self.used(use, "File written.")
        self.log("edited", path=path)

    def do_read_files(self):
        files = []
        for line in self.told.splitlines():
            if line.startswith("- /"):
                with open(line[2:], "rb") as file:
                    held = base64.b64encode(file.read()).decode()
                files.append({"path": line[2:], "held": held, "mode": os.stat(line[2:]).st_mode & 0o777})
        self.log("read", files=files)

    def do_run(self, command):
        use = self.uses("Bash", {"command": command})
        ran = subprocess.run(["/bin/sh", "-c", command], stdin=subprocess.DEVNULL, capture_output=True, text=True)
        output = ran.stdout + ran.stderr
        self.used(use, output, is_error=ran.returncode != 0)
        self.said.append(f"\u23fa Bash({command})")
        self.draw_field()
        self.log("ran", command=command, code=ran.returncode, output=output)

    def do_report(self, done, summary):
        self.do_run(self.report_command(done, summary))

    def do_report_permission(self, summary, then):
        """Asks for the command that it was given to report with, and `then` after it."""
        self.do_permission(self.report_command(True, summary) + then, "Report the result")

    def report_command(self, done, summary):
        """What the requirements say: the command as it stands there, with other words in the last quotes."""
        flag = " --done " if done else " --gave-up "
        lines = [line for line in self.told.splitlines() if " attempt report " in line and flag in line]
        if len(lines) != 1:
            refuse(f"the requirements have {len(lines)} commands with{flag}")
        words = summary.replace("'", "'\\''")
        return re.sub(r"'<[^']*>'$", lambda _: f"'{words}'", lines[0])

    def do_fill_screen(self):
        self.fills = True
        signal.signal(signal.SIGWINCH, self.redraw)
        self.draw_field()

    def do_quiet(self):
        self.log("quiet")
        wait_for(self.wake)
        self.log("woken")

    def do_exit(self, code):
        self.log("exited", code=code)
        sys.exit(code)

    def do_stop(self, state="done"):
        """Ends the turn and stays open. The next message starts the next one."""
        self.log("stopped")
        self.draw_field()
        self.reports(state)
        draft = ""
        while True:
            for kind, what in self.keyboard.read():
                if what == "enter" and draft.strip():
                    self.record("user", draft)
                    self.said.append(f"{MARK} {draft}")
                    self.draw_field()
                    self.reports("working")
                    self.log("message", text=draft)
                    if " attempt report " in draft:
                        self.told = draft
                    return
                if kind != "key":
                    draft += what
                elif what == "backspace":
                    draft = draft[:-1]
                elif what == "ctrl+u":
                    draft = ""
                self.draw_field(draft)

    def do_ask(self, question, options):
        asked = {"question": question, "header": "Ask", "multiSelect": False, "options": options}
        use = self.uses("AskUserQuestion", {"questions": [asked]})
        labels = [option["label"] for option in options]

        def show(at, words):
            lines = [RULE, "  Ask", "", f"  {question}"]
            for place, option in enumerate(options):
                lines.append(self.row(place, at, option["label"], "  "))
                if option["description"]:
                    lines.append(f"       {option['description']}")
            lines.append(self.row(len(options), at, words or "Type something else", "  "))
            hint = "  \u2191/\u2193 to navigate \u00b7 enter to select \u00b7 esc to cancel"
            self.draw([*lines, "", hint])

        self.choose("question", question, show, [*labels, None], use)

    def do_permission(self, command, description):
        """Asks for a command, and never runs it: a script can name one that must not run."""
        tool_input = {"command": command, "description": description}
        use = self.uses("Bash", tool_input)
        report = {"hook_event_name": "PermissionRequest", "session_id": self.session, "cwd": os.getcwd()}
        report.update(tool_name="Bash", tool_input=tool_input)
        for matcher in self.settings.get("hooks", {}).get("PermissionRequest", []):
            for hook in matcher["hooks"]:
                subprocess.run(["/bin/sh", "-c", hook["command"]], input=json.dumps(report), text=True, check=True)
        labels = [
            "Yes",
            f"Yes, and always allow access to {os.path.basename(os.getcwd())} from this project",
            "Yes, and switch to auto mode",
            "No",
        ]

        def show(at, words):
            rows = list(labels)
            if words is not None:
                rows[-1] = f"No, {words}" if words else "No, and tell Claude what to do differently"
            lines = [RULE, " Bash command", f" {description}", "", DASHES]
            lines += [f" {line}" for line in command.splitlines()]
            lines += [DASHES, "", " Do you want to proceed?"]
            lines += [self.row(place, at, label, " ") for place, label in enumerate(rows)]
            tab = "" if words is not None else "tab to amend \u00b7 "
            self.draw([*lines, "", f" {tab}ctrl+x r to report unwanted prompt \u00b7 esc to cancel"])

        self.choose("permission", description, show, labels, use)

    def row(self, place, at, label, indent):
        return f"{indent}{MARK if place == at else ' '} {place + 1}. {label}"

    def choose(self, kind, question, show, labels, use):
        """Waits for a row of the list. A question has a row for own words, where the label is None; a permission takes
        them on its last row after Tab."""
        words = "" if labels[-1] is None else None
        at, keys = 0, []
        show(at, words)
        self.reports("blocked", kind, question)
        self.log("asked", kind=kind, question=question, options=[label for label in labels if label])
        while True:
            for typed, what in self.keyboard.read():
                keys.append(what)
                writes = words is not None and at == len(labels) - 1
                if what == "esc":
                    return self.answered(kind, question, None, None, keys, use)
                if typed != "key" and writes:
                    words += what
                elif typed == "char" and what.isdecimal() and 0 < int(what) <= len(labels):
                    at = int(what) - 1
                    if labels[at] is not None:
                        return self.answered(kind, question, labels[at], None, keys, use)
                elif what in ("up", "down"):
                    at = (at + (1 if what == "down" else -1)) % len(labels)
                elif what == "tab" and words is None and at == len(labels) - 1:
                    words = ""
                elif what == "backspace" and writes:
                    words = words[:-1]
                elif what == "enter" and (labels[at] is not None or words):
                    return self.answered(kind, question, labels[at], words if writes else None, keys, use)
                show(at, words)

    def answered(self, kind, question, label, words, keys, use):
        """Both are None when the request was dismissed with Escape."""
        answer = words or label
        yes = answer is not None and (kind == "question" or label.startswith("Yes"))
        self.used(use, f"Answered: {answer}" if yes else "Declined.", is_error=not yes)
        self.said.append(f"\u23fa {question} \u2192 {answer}")
        self.draw_field()
        self.reports("working")
        self.log("answered", kind=kind, question=question, label=label, words=words, keys=keys)


def brain(client):
    prompt = client.prompt()
    claimed = claim("brain", lambda script: script["when"] in prompt)
    if not claimed:
        refuse("no reply is scripted for this prompt: " + prompt[-2000:])
    base, script = claimed
    log = Log(base)
    log("prompted", prompt=prompt, **client.given)
    client.offers = script.get("offers", [])
    client.starts()
    for step in script["steps"]:
        if client.stopped():
            break
        if step["do"] == "call":
            arguments = {name: from_prompt(prompt, value) for name, value in step["arguments"].items()}
            log("called", tool=step["tool"], arguments=arguments, reply=client.call(step["tool"], arguments))
        elif step["do"] == "fail":
            return client.fails(step.get("why", "the model is overloaded"), step.get("info", "serverOverloaded"))
        elif step["do"] == "die":
            os._exit(1)
        elif step["do"] == "hang":
            wait_for(base + ".wake", client.stopped)
        elif step["do"] == "run_command":
            client.runs_command()
        elif step["do"] == "fill":
            client.fills(step["input"], step["window"])
        elif step["do"] == "write":
            client.writes(step["text"])
        elif step["do"] == "reconnect":
            client.turn.reconnects()
        elif step["do"] == "lose_network":
            client.loses_network()
        elif step["do"] == "foreign":
            client.calls_foreign(step["tool"], step["ends"])
        elif step["do"] == "work":
            client.works(log, **{name: value for name, value in step.items() if name != "do"})
        else:
            client.says(step["text"])
    client.ends()
    log("replied")


def emit(**event):
    sys.stdout.write(json.dumps(event) + "\n")  # One write, because two threads use it.
    sys.stdout.flush()


def keep_session(path, given):
    """Both CLIs keep what a turn was given, with its pictures, and go on in the same file."""
    path = os.path.expanduser(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a") as file:
        file.write(json.dumps(given) + "\n")


class CodexBrain:
    """One turn of a thread of `codex app-server`."""

    def __init__(self, turn):
        self.turn, self.thread = turn, turn.thread
        self.resumes = self.thread.id if turn.went_on() else None
        self.given = {
            "content": [self.block(one) for one in turn.input],
            "resumes": self.resumes,
            "pid": os.getpid(),
            "turn": self.thread.turns,
            "thread": self.thread.id,
        }
        self.takes_while_it_writes = None

    @staticmethod
    def block(one):
        """As `ClaudeBrain` logs it."""
        if one["type"] != "image":
            return one
        kind, _, data = one["url"].partition(";base64,")
        if not kind.startswith("data:image/"):
            refuse("the picture is not in the input: " + one["url"][:100])
        return {"type": "image", "source": {"data": data}}

    def prompt(self):
        return self.turn.prompt()

    def starts(self):
        if not self.thread.params.get("ephemeral"):
            keep_session(session_file(self.thread.id), self.given)

    def call(self, name, arguments, while_it_runs=lambda: None):
        if not self.thread.bridge:
            return {"error": f"unknown tool {name}"}
        # Without a person nobody can approve a call.
        if self.thread.bridge.get("default_tools_approval_mode") != "approve":
            return {"error": "user cancelled MCP tool call"}
        self.turn.wrote()
        item = {"type": "mcpToolCall", "server": "sigo", "tool": name}
        self.turn.emit("item/started", item=item)
        while_it_runs()
        answer = call_tool(self.thread.bridge["url"], self.thread.token(), name, arguments)
        self.turn.emit("item/completed", item=item)
        return answer

    def works(self, log, tool, arguments, messages, takes):
        """Calls a tool that runs until `messages` came. Codex takes them with its result (`now`), or when it writes
        already (`later`), and then it cuts off what it wrote."""
        assert takes in ("now", "later")

        def waits():
            log("works", tool=tool)
            while len(self.turn.late) < messages and not self.stopped():
                time.sleep(0.02)

        log("called", tool=tool, arguments=arguments, reply=self.call(tool, arguments, waits))
        self.takes_while_it_writes = log if takes == "later" else None
        if takes == "now":
            self.takes_late(log)

    def takes_late(self, log):
        for text in self.turn.takes_late():
            log("joined", text=text)

    def stopped(self):
        return self.turn.stop.is_set()

    def writes(self, text):
        self.turn.writes(text)
        log, self.takes_while_it_writes = self.takes_while_it_writes, None
        if log:
            self.takes_late(log)

    def calls_foreign(self, tool, ends):
        """Codex reports only what ran. What it refused is no item."""
        self.turn.wrote()
        if ends == "ran":
            item = {"type": tool, "id": str(uuid.uuid4())}
            self.turn.emit("item/started", item=item)
            self.turn.emit("item/completed", item=item)

    def says(self, text):
        self.turn.says(text)

    def runs_command(self):
        """What Codex can only do with a tool that is not of Sigo."""
        self.turn.emit("item/started", item={"type": "commandExecution"})

    def fills(self, tokens, window):
        self.turn.usage = {"last": {"inputTokens": tokens}, "modelContextWindow": window}

    def loses_network(self):
        """As Codex 0.180.0 reports it. It never gives up."""
        kind = {"responseStreamDisconnected": {"httpStatusCode": None}}
        for _ in range(2):
            lost = {"message": "Reconnecting... waiting for network", "codexErrorInfo": kind}
            self.turn.emit("error", error=lost, willRetry=True)

    def fails(self, why, info):
        self.turn.ends("failed", {"message": why, "codexErrorInfo": info})

    def ends(self):
        self.turn.ends()


def session_file(thread):
    return f"~/.codex/sessions/2026/12/30/rollout-2026-12-30T01-02-03-{thread}.jsonl"


def opens_thread(thread):
    holds("thread")
    if thread.resumed and not os.path.exists(os.path.expanduser(session_file(thread.id))):
        return f"no rollout found for thread id {thread.id}"
    with open(os.path.join(BENCH, "codex-threads"), "a") as log:
        log.write(("resumed " if thread.resumed else "new ") + thread.id + "\n")


def holds(what):
    """Codex answers nothing while the test holds it."""
    hold = os.path.join(BENCH, "codex-holds-" + what)
    if os.path.exists(hold):
        open(hold + ".asked", "w").close()
    while os.path.exists(hold):
        time.sleep(0.02)


def play_codex(turn):
    try:
        brain(CodexBrain(turn))
    except SystemExit:
        os._exit(1)


class ClaudeBrain:
    """`claude --print` with stream-json in and out, and the deny rules in the owner's settings."""

    def __init__(self):
        flags = dict(zip(sys.argv, sys.argv[1:]))
        # Claude Code keeps another sign-in for each value of the variable, also for the default folder.
        if os.environ.get("CLAUDE_CONFIG_DIR") == os.path.expanduser("~/.claude"):
            refuse("CLAUDE_CONFIG_DIR names the default folder, so the owner is not signed in")
        if os.environ.get("CLAUDE_CODE_DISABLE_ATTACHMENTS") != "1":
            refuse("Claude Code would send every file that the prompt names with `@path`")
        self.input_format = flags.get("--input-format", "text")
        self.allowed = flags.get("--allowedTools", "").split(",")
        self.resumes = flags.get("--resume")
        self.model = flags.get("--model")
        self.session = self.resumes or str(uuid.uuid4())
        folders = os.path.expanduser("~/.claude/projects/*/")
        if self.resumes and not glob.glob(folders + self.session + ".jsonl"):
            sys.exit("No conversation found with session ID: " + self.session)
        self.turns, self.lines, self.stop = 0, queue.Queue(), None
        self.usage = None
        with open(os.path.join(BENCH, "started"), "a") as log:
            log.write(f"{os.getpid()}\n")
        self.replays, self.leaves = "--replay-user-messages" in sys.argv, False
        threading.Thread(target=self.listen, daemon=True).start()
        self.server, self.tools = None, []
        if "--mcp-config" in flags:
            with open(flags["--mcp-config"]) as file:
                server = json.load(file)["mcpServers"]["sigo"]
            self.server = server["url"], server["headers"]["Authorization"].removeprefix("Bearer ")
            listed = post(*self.server, "tools/list", {})["result"]["tools"]
            self.tools = ["mcp__sigo__" + tool["name"] for tool in listed]
        denied = []
        if flags.get("--setting-sources") != "":
            try:
                with open(os.path.expanduser("~/.claude/settings.json")) as file:
                    denied = json.load(file)["permissions"]["deny"]
            except FileNotFoundError:
                pass
        self.tools = [tool for tool in self.tools if not self.named(tool, denied)]

    def listen(self):
        """An interrupt is confirmed at any time. Like the real one, it ends only a turn that was taken up."""
        for line in sys.stdin:
            if '"control_request"' in line:
                request = json.loads(line)
                assert request["request"] == {"subtype": "interrupt"}
                emit(type="control_response", response={"subtype": "success", "request_id": request["request_id"]})
                if self.stop:
                    self.stop.set()
            else:
                self.lines.put(line)
        self.lines.put(None)

    def stopped(self):
        return self.stop.is_set()

    @staticmethod
    def named(tool, rules):
        return tool in rules or "mcp__sigo" in rules

    def prompt(self):
        """The texts of the next user message on stdin, joined. The log gets its blocks with the pictures. Anything
        else is refused, also a blank text, which the model API does not take."""
        return self.reads(self.lines.get())

    def reads(self, sent):
        if sent is None:
            sys.exit(0)
        if self.input_format != "stream-json":
            refuse("the prompt must come as stream-json, not " + self.input_format)
        try:
            [line, _] = sent.split("\n")
            event = json.loads(line)
            content = event["message"]["content"]
            texts = [block["text"] for block in content if block["type"] == "text"]
            pictures = [block["source"] for block in content if block["type"] == "image"]
            is_user = event["type"] == event["message"]["role"] == "user" and all(text.strip() for text in texts)
            is_user = is_user and len(texts) + len(pictures) == len(content) > 0
            for source in pictures:
                base64.b64decode(source["data"], validate=True)
                is_user = is_user and source["type"] == "base64" and source["media_type"].startswith("image/")
        except (ValueError, KeyError, TypeError):
            is_user = False
        if not is_user:
            refuse("stdin is not one user message with texts and pictures: " + sent[-2000:])
        self.line = event
        if self.stop:
            return "".join(texts)  # It joins the turn that runs.
        self.turns += 1
        resumes = self.resumes if self.turns == 1 else self.session
        self.given = {"content": content, "resumes": resumes, "pid": os.getpid(), "turn": self.turns}
        self.given.update(directory=os.getcwd(), left=os.listdir())
        self.given.update(model=self.model)
        for number, source in enumerate(pictures):
            with open(os.path.join(os.environ["CLAUDE_CODE_TMPDIR"], f"{number}.png"), "wb") as file:
                file.write(base64.b64decode(source["data"]))
        return "".join(texts)

    def starts(self):
        self.denials, self.said, self.stop, self.writing = [], [], threading.Event(), None
        servers = [{"name": "sigo", "status": "connected"}] if self.server else []
        facts = {"mcp_servers": servers, "tools": self.tools + self.offers, "permissionMode": "default"}
        # A folder for each directory it was started in, so a session that goes on has more than one file.
        folder = re.sub("[^A-Za-z0-9]", "-", os.getcwd())
        keep_session(f"~/.claude/projects/{folder}/{self.session}.jsonl", self.given)
        emit(type="system", subtype="init", session_id=self.session, **facts)
        self.replay()

    def replay(self):
        """What the real one sends when it takes a message up."""
        if self.replays:
            emit(**self.line, session_id=self.session, isReplay=True)

    def works(self, log, tool, arguments, messages, takes):
        """Calls a tool that runs until `messages` came. The real one reads them between the result of the tool and the
        next request (`now`). When they come too late for that, they are its next turn (`later`). `never` is a program
        that ends after its answer without a word about them."""
        self.wrote()
        use, name = "toolu_" + uuid.uuid4().hex, "mcp__sigo__" + tool
        block = {"type": "tool_use", "id": use, "name": name}
        start = {"type": "content_block_start", "index": 0, "content_block": block}
        emit(type="stream_event", session_id=self.session, event=start)
        log("works", tool=tool)
        while self.lines.qsize() < messages and not self.stopped():
            time.sleep(0.02)
        log("called", tool=tool, arguments=arguments, reply=self.call(tool, arguments))
        result = {"type": "tool_result", "tool_use_id": use, "content": "done"}
        emit(type="user", session_id=self.session, message={"role": "user", "content": [result]})
        self.leaves = takes == "never"
        while takes == "now" and not self.lines.empty():
            log("joined", text=self.reads(self.lines.get()))
            self.replay()

    def call(self, name, arguments):
        self.wrote()
        tool = "mcp__sigo__" + name
        if tool not in self.tools:
            return {"error": f"No such tool available: {tool}"}
        if not self.named(tool, self.allowed):
            self.denials.append({"tool_name": tool, "tool_use_id": "toolu_1", "tool_input": arguments})
            return {"error": f"Claude requested permissions to use {tool}, but you haven't granted it yet."}
        return call_tool(*self.server, name, arguments)

    def fills(self, tokens, window):
        self.usage = tokens, window

    def streams(self, **event):
        emit(type="stream_event", session_id=self.session, parent_tool_use_id=None, event=event)

    def whole(self, message, *blocks):
        message = {"id": message, "role": "assistant", "content": blocks}
        if self.usage:
            message["usage"] = {"input_tokens": 1, "cache_read_input_tokens": self.usage[0] - 1}
        emit(type="assistant", session_id=self.session, parent_tool_use_id=None, message=message)

    def writes(self, text):
        """More of an answer, as the model streams it. One message, until it calls a tool or says something else."""
        if not self.writing:
            self.writing = {"id": "msg_" + uuid.uuid4().hex, "text": ""}
            self.streams(type="message_start", message={"id": self.writing["id"]})
        self.writing["text"] += text
        self.streams(type="content_block_delta", index=0, delta={"type": "text_delta", "text": text})

    def wrote(self):
        """The ID of the message that was written, which is now whole."""
        written, self.writing = self.writing, None
        if written:
            self.said.append(written["text"])
            self.whole(written["id"], {"type": "text", "text": written["text"]})
        return written["id"] if written else "msg_" + uuid.uuid4().hex

    def calls_foreign(self, tool, ends):
        """A call of a tool that Sigo did not give, and how it ended, as Claude Code 2.1.358 reports it."""
        call = {"type": "tool_use", "id": "toolu_" + uuid.uuid4().hex, "name": tool, "input": {}}
        message = self.wrote()
        self.streams(type="content_block_start", index=1, content_block=call)
        self.whole(message, call)
        refusal = f"<tool_use_error>Error: No such tool available: {tool}</tool_use_error>"
        accepted = {"permission_decision": {"decision": "accept", "source": "config", "reason_type": "rule"}}
        content, meta = {
            "refused": (refusal, {"call_ended": "target_unavailable"}),
            "ran": ("hi", accepted),
            "failed": ("Exit code 1", accepted),
            "refusal without its mark": (refusal, None),
            "untold": (None, None),
        }[ends]
        if content:
            result = {"type": "tool_result", "tool_use_id": call["id"], "content": content, "is_error": ends != "ran"}
            facts = {"tool_result_meta": [{"id": call["id"], **meta}]} if meta else {}
            emit(type="user", session_id=self.session, parent_tool_use_id=None,
                 message={"role": "user", "content": [result]}, **facts)

    def loses_network(self):
        """As Claude Code 2.1.358 reports it. It gives up after 10 tries."""
        for attempt in (1, 2):
            emit(type="system", subtype="api_retry", attempt=attempt, max_retries=10, retry_delay_ms=534,
                 error_status=None, error="unknown", session_id=self.session)

    def fails(self, why, _info):
        sys.exit(why)

    def says(self, text):
        self.wrote()
        self.said.append(text)
        self.whole("msg_" + uuid.uuid4().hex, {"type": "text", "text": text})

    def ends(self):
        was_stopped, self.stop = self.stop.is_set(), None
        if was_stopped:
            emit(type="result", subtype="error_during_execution", is_error=True, session_id=self.session)
            return
        self.wrote()
        facts = {"result": "\n".join(self.said), "permission_denials": self.denials}
        if self.usage:
            # Like the real one: the sum of all requests of the turn.
            facts["usage"] = {"input_tokens": 3, "cache_read_input_tokens": 3 * self.usage[0]}
            facts["modelUsage"] = {"claude": {"contextWindow": self.usage[1]}}
            self.usage = None
        emit(type="result", subtype="success", is_error=False, session_id=self.session, **facts)
        if self.leaves:
            os._exit(1)


def from_prompt(prompt, value):
    """A model copies IDs from what it reads: `{"copy": <pattern>}` is what the last match caught."""
    if not isinstance(value, dict) or set(value) != {"copy"}:
        return value
    found = re.findall(value["copy"], prompt)
    if not found:
        refuse(f"nothing in the prompt matches {value['copy']}: " + prompt[-2000:])
    return found[-1]


def call_tool(url, token, name, arguments):
    return post(url, token, "tools/call", {"name": name, "arguments": arguments})


def post(url, token, method, params):
    url = urllib.parse.urlsplit(url)
    call = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + token}
    connection = http.client.HTTPConnection(url.hostname, url.port, timeout=30)
    connection.request("POST", url.path or "/", json.dumps(call), headers)
    return json.loads(connection.getresponse().read())


VERSIONS = {"claude": f"{CLAUDE_VERSION} (Claude Code)", "codex": "codex 0.99.0"}

# Sigo asks every agent for its version and sign-in when it looks for them. Only the brain is signed in.
if sys.argv[1:] == ["--version"]:
    print(VERSIONS[NAME]) if NAME in VERSIONS else sys.exit(1)
elif sys.argv[1:2] in (["login"], ["auth"]):
    sys.exit(0 if NAME == "codex" else 1)
elif NAME == "claude" and "--no-session-persistence" in sys.argv and "--print" != sys.argv[1]:
    sys.exit(1)  # Chat asks for the commands and limits, and goes on without them.
elif NAME == "claude" and sys.stdin.isatty():
    found = claim("agent", lambda _: True)
    if not found:
        refuse("no script is left")
    Agent(found[0]).run(found[1])
elif NAME == "codex" and sys.argv[1:2] == ["app-server"]:
    codex_app_server.Server(play_codex, opens_thread, lambda: holds("turn")).serve()
elif NAME == "claude" and sys.argv[1:2] == ["--print"]:
    claude = ClaudeBrain()
    while True:
        brain(claude)
else:
    refuse("the test bench plays only an interactive `claude`, `claude --print` and `codex app-server`")
