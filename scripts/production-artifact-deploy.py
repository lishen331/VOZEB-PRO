#!/usr/bin/env python3
"""Single production deployment entry point; never accepts or builds source."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time

if os.name == "posix":
    import fcntl


ROOT = Path("/opt/vozeb-pro/production")
REPOSITORY = "ghcr.io/lishen331/vozeb-pro"
MIRROR = "ghcr.nju.edu.cn/lishen331/vozeb-pro"
CONTAINERS = ("vozeb-pro", "vozeb-pro-generation-worker")
SERVICES = ("app", "generation-worker")
PROBES = ("http://127.0.0.1:3000", "https://gammatv.gammablue-x.com", "https://edu.gammablue-x.com")


def valid_image(value):
    return re.fullmatch(re.escape(REPOSITORY) + r"@sha256:[0-9a-f]{64}", value) is not None


def replace_image(data, image):
    if len(re.findall(rb"(?m)^\s*(?:export\s+)?VOZEB_PRO_IMAGE\s*=", data)) != 1:
        raise ValueError("expected one VOZEB_PRO_IMAGE assignment in .env")
    result, count = re.subn(rb"(?m)^VOZEB_PRO_IMAGE=[^\r\n]*", lambda _: b"VOZEB_PRO_IMAGE=" + image.encode("ascii"), data)
    if count != 1:
        raise ValueError("expected a canonical VOZEB_PRO_IMAGE assignment")
    return result


def atomic_write(path, data):
    fd, name = tempfile.mkstemp(prefix=".artifact-gate-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def run(*args, timeout=20, env=None):
    proc = subprocess.run(args, check=False, capture_output=True, text=True, timeout=timeout, env=env)
    if proc.returncode:
        # Do not echo Docker/Compose diagnostics containing deployment secrets.
        raise RuntimeError(f"{args[0]} command failed (exit {proc.returncode})")
    return proc.stdout.strip()


def image_id(reference):
    value = run("docker", "image", "inspect", "--format", "{{.Id}}", reference)
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", value):
        raise RuntimeError("cannot determine image ID")
    return value


def lock(root):
    if os.name != "posix":
        raise RuntimeError("the production gate requires a Linux host")
    stream = (root / ".artifact-deploy.lock").open("a")
    try:
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        stream.close()
        raise RuntimeError("another deployment is already holding the host lock") from None
    return stream


def running_ids():
    result = []
    for container in CONTAINERS:
        image, running = run("docker", "container", "inspect", "--format", "{{.Image}} {{.State.Running}}", container).split()
        if running != "true":
            raise RuntimeError(f"{container} is not running")
        result.append(image)
    return result


def probe(expected):
    if running_ids() != [expected] * len(CONTAINERS):
        raise RuntimeError("app and worker do not both use the expected image")
    for origin in PROBES:
        data = json.loads(run("curl", "-fsS", "--max-time", "6", origin + "/api/health/ready", timeout=8))["data"]
        if not (data.get("ready") and data.get("database", {}).get("healthy") and data.get("database", {}).get("schemaReady") and data.get("generationWorker", {}).get("healthy")):
            raise RuntimeError("application, database or worker is not ready")


def switch(root, ref):
    env = os.environ.copy()
    for key in tuple(env):
        if key.startswith(("COMPOSE_", "DOCKER_")):
            env.pop(key)
    env["VOZEB_PRO_IMAGE"] = ref
    run("docker", "compose", "--project-directory", str(root), "--env-file", str(root / ".env"), "-f", str(root / "compose.production.yml"), "up", "-d", "--no-build", "--pull", "never", "--no-deps", *SERVICES, env=env, timeout=120)


def wait_ready(expected):
    end = time.monotonic() + 150
    while True:
        try:
            probe(expected)
            return
        except (RuntimeError, ValueError, KeyError, subprocess.TimeoutExpired):
            if time.monotonic() >= end:
                raise RuntimeError("readiness deadline exceeded") from None
            time.sleep(4)


def obtain(ref, local_only):
    try:
        return ref, image_id(ref)
    except RuntimeError:
        if local_only:
            raise
    digest = ref.split("@", 1)[1]
    for candidate in (MIRROR + "@" + digest, ref):
        try:
            run("docker", "pull", candidate, timeout=900)
            return candidate, image_id(candidate)
        except (RuntimeError, subprocess.TimeoutExpired):
            print("digest pull failed; trying remaining configured source", file=sys.stderr)
    raise RuntimeError("verified digest unavailable; no containers were switched")


def deploy(root, image, revision, compose_hash, local_only=False, check_only=False, expected_baseline=None):
    if not valid_image(image):
        raise ValueError("only a canonical GHCR sha256 digest is accepted")
    with lock(root):
        env = root / ".env"
        compose = root / "compose.production.yml"
        if any(p.is_symlink() or not p.is_file() for p in (env, compose)):
            raise ValueError("expected regular production .env and compose files")
        if hashlib.sha256(compose.read_bytes()).hexdigest() != compose_hash:
            raise ValueError("production compose does not match the reviewed compose; no switch")
        old_data = env.read_bytes()
        replace_image(old_data, image)
        old_ref = re.search(rb"(?m)^VOZEB_PRO_IMAGE=([^\r\n]+)", old_data)[1].decode("ascii")
        old = image_id(old_ref)
        if expected_baseline is not None and old != expected_baseline:
            raise RuntimeError("production changed after the hotfix candidate was reviewed")
        if running_ids() != [old] * len(CONTAINERS):
            raise RuntimeError("running app/worker differ from persisted baseline; reconcile before deploying")
        if check_only:
            probe(old)
            print("baseline, shared lock, compose and readiness verified; no switch")
            return
        effective_ref, expected = obtain(image, local_only)
        actual_revision = run("docker", "image", "inspect", "--format", '{{index .Config.Labels "org.opencontainers.image.revision"}}', effective_ref)
        if actual_revision != revision:
            raise RuntimeError("image source revision differs from reviewed CI revision")
        candidate_data = replace_image(old_data, effective_ref)
        try:
            switch(root, effective_ref)
            wait_ready(expected)
            atomic_write(env, candidate_data)
        except (Exception, KeyboardInterrupt):
            # Persistent .env normally still points to the previous image. Restore
            # exact bytes even if the error followed the atomic rename.
            if env.read_bytes() != old_data:
                atomic_write(env, old_data)
            try:
                switch(root, old_ref)
                wait_ready(old)
            except (Exception, KeyboardInterrupt) as error:
                raise RuntimeError("DEPLOY FAILED; rollback attempted but not verified") from error
            raise RuntimeError("DEPLOY FAILED; previous app/worker and .env verified restored") from None
        print(f"deployed {image}; app/worker and all readiness checks passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", help="canonical GHCR image @sha256 digest")
    parser.add_argument("revision", help="reviewed CI source commit (full SHA)")
    parser.add_argument("compose_sha256", help="SHA-256 of reviewed production compose")
    parser.add_argument("--hotfix", action="store_true", help="require verified, unchanged production baseline")
    parser.add_argument("--local-only", action="store_true", help="require canonical digest already present")
    parser.add_argument("--check-only", action="store_true", help="verify existing baseline; never pull or switch")
    parser.add_argument("--expected-baseline", help="required by the hotfix runbook: observed production Docker image ID")
    args = parser.parse_args()
    if args.hotfix and not args.expected_baseline:
        parser.error("--hotfix requires --expected-baseline")
    if args.expected_baseline is not None and not re.fullmatch(r"sha256:[0-9a-f]{64}", args.expected_baseline):
        parser.error("invalid expected baseline image ID")
    if not re.fullmatch(r"[0-9a-f]{40}", args.revision) or not re.fullmatch(r"[0-9a-f]{64}", args.compose_sha256):
        parser.error("invalid revision or compose hash")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.getsignal(signal.SIGINT))
    try:
        deploy(ROOT, args.image, args.revision, args.compose_sha256, args.local_only, args.check_only, args.expected_baseline)
    except (RuntimeError, ValueError, OSError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
