"""Shaped advances from libass's HarfBuzz dependency, in ASS font-size units."""
import ctypes as C
from functools import lru_cache
from pathlib import Path

HB = C.CDLL("libharfbuzz.so.0")
def signature(name, result, args):
    function = getattr(HB, name)
    function.restype, function.argtypes = result, args
    return function

P, I, U = C.c_void_p, C.c_int, C.c_uint
blob_create = signature("hb_blob_create_from_file", P, [C.c_char_p])
face_create = signature("hb_face_create", P, [P, U])
font_create = signature("hb_font_create", P, [P])
font_funcs = signature("hb_ot_font_set_funcs", None, [P])
face_upem = signature("hb_face_get_upem", U, [P])
font_scale = signature("hb_font_set_scale", None, [P, I, I])
buffer_create = signature("hb_buffer_create", P, [])
buffer_add = signature("hb_buffer_add_utf8", None, [P, C.c_char_p, I, U, I])
buffer_guess = signature("hb_buffer_guess_segment_properties", None, [P])
shape = signature("hb_shape", None, [P, P, P, U])
buffer_destroy = signature("hb_buffer_destroy", None, [P])
blob_destroy = signature("hb_blob_destroy", None, [P])
face_destroy = signature("hb_face_destroy", None, [P])

class Extents(C.Structure):
    _fields_ = [("ascender", I), ("descender", I), ("line_gap", I), ("reserved", I * 9)]
class Position(C.Structure):
    _fields_ = [("x_advance", I), ("y_advance", I), ("x_offset", I), ("y_offset", I), ("reserved", U)]
positions = signature("hb_buffer_get_glyph_positions", C.POINTER(Position), [P, C.POINTER(U)])
extents = signature("hb_font_get_h_extents", I, [P, C.POINTER(Extents)])

@lru_cache(maxsize=32)
def font_metrics(family):
    directory = Path(__file__).with_name("fonts")
    prefix = family.replace(" ", "")
    index = 0
    if prefix.startswith("NotoSansCJK"):
        path = directory / "NotoSansCJK-Regular.ttc"
        index = {"Noto Sans CJK JP": 0, "Noto Sans CJK KR": 1, "Noto Sans CJK SC": 2, "Noto Sans CJK TC": 3}.get(family, 2)
    else:
        candidates = [path for path in directory.glob("*.ttf")
                      if path.name.split("[")[0].split("-")[0].removesuffix(".ttf") == prefix]
        if not candidates:
            raise RuntimeError(f"Subtitle font metrics unavailable: {family}")
        path = candidates[0]
    blob = blob_create(str(path).encode())
    face = face_create(blob, index)
    font = font_create(face)
    font_funcs(font)
    units = face_upem(face)
    font_scale(font, units, units)
    metrics = Extents()
    if not extents(font, C.byref(metrics)):
        raise RuntimeError("Subtitle font height unavailable")
    height = metrics.ascender - metrics.descender
    face_destroy(face)
    blob_destroy(blob)
    return font, max(1, height)

@lru_cache(maxsize=4096)
def shaped_width(family, text):
    font, height = font_metrics(family)
    buffer = buffer_create()
    try:
        encoded = text.encode("utf-8")
        buffer_add(buffer, encoded, len(encoded), 0, len(encoded))
        buffer_guess(buffer)
        shape(font, buffer, None, 0)
        count = U()
        glyphs = positions(buffer, C.byref(count))
        return abs(sum(glyphs[i].x_advance for i in range(count.value))) / height
    finally:
        buffer_destroy(buffer)
