#!/usr/bin/env python3
"""How long an iPad takes to start, in a Release build, with and without the
line that ended bug P34 (`Main` in App/PDFEditorApp.swift sets AG_ASYNC_LAYOUTS).

    python3 scripts/ios/measure-start.py <simulator id> <app with it> <app without it>

Each is installed, started once to warm up, then started seven times by turns.
For twelve seconds the processor time of the app is read ten times a second:
"quiet" is when it last used more than a fifth of a processor, "computed" is all
it used. A start that never goes quiet is the old fault.
"""
import re
import statistics
import subprocess
import sys
import time

APP = "app.warraq.ios"
TIMES, SECONDS, STEP = 7, 12.0, 0.1
ARGUMENTS = ["-AppleLanguages", "(ar)", "-AppleLocale", "ar_SA", "-language", "ar", "-theme", "zood", "-onboardingSeen", "YES"]


def simctl(*words):
    return subprocess.run(["xcrun", "simctl", *words], capture_output=True, text=True, check=True).stdout


def processor(pid):
    said = subprocess.run(["ps", "-o", "cputime=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    if not said:
        return None
    total = 0.0
    for part in said.replace("-", ":").split(":"):
        total = total * 60 + float(part)
    return total


def start(device):
    subprocess.run(["xcrun", "simctl", "terminate", device, APP], capture_output=True)
    time.sleep(2)
    begun = time.monotonic()
    pid = int(re.search(r": (\d+)", simctl("launch", device, APP, *ARGUMENTS)).group(1))
    quiet, used, at = 0.0, 0.0, begun
    while time.monotonic() - begun < SECONDS:
        time.sleep(STEP)
        now, total = time.monotonic(), processor(pid)
        if total is None:
            raise SystemExit("the app ended by itself")
        if total - used > 0.2 * (now - at):
            quiet = now - begun
        used, at = total, now
    return quiet, used


def main():
    device, *apps = sys.argv[1:]
    found = {name: [] for name in ("with", "without")}
    for turn in range(TIMES + 1):
        for name, app in zip(found, apps):
            simctl("install", device, app)
            start(device) if turn == 0 else None
            quiet, used = start(device)
            if turn:
                found[name].append((quiet, used))
                print(f"START {name}: quiet after {quiet:.1f} s, computed {used:.2f} s", flush=True)
    for name, all_of_them in found.items():
        quiet, used = zip(*all_of_them)
        print(f"START {name}, middle of {TIMES}: quiet after {statistics.median(quiet):.1f} s "
              f"({min(quiet):.1f} to {max(quiet):.1f}), computed {statistics.median(used):.2f} s ({min(used):.2f} to {max(used):.2f})")


if __name__ == "__main__":
    main()
