"""Prepare the pinned Mac speech payload from local archives. Never downloads or runs it."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import shutil
import stat
import subprocess
import tarfile
import tempfile

VOICE = Path(__file__).resolve().parent / "voice"
PIN_FILE = VOICE / "pins.json"
PINS = json.loads(PIN_FILE.read_text())
DEFAULT_CACHE = Path.home() / "Code/skink-gecko-builds/voice-assets"
DYLIBS = ("libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib")
HELPERS = ("recognize", "meeting-audio")
MIN_FREE = 15 * 1024**3


class VoiceError(Exception):
    pass


def regular(path):
    """Open a real file, not a link or device. Check its descriptor, not a prior stat."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise VoiceError(f"not a regular file: {path}")
    return os.fdopen(fd, "rb")


def digest_of(file):
    digest = hashlib.sha256()
    for block in iter(lambda: file.read(1024 * 1024), b""):
        digest.update(block)
    return digest.hexdigest()


def verify(file, size, digest, name):
    if os.fstat(file.fileno()).st_size != size or digest_of(file) != digest:
        raise VoiceError(f"size or SHA-256 mismatch: {name}")
    file.seek(0)


def check_file(path, size, digest):
    with regular(path) as file:
        verify(file, size, digest, path)


def unpack(cache, pin, output):
    """Hash the compressed input, then copy only the individually pinned regular files."""
    name = pin["url"].rsplit("/", 1)[-1]
    root = name.removesuffix(".tar.bz2")
    path = cache / pin["folder"] / name
    if not path.is_file():
        raise VoiceError(f"missing archive {path}\n  Place this pinned download there: {pin['url']}")
    found = set()
    total = 0
    with regular(path) as file:
        verify(file, pin["bytes"], pin["sha256"], path)
        with tarfile.open(fileobj=file, mode="r|bz2") as tar:
            for member in tar:
                parts = PurePosixPath(member.name).parts
                if (not parts or parts[0] != root or ".." in parts or "\\" in member.name
                        or parts in found or (not member.isdir() and not member.isfile())):
                    raise VoiceError(f"unexpected member in {name}: {member.name!r}")
                found.add(parts)
                total += member.size
                if len(found) > 128 or total > 300 * 1024**2:
                    raise VoiceError(f"archive exceeds voice staging limits: {name}")
                relative = "/".join(parts[1:])
                if relative not in pin["members"]:
                    continue
                dest, size, digest = pin["members"][relative]
                if not member.isfile() or member.size != size:
                    raise VoiceError(f"unexpected type or size for {member.name!r}")
                target = output / dest
                target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(member) as source, target.open("xb") as sink:
                    shutil.copyfileobj(source, sink, 1024 * 1024)
                check_file(target, size, digest)
    for relative in pin["members"]:
        if (root, *relative.split("/")) not in found:
            raise VoiceError(f"missing member {relative} in {name}")


def payload(arch):
    return {name: (size, digest) for pin in PINS["archives"] for name, size, digest in pin["members"].values()} | PINS["dylibSlices"][arch]


def validate_stage(path, arch):
    if path.is_symlink():
        raise VoiceError(f"voice cache stage is a symbolic link: {path}")
    for folder, dirs, _ in os.walk(path):
        for name in dirs:
            if (Path(folder) / name).is_symlink():
                raise VoiceError(f"symbolic link in voice cache: {Path(folder) / name}")
    for name, (size, digest) in payload(arch).items():
        check_file(path / name, size, digest)


def prepare(cache, arch):
    key = hashlib.sha256(PIN_FILE.read_bytes()).hexdigest()[:16]
    stage = cache / f"staged-{key}-{arch}"
    cache.mkdir(parents=True, exist_ok=True)
    with (cache / f".{stage.name}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not stage.exists():
            if shutil.disk_usage(cache).free < MIN_FREE:
                raise VoiceError("less than 15 GiB free; cannot stage the Mac speech files")
            with tempfile.TemporaryDirectory(prefix=".voice-", dir=cache) as tmp:
                output = Path(tmp) / "ready"
                for pin in PINS["archives"]:
                    unpack(cache, pin, output)
                for name in DYLIBS:
                    thin = Path(tmp) / name
                    subprocess.run(["/usr/bin/lipo", str(output / name), "-thin", arch, "-output", str(thin)], check=True)
                    thin.replace(output / name)
                validate_stage(output, arch)
                output.rename(stage)
        validate_stage(stage, arch)
    return stage


def smoke(stage):
    run = subprocess.run([stage.absolute() / "recognize", stage.absolute() / "p110"],
                         stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, timeout=15,
                         env={"PATH": "/usr/bin:/bin"}, check=True)
    if run.stdout != b"ready\n":
        raise VoiceError("recognize did not load the bundled model")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=os.environ.get("SKINK_VOICE_CACHE", DEFAULT_CACHE))
    parser.add_argument("--arch", choices=PINS["dylibSlices"], default=platform.machine())
    parser.add_argument("--smoke", type=Path, help="Check a freshly built local helper with EOF, no capture")
    args = parser.parse_args()
    try:
        if args.smoke is not None:
            smoke(args.smoke)
        else:
            print(prepare(args.cache.expanduser().resolve(), args.arch))
    except (OSError, VoiceError, tarfile.TarError, subprocess.SubprocessError, KeyError) as error:
        parser.exit(1, f"Mac speech files: {error}\nSee the Mac speech files section in README.md.\n")


if __name__ == "__main__":
    main()
