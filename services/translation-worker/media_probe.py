"""One bounded container probe; no pixel/audio decoding or whole-stream scan."""
import json
import math
import subprocess
import struct
import time
from pathlib import Path


def _clock(file, start, stop):
    file.seek(start)
    raw = file.read(min(32, stop - start))
    offset = 20 if raw and raw[0] == 1 else 12
    if len(raw) < offset + (12 if offset == 20 else 8):
        return None, None
    scale = struct.unpack_from(">I", raw, offset)[0]
    ticks = struct.unpack_from(">Q" if offset == 20 else ">I", raw, offset + 4)[0]
    return scale, ticks if ticks not in (0, 0xffffffff, 0xffffffffffffffff) else None


def _fragment_duration(file, end, scales, defaults):
    """Read fragment timing tables only, seeking past all encoded media."""
    earliest, latest = {}, {}
    deadline = time.monotonic() + 3
    samples = 0
    for kind, start, stop in _boxes(file, 0, end):
        if time.monotonic() > deadline:
            return None
        if kind != b"moof":
            continue
        for atom, begin, finish in _boxes(file, start, stop):
            if atom != b"traf":
                continue
            children = list(_boxes(file, begin, finish))
            track, default, base = None, None, None
            for child, a, b in children:
                file.seek(a)
                raw = file.read(min(32, b - a))
                if child == b"tfhd" and len(raw) >= 8:
                    flags = int.from_bytes(raw[1:4], "big")
                    track = int.from_bytes(raw[4:8], "big")
                    offset = 8 + (8 if flags & 1 else 0) + (4 if flags & 2 else 0)
                    default = (int.from_bytes(raw[offset:offset + 4], "big")
                               if flags & 8 and len(raw) >= offset + 4 else defaults.get(track))
                elif child == b"tfdt" and len(raw) >= (12 if raw[0] == 1 else 8):
                    base = int.from_bytes(raw[4:12] if raw[0] == 1 else raw[4:8], "big")
            if track not in scales or not scales[track]:
                return None
            base = latest.get(track, 0) if base is None else base
            ticks = 0
            for child, a, b in children:
                if child != b"trun":
                    continue
                file.seek(a)
                raw = file.read(8)
                if len(raw) < 8:
                    return None
                flags = int.from_bytes(raw[1:4], "big")
                count = int.from_bytes(raw[4:8], "big")
                samples += count
                offset = a + 8 + (4 if flags & 1 else 0) + (4 if flags & 4 else 0)
                width = 4 * sum(bool(flags & flag) for flag in (0x100, 0x200, 0x400, 0x800))
                if offset + count * width > b or samples > 500_000:
                    return None
                if flags & 0x100:
                    for index in range(count):
                        if index % 1000 == 0 and time.monotonic() > deadline:
                            return None
                        file.seek(offset + index * width)
                        ticks += int.from_bytes(file.read(4), "big")
                elif default:
                    ticks += count * default
                elif count:
                    return None
            earliest[track] = min(earliest.get(track, base), base)
            latest[track] = max(latest.get(track, base), base + ticks)
    durations = [(finish - earliest[track]) / scales[track] for track, finish in latest.items()]
    return max(durations, default=0) or None


def _boxes(file, start, end):
    """Walk ISO-BMFF headers by seeking over mdat, never reading media packets."""
    at = start
    while at + 8 <= end:
        file.seek(at)
        size, kind = struct.unpack(">I4s", file.read(8))
        header = 8
        if size == 1:
            raw = file.read(8)
            if len(raw) != 8:
                raise ValueError("Truncated container")
            size, = struct.unpack(">Q", raw)
            header = 16
        elif size == 0:
            size = end - at
        if size < header or at + size > end:
            raise ValueError("Invalid container box")
        yield kind, at + header, at + size
        at += size


def _mp4(path):
    with open(path, "rb") as file:
        end = Path(path).stat().st_size
        file.seek(4)
        if file.read(4) not in (b"ftyp", b"moov", b"wide", b"free", b"mdat"):
            return None
        duration, types = None, set()
        scales, defaults = {}, {}
        for kind, start, stop in _boxes(file, 0, end):
            if kind != b"moov":
                continue
            for atom, begin, finish in _boxes(file, start, stop):
                if atom == b"mvhd":
                    scale, ticks = _clock(file, begin, finish)
                    if scale and ticks:
                        duration = ticks / scale
                elif atom == b"mvex":
                    for child, a, b in _boxes(file, begin, finish):
                        if child == b"trex" and b - a >= 20:
                            file.seek(a + 4)
                            track, _, default = struct.unpack(">III", file.read(12))
                            defaults[track] = default
                elif atom == b"trak":
                    track, track_scale = None, None
                    for child, child_start, child_end in _boxes(file, begin, finish):
                        if child == b"tkhd":
                            file.seek(child_start)
                            raw = file.read(min(24, child_end - child_start))
                            offset = 20 if raw and raw[0] == 1 else 12
                            if len(raw) >= offset + 4:
                                track = int.from_bytes(raw[offset:offset + 4], "big")
                        if child != b"mdia":
                            continue
                        for sub, sub_start, sub_end in _boxes(file, child_start, child_end):
                            if sub == b"hdlr" and sub_end - sub_start >= 12:
                                file.seek(sub_start + 8)
                                types.add(file.read(4))
                            elif sub == b"mdhd":
                                track_scale, _ = _clock(file, sub_start, sub_end)
                    if track is not None and track_scale:
                        scales[track] = track_scale
        if duration is None:
            duration = _fragment_duration(file, end, scales, defaults)
            if duration is None:
                return None
        return {"duration": duration, "has_audio": b"soun" in types, "has_video": b"vide" in types}


def probe(path):
    container = _mp4(path)
    if container is not None:
        return container
    from processing_deadlines import timeout
    result = subprocess.run([
        # Zero means automatic/default analysis, not disabled analysis.
        "ffprobe", "-v", "error", "-analyzeduration", "1000000", "-probesize", "32768",
        "-show_entries", "format=duration:stream=codec_type:stream_disposition=attached_pic",
        "-of", "json", str(path)], capture_output=True, text=True,
        check=True, timeout=timeout(5))
    data = json.loads(result.stdout)
    duration = float(data.get("format", {}).get("duration") or 0)
    streams = data.get("streams", [])
    return {"duration": duration if math.isfinite(duration) and duration > 0 else None,
            "has_audio": any(s.get("codec_type") == "audio" for s in streams),
            "has_video": any(s.get("codec_type") == "video" and not
                             s.get("disposition", {}).get("attached_pic") for s in streams)}
