"""Exercise the Mochi profiles without a model download, server or GPU."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1] / "examples" / "mochi"
sys.path.insert(0, str(ROOT))
import probe
import runtime
import serve
import weights


class Mochi(unittest.TestCase):
    def test_preview_does_not_touch_model_runtime_or_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name in ("weights", "serve", "runtime", "probe"):
                command = [sys.executable, "-B", str(ROOT / f"{name}.py")]
                if name != "probe":
                    command.append(str(Path(tmp) / "new"))
                result = subprocess.check_output(command, text=True,
                    env={**os.environ, "VLLM_API_KEY": "secret-value", "MOCHI_API_KEY": "secret-value"})
                self.assertTrue(json.loads(result)["preview"])
                self.assertNotIn("secret-value", result)
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_loopback_requires_authentication(self):
        with patch.dict(os.environ, {"VLLM_API_KEY": "", "MOCHI_API_KEY": ""}):
            with self.assertRaisesRegex(SystemExit, "VLLM_API_KEY"):
                serve.preflight()
            with self.assertRaisesRegex(SystemExit, "MOCHI_API_KEY"):
                probe.run_batch("smoke", 1)

    def test_manifest_and_pins(self):
        self.assertEqual(len(weights.FILES), 199)
        self.assertEqual(sum(e["bytes"] for e in weights.FILES.values()), 1070983645415)
        self.assertEqual({n for n in weights.FILES if n.endswith(".safetensors")},
                         {f"model-{i:05}-of-00193.safetensors" for i in range(1, 194)})
        for name, entry in weights.FILES.items():
            self.assertRegex(name, r"^[\w.-]+\.(safetensors|jinja|json)$")
            self.assertRegex(entry["sha256"], r"^[a-f0-9]{64}$")
        names = runtime.PLAN["pythonAndConfigurationFiles"]
        self.assertEqual(len(set(names)), 44)
        self.assertTrue(all(name.endswith((".py", ".json")) for name in names))
        self.assertIn("vllm/model_executor/models/grugmoe.py", names)
        self.assertIn("vllm/reasoning/grug_reasoning_parser.py", names)

    def test_verify_only_expected_regular_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / "config.json"
            entries = {path.name: {"bytes": 2, "sha256": hashlib.sha256(b"{}").hexdigest()}}
            (root / ".cache").mkdir()
            path.write_bytes(b"{}")
            self.assertEqual(weights.verify(root, 2, entries)["bytes"], 2)
            path.write_bytes(b"[]")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                weights.verify(root, 2, entries)
            path.unlink()
            (root / ".cache/file").write_bytes(b"{}")
            path.symlink_to(root / ".cache/file")
            with self.assertRaisesRegex(ValueError, "Invalid checkpoint"):
                weights.verify(root, 2, entries)
            (root / "extra").touch()
            with self.assertRaisesRegex(ValueError, "exactly"):
                weights.verify(root, 2, entries)

    def test_reject_unverified_wheels_and_unsafe_overlay(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(runtime.subprocess, "run"):
            root = Path(tmp)
            wheel = root / "fixture.whl"
            with ZipFile(wheel, "w") as files:
                files.writestr("vllm/ok.py", "OK = True")
                files.writestr("vllm/native.so", "skip")
            with self.assertRaisesRegex(ValueError, "hash"):
                runtime.fetch(root, {"source": "https://example.invalid/fixture.whl", "sha256": "0" * 64})
            for name in ("vllm/native.so", "vllm/../escape.py", "/tmp/escape.py"):
                with self.assertRaises(ValueError):
                    runtime.apply_overlay(wheel, root, ["vllm/ok.py", name])
            self.assertFalse((root / "vllm").exists())
            (root / "vllm").mkdir()
            original = root / "cached.py"
            original.write_text("OK = False")
            (root / "vllm/ok.py").hardlink_to(original)
            runtime.apply_overlay(wheel, root, ["vllm/ok.py"])
            self.assertEqual(original.read_text(), "OK = False")
            self.assertEqual((root / "vllm/ok.py").read_text(), "OK = True")
            self.assertFalse((root / "vllm/native.so").exists())

    def test_preverified_path_requires_read_only_mount_and_checks_layout(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(serve.os, "statvfs") as mount:
            mount.return_value.f_flag = 0
            with self.assertRaisesRegex(SystemExit, "read-only"):
                serve.check_weights(Path(tmp), 1, True)
            mount.return_value.f_flag = os.ST_RDONLY
            with self.assertRaisesRegex(ValueError, "exactly"):
                serve.check_weights(Path(tmp), 1, True)

    def test_engine_profile_matches_client(self):
        client = json.loads((ROOT / "models.json").read_text())["providers"]["mochi-local"]
        self.assertEqual(client["baseUrl"], f"http://{serve.HOST}:{serve.PORT}/v1")
        options = serve.flags("full", 2048, True)
        def value(key):
            return options[options.index("--" + key) + 1]
        self.assertEqual(value("host"), "127.0.0.1")
        self.assertEqual(value("served-model-name"), client["models"][0]["id"])
        self.assertEqual(int(value("max-model-len")), client["models"][0]["contextWindow"])
        self.assertEqual(value("reasoning-parser"), "grug")
        self.assertEqual(value("tensor-parallel-size"), "1")
        self.assertEqual(value("data-parallel-size"), "8")
        self.assertIn("--enable-expert-parallel", options)
        self.assertEqual(value("max-num-batched-tokens"), "2048")
        config = json.loads(value("compilation-config"))
        self.assertEqual(config["cudagraph_mode"], "FULL_AND_PIECEWISE")
        self.assertEqual(config["cudagraph_capture_sizes"], [1, 2, 3, 4])
        self.assertIn("vllm::grug_moe_short_conv", config["splitting_ops"])
        options = serve.flags("piecewise", 8192, False)
        self.assertIn("--no-enable-prefix-caching", options)
        self.assertEqual(value("max-num-batched-tokens"), "8192")
        self.assertEqual(json.loads(value("compilation-config"))["cudagraph_mode"], "PIECEWISE")
        options = serve.flags("eager", 2048, True)
        self.assertIn("--enforce-eager", options)
        self.assertNotIn("--compilation-config", options)

    def test_smoke_and_timing_probes(self):
        for mode in ("smoke", "short", "unique", "shared"):
            body = probe.payload(mode, 0)
            self.assertTrue(body["chat_template_kwargs"]["enable_thinking"])
            if mode == "smoke":
                self.assertTrue(body["response_format"]["json_schema"]["strict"])
            else:
                self.assertEqual(body["min_tokens"], body["max_tokens"])
                self.assertEqual(body["max_tokens"], 256)
        def event(data):
            return b"data: " + json.dumps(data).encode()
        def stream(answer, finish):
            return [
                event({"choices": [{"delta": {"reasoning_content": "private"}}]}),
                event({"choices": [{"delta": {"content": answer}, "finish_reason": finish}]}),
                event({"usage": {"completion_tokens": 256, "prompt_tokens": 30,
                                 "prompt_tokens_details": {"cached_tokens": 4}}}),
                b"data: [DONE]",
            ]
        with patch.object(probe, "monotonic", side_effect=[2, 4, 7]):
            row = probe.measure(stream('{"answer":17}', "stop"), 1, 17)
        self.assertEqual((row["first"], row["answer"], row["decode"], row["cached"]), (1, 3, 51, 4))
        self.assertNotIn("private", json.dumps(row))
        probe.measure(stream("", "length"), 0, None)
        for lines in [stream('{"answer":17,"notes":0}', "stop"), stream('{"answer":17}', "length"),
                      stream("{}", "stop")[1:], stream("{}", "stop")[:-1]]:
            with self.assertRaises(ValueError):
                probe.measure(lines, 0, 17)


if __name__ == "__main__":
    unittest.main()
