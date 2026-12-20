"""Stage the pinned public SFT export once and verify the flat checkpoint in parallel."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import time

MODEL = "open-athena/Marin-Mochi-535B-A23B"
REVISION = "56a34f1be354b99738e414dfdbbb962e1998a545"
FILES = json.loads(Path(__file__).with_name("weights-manifest.json").read_text())


def check_layout(directory, entries):
    names = {p.name for p in directory.iterdir()}
    metadata = directory / ".cache"
    if metadata.is_dir() and not metadata.is_symlink():
        names.discard(".cache")  # HF local-dir download bookkeeping
    if names != entries.keys():
        raise ValueError("Use a directory containing exactly the pinned Mochi files")

    for name, entry in entries.items():
        path = directory / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size != entry["bytes"]:
            raise ValueError(f"Invalid checkpoint file: {name}")


def verify(directory, workers, entries=FILES):
    started = time.monotonic()
    check_layout(directory, entries)

    def check(name):
        with (directory / name).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != entries[name]["sha256"]:
                raise ValueError(f"SHA-256 mismatch: {name}")

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(check, entries))
    seconds = time.monotonic() - started
    size = sum(e["bytes"] for e in entries.values())
    return {"files": len(entries), "bytes": size, "seconds": round(seconds, 2),
            "GiB_per_second": round(size / (1 << 30) / seconds, 2)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--workers", type=int, default=14, choices=range(1, 33))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--download", action="store_true", help="Download about 1 TB, then verify")
    mode.add_argument("--verify", action="store_true", help="Read and hash all staged files")
    args = parser.parse_args()
    if args.download:
        from huggingface_hub import snapshot_download
        snapshot_download(repo_id=MODEL, revision=REVISION, local_dir=args.directory,
                          allow_patterns=list(FILES), token=False, max_workers=args.workers)
    if args.download or args.verify:
        print(json.dumps(verify(args.directory, args.workers)))
    else:
        print(json.dumps({"preview": True, "model": MODEL, "revision": REVISION, "files": len(FILES),
                          "bytes": sum(e["bytes"] for e in FILES.values())}))


if __name__ == "__main__":
    main()
