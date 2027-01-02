"""No program in the app, or in the memory archive, may need a newer macOS than
Info.plist says: an older Mac would open the window, and that program wouldn't start.
    python3 scripts/check-macos.py [--signed] "<path>/Skink Gecko.app" [Skink-Memory.zip]"""
import argparse
import os
from pathlib import Path
import plistlib
import re
import struct
import subprocess
import sys
import zipfile
from collections import defaultdict

from voice_assets import DYLIBS, HELPERS, PINS, VOICE, VoiceError, check_file, digest_of, payload, regular

# 64-bit programs, and universal ones. Java classes share the second number, with a version where the count is.
THIN, FAT = b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe"
# Kinds of program nothing here should be: 32-bit, the other byte order, and universal ones over 4 GB.
OTHER = {b"\xce\xfa\xed\xfe", b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf", b"\xca\xfe\xba\xbf", b"\xbf\xba\xfe\xca", b"\xbe\xba\xfe\xca"}
LC_VERSION_MIN_MACOSX, LC_BUILD_VERSION, MACOS = 0x24, 0x32, 1


def version(value):
    return value >> 16, value >> 8 & 0xFF


def parse(text):
    return tuple(int(part) for part in (text.split(".") + ["0"])[:2])


def show(value):
    return ".".join(map(str, value))


def needs(data):
    """The oldest macOS for each architecture in a Mach-O file; nothing for any other file."""
    starts = []
    if data[:4] == THIN:
        starts = [0]
    elif data[:4] == FAT:
        starts = [struct.unpack_from(">5I", data, 8 + 20 * i)[2] for i in range(struct.unpack_from(">I", data, 4)[0])]
    for start in starts:
        if data[start:start + 4] != THIN:
            raise struct.error
        at = start + 32
        for _ in range(struct.unpack_from("<I", data, start + 16)[0]):
            command, size = struct.unpack_from("<II", data, at)
            if size < 8:
                raise struct.error
            if command == LC_BUILD_VERSION and struct.unpack_from("<I", data, at + 8)[0] == MACOS:
                yield version(struct.unpack_from("<I", data, at + 12)[0])
            elif command == LC_VERSION_MIN_MACOSX:
                yield version(struct.unpack_from("<I", data, at + 8)[0])
            at += size


def in_folder(root):
    for folder, _, names in os.walk(root):
        for name in names:
            path = os.path.join(folder, name)
            if not os.path.islink(path):
                with open(path, "rb") as file:
                    yield os.path.relpath(path, root), file


def in_zip(path):
    with zipfile.ZipFile(path) as archive:
        for entry in archive.infolist():
            if not entry.is_dir():
                with archive.open(entry) as file:
                    yield entry.filename, file


def check(where, files, oldest):
    found, late, unread = 0, defaultdict(list), []
    for name, file in files:
        head = file.read(4)
        if head not in OTHER | {THIN, FAT}:
            continue
        data = head + file.read()
        if head == FAT and int.from_bytes(data[4:8], "big") >= 20:
            continue  # a Java class
        try:
            oldest_needed = list(needs(data))
        except struct.error:
            oldest_needed = []
        if not oldest_needed:
            unread.append(name)
        for need in oldest_needed:
            found += 1
            if need > oldest:
                late[need].append(name)
    if not found:
        print(f"FAIL found no programs in {where}")
        return False
    for need, names in sorted(late.items(), reverse=True):
        more = f" and {len(names) - 3} more" if len(names) > 3 else ""
        print(f"FAIL {where}: {len(names)} need macOS {show(need)}, but Info.plist says {show(oldest)}: {', '.join(names[:3])}{more}")
    if unread:
        print(f"FAIL {where}: can't tell which macOS {len(unread)} need: {', '.join(unread[:3])}")
    if not late and not unread:
        print(f"ok   all {found} programs in {where} run on macOS {show(oldest)}")
    return not late and not unread


def tool(name, *args):
    return subprocess.run([f"/usr/bin/{name}", *args], check=True, capture_output=True, text=True, timeout=120)


def verify_loader(root):
    paths = {
        "recognize": {"@rpath/libsherpa-onnx-c-api.dylib"},
        "libsherpa-onnx-c-api.dylib": {"@rpath/libsherpa-onnx-c-api.dylib", "@rpath/libonnxruntime.dylib"},
        "libonnxruntime.dylib": {"@rpath/libonnxruntime.dylib"},
    }
    for name, expected in paths.items():
        program = root / name
        lines = tool("otool", "-L", program).stdout.splitlines()[1:]
        deps = {line.strip().split(" (", 1)[0] for line in lines if line.strip()}
        local = {dep for dep in deps if not dep.startswith(("/usr/lib/", "/System/Library/"))}
        loads = tool("otool", "-l", program).stdout
        rpaths = re.findall(r"^\s*path (.*?) \(offset \d+\)$", loads, re.M)
        # Only the helper needs an rpath. Libraries may contain @loader_path
        # or @executable_path, both of which are within this same directory.
        if local != expected or set(rpaths) - {"@executable_path", "@loader_path"} or (
                name == "recognize" and rpaths != ["@executable_path"]):
            raise VoiceError(f"unexpected library install names or rpaths in {name}: {sorted(local)}, {rpaths}")


def signature_team(path):
    meta = tool("codesign", "-dv", "--verbose=4", path).stderr
    team = re.search(r"^TeamIdentifier=([A-Z0-9]+)$", meta, re.M)
    runtime = re.search(r"flags=0x[0-9a-f]+\([^)]*\bruntime\b", meta)
    if not team or not runtime or "Authority=Developer ID Application:" not in meta:
        raise VoiceError(f"not hardened Developer ID code: {path.name}")
    return team.group(1)


def verify_no_voice(app):
    if os.path.lexists(app / "Contents/Resources/bin/parakeet"):
        raise VoiceError("speech files in an ordinary build; set SKINK_VOICE=1 to check a build meant to have them")
    print("ok   no speech files")


def verify_voice(app, info, signed):
    root = app / "Contents/Resources/bin/parakeet"
    if root.is_symlink() or not root.is_dir():
        raise VoiceError("missing bundled parakeet directory")
    if signed and "uses the microphone for dictation" not in str(info.get("NSMicrophoneUsageDescription", "")):
        raise VoiceError("NSMicrophoneUsageDescription in Info.plist must disclose Skink’s use for dictation")
    arch = tool("lipo", "-archs", app / "Contents/MacOS" / info["CFBundleExecutable"]).stdout.strip()
    if arch not in PINS["dylibSlices"]:
        raise VoiceError(f"unsupported app architecture: {arch!r}")
    notices = {f"licenses/{path.name}": path for path in (VOICE / "licenses").glob("*.txt")}
    if not notices:
        raise VoiceError("missing the pinned speech notices in this checkout")
    pins = {name: trace for name, trace in payload(arch).items() if not name.startswith("include/")}
    expected = set(pins) | set(notices) | set(HELPERS)
    actual = set()
    for entry in root.rglob("*"):
        name = entry.relative_to(root).as_posix()
        if entry.is_symlink() or (name not in {"p110", "licenses"} if entry.is_dir() else not entry.is_file()):
            raise VoiceError(f"unexpected member in parakeet: {name}")
        if entry.is_file():
            actual.add(name)
    if actual != expected:
        raise VoiceError(f"missing voice files: {sorted(expected - actual)}; unexpected: {sorted(actual - expected)}")
    for name, (size, sha) in pins.items():
        # Developer ID signing changes the Mach-O bytes, not the models.
        if not signed or name not in DYLIBS:
            check_file(root / name, size, sha)
    for name, path in notices.items():
        with regular(path) as file:
            check_file(root / name, path.stat().st_size, digest_of(file))
    for name in (*DYLIBS, *HELPERS):
        if tool("lipo", "-archs", root / name).stdout.strip() != arch:
            raise VoiceError(f"architecture of {name} differs from the app ({arch})")
    for name in HELPERS:
        if not os.access(root / name, os.X_OK):
            raise VoiceError(f"helper {name} is not executable")
    verify_loader(root)
    if signed:
        team = signature_team(app)
        for name in (*DYLIBS, *HELPERS):
            tool("codesign", "--verify", "--strict", root / name)
            if signature_team(root / name) != team:
                raise VoiceError(f"signing team differs from the app for {name}")
        entitlements = tool("codesign", "-d", "--entitlements", "-", "--xml", app).stdout
        if plistlib.loads(entitlements.encode()).get("com.apple.security.device.audio-input") is not True:
            raise VoiceError("signed app has no audio-input entitlement")
    print("ok   pinned Mac speech models and notices, helpers and bundled library links")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--signed", action="store_true")
    parser.add_argument("app", type=Path)
    parser.add_argument("archives", nargs="*")
    args = parser.parse_args()
    try:
        with (args.app / "Contents/Info.plist").open("rb") as plist:
            info = plistlib.load(plist)
        oldest = parse(info["LSMinimumSystemVersion"])
        if os.environ.get("SKINK_VOICE") == "1":
            verify_voice(args.app, info, args.signed)
        else:
            verify_no_voice(args.app)
        results = [check("the app", in_folder(args.app), oldest)] + [
            check(os.path.basename(path), in_zip(path), oldest) for path in args.archives
        ]
        return 0 if all(results) else 1
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, VoiceError, plistlib.InvalidFileException) as error:
        print(f"FAIL Mac package: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
