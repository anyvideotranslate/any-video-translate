"""Inspect the final merged binary manifest in an APK, without Android SDK tools.

Usage: python3 scripts/inspect-android-apk.py path/to/app.apk
Reads only. Never unpacks or executes APK contents.
"""
import hashlib
import json
import struct
import sys
import zipfile
from pathlib import Path


def inspect_manifest(data):
    def u16(pos):
        return struct.unpack_from("<H", data, pos)[0]

    def u32(pos):
        return struct.unpack_from("<I", data, pos)[0]

    if u16(0) != 0x0003 or u32(4) != len(data):
        raise ValueError("Not an Android binary XML document")
    strings = []
    result = {"permissions": [], "declaredPermissions": []}
    pos = u16(2)
    while pos < len(data):
        kind, header_size, size = struct.unpack_from("<HHI", data, pos)
        if size < header_size or size < 8 or pos + size > len(data):
            raise ValueError("Invalid binary XML chunk")
        if kind == 0x0001:
            count, flags, start = u32(pos + 8), u32(pos + 16), u32(pos + 20)
            strings = []
            for index in range(count):
                cursor = pos + start + u32(pos + header_size + index * 4)
                if flags & 0x100:  # UTF-8 has character and byte lengths.
                    for _ in range(2):
                        length = data[cursor]
                        cursor += 1
                        if length & 0x80:
                            length = ((length & 0x7F) << 8) | data[cursor]
                            cursor += 1
                    text = data[cursor:cursor + length].decode("utf-8")
                else:
                    length = u16(cursor)
                    cursor += 2
                    if length & 0x8000:
                        length = ((length & 0x7FFF) << 16) | u16(cursor)
                        cursor += 2
                    text = data[cursor:cursor + length * 2].decode("utf-16le")
                strings.append(text)
        elif kind == 0x0102:
            ext = pos + header_size
            tag = strings[u32(ext + 4)]
            first = ext + u16(ext + 8)
            stride, count = u16(ext + 10), u16(ext + 12)
            attrs = {}
            for index in range(count):
                attr = first + index * stride
                name, raw, value_type, value = (
                    strings[u32(attr + 4)], u32(attr + 8),
                    data[attr + 15], u32(attr + 16),
                )
                attrs[name] = (
                    strings[raw] if raw != 0xFFFFFFFF else
                    strings[value] if value_type == 0x03 else value
                )
            if tag == "manifest":
                result.update({key: attrs[key] for key in
                               ("package", "versionCode", "versionName") if key in attrs})
            elif tag.startswith("uses-permission"):
                result["permissions"].append(attrs)
            elif tag == "permission":
                result["declaredPermissions"].append(attrs)
            elif tag == "uses-sdk":
                result["sdk"] = attrs
        pos += size
    return result


def inspect_apk(path):
    with zipfile.ZipFile(path) as apk:
        result = inspect_manifest(apk.read("AndroidManifest.xml"))
    with path.open("rb") as file:
        result["sha256"] = hashlib.file_digest(file, "sha256").hexdigest()
    result["sizeBytes"] = path.stat().st_size
    return result


if __name__ == "__main__":
    print(json.dumps(inspect_apk(Path(sys.argv[1])), indent=2, ensure_ascii=False))
