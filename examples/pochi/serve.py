"""Optional foreground benchmark server on a prepared Linux GPU host."""
import argparse
import hashlib
import http.client
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time
import uuid
from pathlib import Path

from stage import checkpoint, downloader, validate, verify_disk

SCHEDULER = Path(__file__).resolve().with_name("pochi_scheduler.py")


def options(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Stage files and start a local container")
    parser.add_argument("--image", default="pochi-local:benchmark")
    parser.add_argument("--disk", type=Path)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--key-file", type=Path)
    parser.add_argument("--gpu", type=int, default=0, help="First GPU index in a contiguous allocation")
    parser.add_argument("--tensor-parallel-size", type=int, choices=(1, 2, 4, 8), default=1)
    parser.add_argument("--data-parallel-size", type=int, choices=(1, 2, 4, 8), default=1)
    parser.add_argument("--port", type=int, default=8100)
    parser.add_argument("--served-model-name", default="pochi-benchmark")
    parser.add_argument("--context", type=int, default=32768)
    parser.add_argument("--optimized", action="store_true", help="Decode graphs, 32-token blocks and four sequences")
    parser.add_argument("--sequences", type=int, choices=range(1, 17))
    parser.add_argument("--mode", choices=("eager", "graphs", "decode"))
    parser.add_argument("--prefetch", action="store_true")
    parser.add_argument("--interactivity", action=argparse.BooleanOptionalAction)
    parser.add_argument("--prefix-cache", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--block-size", type=int, choices=(16, 32, 64, 128, 256))
    parser.add_argument("--draft", type=Path, help="Optional compatible DFlash draft directory")
    parser.add_argument("--draft-manifest", type=Path)
    parser.add_argument("--source", help="Optional s3://bucket/prefix containing the target checkpoint")
    parser.add_argument("--region")
    auth = parser.add_mutually_exclusive_group()
    auth.add_argument("--vm-identity", action="store_true", help="Use an attached Nebius VM service account for object reads")
    auth.add_argument("--access-token-stdin", action="store_true", help="Read a short-lived Nebius service account token from stdin")
    parser.add_argument("--streams", type=int, choices=range(1, 17), help="Parallel 32 MiB ranges per file with a service account (default 10)")
    parser.add_argument("--ram", type=Path, help="Dedicated bounded tmpfs for downloads")
    parser.add_argument("--jobs", type=int, choices=range(1, 5), default=2)
    parser.add_argument("--reserve-gib", type=int, default=16)
    parser.add_argument("--file-timeout", type=int, default=120)
    args = parser.parse_args(argv)
    args.sequences = args.sequences or (4 if args.optimized else 1)
    args.mode = args.mode or ("decode" if args.optimized else "eager")
    args.block_size = args.block_size or (32 if args.optimized else 256)
    if args.interactivity is None:
        args.interactivity = args.optimized
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,127}", args.served_model_name):
        parser.error("Invalid served model name")
    if args.live and not all([args.disk, args.manifest, args.cache, args.key_file]):
        parser.error("--live requires --disk, --manifest, --cache and --key-file")
    if bool(args.draft) != bool(args.draft_manifest):
        parser.error("Supply both --draft and --draft-manifest")
    if (args.vm_identity or args.access_token_stdin) and not args.source:
        parser.error("Service account reads require --source, --region and --ram")
    if args.streams and not (args.vm_identity or args.access_token_stdin):
        parser.error("--streams requires a service account reader")
    if any([args.source, args.region, args.ram]) and not all([args.source, args.region, args.ram]):
        parser.error("RAM staging requires --source, --region and --ram")
    if not 1024 <= args.port <= 65535 or args.gpu < 0 or args.reserve_gib < 1 or args.file_timeout < 1:
        parser.error("Invalid port, GPU index, reserve or timeout")
    if args.tensor_parallel_size * args.data_parallel_size > 8:
        parser.error("Choose a single-node allocation of at most eight GPUs")
    if not 1024 <= args.context <= 262144:
        parser.error("Choose a context between 1024 and 262144")
    return args


def engine_flags(args):
    flags = ["--host", "127.0.0.1", "--port", str(args.port), "--served-model-name", args.served_model_name,
             "--dtype", "bfloat16", "--attention-backend", "FLASH_ATTN", "--block-size", str(args.block_size),
             "--enable-prompt-tokens-details",
             "--max-model-len", str(args.context), "--max-num-seqs", str(args.sequences),
             "--gpu-memory-utilization", "0.88", "--max-num-batched-tokens", "8192",
             "--reasoning-parser", "deepseek_r1", "--chat-template-content-format", "string",
             "--generation-config", "vllm", "--enable-prefix-caching" if args.prefix_cache else "--no-enable-prefix-caching"]
    if args.tensor_parallel_size > 1:
        flags += ["--tensor-parallel-size", str(args.tensor_parallel_size)]
    if args.data_parallel_size > 1:
        flags += ["--data-parallel-size", str(args.data_parallel_size), "--data-parallel-address", "127.0.0.1",
                  "--api-server-count", "1"]
    if args.mode == "eager":
        flags += ["--enforce-eager"]
    if args.mode == "decode":
        capture = {"cudagraph_mode": "FULL_DECODE_ONLY"}
        if not args.draft:  # Speculation has different query lengths. Use the engine defaults there.
            capture["cudagraph_capture_sizes"] = list(range(1, args.sequences + 1))
        flags += ["--compilation-config", json.dumps(capture)]
    if args.prefetch:
        flags += ["--safetensors-load-strategy", "prefetch"]
    if args.interactivity:
        flags += ["--performance-mode", "interactivity"]
    if args.draft:
        flags += ["--no-async-scheduling", "--scheduler-cls", "pochi_scheduler.PochiScheduler"]
        flags += ["--speculative-config", json.dumps({"method": "dflash", "model": "/draft", "num_speculative_tokens": 10})]
    return flags


def cache_key(image, gpu, flags, target, draft):
    scheduler = hashlib.sha256(SCHEDULER.read_bytes()).hexdigest() if draft else None
    key = json.dumps([image, gpu, flags, target, draft, scheduler], sort_keys=True)
    return hashlib.sha256(key.encode()).hexdigest()


def mount(path, destination, writable=False):
    source = path.resolve(strict=True)
    if "," in str(source):
        raise ValueError("Use mount paths without commas")
    return ["--mount", f"type=bind,src={source},dst={destination}" + ("" if writable else ",readonly")]


def check_mount_access(path, writable=False):
    # The container drops all capabilities, including root's permission bypass.
    # Check the modes for the exact UID and GID passed to Docker.
    def require(item, bits):
        info = item.stat()
        shift = 6 if info.st_uid == os.getuid() else 3 if info.st_gid == os.getgid() else 0
        if (info.st_mode >> shift) & bits != bits:
            raise PermissionError("The serving user needs access to the mounted files. "
                                  "Check ownership after transferring weights and keep the key private.")

    if path.is_dir():
        require(path, 7 if writable else 5)
        if not writable:
            for item in path.iterdir():
                require(item, 4)
    else:
        require(path, 4)


def log(event, **fields):
    print(json.dumps({"event": event, "bootSeconds": time.clock_gettime(time.CLOCK_BOOTTIME), **fields}), flush=True)


def check_ready(args):
    # Direct loopback connections only. No redirects or proxy environment.
    def models(headers):
        conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=5)
        try:
            conn.request("GET", "/v1/models", headers=headers)
            response = conn.getresponse()
            return response.status, response.read(65536)
        finally:
            conn.close()

    # Uvicorn can log application startup just before it starts accepting on
    # the socket supplied by vLLM. Retry only connection refusal, never auth.
    until = time.monotonic() + 5
    while True:
        try:
            status, _ = models({})
            break
        except ConnectionRefusedError:
            if time.monotonic() >= until:
                raise
            time.sleep(0.1)
    if status != 401:
        raise RuntimeError("Expected an authentication challenge")
    key = args.key_file.read_text().strip()
    status, data = models({"Authorization": "Bearer " + key})
    if status != 200 or [item["id"] for item in json.loads(data)["data"]] != [args.served_model_name]:
        raise RuntimeError("Authenticated model check failed")
    log("authenticated_ready")


