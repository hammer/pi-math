"""Preview or launch a single-node BF16 Mochi server on eight B300s."""
import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import sysconfig

from weights import FILES, REVISION, check_layout, verify

ALIAS = "mochi-sft-400407"
HOST = "127.0.0.1"
PORT = 8000
CONTEXT = 262144
SPLIT_OPS = [
    "unified_attention_with_output", "unified_mla_attention_with_output", "mamba_mixer2",
    "mamba_mixer", "short_conv", "linear_attention", "unified_kv_cache_update",
    "unified_mla_kv_cache_update", "grug_moe_short_conv",
]
ENV = {
    "HF_HUB_OFFLINE": "1", "VLLM_NO_USAGE_STATS": "1", "DO_NOT_TRACK": "1",
    "VLLM_HOST_IP": HOST, "NCCL_SOCKET_IFNAME": "lo", "GLOO_SOCKET_IFNAME": "lo",
    "NCCL_IB_DISABLE": "1", "OMP_NUM_THREADS": "3", "MKL_NUM_THREADS": "3",
    "TOKENIZERS_PARALLELISM": "false", "CUDA_DEVICE_ORDER": "PCI_BUS_ID",
    "TORCHINDUCTOR_COMPILE_THREADS": "2",
}


def flags(graphs, batched_tokens, prefix_cache):
    if graphs == "eager":
        execution = ["--enforce-eager"]
    else:
        config = {
            "cudagraph_mode": "FULL_AND_PIECEWISE" if graphs == "full" else "PIECEWISE",
            "splitting_ops": ["vllm::" + name for name in SPLIT_OPS],
            "cudagraph_capture_sizes": [1, 2, 3, 4],
        }
        execution = ["--compilation-config", json.dumps(config, separators=(",", ":"))]
    return [
        "--host", HOST, "--port", str(PORT), "--served-model-name", ALIAS,
        "--tensor-parallel-size", "1", "--data-parallel-size", "8", "--enable-expert-parallel",
        "--dtype", "bfloat16", "--reasoning-parser", "grug", "--max-model-len", str(CONTEXT),
        "--max-num-seqs", "4", "--enable-prefix-caching" if prefix_cache else "--no-enable-prefix-caching",
        "--gpu-memory-utilization", "0.90", "--all2all-backend", "allgather_reducescatter",
        "--max-num-batched-tokens", str(batched_tokens), *execution,
        "--data-parallel-address", HOST, "--api-server-count", "1", "--enable-prompt-tokens-details",
        "--chat-template-content-format", "string", "--safetensors-load-strategy", "lazy",
    ]


def preflight():
    if not os.environ.get("VLLM_API_KEY", "").strip():
        raise SystemExit("Set a private VLLM_API_KEY before launch")
    if sys.prefix == sys.base_prefix or importlib.metadata.version("vllm") != "0.30.0":
        raise SystemExit("Use the Python interpreter from the Mochi virtual environment")
    if not (Path(sysconfig.get_path("include")) / "Python.h").is_file() or not all(
            shutil.which(x) for x in ("gcc", "g++", "nvcc", "nvidia-smi")):
        raise SystemExit("Install Python headers, C/C++ compilers, NVIDIA drivers and the CUDA toolkit")
    import torch
    from vllm.model_executor.models import grugmoe  # Check the overlay before reading a terabyte.
    from vllm.reasoning import grug_reasoning_parser

    if torch.cuda.device_count() != 8 or any("B300" not in torch.cuda.get_device_name(i) for i in range(8)):
        raise SystemExit("This profile requires eight visible B300 GPUs")
    for i in range(8):
        if any(not torch.cuda.can_device_access_peer(i, j) for j in range(8) if i != j):
            raise SystemExit("Check NVLink and peer access across the eight devices")
        a = torch.ones((16, 16), device=f"cuda:{i}", dtype=torch.bfloat16)
        if not ((a @ a) == 16).all().item():
            raise SystemExit("BF16 check failed")


def caches(root, options):
    hardware = subprocess.check_output(["nvidia-smi", "--query-gpu=name,driver_version",
                                        "--format=csv,noheader"], text=True)
    compiler = subprocess.check_output(["nvcc", "--version"], text=True)
    packages = sorted((p.name, p.version) for p in importlib.metadata.distributions())
    overlay = Path(__file__).with_name("overlay.json").read_text()
    key = json.dumps([REVISION, overlay, sys.version, packages, hardware, compiler, ENV, options])
    base = root / hashlib.sha256(key.encode()).hexdigest()[:24]
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    return {"VLLM_CACHE_ROOT": str(base / "vllm"), "TRITON_CACHE_DIR": str(base / "triton"),
            "TORCHINDUCTOR_CACHE_DIR": str(base / "inductor")}


def check_weights(model, workers, preverified):
    if preverified:
        if not os.statvfs(model).f_flag & os.ST_RDONLY:
            raise SystemExit("Preverified weights require a read-only mount")
        check_layout(model, FILES)
        return {"preverified": True, "files": len(FILES)}
    return verify(model, workers)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path, help="Dedicated local checkpoint directory")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache/pi-math/mochi")
    parser.add_argument("--graphs", choices=("full", "piecewise", "eager"), default="full")
    parser.add_argument("--batched-tokens", choices=(2048, 8192), type=int, default=2048)
    parser.add_argument("--no-prefix-cache", action="store_true")
    parser.add_argument("--workers", type=int, default=14, choices=range(1, 33))
    parser.add_argument("--preverified-read-only", action="store_true",
                        help="Skip rehashing a previously verified immutable checkpoint on a read-only mount")
    parser.add_argument("--launch", action="store_true", help="Check GPUs and weights, then start vLLM")
    args = parser.parse_args()
    options = flags(args.graphs, args.batched_tokens, not args.no_prefix_cache)
    if not args.launch:
        print(json.dumps({"preview": True, "command": ["vllm", "serve", str(args.model), *options],
                          "environment": ENV, "rehash": not args.preverified_read_only}, indent=2))
        return

    os.umask(0o077)
    os.environ.update(ENV)
    preflight()
    os.environ.update(caches(args.cache.resolve(), options))
    print(json.dumps(check_weights(args.model, args.workers, args.preverified_read_only)), flush=True)
    server = Path(sys.prefix) / "bin/vllm"
    os.execv(server, [str(server), "serve", str(args.model.resolve()), *options])


if __name__ == "__main__":
    main()
