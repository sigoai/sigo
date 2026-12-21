"""Locate divider changes and the fixture's magenta prompt in captured window pixels."""

import argparse
import json
import math
import statistics
from pathlib import Path

from PIL import Image


def signature(image, axis, sidebar):
    width, height = image.size
    pixel = image.load()
    if axis == "right":
        center = (width + sidebar) // 2
        return [
            statistics.median(sum(pixel[x, y]) for y in range(200, 651, 50))
            for x in range(center - 30, center + 30)
        ]
    center = (height + 44) // 2
    return [
        statistics.median(sum(pixel[x, y]) for x in range(480, 831, 50))
        for y in range(center - 30, center + 30)
    ]


def has_prompt(image, axis, sidebar):
    width, height = image.size
    if axis == "right":
        center = (width + sidebar) // 2
        crop = (center - 25, 65, center + 190, 160)
    else:
        center = (height + 44) // 2
        crop = (sidebar - 12, center + 12, sidebar + 190, center + 125)
    return sum(
        red > 75 and blue > 85 and red > green + 15 and blue > green + 22
        for red, green, blue in image.crop(crop).get_flattened_data()
    ) >= 12


def distance(left, right):
    return max(abs(a - b) for a, b in zip(left, right))


def trial_frames(root, row, sidebar):
    result = {
        "baseline": None, "layout": None, "prompt": None, "collapse": None,
        "frames": 0, "first_complete": None, "last_complete": None, "unreadable": [],
    }
    folder = root / "frames" / str(row["n"])
    manifest = folder / "manifest.json"
    if not manifest.exists() or "split" not in row:
        return result
    split = row["split"]
    collapse = row.get("collapse", math.inf)
    frames = json.loads(manifest.read_text())["frames"]
    result["frames"] = len(frames)
    if not frames:
        return result
    result["first_complete"] = frames[0]["display_time"]
    result["last_complete"] = frames[-1]["display_time"]
    before = [frame for frame in frames if frame["display_time"] < split]
    if not before:
        return result
    baseline = before[-1]
    pre = None
    previous = None
    for frame in [baseline] + [frame for frame in frames if frame["display_time"] >= split]:
        at = frame["display_time"]
        evidence = {
            "display_time": at,
            "pts": frame["pts"],
            "file": str(folder.relative_to(root) / frame["file"]),
            "gap_ms": round(1000 * (at - previous), 3) if previous is not None else None,
        }
        previous = at
        if at >= collapse and result["collapse"] is not None:
            break
        if split <= at < collapse and result["layout"] is not None and result["prompt"] is not None:
            continue
        if "pane_pixels" in frame:
            evidence["frame_index"] = frame["index"]
            evidence["file"] = str(manifest.relative_to(root))
            sample = frame["pane_pixels"].get("signature")
            if sample is None:
                result["unreadable"].append(evidence["frame_index"])
                if at < split:
                    break
                continue
            prompt = frame["pane_pixels"]["prompt_pixels"] >= 12
        else:
            try:
                with Image.open(folder / frame["file"]) as png:
                    image = png.convert("RGB")
            except OSError:
                result["unreadable"].append(evidence["file"])
                if at < split:
                    break
                continue
            sample = signature(image, row["axis"], sidebar)
            prompt = has_prompt(image, row["axis"], sidebar) if at >= split else False
        if at < split:
            pre = sample
            result["baseline"] = evidence
            continue
        divider = distance(pre, sample) >= 20
        if at < collapse:
            if divider and result["layout"] is None:
                result["layout"] = evidence
            if result["prompt"] is None and prompt:
                result["prompt"] = evidence
        elif result["layout"] is not None and not divider:
            result["collapse"] = evidence
    return result


def elapsed(frame, origin):
    if frame is None or origin is None:
        return None
    return round(1000 * (frame["display_time"] - origin), 3)


def lower_bound(frame, origin):
    upper = elapsed(frame, origin)
    if upper is None or frame["gap_ms"] is None:
        return None
    return round(max(0, upper - frame["gap_ms"]), 3)


def distribution(values):
    """Rank misses as infinity so missing observations cannot improve a tail estimate."""
    observed = sorted(value for value in values if value is not None)
    rank = math.ceil(len(values) * 0.95)
    return {
        "n": len(values),
        "hits": len(observed),
        "misses": len(values) - len(observed),
        "p50_observed_ms": statistics.median(observed) if observed else None,
        "p95_ms": observed[rank - 1] if 0 < rank <= len(observed) else None,
        "max_observed_ms": observed[-1] if observed else None,
    }


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("output", type=Path)
    options = args.parse_args()
    root = options.output
    configuration = json.loads((root / "configuration.json").read_text())
    sidebar = 270 if configuration["product"] == "sigo" else 260
    with (root / "trials.jsonl").open() as source:
        trials = [json.loads(line) for line in source]
    summary = {
        "layout_right": [],
        "layout_down": [],
        "prompt_right": [],
        "prompt_down": [],
        "close": [],
        "exit": [],
    }
    for row in trials:
        result = trial_frames(root, row, sidebar)
        row["pixels"] = result
        row["layout_ms"] = elapsed(result["layout"], row.get("split"))
        row["prompt_ms"] = elapsed(result["prompt"], row.get("split"))
        row["collapse_ms"] = elapsed(result["collapse"], row.get("collapse"))
        row["layout_lower_bound_ms"] = lower_bound(result["layout"], row.get("split"))
        row["prompt_lower_bound_ms"] = lower_bound(result["prompt"], row.get("split"))
        pid = (row.get("terminal") or {}).get("pid")
        proof = {line.split("\t")[0] for line in row["shellProof"]} if pid else set()
        if row.get("clock") and row.get("split"):
            clock = row["clock"]
            clock_offset = clock["wallMs"] - 500 * (clock["hostBefore"] + clock["hostAfter"])
            row["shell_host_ms_from_split"] = {
                fields[0]: round(1000 * (float(fields[2]) - row["split"]) - clock_offset, 3)
                for fields in (line.split("\t") for line in row["shellProof"])
            }
        row["core_ms_from_split"] = {
            field: round(1000 * (event["at"] - row["split"]), 3)
            for field in ("terminal", "sharedLayout")
            if (event := row.get(field))
        }
        if "ready" in row:
            row["controlled_ms"] = round(1000 * (row["ready"] - row["split"]), 3)
        row["pty"] = {
            "original_preserved": row["anchorBefore"]["pid"] == row["anchorAfter"]["pid"]
            and row["anchorBefore"]["keys"] == row["anchorAfter"]["keys"],
            "shell_initialized": "line-init" in proof,
            "input_accepted": "input" in proof,
            "successful_exit": "exit" in proof and row.get("finished", {}).get("code") == 0,
        }
        if row["warmup"]:
            continue
        summary[f"layout_{row['axis']}"].append(row["layout_ms"])
        summary[f"prompt_{row['axis']}"].append(row["prompt_ms"])
        verified_collapse = row["action"] == "close" or row["pty"]["successful_exit"]
        summary[row["action"]].append(row["collapse_ms"] if verified_collapse else None)
    expected_per_metric = configuration["countPerAxis"] * 2
    for values in summary.values():
        values.extend([None] * (expected_per_metric - len(values)))
    distributions = {name: distribution(values) for name, values in summary.items()}
    result = {
        "display_ms": configuration["cadence"]["actual_ms"],
        "expected_trials": configuration["countPerAxis"] * 4,
        "recorded_trials": sum(not trial["warmup"] for trial in trials),
        "statistics": distributions,
        "trials": trials,
    }
    (root / "analysis.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(distributions, indent=2))


if __name__ == "__main__":
    main()
