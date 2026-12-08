import hashlib
import importlib.util
from contextlib import nullcontext
from tempfile import TemporaryDirectory
from unittest.mock import patch, Mock, call
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("gate", Path(__file__).with_name("production-artifact-deploy.py"))
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class Contract(unittest.TestCase):
    def test_rejects_tags_and_shell_input(self):
        for image in ("latest", "ghcr.io/lishen331/vozeb-pro:sha-abc", "other@sha256:" + "a" * 64, "ghcr.io/lishen331/vozeb-pro@sha256:" + "!" * 64):
            self.assertFalse(gate.valid_image(image))
        self.assertTrue(gate.valid_image("ghcr.io/lishen331/vozeb-pro@sha256:" + "a" * 64))

    def test_env_edit_preserves_other_bytes_and_rejects_duplicates(self):
        old = b"# hi\nVOZEB_PRO_IMAGE=prior\nPASSWORD=p\\x\n"
        self.assertEqual(gate.replace_image(old, "candidate"), b"# hi\nVOZEB_PRO_IMAGE=candidate\nPASSWORD=p\\x\n")
        for invalid in (b"PASSWORD=x\n", b"VOZEB_PRO_IMAGE=a\nVOZEB_PRO_IMAGE=b\n", b"export VOZEB_PRO_IMAGE=a\n"):
            with self.assertRaises(ValueError):
                gate.replace_image(invalid, "candidate")


class Transaction(unittest.TestCase):
    candidate = "ghcr.io/lishen331/vozeb-pro@sha256:" + "a" * 64
    revision = "b" * 40
    previous = "sha256:" + "c" * 64
    new_id = "sha256:" + "d" * 64

    def test_switch_calls_compose_only_for_app_and_worker(self):
        with patch.object(gate, "run") as run:
            root = Path("/opt/vozeb-pro/production")
            gate.switch(root, self.candidate)
        self.assertEqual(run.call_args.args[-8:], ("up", "-d", "--no-build", "--pull", "never", "--no-deps", "app", "generation-worker"))
        self.assertEqual(run.call_args.kwargs["env"]["VOZEB_PRO_IMAGE"], self.candidate)

    def test_success_persists_after_health_only(self):
        self.exercise()

    def test_health_failure_rolls_back_without_build_or_database(self):
        self.exercise(fail=True)

    def test_compose_mismatch_fails_closed(self):
        self.exercise(bad_compose=True)

    def test_check_mode_never_pulls_or_switches(self):
        self.exercise(check=True)

    def test_stale_baseline_never_switches(self):
        with TemporaryDirectory() as temp, patch.multiple(gate, lock=Mock(return_value=nullcontext()), image_id=Mock(return_value=self.previous), obtain=Mock(), switch=Mock()):
            root = Path(temp)
            (root / ".env").write_bytes(b"VOZEB_PRO_IMAGE=previous\n")
            (root / "compose.production.yml").write_bytes(b"fixture")
            with self.assertRaisesRegex(RuntimeError, "production changed"):
                gate.deploy(root, self.candidate, self.revision, hashlib.sha256(b"fixture").hexdigest(), expected_baseline=self.new_id)
            gate.obtain.assert_not_called()
            gate.switch.assert_not_called()

    def test_revision_mismatch_never_switches(self):
        self.exercise(bad_revision=True)

    @unittest.skipUnless(gate.os.name == "posix", "requires Linux flock")
    def test_both_callers_share_exclusive_lock(self):
        with TemporaryDirectory() as temp, gate.lock(Path(temp)):
            with self.assertRaisesRegex(RuntimeError, "host lock"):
                gate.lock(Path(temp))

    def exercise(self, fail=False, bad_compose=False, check=False, bad_revision=False):
        old = b"VOZEB_PRO_IMAGE=previous\nPASSWORD=sentinel\n"
        with TemporaryDirectory() as temp:
            root = Path(temp)
            env = root / ".env"
            env.write_bytes(old)
            (root / "compose.production.yml").write_bytes(b"fixture")
            compose_hash = hashlib.sha256(b"fixture").hexdigest()
            def wait(image_id):
                self.assertEqual(env.read_bytes(), old)
                if fail and image_id == self.new_id:
                    raise RuntimeError("unhealthy")
            mocks = dict(lock=Mock(side_effect=lambda _: nullcontext()), image_id=Mock(return_value=self.previous), running_ids=Mock(return_value=[self.previous] * 2), obtain=Mock(return_value=(self.candidate, self.new_id)), switch=Mock(), wait_ready=Mock(side_effect=wait), probe=Mock(), run=Mock(return_value=self.revision if not bad_revision else "other"))
            with patch.multiple(gate, **mocks):
                if bad_compose or bad_revision or fail:
                    with self.assertRaisesRegex((ValueError, RuntimeError), "reviewed compose" if bad_compose else "source revision" if bad_revision else "verified restored"):
                        gate.deploy(root, self.candidate, self.revision, "0" * 64 if bad_compose else compose_hash)
                else:
                    gate.deploy(root, self.candidate, self.revision, compose_hash, check_only=check)
                if check or bad_compose:
                    mocks["obtain"].assert_not_called()
                if check or bad_compose or bad_revision:
                    mocks["switch"].assert_not_called()
                if fail:
                    self.assertEqual(mocks["switch"].call_args_list, [call(root, self.candidate), call(root, "previous")])
                    self.assertEqual(mocks["wait_ready"].call_args_list, [call(self.new_id), call(self.previous)])
                self.assertEqual(env.read_bytes(), old if fail or bad_compose or bad_revision or check else gate.replace_image(old, self.candidate))


if __name__ == "__main__":
    unittest.main()
