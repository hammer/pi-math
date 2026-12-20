"""Fetch the public, pinned Pochi DFlash draft into a new directory only."""
import argparse
import json
import os
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from stage import validate, verify

BASE = ("https://huggingface.co/fieldsmodelorg/FM-Pochi-32B-ProofPilot/resolve/"
        "87707b8030800b1e531b78c9823cb80a63d66e5e/dflash-32b-draft-v2test-phaseL/")


def fetch(directory, entries):
    if directory.exists() or directory.is_symlink():
        raise FileExistsError("Choose a new directory for the draft")
    with tempfile.TemporaryDirectory(prefix=".draft-", dir=directory.parent) as tmp:
        staged = Path(tmp) / "draft"
        staged.mkdir(mode=0o700)

        def download(name):
            path = staged / name
            subprocess.run(["curl", "-q", "--proto", "=https", "--proto-redir", "=https", "-fsSL",
                            "--retry", "2", "--connect-timeout", "15", "--max-time", "600", "--max-filesize", str(entries[name]["bytes"]),
                            "--output", str(path), BASE + name], check=True)
            verify(path, entries[name])

        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(download, validate(entries)))
        staged.rename(directory)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--live", action="store_true", help="Download and verify the files")
    args = parser.parse_args()
    manifest = validate(json.loads(Path(__file__).with_name("draft-manifest.json").read_text()))
    if args.live:
        os.umask(0o077)
        fetch(args.directory, manifest)
        print("Draft verified")
    else:
        print(f"Dry run. Use --live to download {len(manifest)} files ({sum(v['bytes'] for v in manifest.values())} bytes).")
