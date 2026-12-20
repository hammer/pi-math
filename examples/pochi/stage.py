"""Stage a flat, pinned safetensors checkpoint. No cloud SDK is needed on the disk path."""
import hashlib
import http.client
import json
import os
import re
import shutil
import ssl
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from pathlib import Path

RANGE_BYTES = 32 << 20  # Match the 32 MiB multipart upload size.


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def validate(entries):
    if not isinstance(entries, dict) or "config.json" not in entries or not any(
        name.endswith(".safetensors") for name in entries
    ):
        raise ValueError("Expected a model config and safetensors files")
    for name, entry in entries.items():
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(json|jinja|safetensors)", name):
            raise ValueError("Use flat checkpoint filenames")
        if (not isinstance(entry, dict) or set(entry) != {"bytes", "sha256"}
                or type(entry["bytes"]) is not int or entry["bytes"] <= 0
                or not re.fullmatch(r"[a-f0-9]{64}", str(entry["sha256"]))):
            raise ValueError("Expected positive file sizes and pinned SHA-256 values")
    return entries


def files(directory):
    result = {}
    for path in sorted(directory.iterdir()):
        if path.is_symlink() or not path.is_file():
            raise ValueError("Use a dedicated checkpoint directory of regular files")
        result[path.name] = path
    return result


def manifest(directory):
    # Generate once from an independently verified public revision, outside the directory.
    return validate({name: {"bytes": path.stat().st_size, "sha256": checksum(path)}
                     for name, path in files(directory).items()})


def verify(path, entry):
    if (path.is_symlink() or not path.is_file() or path.stat().st_size != entry["bytes"]
            or checksum(path) != entry["sha256"]):
        raise ValueError("Checkpoint verification failed")


def verify_disk(directory, entries):
    paths = files(directory)
    if paths.keys() != entries.keys():
        raise ValueError("Checkpoint file list differs from manifest")
    for name, path in paths.items():
        verify(path, entries[name])


def available_bytes(directory):
    fs = subprocess.check_output(["findmnt", "-n", "-o", "FSTYPE", "-T", str(directory)], text=True)
    if fs.strip() != "tmpfs":
        raise ValueError("RAM staging requires a tmpfs mount")
    mem = Path("/proc/meminfo").read_text()
    available = int(re.search(r"^MemAvailable:\s+(\d+)", mem, re.M)[1]) * 1024
    return min(shutil.disk_usage(directory).free, available)


def _vm_token():
    conn = http.client.HTTPConnection("metadata.nebius.internal", timeout=5)
    try:
        conn.request("GET", "/v1/iam/sa/token/access_token", headers={"Metadata": "true"})
        response = conn.getresponse()
        if response.status != 200:
            raise OSError("Could not use the VM service account")
        token = response.read(65536).decode("ascii").strip()
        if not token or "\n" in token or "\r" in token:
            raise OSError("Missing or invalid service account token")
        return token
    finally:
        conn.close()


