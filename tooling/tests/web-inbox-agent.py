"""An agent for the Web Inbox spec. It reads one command per line from <directory>/<name>.in and appends every byte
typed into its terminal to <directory>/<name>.typed. `ask` draws the permission box of Antigravity, whose options the
Host reads from the screen; the first key that answers it puts the agent back to work. After `chain`, that key draws
another permission box instead, and the agent reports nothing: both questions share one request."""

import base64
import os
import select
import sys
import tty

directory, name = sys.argv[1:3]
commands = os.path.join(directory, name + ".in")
typed = os.path.join(directory, name + ".typed")


def report(state, **fields):
    encoded = {"title": name, **fields}
    text = "".join(f":{key}={base64.b64encode(value.encode()).decode()}" for key, value in encoded.items())
    sys.stdout.write(f"\x1b]7501;state={state}:app=antigravity{text}\x1b\\")
    sys.stdout.flush()


def draw(text):
    sys.stdout.write("\x1b[2J\x1b[H" + text.replace("\n", "\r\n"))
    sys.stdout.flush()


ASK = """Requesting permission for:
   touch probe.txt

Run this command?
> 1. Yes, run command
  2. No, cancel

  \u2191/\u2193 Navigate \u00b7 tab Amend
esc to cancel
"""

tty.setraw(0)
open(typed, "ab").close()
open(commands, "a").close()
source = open(commands)
draw(name)
report("working")
waiting = chained = False
while True:
    ready, _, _ = select.select([0], [], [], 0.05)
    if ready:
        data = os.read(0, 1024)
        if not data:
            break
        with open(typed, "ab") as record:
            record.write(data)
        if chained:
            chained = False
            draw(ASK.replace("probe.txt", "second.txt"))
        elif waiting:
            waiting = False
            draw("working")
            report("working")
    for command in source.read().split():
        waiting = command in ("ask", "chain", "unclear")
        chained = command == "chain"
        if command in ("ask", "chain"):
            draw(ASK)
            report("blocked", msg="Run this command?")
        elif command == "unclear":
            draw("Something only the terminal shows")
            report("blocked", msg="Pick one of these")
        else:
            draw(command)
            report(command)
