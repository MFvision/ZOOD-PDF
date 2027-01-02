"""The id of a simulator by the start of its name ("iPhone", "iPhone_18_Pro_Max").

On the newest iOS this Mac has for it. iPhone Duo is taken only when it is asked
for: it has an iOS of its own on GitHub's Mac, and "iPhone" would sometimes have
meant it. What was taken is said beside the id, on the error output.
"""
import json
import re
import subprocess
import sys


def pick(devices, kind):
    kind = kind.replace("_", " ")
    found = []
    for runtime, here in devices.items():
        # The Duo's own iOS ends in its model: "iOS-27-2-iPhone19-4".
        version = re.search(r"\.iOS-([0-9]+(?:-[0-9]+)*)(?:-iPhone.*)?$", runtime)
        if not version:
            continue
        for device in here:
            name = device["name"]
            if name.startswith(kind) and ("Duo" in kind or "Duo" not in name):
                found.append((tuple(int(n) for n in version[1].split("-")), device))
    if not found:
        raise SystemExit(f"this Mac has no simulator called {kind}")
    newest = max(version for version, _ in found)
    return next((version, device) for version, device in found if version == newest)


if __name__ == "__main__":
    listed = subprocess.run(["xcrun", "simctl", "list", "devices", "available", "-j"], check=True, capture_output=True)
    version, device = pick(json.loads(listed.stdout)["devices"], sys.argv[1])
    print(f"{device['name']}, iOS {'.'.join(map(str, version))}", file=sys.stderr)
    print(device["udid"])
