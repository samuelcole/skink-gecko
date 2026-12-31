"""Check that every DLL a folder's programs import is in that folder or part of Windows itself.

    python3 scripts/check-dlls.py <folder>
    python3 scripts/check-dlls.py --tree <folder>    for Python, whose packages load their own
                                                     DLLs from anywhere in the folder

A build machine has Visual C++'s runtime in System32 and a clean Windows doesn't,
so this goes by name, never by what the current machine happens to have.
"""

import struct
import sys
from pathlib import Path

WINDOWS = {"winspool.drv"} | {name + ".dll" for name in """
    aclui activeds advapi32 avrt bcp47langs bcrypt bcryptprimitives cabinet cfgmgr32 combase comctl32
    comdlg32 coremessaging credui crypt32 cryptbase d3d11 d3dcompiler_47 dbghelp dcomp dhcpcsvc dnsapi
    dsound dwmapi dxgi gdi32 hid imagehlp imm32 iphlpapi kernel32 kernelbase ktmw32 loadperf lz32 mpr
    mscms msi msimg32 msvcrt mswsock ncrypt netapi32 ninput normaliz ntdll ntdsapi odbc32 ole32
    oleacc oleaut32 pdh powrprof profapi propsys psapi query rasapi32 rometadata rpcrt4 secur32
    setupapi sfc shcore shell32 shlwapi synchronization ucrtbase uiautomationcore urlmon user32
    userenv uxtheme version wevtapi windowscodecs winhttp wininet winmm wintrust wldap32 ws2_32
    wsock32 wtsapi32 xmllite
""".split()}


def imports(path):
    data = path.read_bytes()
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    if data[:2] != b"MZ" or data[pe:pe + 4] != b"PE\0\0":
        raise ValueError(f"{path} isn't a Windows program")
    count, optional_size = struct.unpack_from("<H12xH", data, pe + 6)
    optional = pe + 24
    directories = optional + (112 if struct.unpack_from("<H", data, optional)[0] == 0x20B else 96)
    sections = [struct.unpack_from("<4I", data, optional + optional_size + 40 * i + 8) for i in range(count)]

    def offset(rva):
        for size, start, raw_size, raw in sections:
            if start <= rva < start + max(size, raw_size):
                return rva - start + raw
        raise ValueError(f"{path} has a bad address {rva:#x}")

    names = set()
    # Directory 1 is imports, 13 is delay-loaded imports: (index, entry size, where the name's address is).
    for index, size, name in ((1, 20, 12), (13, 32, 4)):
        table = struct.unpack_from("<I", data, directories + 8 * index)[0]
        if not table:
            continue
        entry = offset(table)
        while address := struct.unpack_from("<I", data, entry + name)[0]:
            start = offset(address)
            names.add(data[start:data.index(b"\0", start)].decode("ascii").lower())
            entry += size
    return names


tree = sys.argv[1] == "--tree"
folder = Path(sys.argv[-1])
files = [p for p in (folder.rglob("*") if tree else folder.iterdir())
         if p.suffix.lower() in (".exe", ".dll", ".pyd")]
if not files:
    sys.exit(f"No programs in {folder}")
present = {p.name.lower() for p in files}
missing = sorted(
    f"{p.name} needs {name}" for p in files for name in imports(p)
    if name not in present and name not in WINDOWS and not name.startswith(("api-ms-win-", "ext-ms-win-"))
)
if missing:
    sys.exit("\n".join(missing))
