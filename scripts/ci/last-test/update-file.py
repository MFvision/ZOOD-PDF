#!/usr/bin/env python3
"""What the apps read to update themselves, checked before anyone is offered it.

    update-file.py <version> <tauri.conf.json> <folder with the pre-release's files>

The pre-release's latest.json has to name this version, and for Windows and
the Mac a file that can be had at its address, is byte for byte the one of the
pre-release, and carries the signature every installed ZOOD asks for: the
public key is the one built into the app that is tested. Needs `cryptography`.
Nothing is published, and the channel people's apps read is not touched."""
import base64
import hashlib
import json
import pathlib
import sys
import urllib.request

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

version, conf, folder = sys.argv[1], sys.argv[2], pathlib.Path(sys.argv[3])
pair = base64.b64decode(json.load(open(conf))["plugins"]["updater"]["pubkey"]).decode().strip().splitlines()[1]
pair = base64.b64decode(pair)
key_id, key = pair[2:10], Ed25519PublicKey.from_public_bytes(pair[10:])
latest = json.loads((folder / "latest.json").read_text("utf-8"))
if latest["version"] != version:
    sys.exit(f"latest.json says {latest['version']}, not {version}")
for wanted in ("windows-x86_64", "darwin-aarch64"):
    if wanted not in latest["platforms"]:
        sys.exit(f"latest.json has nothing for {wanted}")
for platform, entry in latest["platforms"].items():
    name = entry["url"].rsplit("/", 1)[1]
    data = urllib.request.urlopen(entry["url"]).read()
    if data != (folder / name).read_bytes():
        sys.exit(f"{platform}: the file at {entry['url']} is not the pre-release's {name}")
    lines = base64.b64decode(entry["signature"]).decode().splitlines()
    signed = base64.b64decode(lines[1])
    if signed[:2] != b"ED" or signed[2:10] != key_id:
        sys.exit(f"{platform}: signed with another key")
    key.verify(signed[10:], hashlib.blake2b(data, digest_size=64).digest())
    key.verify(base64.b64decode(lines[3]), signed[10:] + lines[2][len("trusted comment: "):].encode())
    print(f"update file, {platform}: {name}, sha256 {hashlib.sha256(data).hexdigest()}, signature right")
