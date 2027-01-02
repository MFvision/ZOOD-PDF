"""The id of a simulator by the start of its name ("iPhone", "iPhone_18_Pro_Max").

On the newest iOS this Mac has for it, or on the one named after an @
("iPad@27.0"); where that has no such simulator, one is made. iPhone Duo is taken only when it is asked
for: it has an iOS of its own on GitHub's Mac, and "iPhone" would sometimes have
meant it. What was taken is said beside the id, on the error output.
"""
import json
import re
import subprocess
import sys


def pick(devices, kind, wanted=None):
    kind = kind.replace("_", " ")
    found = []
    for runtime, here in devices.items():
        # The Duo's own iOS ends in its model: "iOS-27-2-iPhone19-4".
        version = re.search(r"\.iOS-([0-9]+(?:-[0-9]+)*)(?:-iPhone.*)?$", runtime)
        if not version or (wanted and version[1].replace("-", ".") != wanted):
            continue
        for device in here:
            name = device["name"]
            if name.startswith(kind) and ("Duo" in kind or "Duo" not in name):
                found.append((tuple(int(n) for n in version[1].split("-")), device))
    if not found:
        raise SystemExit(f"this Mac has no simulator called {kind}")
    newest = max(version for version, _ in found)
    return next((version, device) for version, device in found if version == newest)


def simctl(*words):
    return subprocess.run(["xcrun", "simctl", *words], check=True, capture_output=True, text=True).stdout


def runtime_of(devices, wanted):
    """The system called `wanted` ("27.0") that is not the Duo's own."""
    return next((name for name in devices if name.endswith(".iOS-" + wanted.replace(".", "-"))), None)


if __name__ == "__main__":
    kind, _, wanted = sys.argv[1].partition("@")
    devices = json.loads(simctl("list", "devices", "available", "-j"))["devices"]
    try:
        version, device = pick(devices, kind, wanted or None)
    except SystemExit:
        runtime = wanted and runtime_of(devices, wanted)
        if not runtime:
            raise
        _, like = pick(devices, kind)
        made = simctl("create", f"{like['name']} {wanted}", like["deviceTypeIdentifier"], runtime).strip()
        version, device = tuple(wanted.split(".")), {"name": like["name"], "udid": made}
    print(f"{device['name']}, iOS {'.'.join(map(str, version))}", file=sys.stderr)
    print(device["udid"])