def _range_downloader(region, source, timeout, entries, threads, access_token):
    # Use only Nebius endpoints. http.client does not follow redirects.
    endpoint = "storage." + region + ".nebius.cloud"
    prefix = "/" + source.removeprefix("s3://").rstrip("/")
    # Fetch a short-lived token only after the RAM check and keep it in memory.
    context = ssl.create_default_context()
    part = RANGE_BYTES

    def download(name, target):
        until = time.monotonic() + timeout
        total = entries[name]["bytes"]
        workers = min(threads, (total + part - 1) // part)
        token = access_token if access_token is not None else _vm_token()
        path = prefix + "/" + name
        with target.open("xb") as dest, ThreadPoolExecutor(max_workers=workers) as pool:
            dest.truncate(total)

            def stream(index):
                buf = memoryview(bytearray(1 << 20))
                conn = http.client.HTTPSConnection(endpoint, timeout=timeout, context=context)
                try:
                    for start in range(index * part, total, workers * part):
                        end = min(start + part, total)
                        headers = {"Authorization": "Bearer " + token}
                        if total > part:
                            headers["Range"] = f"bytes={start}-{end - 1}"
                        remaining = until - time.monotonic()
                        if remaining <= 0:
                            raise TimeoutError("Download deadline exceeded")
                        if conn.sock:
                            conn.sock.settimeout(remaining)
                        else:
                            conn.timeout = remaining
                        conn.request("GET", path, headers=headers)
                        response = conn.getresponse()
                        if total > part:
                            expected = f"bytes {start}-{end - 1}/{total}"
                            if response.status != 206 or response.getheader("Content-Range") != expected:
                                raise OSError("Invalid object range")
                        elif response.status != 200:
                            raise OSError("Object download failed")
                        if response.length != end - start:
                            raise OSError("Incorrect object length")
                        pos = start
                        while pos < end:
                            if time.monotonic() > until:
                                raise TimeoutError("Download deadline exceeded")
                            size = response.readinto(buf)
                            if not size or os.pwrite(dest.fileno(), buf[:size], pos) != size:
                                raise OSError("Short checkpoint transfer")
                            pos += size
                finally:
                    conn.close()

            list(pool.map(stream, range(workers)))

    return download


def downloader(region, source, timeout, *, vm_manifest=None, streams=10, access_token=None):
    if not re.fullmatch(r"[a-z0-9-]+", region) or not re.fullmatch(r"s3://[a-z0-9.-]+(/[\w./-]+)?", source):
        raise ValueError("Expected a region and s3://bucket/prefix")
    if access_token is not None and (vm_manifest is None or not re.fullmatch(r"[A-Za-z0-9._~+/=-]{1,65535}", access_token)):
        raise ValueError("Invalid short-lived token or missing manifest")
    if vm_manifest is not None:
        if not 1 <= streams <= 16:
            raise ValueError("Choose 1 to 16 streams per file")
        return _range_downloader(region, source, timeout, validate(vm_manifest), streams, access_token)
    endpoint = "https://storage." + region + ".nebius.cloud"

    def download(name, target):
        # AWS CLI performs multipart range reads within each large file.
        subprocess.run(["aws", "s3", "cp", source.rstrip("/") + "/" + name, str(target),
                        "--region", region, "--endpoint-url", endpoint, "--only-show-errors"],
                       check=True, timeout=timeout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    return download


@contextmanager
def checkpoint(entries, disk, ram, download, jobs, reserve_bytes, log):
    """Yield one complete, verified directory. Never mix partial downloads with disk files."""
    validate(entries)
    total = sum(entry["bytes"] for entry in entries.values())
    start = time.monotonic()
    if download is not None:
        try:
            if available_bytes(ram) < total + reserve_bytes:
                raise MemoryError("Insufficient space for checkpoint plus reserve")
            temp = tempfile.TemporaryDirectory(prefix="weights-", dir=ram)
        except (MemoryError, OSError, ValueError, subprocess.SubprocessError):
            log("ram_unavailable")
        else:
            with temp as tmp:
                directory = Path(tmp)

                def fetch(name):
                    download(name, directory / name)
                    verify(directory / name, entries[name])

                try:
                    # Cancel work that has not started if any shard fails. Drain active
                    # transfers before removing the temporary directory.
                    pool = ThreadPoolExecutor(max_workers=jobs)
                    try:
                        names = sorted(entries, key=lambda name: -entries[name]["bytes"])
                        futures = [pool.submit(fetch, name) for name in names]
                        for future in as_completed(futures):
                            future.result()
                    finally:
                        pool.shutdown(wait=True, cancel_futures=True)
                    if files(directory).keys() != entries.keys():
                        raise ValueError("Unexpected files in RAM staging directory")
                except (OSError, ValueError, http.client.HTTPException, subprocess.SubprocessError):
                    log("ram_transfer_or_verification_failed")
                else:
                    log("ram_verified", bytes=total, seconds=time.monotonic() - start)
                    yield directory
                    return
    disk_start = time.monotonic()
    verify_disk(disk, entries)
    log("disk_verified", bytes=total, seconds=time.monotonic() - disk_start)
    yield disk


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Print a manifest for a trusted flat model directory")
    parser.add_argument("directory", type=Path)
    print(json.dumps(manifest(parser.parse_args().directory), indent=2))