def gpu_indices(args):
    count = args.tensor_parallel_size * args.data_parallel_size
    return ",".join(str(i) for i in range(args.gpu, args.gpu + count))


def run_server(args, flags, weights, image, cache):
    for path in (weights, args.key_file, args.draft):
        if path:
            check_mount_access(path)
    check_mount_access(cache, writable=True)
    name = "pi-math-benchmark-" + uuid.uuid4().hex
    devices = gpu_indices(args)
    multiple = "," in devices
    # Docker parses --gpus as CSV, so the device list needs literal double quotes.
    allocation = f'"device={devices}"' if multiple else f"device={devices}"
    cmd = ["docker", "run", "--rm", "--pull=never", "--name", name, "--network", "host",
           "--user", f"{os.getuid()}:{os.getgid()}", "--env", "HOME=/tmp",
           "--gpus", allocation, "--shm-size=16g" if multiple else "--shm-size=4g", "--cap-drop=ALL", "--security-opt=no-new-privileges",
           "--env", "VLLM_CACHE_ROOT=/compile-cache"]
    if multiple:
        cmd += ["--env", "VLLM_HOST_IP=127.0.0.1", "--env", "NCCL_SOCKET_IFNAME=lo", "--env", "GLOO_SOCKET_IFNAME=lo"]
    cmd += mount(weights, "/model") + mount(args.key_file, "/run/serving-key") + mount(cache, "/compile-cache", True)
    if args.draft:
        cmd += mount(args.draft, "/draft")
        cmd += mount(SCHEDULER, "/pi-math/pochi_scheduler.py") + ["--env", "PYTHONPATH=/pi-math"]
    log("container_start")
    # Keep raw engine logs on stderr. stdout contains only numeric milestones.
    markers = {"Starting to load model": "load_start", "Loading weights took": "weights_loaded",
               "Model loading took": "device_loaded", "torch.compile took": "compiled",
               "loaded AOT compiled function": "compile_cache_loaded",
               "Graph capturing finished": "graphs_captured", "Application startup complete": "server_started"}
    checked = False
    with subprocess.Popen(cmd + [image, *flags], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, errors="replace") as process:
        try:
            for line in process.stdout:
                print(line, end="", file=sys.stderr, flush=True)
                for match, event in markers.items():
                    if match in line:
                        log(event)
                if not checked and ("Application startup complete" in line or "Uvicorn running on" in line):
                    check_ready(args)
                    checked = True
            if process.wait():
                raise RuntimeError("Benchmark container failed")
        finally:
            if process.poll() is None:
                subprocess.run(["docker", "stop", name], check=False, stdout=subprocess.DEVNULL, timeout=45)


