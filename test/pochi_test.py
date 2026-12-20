"""Exercise the optional Linux serving helpers without Docker, AWS or a GPU."""
import contextlib
import io
import json
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "examples" / "pochi"))
import fetch_draft
import profile_prompts
import serve
import stage


class PromptProfile(unittest.TestCase):
    def test_only_whole_prefix_blocks_from_prior_requests_are_reusable(self):
        batch = [[1, 2, 3, 4, 5], [1, 2, 3, 9], [1, 2, 3, 4, 6]]
        self.assertEqual(profile_prompts.uncached(batch, 2), 8)
        self.assertEqual(profile_prompts.uncached(batch, 4), 10)
        self.assertEqual(profile_prompts.uncached([[1, 2], [1, 2]], 2), 4)


class Scheduling(unittest.TestCase):
    def scheduler(self, asynchronous=False, marker=(77,)):
        class Base:
            def __init__(self):
                self.scheduler_config = SimpleNamespace(async_scheduling=asynchronous)
                self.structured_output_manager = SimpleNamespace(
                    tokenizer=Mock(encode=Mock(return_value=marker)), reasoner_cls=object, enable_in_reasoning=False)
                self.requests = {}

            def update_draft_token_ids(self, batch):
                for key, proposals in zip(batch.req_ids, batch.draft_token_ids):
                    if key in self.requests:
                        self.requests[key].spec_token_ids = proposals

        with patch.dict(sys.modules, {"vllm.v1.core.sched.scheduler": SimpleNamespace(Scheduler=Base)}):
            return runpy.run_path(str(serve.SCHEDULER))["PochiScheduler"]()

    def test_only_unverified_structured_proposals_are_shortened_before_the_end_marker(self):
        scheduler = self.scheduler()
        proposals = {"mixed": [2, 77, 3], "first": [77], "normal": [2, 3], "free": [2, 77, 3], "gone": []}
        for name in list(proposals)[:-1]:
            scheduler.requests[name] = SimpleNamespace(use_structured_output=name != "free")
        scheduler.update_draft_token_ids(SimpleNamespace(req_ids=list(proposals), draft_token_ids=list(proposals.values())))
        self.assertEqual({k: v.spec_token_ids for k, v in scheduler.requests.items()},
                         {"mixed": [2], "first": [], "normal": [2, 3], "free": [2, 77, 3]})
        self.assertEqual(proposals["mixed"], [2, 77, 3])

    def test_scheduler_rejects_async_and_multitoken_boundaries(self):
        with self.assertRaisesRegex(ValueError, "no-async"):
            self.scheduler(asynchronous=True)
        with self.assertRaisesRegex(ValueError, "single reasoning"):
            self.scheduler(marker=(77, 78))


