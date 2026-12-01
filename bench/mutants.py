#!/usr/bin/env python3
# SPDX-License-Identifier: LicenseRef-Proprietary
"""Shard mutation testing across every core on one machine.

`cargo mutants` is the one workload that scales linearly with workers: no model,
no network, perfectly divisible. Shard it before considering a fleet.

    bench/mutants.py --repo ~/app --shards 8
    bench/mutants.py --repo ~/app --in-diff main --shards 4

Each shard runs in its own worktree with its own target directory and its own
output folder, so shards cannot collide. All of them share one sccache, which
is what keeps the shards cheap.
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


def git(repo: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, errors="replace"
    )
    if proc.returncode != 0:
        raise SystemExit(f"git {' '.join(args)}: {proc.stderr.strip()}")
    return proc.stdout.strip()


def count(path: Path) -> int:
    if not path.exists():
        return 0
    return len([line for line in path.read_text().splitlines() if line.strip()])


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--repo", required=True)
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--in-diff", default=None,
                        help="only mutate lines changed since this ref")
    parser.add_argument("--shards", type=int, default=os.cpu_count() or 1)
    parser.add_argument("--list", action="store_true", help="count mutants, run none")
    parser.add_argument("--keep", action="store_true")
    parser.add_argument("extra", nargs="*", help="extra arguments to cargo mutants")
    args = parser.parse_args()

    repo = Path(args.repo).resolve()
    if not (repo / ".git").exists():
        raise SystemExit(f"{repo} is not a git repository")
    if shutil.which("cargo-mutants") is None:
        raise SystemExit("cargo mutants is not installed: cargo install cargo-mutants")

    root = Path(tempfile.mkdtemp(prefix="loom-mutants-"))
    head = git(repo, "rev-parse", args.head)
    print(f"{args.shards} shards of {head[:12]} in {root}")

    env = dict(os.environ)
    if shutil.which("sccache"):
        env.setdefault("RUSTC_WRAPPER", "sccache")
    env["CARGO_INCREMENTAL"] = "0"

    # cargo mutants wants a diff file, not a ref, and shards are 0-based here.
    diff = None
    if args.in_diff:
        diff = root / "changes.diff"
        text = subprocess.run(
            ["git", "-C", str(repo), "diff", f"{args.in_diff}...{head}"],
            capture_output=True, text=True, errors="replace",
        ).stdout
        diff.write_text(text)
        if not text.strip():
            raise SystemExit(f"no diff between {args.in_diff} and {args.head}")

    started = time.monotonic()
    procs: list[tuple[int, subprocess.Popen, Path]] = []

    for index in range(args.shards):
        tree = root / f"s{index}"
        out = root / f"out{index}"
        git(repo, "worktree", "add", "--detach", str(tree), head)
        shard_env = dict(env)
        shard_env["CARGO_TARGET_DIR"] = str(root / f"target{index}")

        command = [
            "cargo", "mutants",
            "--shard", f"{index}/{args.shards}",
            "--output", str(out),
            "--no-times",
        ]
        if diff is not None:
            command += ["--in-diff", str(diff)]
        if args.list:
            command += ["--list"]
        command += args.extra

        log = open(root / f"s{index}.log", "w")
        proc = subprocess.Popen(
            command, cwd=str(tree), env=shard_env, stdout=log, stderr=subprocess.STDOUT
        )
        procs.append((index, proc, out))

    failed = 0
    for index, proc, out in procs:
        proc.wait()
        # The exit code varies by version for "found survivors", which is a
        # result and not a failure. Outcomes on disk are the reliable signal.
        report = out / "mutants.out"
        if not (report / "outcomes.json").exists():
            failed += 1
            print(f"  shard {index}: exited {proc.returncode}, no outcomes (see {root}/s{index}.log)")
            continue
        print(
            f"  shard {index}: caught {count(report / 'caught.txt')}"
            f"  missed {count(report / 'missed.txt')}"
            f"  timeout {count(report / 'timeout.txt')}"
            f"  unviable {count(report / 'unviable.txt')}"
        )

    elapsed = time.monotonic() - started
    totals = {
        key: sum(count(out / "mutants.out" / f"{key}.txt") for _, _, out in procs)
        for key in ("caught", "missed", "timeout", "unviable")
    }
    print(
        f"\n{elapsed:.0f}s wall, {len(procs)} shards"
        f"  caught {totals['caught']}  missed {totals['missed']}"
        f"  timeout {totals['timeout']}  unviable {totals['unviable']}"
    )
    if totals["missed"]:
        print("survivors are the finding: file them as work, do not chase them mid-change")

    if args.keep:
        print(f"kept: {root}", file=sys.stderr)
    else:
        for index in range(args.shards):
            subprocess.run(
                ["git", "-C", str(repo), "worktree", "remove", "--force", str(root / f"s{index}")],
                capture_output=True,
            )
        subprocess.run(["git", "-C", str(repo), "worktree", "prune"], capture_output=True)
        shutil.rmtree(root, ignore_errors=True)

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