def main(args):
    flags = engine_flags(args)
    if not args.live:
        flags[flags.index("--served-model-name") + 1] = "pochi-benchmark"
        preview = {"dryRun": True, "stageToRam": bool(args.source), "engineFlags": flags,
                   "devices": gpu_indices(args), "totalSequences": args.data_parallel_size * args.sequences}
        if args.source:
            reader = "vm-identity" if args.vm_identity else "token-stdin" if args.access_token_stdin else "aws-cli"
            preview.update(reader=reader, filesAtOnce=args.jobs,
                           streamsPerFile=(args.streams or 10) if reader != "aws-cli" else None)
        print(json.dumps(preview, indent=2))
        return
    os.umask(0o077)
    log("launcher_start")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", args.port))
    if not args.key_file.is_file() or not args.key_file.read_bytes().strip():
        raise ValueError("Supply a nonempty API key file")
    image = subprocess.check_output(["docker", "image", "inspect", "--format={{.Id}}", args.image], text=True).strip()
    gpu = subprocess.check_output(["nvidia-smi", "-i", gpu_indices(args), "--query-gpu=name,driver_version",
                                   "--format=csv,noheader"], text=True).strip()
    if len(gpu.splitlines()) != args.tensor_parallel_size * args.data_parallel_size or len(set(gpu.splitlines())) != 1:
        raise RuntimeError("Expected the full allocation of matching GPUs and drivers")
    target = validate(json.loads(args.manifest.read_text()))
    draft = None
    if args.draft:
        draft = validate(json.loads(args.draft_manifest.read_text()))
        verify_disk(args.draft, draft)
        log("draft_verified")
    cache = args.cache / cache_key(image, gpu, flags, target, draft)
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    native = args.vm_identity or args.access_token_stdin
    token = sys.stdin.readline(65537).rstrip("\r\n") if args.access_token_stdin else None
    fetch = downloader(args.region, args.source, args.file_timeout, vm_manifest=target if native else None,
                       streams=args.streams or 10, access_token=token) if args.source else None
    log("stage_start", cachePopulated=any(cache.iterdir()))
    with checkpoint(target, args.disk, args.ram, fetch, args.jobs, args.reserve_gib << 30, log) as weights:
        run_server(args, flags, weights, image, cache)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    main(options())