class Staging(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.disk, self.ram = root / "disk", root / "ram"
        self.disk.mkdir()
        self.ram.mkdir()
        (self.disk / "config.json").write_text("{}")
        (self.disk / "weights.safetensors").write_bytes(b"synthetic")
        self.entries = stage.manifest(self.disk)
        self.events = []

    def use(self, download):
        return stage.checkpoint(self.entries, self.disk, self.ram, download, 2, 100,
                                lambda event, **fields: self.events.append(event))

    def test_pinned_manifests_include_all_shards(self):
        for name, shards, total in [("target", 14, 65071239619), ("draft", 5, 4823762552)]:
            path = Path(stage.__file__).with_name(name + "-manifest.json")
            entries = stage.validate(json.loads(path.read_text()))
            self.assertEqual(sum(entry["bytes"] for entry in entries.values()), total)
            self.assertIn("model.safetensors.index.json", entries)
            for number in range(1, shards + 1):
                self.assertIn(f"model-{number:05}-of-{shards:05}.safetensors", entries)

    @patch("stage.available_bytes", return_value=1000)
    def test_ram_lifetime(self, _):
        with self.use(lambda name, path: shutil.copyfile(self.disk / name, path)) as weights:
            self.assertEqual(weights.parent, self.ram)
            self.assertEqual(stage.manifest(weights), self.entries)
        self.assertEqual(list(self.ram.iterdir()), [])
        self.assertEqual(self.events, ["ram_verified"])

    @patch("fetch_draft.subprocess.run")
    def test_draft_is_published_only_when_complete_and_verified(self, curl):
        def retrieve(args, **kwargs):
            target = Path(args[args.index("--output") + 1])
            self.assertEqual(args[-1], fetch_draft.BASE + target.name)
            shutil.copyfile(self.disk / target.name, target)

        dest = self.ram / "draft"
        curl.side_effect = retrieve
        fetch_draft.fetch(dest, self.entries)
        self.assertEqual(stage.manifest(dest), self.entries)
        with self.assertRaises(FileExistsError):
            fetch_draft.fetch(dest, self.entries)
        curl.side_effect = subprocess.CalledProcessError(22, "curl")
        with self.assertRaises(subprocess.CalledProcessError):
            fetch_draft.fetch(self.ram / "incomplete", self.entries)
        self.assertEqual(list(self.ram.iterdir()), [dest])

    @patch("stage.available_bytes", return_value=100)
    def test_low_memory_skips_download(self, _):
        with self.use(lambda *_: self.fail()) as weights:
            self.assertEqual(weights, self.disk)
        self.assertEqual(self.events, ["ram_unavailable", "disk_verified"])

    @patch("stage.available_bytes", return_value=1000)
    def test_corruption_and_timeout_fall_back_only_to_verified_disk(self, _):
        def corrupt(name, path):
            path.write_bytes(b"x" * self.entries[name]["bytes"])

        def interrupted(name, path):
            path.write_bytes(b"partial")
            raise subprocess.TimeoutExpired("aws", 1)

        for broken in (corrupt, interrupted):
            with self.use(broken) as weights:
                self.assertEqual(weights, self.disk)
                self.assertEqual(list(self.ram.iterdir()), [])
            self.assertEqual(self.events[-2:], ["ram_transfer_or_verification_failed", "disk_verified"])
        (self.disk / "config.json").write_text("[]")
        with self.assertRaises(ValueError), self.use(corrupt):
            self.fail("Invalid disk must not be mounted")

    def test_only_expected_files_and_flat_names(self):
        with self.assertRaises(ValueError):
            stage.validate({**self.entries, "../escape.json": self.entries["config.json"]})
        (self.disk / "extra").write_text("private")
        with self.assertRaises(ValueError), self.use(None):
            self.fail("Unexpected files must not be mounted")

    @patch("stage.RANGE_BYTES", 4)
    @patch("stage.http.client.HTTPSConnection")
    @patch("stage.http.client.HTTPConnection")
    def test_vm_identity_reads_exact_ranges_and_rejects_wrong_range(self, metadata, storage):
        metadata.return_value.getresponse.return_value = Mock(status=200, read=Mock(return_value=b"disposable"))
        src = "s3://example/target"
        load = stage.downloader("example-region", src, 5, vm_manifest=self.entries, streams=1)
        metadata.assert_not_called()
        name = "weights.safetensors"
        data = (self.disk / name).read_bytes()

        def part(start):
            buf = data[start:start+4]
            result = Mock(status=206, length=len(buf))
            result.getheader.return_value = f"bytes {start}-{start+len(buf)-1}/{len(data)}"
            result.readinto.side_effect = io.BytesIO(buf).readinto
            return result

        conn = storage.return_value
        conn.getresponse.side_effect = [part(0), part(4), part(8), part(4)]
        load(name, self.ram / name)
        stage.verify(self.ram / name, self.entries[name])
        self.assertEqual(storage.call_args.args[0], "storage.example-region.nebius.cloud")
        self.assertEqual(metadata.call_args.args[0], "metadata.nebius.internal")
        self.assertEqual([r.kwargs["headers"]["Range"] for r in conn.request.call_args_list],
                         ["bytes=0-3", "bytes=4-7", "bytes=8-8"])
        self.assertEqual(conn.request.call_args.args, ("GET", "/example/target/" + name))
        self.assertEqual(conn.request.call_args.kwargs["headers"]["Authorization"], "Bearer disposable")
        with self.assertRaisesRegex(OSError, "Invalid object range"):
            load(name, self.ram / "bad")
        with self.assertRaises(ValueError):
            stage.downloader("example.com", src, 5, vm_manifest=self.entries)

    @patch("stage.available_bytes", return_value=1000)
    @patch("stage.http.client.HTTPSConnection")
    @patch("stage.http.client.HTTPConnection")
    def test_unavailable_vm_identity_uses_verified_disk(self, metadata, storage, _):
        metadata.return_value.getresponse.return_value.status = 403
        load = stage.downloader("example-region", "s3://example", 5, vm_manifest=self.entries)
        with self.use(load) as weights:
            self.assertEqual(weights, self.disk)
        storage.assert_not_called()
        self.assertEqual(self.events, ["ram_transfer_or_verification_failed", "disk_verified"])

    @patch("stage._vm_token", side_effect=AssertionError)
    @patch("stage.http.client.HTTPSConnection")
    def test_scoped_token_skips_metadata(self, storage, _):
        conn = storage.return_value
        conn.getresponse.return_value = Mock(status=200, length=2, readinto=io.BytesIO(b"{}").readinto)
        load = stage.downloader("region", "s3://example/prefix", 10, vm_manifest=self.entries, access_token="temp")
        load("config.json", self.ram / "config.json")
        self.assertEqual(conn.request.call_args.kwargs["headers"]["Authorization"], "Bearer temp")
        self.assertEqual((self.ram / "config.json").read_bytes(), b"{}")
        for invalid in ("", "two\nlines", "bad key"):
            with self.assertRaises(ValueError):
                stage.downloader("region", "s3://example", 10, vm_manifest=self.entries, access_token=invalid)

    @patch("stage.available_bytes", return_value=1000)
    def test_server_failure_does_not_trigger_a_second_launch(self, _):
        with self.assertRaisesRegex(ValueError, "server failed"):
            with self.use(lambda name, path: shutil.copyfile(self.disk / name, path)):
                raise ValueError("server failed")
        self.assertEqual(self.events, ["ram_verified"])
        self.assertEqual(list(self.ram.iterdir()), [])


class Profiles(unittest.TestCase):
    @patch("serve.log")
    @patch("serve.http.client.HTTPConnection")
    def test_readiness_requires_rejection_then_authenticated_model(self, connection, log):
        args = serve.options([])
        args.key_file = Mock()
        args.key_file.read_text.return_value = "test-key"
        conn = connection.return_value
        conn.getresponse.return_value.status = 200
        with self.assertRaises(RuntimeError):
            serve.check_ready(args)
        args.key_file.read_text.assert_not_called()
        conn.request.side_effect = [ConnectionRefusedError(), None, None]
        conn.getresponse.side_effect = [Mock(status=401), Mock(status=200)]
        with patch("serve.time.sleep") as sleep, patch("serve.json.loads", return_value={"data": [{"id": "pochi-benchmark"}]}):
            serve.check_ready(args)
            sleep.assert_called_once()
        log.assert_called_once_with("authenticated_ready")
        self.assertEqual(conn.request.call_args.kwargs["headers"]["Authorization"], "Bearer test-key")

    def test_dry_run_does_not_spawn_or_read_credentials(self):
        with patch("subprocess.Popen", side_effect=AssertionError), contextlib.redirect_stdout(io.StringIO()) as out:
            serve.main(serve.options(["--key-file", "/does-not-exist", "--source", "s3://private-bucket",
                                      "--ram", "/private/path", "--region", "region"]))
        self.assertTrue(json.loads(out.getvalue())["dryRun"])
        self.assertNotIn("private", out.getvalue())

    def test_vm_preview_does_not_contact_metadata_or_disclose_location(self):
        with patch("stage._vm_token", side_effect=AssertionError), contextlib.redirect_stdout(io.StringIO()) as out:
            serve.main(serve.options(["--source", "s3://private-bucket", "--region", "private-region",
                                      "--ram", "/private/path", "--vm-identity", "--streams", "6", "--jobs", "4"]))
        profile = json.loads(out.getvalue())
        self.assertEqual((profile["reader"], profile["filesAtOnce"], profile["streamsPerFile"]), ("vm-identity", 4, 6))
        self.assertNotIn("private", out.getvalue())

    def test_profiles_and_invalidation(self):
        flags = serve.engine_flags(serve.options(["--mode", "decode", "--sequences", "2", "--interactivity"]))
        self.assertNotIn("--enforce-eager", flags)
        self.assertIn("interactivity", flags)
        self.assertEqual(json.loads(flags[flags.index("--compilation-config") + 1])["cudagraph_capture_sizes"], [1, 2])
        eager = serve.engine_flags(serve.options([]))
        self.assertIn("--enforce-eager", eager)
        self.assertEqual(eager[eager.index("--block-size") + 1], "256")
        smaller = serve.engine_flags(serve.options(["--block-size", "32"]))
        self.assertEqual(smaller[smaller.index("--block-size") + 1], "32")
        self.assertIn("--enable-prompt-tokens-details", smaller)
        spec = serve.engine_flags(serve.options(["--mode", "graphs", "--draft", "draft", "--draft-manifest", "draft.json"]))
        self.assertEqual(json.loads(spec[spec.index("--speculative-config") + 1])["method"], "dflash")
        self.assertIn("--no-async-scheduling", spec)
        self.assertIn("pochi_scheduler.PochiScheduler", spec)
        self.assertNotIn("--scheduler-cls", eager)
        self.assertIn("127.0.0.1", spec)
        fields = ["image", "hardware", flags, {"checksum": "a"}, None]
        key = serve.cache_key(*fields)
        self.assertEqual(key, serve.cache_key(*fields))
        for index in range(len(fields)):
            changed = fields.copy()
            changed[index] = "changed"
            self.assertNotEqual(key, serve.cache_key(*changed))

    def test_optimized_profile_allows_independent_trials_and_hides_private_names(self):
        default = serve.options(["--optimized"])
        self.assertEqual((default.mode, default.sequences, default.block_size, default.interactivity),
                         ("decode", 4, 32, True))
        args = serve.options(["--optimized", "--mode", "graphs", "--sequences", "2", "--no-interactivity",
                              "--served-model-name", "private-model", "--access-token-stdin", "--region", "private-region",
                              "--ram", "private-dir", "--source", "s3://private-bucket"])
        self.assertEqual((args.mode, args.sequences, args.interactivity), ("graphs", 2, False))
        with patch("sys.stdin.readline", side_effect=AssertionError), contextlib.redirect_stdout(io.StringIO()) as out:
            serve.main(args)
        self.assertEqual(json.loads(out.getvalue())["reader"], "token-stdin")
        self.assertNotIn("private", out.getvalue())

    def test_container_uses_read_only_inputs_and_isolated_cache(self):
        with tempfile.TemporaryDirectory() as root, patch("subprocess.Popen") as popen, patch("serve.log") as log:
            weights = Path(root)
            key = weights / "key"
            key.write_text("fake-secret")
            args = serve.options(["--key-file", str(key)])
            child = popen.return_value.__enter__.return_value
            child.stdout = iter(["Loading weights took 3 s\n", "Application startup complete.\n"])
            child.wait.return_value = 0
            with contextlib.redirect_stderr(io.StringIO()), patch("serve.check_ready") as ready:
                serve.run_server(args, serve.engine_flags(args), weights, "image", weights)
                ready.assert_called_once_with(args)
            cmd = " ".join(popen.call_args.args[0])
            self.assertNotIn("fake-secret", cmd)
            self.assertIn("dst=/model,readonly", cmd)
            self.assertIn("dst=/run/serving-key,readonly", cmd)
            self.assertIn("VLLM_CACHE_ROOT=/compile-cache", cmd)
            self.assertEqual([c.args[0] for c in log.call_args_list], ["container_start", "weights_loaded", "server_started"])

    def test_four_two_gpu_replicas_share_one_local_endpoint(self):
        args = serve.options(["--optimized", "--tensor-parallel-size", "2", "--data-parallel-size", "4"])
        with contextlib.redirect_stdout(io.StringIO()) as out:
            serve.main(args)
        preview = json.loads(out.getvalue())
        self.assertEqual(preview["totalSequences"], 16)
        self.assertEqual(preview["devices"], "0,1,2,3,4,5,6,7")
        flags = preview["engineFlags"]
        for flag, value in (("--tensor-parallel-size", "2"), ("--data-parallel-size", "4"),
                            ("--data-parallel-address", "127.0.0.1"), ("--api-server-count", "1")):
            self.assertEqual(flags[flags.index(flag) + 1], value)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            serve.options(["--tensor-parallel-size", "8", "--data-parallel-size", "2"])

    def test_parallel_docker_pins_only_requested_devices(self):
        with tempfile.TemporaryDirectory() as root, patch("subprocess.Popen") as popen, patch("serve.log"):
            weights = Path(root)
            key = weights / "key"
            key.write_text("fake-secret")
            args = serve.options(["--gpu", "2", "--key-file", str(key), "--tensor-parallel-size", "2"])
            child = popen.return_value.__enter__.return_value
            child.stdout = iter([])
            child.wait.return_value = 0
            serve.run_server(args, serve.engine_flags(args), weights, "image", weights)
            cmd = popen.call_args.args[0]
            self.assertEqual(cmd[cmd.index("--gpus") + 1], '"device=2,3"')
            self.assertIn("NCCL_SOCKET_IFNAME=lo", cmd)
            self.assertIn("VLLM_HOST_IP=127.0.0.1", cmd)

    def test_mount_owned_by_another_user_fails_before_launch(self):
        with tempfile.TemporaryDirectory() as root:
            weights = Path(root)
            weights.chmod(0o755)
            config = weights / "config.json"
            config.write_text("{}")
            config.chmod(0o600)
            with patch("serve.os.getuid", return_value=weights.stat().st_uid + 1):
                with self.assertRaisesRegex(PermissionError, "ownership"):
                    serve.check_mount_access(weights)
            serve.check_mount_access(weights)


if __name__ == "__main__":
    unittest.main()
