"""An isolated terminal that can animate its title without touching the screen."""

import itertools
import sys
import time
from pathlib import Path

index = int(sys.argv[1])
root = Path(sys.argv[2])
frames = (0x0B, 0x19, 0x39, 0x38, 0x3C, 0x34, 0x26, 0x27, 0x07, 0x0F)
working = False
print("\033]7501;state=idle:app=codex\033\\", end="", flush=True)
if index > 4:
    time.sleep(300)
    sys.exit()

for step, frame in enumerate(itertools.cycle(frames)):
    if step >= 3000:
        break
    if not working and (root / "working").exists():
        if index == 4:
            print("\033]7501;state=blocked:kind=question:app=codex\033\\", end="", flush=True)
            time.sleep(300)
            sys.exit()
        print("\033]7501;state=working:app=codex\033\\", end="", flush=True)
        working = True
    if working and (root / "titles").exists():
        print(f"\033]0;{chr(0x2800 + frame)} Task {index}\007", end="")
        if (root / "output").exists():
            print(f"Checking package {step}")
        sys.stdout.flush()
    time.sleep(0.1)
