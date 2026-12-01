#!/usr/bin/env python3
# SPDX-License-Identifier: LicenseRef-Proprietary
"""Measure what verifying one tree actually costs, decomposed.

This is the number that decides whether a fleet is needed at all. Run it on
three real trees before buying a machine.

    bench/measure.py --repo ~/app --head job/some-branch --per-hour 13
    bench/measure.py --repo ~/app --head HEAD --cold --mutants --base main

Phases, in the order a worker runs them:

    prepare      create a worktree at the tree under test
    build        the first build with this target directory
    build.noop   the same build again (what a cache hit should look like)
    build.edit   touch one source file and build (an agent's real iteration)
    test         the test suite, no early exit
    mutants      mutation testing, in diff, if asked for

The interesting numbers are `build.edit` and `mutants`. If `mutants` is more
than a small share, mutation testing does not belong in the per-tree path and
the fleet's job is sharding it, not many workers building.

Stdlib only. No repository is modified: everything happens in a worktree under
a temporary directory.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def clock() -> float:
    return time.monotonic()


def run(cmd: list[str], cwd: Path, env: dict[str, str]) -> tuple[int, float, str]:
    start = clock()
    proc = subprocess.run(
        cmd, cwd=str(cwd), env=env, capture_output=True, text=True, errors="replace"
    )
    return proc.returncode, clock() - start, (proc.stdout or "") + (proc.stderr or "")


def git(repo: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, errors="replace"
    )
    if proc.returncode != 0:
        raise SystemExit(f"git {' '.join(args)}: {proc.stderr.strip()}")
    return proc.stdout.strip()


def have(program: str) -> bool:
    return shutil.which(program) is not None


def environment(target: Path) -> dict[str, str]:
    env = dict(os.environ)
    env["CARGO_TARGET_DIR"] = str(target)
    env["CARGO_INCREMENTAL"] = env.get("CARGO_INCREMENTAL", "0")
    if have("sccache") and "RUSTC_WRAPPER" not in env:
        env["RUSTC_WRAPPER"] = "sccache"
    return env


def check_commands(work: Path, checks: str) -> list[str]:
    path = work / checks
    if not path.exists():
        return []
    lines = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            lines.append(line)
    return lines


def newest_source(work: Path) -> Path | None:
    best: tuple[float, Path] | None = None
    for path in work.rglob("*.rs"):
        if "target" in path.parts or ".git" in path.parts:
            continue
        stamp = path.stat().st_mtime
        if best is None or stamp > best[0]:
            best = (stamp, path)
    return best[1] if best else None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", required=True, help="the repository to measure")
    parser.add_argument("--head", default="HEAD", help="the tree under test (branch, commit, HEAD)")
    parser.add_argument("--base", default="main", help="for --mutants --in-diff")
    parser.add_argument("--checks", default=".loom/checks", help="a checks file to run instead of cargo test")
    parser.add_argument("--target", default=None, help="a reusable CARGO_TARGET_DIR (warm if it exists)")
    parser.add_argument("--cold", action="store_true", help="wipe the target directory first")
    parser.add_argument("--mutants", action="store_true", help="also time mutation testing in diff")
    parser.add_argument("--per-hour", type=float, default=13.0, help="arrival rate, trees per hour")
    parser.add_argument("--hours", type=float, default=8.0, help="productive hours per day")
    parser.add_argument("--json", action="store_true", help="emit JSON instead of a table")
    parser.add_argument("--keep", action="store_true", help="keep the worktree and target")
    args = parser.parse_args()

    repo = Path(args.repo).resolve()
    if not (repo / ".git").exists():
        raise SystemExit(f"{repo} is not a git repository")

    root = Path(tempfile.mkdtemp(prefix="loom-measure-"))
    work = root / "tree"
    target = Path(args.target).resolve() if args.target else root / "target"
    target.mkdir(parents=True, exist_ok=True)
    if args.cold and target.exists():
        shutil.rmtree(target)
        target.mkdir(parents=True)

    env = environment(target)
    phases: list[tuple[str, float, str]] = []
    notes: list[str] = []

    def record(name: str, code: int, seconds: float, output: str) -> None:
        first = " ".join(output.strip().splitlines()[:1])[:100]
        phases.append((name, seconds, first if code else "ok"))
        if code:
            notes.append(f"{name} exited {code}")

    git(repo, "worktree", "add", "--detach", str(work), args.head)

    try:
        start = clock()
        record("prepare", 0, clock() - start, "")

        code, seconds, output = run(
            ["cargo", "build", "--workspace", "--all-targets"], work, env
        )
        record("build", code, seconds, output)

        code, seconds, output = run(
            ["cargo", "build", "--workspace", "--all-targets"], work, env
        )
        record("build.noop", code, seconds, output)

        source = newest_source(work)
        if source is not None:
            source.touch()
            code, seconds, output = run(
                ["cargo", "build", "--workspace", "--all-targets"], work, env
            )
            record("build.edit", code, seconds, output)

        commands = check_commands(work, args.checks)
        if commands:
            for command in commands:
                code, seconds, output = run(["sh", "-c", command], work, env)
                record(f"checks: {command}", code, seconds, output)
        elif have("cargo-nextest"):
            code, seconds, output = run(
                ["cargo", "nextest", "run", "--workspace", "--no-fail-fast"], work, env
            )
            record("test", code, seconds, output)
        else:
            code, seconds, output = run(
                ["cargo", "test", "--workspace", "--no-fail-fast"], work, env
            )
            record("test", code, seconds, output)

        if args.mutants:
            code, seconds, output = run(
                [
                    "cargo",
                    "mutants",
                    "--in-diff",
                    f"{args.base}...{args.head}",
                    "--no-times",
                ],
                work,
                env,
            )
            record("mutants", code, seconds, output)

    finally:
        if not args.keep:
            subprocess.run(["git", "-C", str(repo), "worktree", "remove", "--force", str(work)],
                           capture_output=True)
            subprocess.run(["git", "-C", str(repo), "worktree", "prune"], capture_output=True)
            shutil.rmtree(root, ignore_errors=True)
        else:
            print(f"kept: {root}", file=sys.stderr)

    total = sum(seconds for _, seconds, _ in phases)
    cores = os.cpu_count() or 1

    # Little's law, in the useful direction: how many trees can be in flight
    # before the queue is the thing that throttles you.
    service_minutes = total / 60.0
    in_flight = service_minutes * args.per_hour / 60.0
    slots = int(in_flight) + (1 if in_flight > int(in_flight) else 0)
    slots = max(slots, 1)
    trees_a_day = args.per_hour * args.hours

    report = {
        "repo": str(repo),
        "head": git(repo, "rev-parse", args.head),
        "cores": cores,
        "cold": args.cold,
        "total_seconds": round(total, 2),
        "phases": [
            {"phase": name, "seconds": round(seconds, 2), "share": round(100 * seconds / total, 1) if total else 0.0, "detail": detail}
            for name, seconds, detail in phases
        ],
        "projection": {
            "arrivals_per_hour": args.per_hour,
            "hours_per_day": args.hours,
            "trees_per_day": round(trees_a_day, 1),
            "concurrency_needed": slots,
            "cpu_hours_per_day": round(total * trees_a_day / 3600, 2),
            "cpu_utilisation_of_this_machine": round(
                100 * (total * trees_a_day) / 3600 / (cores * args.hours), 1
            ),
        },
        "notes": notes,
    }

    if args.json:
        print(json.dumps(report, indent=2))
        return 0

    print(f"\ntree {report['head'][:12]}  ({total:.1f}s total, {cores} cores)\n")
    print(f"{'phase':<26} {'seconds':>8} {'share':>7}  detail")
    print("-" * 72)
    for phase in report["phases"]:
        print(f"{phase['phase']:<26} {phase['seconds']:>8.2f} {phase['share']:>6.1f}%  {phase['detail']}")

    p = report["projection"]
    print()
    print(f"at {p['arrivals_per_hour']:g} trees/hour over {p['hours_per_day']:g}h:"
          f"  {p['trees_per_day']:.0f} trees/day, {p['cpu_hours_per_day']:.1f} CPU-hours/day")
    print(f"concurrency needed to keep the queue empty: {p['concurrency_needed']} slots")
    print(f"that is {p['cpu_utilisation_of_this_machine']:.0f}% of this machine's cores"
          f" over those hours")
    if notes:
        print(f"\nnon-zero: {', '.join(notes)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
