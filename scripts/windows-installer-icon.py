#!/usr/bin/env python3
"""Put Skink's icon and version in Firefox's unsigned 7z stub, or check a finished installer."""
import argparse
import mmap
import re
import struct
from pathlib import Path

RT_ICON, RT_GROUP_ICON, RT_VERSION = 3, 14, 16
DIRECTORY = 0x80000000


class Resources:
    def __init__(self, data):
        self.data = data
        pe, = struct.unpack_from('<I', data, 0x3C)
        if data[:2] != b'MZ' or data[pe:pe + 4] != b'PE\0\0':
            raise ValueError('not a PE executable')
        count, optional_size = struct.unpack_from('<H12xH', data, pe + 6)
        self.optional = pe + 24
        magic, = struct.unpack_from('<H', data, self.optional)
        self.directories = self.optional + {0x10B: 96, 0x20B: 112}[magic]
        self.sections = [self.optional + optional_size + 40 * i for i in range(count)]
        self.rva, self.size = struct.unpack_from('<II', data, self.directories + 16)
        self.base = self.offset(self.rva, self.size)

    def offset(self, rva, size):
        for section in self.sections:
            address, raw_size, raw = struct.unpack_from('<III', self.data, section + 12)
            if address <= rva < address + raw_size and rva + size <= address + raw_size:
                start = raw + rva - address
                if start + size <= len(self.data):
                    return start
        raise ValueError('unmapped PE resource data')

    def entries(self, relative):
        if not 0 <= relative <= self.size - 16:
            raise ValueError('invalid PE resource directory offset')
        pos = self.base + relative
        named, count = struct.unpack_from('<HH', self.data, pos + 12)
        if named or relative + 16 + count * 8 > self.size:
            raise ValueError('expected an in-bounds numeric resource directory')
        for i in range(count):
            yield struct.unpack_from('<II', self.data, pos + 16 + i * 8)

    def read(self, kinds=None):
        resources = {}
        for kind, names in self.entries(0):
            if kinds is not None and kind not in kinds:
                continue
            for name, languages in self.entries(names ^ DIRECTORY):
                for lang, leaf in self.entries(languages ^ DIRECTORY):
                    key = (kind, name, lang)
                    if key in resources or leaf + 16 > self.size:
                        raise ValueError('invalid PE resource entry')
                    rva, size, codepage = struct.unpack_from('<III', self.data, self.base + leaf)
                    start = self.offset(rva, size)
                    resources[key] = (codepage, self.data[start:start + size])
        return resources


def read_ico(path):
    data = Path(path).read_bytes()
    reserved, kind, count = struct.unpack_from('<HHH', data)
    if reserved or kind != 1 or not count:
        raise ValueError('expected a nonempty ICO file')
    images = []
    for i in range(count):
        entry = 6 + 16 * i
        size, start = struct.unpack_from('<II', data, entry + 8)
        if not size or start < 6 + 16 * count or start + size > len(data):
            raise ValueError('invalid ICO image range')
        images.append((data[entry:entry + 12], data[start:start + size]))
    return images


def check(data, images):
    icons = Resources(data).read({RT_ICON, RT_GROUP_ICON})
    groups = [(lang, group) for (kind, _, lang), (_, group) in icons.items()
              if kind == RT_GROUP_ICON]
    if len(groups) == 1:
        lang, group = groups[0]
        header = struct.pack('<HHH', 0, 1, len(images))
        if len(group) == 6 + 14 * len(images) and group.startswith(header):
            seen = set()
            for i, (entry, pixels) in enumerate(images):
                pos = 6 + 14 * i
                ident, = struct.unpack_from('<H', group, pos + 12)
                key = (RT_ICON, ident, lang)
                if group[pos:pos + 12] != entry or icons.get(key, (0, None))[1] != pixels:
                    break
                seen.add(key)
            else:
                if len(seen) == len(images) == len(icons) - 1:
                    return
    raise ValueError('expected exactly one Skink icon group, with every size and no extra icons')


