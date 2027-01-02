#!/usr/bin/env python3
"""`codex app-server` for tests, with the messages of Codex 0.180.0. One process holds every thread, as the real one does.

`fakes.py` gives each turn to the script of a test. Run as a program of its own, it gives each turn to the program `turn`
beside it: that one gets the prompt on its standard input, `new` or `resumed`, the ID of the thread and `once` or `kept` as arguments, the
bridge in `SIGO_MCP_URL` and `SIGO_MCP_TOKEN`, what stands above the prompt in `SIGO_INSTRUCTIONS`, and writes notifications without the IDs of thread and turn. What comes
during the turn is in the file `late` beside it, and the model takes it up after the next item that ends. When the
program fails, the whole server ends like it.
"""

import json
import os
import subprocess
import sys
import threading
import time
import uuid

ARGUMENTS = [
    ("-c", 'features.code_mode.excluded_tool_namespaces=["functions"]'),
    ("-c", 'features.code_mode.direct_only_tool_namespaces=["mcp__sigo"]'),
    ("-c", "agents.enabled=false"),
    ("-c", "notify=[]"),
    ("--disable", "plugins"),
    ("--disable", "apps"),
    ("--disable", "view_image"),
]


class Turn:
    def __init__(self, server, thread, given):
        self.server, self.thread, self.id, self.input = server, thread, str(uuid.uuid4()), given
        self.late, self.writing = [], None
        self.usage = {"last": {"inputTokens": 1}, "modelContextWindow": None}
        self.stop, self.text = threading.Event(), "".join(one["text"] for one in given if one["type"] == "text")

    def emit(self, method, **params):
        self.server.write(method=method, params={**params, "threadId": self.thread.id, "turnId": self.id})

    def went_on(self):
        return self.thread.resumed or self.thread.turns > 1

    def prompt(self):
        """What is new to the model. A thread begins with the instructions, which stand above every message."""
        instructions = f"<system>\n{self.thread.params['developerInstructions']}\n</system>\n\n"
        return ("" if self.went_on() else instructions) + self.text

    def takes_late(self):
        """The messages that came during the turn, which the model reads now."""
        taken, self.late = self.late, []
        if taken:
            self.writing = None  # It is cut off without a word, and the model writes another one.
        for one in taken:
            item = {"type": "userMessage", "id": str(uuid.uuid4()), "clientId": one["clientUserMessageId"]}
            self.emit("item/started", item={**item, "content": one["input"]})
            self.emit("item/completed", item={**item, "content": one["input"]})
        return ["".join(part["text"] for part in one["input"] if part["type"] == "text") for one in taken]

    def writes(self, text):
        """More of a message, as the model streams it. One message, until `wrote` or until it is cut off."""
        if not self.writing:
            self.writing = {"type": "agentMessage", "id": str(uuid.uuid4()), "text": ""}
            self.emit("item/started", item=self.writing)
        self.writing = {**self.writing, "text": self.writing["text"] + text}
        self.emit("item/agentMessage/delta", itemId=self.writing["id"], delta=text)

    def wrote(self):
        """The message that was written is whole."""
        if self.writing:
            self.emit("item/completed", item=self.writing)
        self.writing = None

    def reconnects(self):
        """The connection to the model breaks, and Codex asks it again."""
        self.writing = None
        lost = {"message": "Reconnecting... 1/5", "codexErrorInfo": {"responseStreamDisconnected": {}}}
        self.emit("error", error=lost, willRetry=True)

    def says(self, text):
        """A whole message at once, as from `send_message_to_user_async`."""
        self.wrote()
        item = {"type": "agentMessage", "id": str(uuid.uuid4()), "text": text}
        self.emit("item/started", item=item)
        self.emit("item/completed", item=item)

    def ends(self, status="completed", error=None):
        status = "interrupted" if self.stop.is_set() else status
        if status == "completed":
            self.wrote()
        self.emit("thread/tokenUsage/updated", tokenUsage=self.usage)
        self.thread.turn = None
        turn = {"id": self.id, "items": [], "status": status, "error": error}
        self.server.write(method="turn/completed", params={"threadId": self.thread.id, "turn": turn})


class Thread:
    def __init__(self, params):
        self.params, self.resumed = params, "threadId" in params
        self.id = params.get("threadId") or str(uuid.uuid4())
        self.turn, self.turns, self.closed = None, 0, False
        self.bridge = params["config"]["mcp_servers"].get("sigo")

    def token(self):
        return self.bridge["http_headers"]["Authorization"].removeprefix("Bearer ")


