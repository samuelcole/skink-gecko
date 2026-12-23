"""No program in the app, or in the memory archive, may need a newer macOS than
Info.plist says: an older Mac would open the window, and that program wouldn't start.
    python3 scripts/check-macos.py "<path>/Skink Gecko.app" [Skink-Memory.zip]"""
import os
import plistlib
import struct
import sys
import zipfile
from collections import defaultdict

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


app, *archives = sys.argv[1:]
with open(os.path.join(app, "Contents/Info.plist"), "rb") as plist:
    oldest = parse(plistlib.load(plist)["LSMinimumSystemVersion"])
results = [check("the app", in_folder(app), oldest)] + [check(os.path.basename(path), in_zip(path), oldest) for path in archives]
sys.exit(not all(results))