def version_block(key, value=b'', text=False, children=()):
    # A VERSIONINFO node: its length, its value's length (in characters for text),
    # its type, its name, its value and its children, each on a 4-byte boundary.
    data = bytearray(6) + (key + '\0').encode('utf-16-le')
    for part in (value, *children):
        data += bytes(-len(data) % 4) + part
    struct.pack_into('<HHH', data, 0, len(data), len(value) // 2 if text else len(value), text)
    return bytes(data)


def version_resource(version, build):
    """What Windows shows under Details. The updater reads the build from ProductVersion."""
    numbers = [int(n) for n in version.split('.')][:3]
    numbers += [0] * (3 - len(numbers))
    high, low = numbers[0] << 16 | numbers[1], numbers[2] << 16 | min(build, 0xFFFF)
    fixed = struct.pack('<13I', 0xFEEF04BD, 0x10000, high, low, high, low, 0x3F, 0, 0x40004, 1, 0, 0, 0)
    strings = {
        'CompanyName': 'Skink',
        'FileDescription': 'Skink',
        'FileVersion': '.'.join(map(str, numbers + [build])),
        'ProductName': 'Skink',
        'ProductVersion': f'{version}+{build}',
    }
    table = version_block('040904b0', text=True, children=[
        version_block(key, (value + '\0').encode('utf-16-le'), True) for key, value in strings.items()])
    return version_block('VS_VERSION_INFO', fixed, children=[
        version_block('StringFileInfo', text=True, children=[table]),
        version_block('VarFileInfo', text=True, children=[
            version_block('Translation', struct.pack('<HH', 0x409, 1200))]),
    ])


def check_version(data, expected):
    found = [value for _, value in Resources(data).read({RT_VERSION}).values()]
    if found != [expected]:
        raise ValueError('expected exactly one version, naming Skink and this build')


def resource_section(resources, rva):
    # The stub has only numeric resource IDs. Keep every non-icon resource's
    # type, name, language, code page and bytes; lay out tables before payloads.
    tree = {}
    for (kind, name, lang), value in resources.items():
        tree.setdefault(kind, {}).setdefault(name, {})[lang] = value
    section = bytearray()
    leaves = []

    def directory(entries):
        start = len(section)
        section.extend(struct.pack('<IIHHHH', 0, 0, 0, 0, 0, len(entries)))
        section.extend(bytes(8 * len(entries)))
        for i, (ident, child) in enumerate(sorted(entries.items())):
            slot = start + 16 + 8 * i
            if isinstance(child, dict):
                struct.pack_into('<II', section, slot, ident, DIRECTORY | directory(child))
            else:
                leaves.append((slot, ident, child))
        return start

    directory(tree)
    end = len(section) + 16 * len(leaves)
    for slot, ident, (codepage, payload) in leaves:
        struct.pack_into('<II', section, slot, ident, len(section))
        section.extend(struct.pack('<IIII', rva + end, len(payload), codepage, 0))
        end += align(len(payload), 4)
    for _, _, (_, payload) in leaves:
        section.extend(payload)
        section.extend(bytes(-len(payload) % 4))
    return section


def align(size, alignment):
    return size + (-size % alignment)


def check_header(before, after, fields):
    # Every byte before .rsrc outside these six 32-bit fields must stay put.
    start = 0
    for offset in sorted(fields) + [len(before)]:
        if before[start:offset] != after[start:offset]:
            raise ValueError('rebranding changed unexpected PE header or section bytes')
        start = offset + 4


def replace(data, images, version):
    pe = Resources(data)
    last = pe.sections[-1]
    virtual_size, address, raw_size, raw = struct.unpack_from('<IIII', data, last + 8)
    section_align, file_align = struct.unpack_from('<II', data, pe.optional + 32)
    signed = any(struct.unpack_from('<II', data, pe.directories + 32))
    # Do not move any other section or touch a signed/bundled executable.
    if (signed or data[last:last + 8] != b'.rsrc\0\0\0' or raw + raw_size != len(data)
            or (address, raw) != (pe.rva, pe.base) or pe.size > virtual_size
            or any(struct.unpack_from('<I', data, s + 12)[0] >= address
                   or sum(struct.unpack_from('<II', data, s + 16)) > raw
                   for s in pe.sections[:-1])):
        raise ValueError('expected an unsigned stub ending in its .rsrc section')
    resources = pe.read()
    groups = [key for key in resources if key[0] == RT_GROUP_ICON]
    if len(groups) != 1:
        raise ValueError('expected exactly one original icon group')
    group_key, = groups
    lang = group_key[2]
    kept = {key: value for key, value in resources.items()
            if key[0] not in (RT_ICON, RT_GROUP_ICON, RT_VERSION)}
    kept[RT_VERSION, 1, lang] = (0, version)
    group = bytearray(struct.pack('<HHH', 0, 1, len(images)))
    for ident, (entry, pixels) in enumerate(images, 1):
        group.extend(entry + struct.pack('<H', ident))
        kept[RT_ICON, ident, lang] = (0, pixels)
    kept[group_key] = (0, group)

    section = resource_section(kept, address)
    before = data[:raw]
    header = bytearray(before)
    size = align(len(section), file_align)
    initialized, = struct.unpack_from('<I', data, pe.optional + 8)
    fields = {
        pe.optional + 8: initialized - raw_size + size,          # SizeOfInitializedData
        pe.optional + 56: align(address + len(section), section_align),  # SizeOfImage
        pe.optional + 64: 0,                                    # CheckSum (signing comes later)
        pe.directories + 20: len(section),                       # Resource directory size
        last + 8: len(section),                                  # .rsrc VirtualSize
        last + 16: size,                                         # .rsrc SizeOfRawData
    }
    for offset, value in fields.items():
        struct.pack_into('<I', header, offset, value)
    check_header(before, header, list(fields))
    return header + section + bytes(size - len(section))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('icon', help='Skink ICO file')
    parser.add_argument('exe', help='installer to check or unsigned stub to read')
    parser.add_argument('version', help="the app's version and build, such as 162.0.1+7")
    parser.add_argument('--output', help='write a rebranded stub to a new file')
    args = parser.parse_args()
    try:
        match = re.fullmatch(r'(\d+(?:\.\d+)*)\+([1-9]\d*)', args.version)
        if not match:
            raise ValueError(f'expected <version>+<build>, got {args.version}')
        version = version_resource(match[1], int(match[2]))
        images = read_ico(args.icon)
        with open(args.exe, 'rb') as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as data:
            if args.output:
                branded = replace(data, images, version)
                check(branded, images)
                check_version(branded, version)
                with open(args.output, 'xb') as output:
                    output.write(branded)
            else:
                check(data, images)
                check_version(data, version)
    except (OSError, ValueError, KeyError, struct.error) as error:
        parser.exit(1, f'{args.exe}: {error}\n')
    print(f'{args.output or args.exe}: all {len(images)} Skink icon sizes, no other icons, version {args.version}')


if __name__ == '__main__':
    main()
