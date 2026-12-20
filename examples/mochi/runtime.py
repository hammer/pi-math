"""Build a disposable Blackwell vLLM environment without modifying the system installation."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import platform
import shutil
import subprocess
import sys
import sysconfig
import tempfile
from urllib.parse import unquote, urlsplit
from zipfile import ZipFile


PLAN = json.loads(Path(__file__).with_name("overlay.json").read_text())
PACKAGES = [
    "torch==2.13.0", "triton==3.7.1", "transformers==5.18.0", "torchcodec==0.17.0",
    "flashinfer-python==0.6.18.post1", "flashinfer-cubin==0.6.18.post1",
    "tokenizers==0.23.3", "safetensors==0.8.0", "xgrammar==0.2.9", "nvidia-nccl-cu13==2.29.7",
]


def fetch(directory, wheel):
    url = wheel["source"]
    path = directory / unquote(urlsplit(url).path.rsplit("/", 1)[1])
    subprocess.run(["curl", "-q", "--proto", "=https", "--proto-redir", "=https", "--fail",
                    "--location", "--retry", "3", "--output", str(path), url], check=True)
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != wheel["sha256"]:
            raise ValueError("Wheel hash mismatch")
    return path


def apply_overlay(wheel, site, names):
    # Copy only the reviewed sources. Never extract the fork's native extensions or metadata.
    with ZipFile(wheel) as archive:
        files = {}
        for name in names:
            path = PurePosixPath(name)
            if (path.parts[:1] != ("vllm",) or ".." in path.parts or path.suffix not in {".py", ".json"}
                    or not (site / path).resolve().is_relative_to((site / "vllm").resolve())):
                raise ValueError("Invalid overlay path")
            data = archive.read(name)
            if path.suffix == ".py":
                compile(data, name, "exec")
            else:
                json.loads(data)
            files[path] = data
    for path, data in files.items():
        target = site / path
        target.parent.mkdir(parents=True, exist_ok=True)
        # uv may hard-link modules to a cache shared by other environments.
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
            tmp.write(data)
        Path(tmp.name).replace(target)


def install(target):
    if sys.version_info[:2] != (3, 12) or sys.platform != "linux" or platform.machine() != "x86_64":
        raise SystemExit("Use Linux x86-64 and Python 3.12")
    if not (Path(sysconfig.get_path("include")) / "Python.h").is_file():
        raise SystemExit("Install matching Python 3.12 development headers first")
    if not all(shutil.which(tool) for tool in ("curl", "uv", "gcc", "g++")):
        raise SystemExit("Install curl, uv, gcc and g++ first")
    if target.exists() or target.is_symlink():
        raise SystemExit("Choose a new virtual environment directory")
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        wheels = {w["role"]: fetch(Path(tmp), w) for w in PLAN["wheels"]}
        subprocess.run(["uv", "venv", "--no-config", "--python", sys.executable, str(target)], check=True)
        python = str(target / "bin/python")
        subprocess.run(["uv", "pip", "install", "--no-config", "--python", python, "--only-binary", ":all:",
                        "--prerelease", "if-necessary", "--default-index", "https://pypi.org/simple",
                        "--index", "https://flashinfer.ai/whl/", str(wheels["native runtime"]), *PACKAGES], check=True)
        location = subprocess.check_output([python, "-I", "-c",
            "import sysconfig; print(sysconfig.get_path('purelib'))"], text=True)
        site = Path(location.strip()).resolve()
        if not site.is_relative_to(target.resolve()) or not (site / "vllm").is_dir():
            raise ValueError("Unexpected vLLM installation path")
        apply_overlay(wheels["overlay source"], site, PLAN["pythonAndConfigurationFiles"])
        subprocess.run([python, "-I", "-c",
            "from vllm.model_executor.models import grugmoe; from vllm.reasoning import grug_reasoning_parser"],
            check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="New virtual environment on a fast disk")
    parser.add_argument("--install", action="store_true", help="Download and install the runtime")
    args = parser.parse_args()
    if args.install:
        install(args.directory.absolute())
    else:
        print(json.dumps({"preview": True, "wheels": PLAN["wheels"], "packages": PACKAGES,
                          "overlayFiles": len(PLAN["pythonAndConfigurationFiles"])}, indent=2))