class Server:
    """`run` plays a turn in a thread of its own, `opens` may refuse a thread with an error, and nothing is answered
    while `holds` runs, which each turn begins with."""

    def __init__(self, run, opens=lambda thread: None, holds=lambda: None):
        self.run, self.opens, self.threads, self.lock = run, opens, {}, threading.Lock()
        self.holds = holds

    def write(self, **message):
        with self.lock:
            sys.stdout.write(json.dumps(message) + "\n")
            sys.stdout.flush()

    def serve(self):
        for line in sys.stdin:
            message = json.loads(line)
            if "id" not in message:
                continue
            answer = getattr(self, message["method"].replace("/", "_"))(message["params"])
            then = None
            if isinstance(answer, tuple):
                answer, then = answer
            key = "error" if isinstance(answer, str) else "result"
            self.write(id=message["id"], **{key: {"code": -32600, "message": answer} if key == "error" else answer})
            if then:
                then()

    def initialize(self, params):
        missing = [one for one in ARGUMENTS if one not in zip(sys.argv, sys.argv[1:])]
        if missing or os.environ.get("CODEX_EXEC_SERVER_URL") != "none":
            sys.exit(f"Codex would give the Bot more than the tools of Sigo: {missing}")
        assert params["capabilities"] == {"experimentalApi": True}
        return {"userAgent": "sigo/0.180.0 (test)"}

    def config_read(self, params):
        return {"config": {"mcp_servers": {"owner": {"command": "false"}}, "model": None, "model_catalog_json": None}}

    def thread_start(self, params):
        thread = Thread(params)
        if params["config"]["mcp_servers"].get("owner") != {"enabled": False}:
            return "a tool server of the owner would start"
        if params["sandbox"] != "read-only" or params["approvalPolicy"] != "never" or params["environments"] != []:
            return "the model could reach files"
        if thread.id in self.threads:
            return "the thread is still open"
        refused = self.opens(thread)
        if refused:
            return refused
        self.threads[thread.id] = thread
        return {"thread": {"id": thread.id}}

    thread_resume = thread_start

    def turn_start(self, params):
        thread = self.threads[params["threadId"]]
        assert params["environments"] == [] and thread.turn is None
        thread.turn = turn = Turn(self, thread, params["input"])
        thread.turns += 1
        self.holds()
        return {"turn": {"id": turn.id}}, lambda: threading.Thread(target=self.run, args=[turn], daemon=True).start()

    def turn_steer(self, params):
        """The model gets the message with the result of the tool that runs."""
        turn = self.threads[params["threadId"]].turn
        if turn is None or turn.id != params["expectedTurnId"]:
            return "no active turn to steer"
        turn.late.append(params)
        return {"turnId": turn.id}

    def turn_interrupt(self, params):
        turn = self.threads[params["threadId"]].turn
        if turn is None or turn.id != params["turnId"]:
            return "no such turn"
        turn.stop.set()
        return {}

    def thread_unsubscribe(self, params):
        """The thread is closed once no turn runs in it."""
        closed = {"method": "thread/closed", "params": {"threadId": params["threadId"]}}
        thread = self.threads.get(params["threadId"])

        def close():
            while thread and thread.turn:
                time.sleep(0.01)
            self.threads.pop(params["threadId"], None)
            self.write(**closed)

        return {"status": "unsubscribed"}, threading.Thread(target=close, daemon=True).start


def run_program(turn):
    """The program `turn` beside this file."""
    thread, env = turn.thread, dict(os.environ)
    env["SIGO_INSTRUCTIONS"] = thread.params["developerInstructions"]
    if thread.bridge:
        env.update(SIGO_MCP_URL=thread.bridge["url"], SIGO_MCP_TOKEN=thread.token())
    program = os.path.join(os.path.dirname(os.path.abspath(__file__)), "turn")
    child = subprocess.Popen(
        [program, "resumed" if turn.went_on() else "new", thread.id, "once" if thread.params["ephemeral"] else "kept"],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    over = threading.Event()

    def stops():
        while not over.is_set():
            if turn.late:
                open(os.path.join(os.path.dirname(program), "late"), "w").close()
            if turn.stop.wait(0.02):
                # Its own programs go with the server. They may hold the pipe until then.
                child.kill()
                turn.ends()
                return

    threading.Thread(target=stops, daemon=True).start()
    child.stdin.write(turn.prompt())
    child.stdin.close()
    for line in child.stdout:
        note = json.loads(line)
        if note["method"] == "turn/completed":
            ended = note["params"]["turn"]
            break
        if note["method"] == "thread/tokenUsage/updated":
            turn.usage = note["params"]["tokenUsage"]
            continue
        turn.emit(note["method"], **note["params"])
        if note["method"] == "item/completed":
            turn.takes_late()
    else:
        ended = {"status": "completed"}
    code = child.wait()
    over.set()
    if turn.stop.is_set():
        return
    if code:
        os._exit(code)
    turn.ends(ended["status"], ended.get("error"))


def keep_file(thread):
    """The session file of the thread, when there is a folder `sessions` beside this file."""
    sessions = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sessions")
    if os.path.isdir(sessions) and not thread.resumed:
        day = os.path.join(sessions, "2026", "12", "30")
        os.makedirs(day, exist_ok=True)
        open(os.path.join(day, f"rollout-2026-12-30T01-02-03-{thread.id}.jsonl"), "w").close()


if __name__ == "__main__":
    if sys.argv[1:] == ["--version"]:
        print("codex-cli 0.180.0")
        sys.exit()
    if sys.argv[1:2] == ["login"]:
        sys.exit()
    if sys.argv[1:2] != ["app-server"]:
        sys.exit("only `codex app-server`")
    Server(run_program, keep_file).serve()
