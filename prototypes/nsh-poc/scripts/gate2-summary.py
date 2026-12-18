#!/usr/bin/env python3
"""PROTOTYPE (SIGO-1041): summarize gate2.sh output directories into a Markdown table + JSON."""
import json, re, statistics, sys
from pathlib import Path

out = Path(sys.argv[1])
rows = []
for log in sorted(out.glob("p*-*.log")):
    tag = log.stem
    text = log.read_text(errors="replace")
    part = text.split("=== sample start", 1)[-1].split("=== sample end", 1)[0]
    fps = []
    for m in re.finditer(r"nsh::fps fps (\d+)/(\d+) frame ([\d./]+) gap ([\d./]+) over (\d+)%.*? cpu (\d+)% gpu (\d+)% mem ([\d.]+) MB", part):
        f = [float(x) for x in m.group(3).split("/")]
        g = [float(x) for x in m.group(4).split("/")]
        fps.append(dict(fps=int(m.group(1)), frame_p95=f[2], frame_max=f[3], gap_p95=g[2], gap_max=g[3], over=int(m.group(5)), cpu=int(m.group(6)), gpu=int(m.group(7)), mem=float(m.group(8))))
    stats = [json.loads(m.group(1)) for m in re.finditer(r"\] \d+ stats (\{.*\})", part)]
    rt = [s["renderThread"] for s in stats if s.get("renderThread", {}).get("frames")]
    # Round 2 (sigo.pane): per-pane frame wall time acquire -> present, and its drawable-acquire part.
    pr = [s["present"] for s in stats if s.get("present", {}).get("n")]
    aq = [s["acquire"] for s in stats if s.get("acquire", {}).get("n")]
    panes = [v for s in stats for k, v in s.items() if k.startswith("pane-")]
    thr = (out / f"{tag}.threads").read_text().split("t ")[1:]
    main_cpu, proc_cpu, loads = [], [], []
    lb = re.search(r"=== load before ([\d.]+)", text)
    for block in thr:
        lines = block.strip().splitlines()
        lm = re.search(r"load ([\d.]+)", lines[0]) if lines else None
        if lm:
            loads.append(float(lm.group(1)))
        # line 0: timestamp, 1: header, 2: process/main thread row, last: "pcpu rss"
        if len(lines) >= 3:
            main_cpu.append(float(lines[2].split()[3]))
            proc_cpu.append(float(lines[-1].split()[0]))
    med = lambda xs: round(statistics.median(xs), 2) if xs else None
    mx = lambda xs: round(max(xs), 2) if xs else None
    rows.append(dict(
        scenario=tag,
        nsh_fps_median=med([x["fps"] for x in fps]),
        nsh_frame_p95_ms_max=mx([x["frame_p95"] for x in fps]),
        nsh_gap_p95_ms_max=mx([x["gap_p95"] for x in fps]),
        nsh_over_pct_max=mx([x["over"] for x in fps]),
        render_thread_frame_p95_ms_max=mx([r["frameP95us"] / 1000 for r in rt]),
        render_thread_frame_p99_ms_max=mx([r["frameP99us"] / 1000 for r in rt]),
        render_thread_frame_max_ms=mx([r["frameMaxus"] / 1000 for r in rt]),
        present_p95_ms_max=mx([r["p95us"] / 1000 for r in pr]),
        present_p99_ms_max=mx([r["p99us"] / 1000 for r in pr]),
        acquire_p95_ms_max=mx([r["p95us"] / 1000 for r in aq]),
        pane_fps_median=med([p["fps"] for p in panes]),
        pane_gap_p95_ms_max=mx([p["gapP95us"] / 1000 for p in panes]),
        main_thread_cpu_pct_mean=med(main_cpu), main_thread_cpu_pct_max=mx(main_cpu),
        process_cpu_pct_median=med(proc_cpu),
        mem_mb_median=med([x["mem"] for x in fps]),
        load_before=float(lb.group(1)) if lb else None,
        load_during_max=mx(loads), load_during_median=med(loads),
        noisy=bool(loads) and (max(loads) > 4 or (lb is not None and float(lb.group(1)) > 4)),
        samples=dict(fps_lines=len(fps), stats_windows=len(stats), thread_samples=len(main_cpu)),
    ))
(out / "summary.json").write_text(json.dumps(rows, indent=2))
cols = ["scenario", "load_before", "load_during_median", "load_during_max", "noisy", "nsh_fps_median", "nsh_frame_p95_ms_max", "render_thread_frame_p95_ms_max", "render_thread_frame_max_ms", "present_p95_ms_max", "present_p99_ms_max", "acquire_p95_ms_max", "pane_fps_median", "pane_gap_p95_ms_max", "main_thread_cpu_pct_mean", "main_thread_cpu_pct_max", "process_cpu_pct_median", "mem_mb_median"]
print("| " + " | ".join(cols) + " |")
print("|" + "---|" * len(cols))
for r in rows:
    print("| " + " | ".join(str(r[c]) for c in cols) + " |")
