"""UTF-8 captions from final, placed dialogue; libass shapes RTL and script text."""
import unicodedata
from pathlib import Path

FONT_DIR = Path(__file__).with_name("fonts")
RTL = {"ar", "ur", "fa", "he", "ps", "sd", "ks", "yi"}
FONTS = {
    "ta":"Noto Sans Tamil", "hi":"Noto Sans Devanagari", "mr":"Noto Sans Devanagari",
    "ne":"Noto Sans Devanagari", "kok":"Noto Sans Devanagari", "mai":"Noto Sans Devanagari",
    "sa":"Noto Sans Devanagari", "doi":"Noto Sans Devanagari", "brx":"Noto Sans Devanagari",
    "bn":"Noto Sans Bengali", "as":"Noto Sans Bengali", "te":"Noto Sans Telugu",
    "ml":"Noto Sans Malayalam", "kn":"Noto Sans Kannada", "gu":"Noto Sans Gujarati",
    "pa":"Noto Sans Gurmukhi", "or":"Noto Sans Oriya", "ar":"Noto Sans Arabic",
    "ur":"Noto Nastaliq Urdu", "ks":"Noto Nastaliq Urdu", "fa":"Noto Sans Arabic",
    "sd":"Noto Sans Arabic", "ps":"Noto Sans Arabic", "he":"Noto Sans Hebrew",
    "yi":"Noto Sans Hebrew", "am":"Noto Sans Ethiopic", "zh":"Noto Sans CJK SC",
    "ja":"Noto Sans CJK JP", "yue":"Noto Sans CJK TC", "ko":"Noto Sans CJK KR", "si":"Noto Sans Sinhala",
    "my":"Noto Sans Myanmar", "km":"Noto Sans Khmer", "lo":"Noto Sans Lao",
    "th":"Noto Sans Thai", "bo":"Noto Serif Tibetan", "sat":"Noto Sans Ol Chiki",
    "mni":"Noto Sans Meetei Mayek", "hy":"Noto Sans Armenian", "ka":"Noto Sans Georgian",
}

# libass measures the entire font ascender/descender box, not visible letters.
# Noto's generous script metrics made nominal 6% text render at only 2–3%.
# Normalize before wrapping; sample sprites use this exact same renderer.
FONT_HEIGHT_SCALE = {
    "Noto Sans": 2.1, "Noto Sans Devanagari": 2.1,
    "Noto Sans Tamil": 1.65, "Noto Sans Kannada": 1.65,
    "Noto Sans Arabic": 2.7, "Noto Nastaliq Urdu": 2.8,
}

def display_size(stream):
    """FFmpeg autorotation and browser metadata must use the same geometry."""
    rotation = next((item.get("rotation", 0) for item in stream.get("side_data_list", [])
                     if "rotation" in item), stream.get("tags", {}).get("rotate", 0))
    width, height = stream["width"], stream["height"]
    return (height, width) if round(float(rotation or 0)) % 180 == 90 else (width, height)


def width(text):
    # Indic glyphs can be much wider than Latin despite an EAW value of "N".
    # Conservative widths avoid clipping Tamil/Malayalam at phone sizes.
    return sum(0 if unicodedata.combining(c) else
               2 if unicodedata.east_asian_width(c) in {"W", "F"} or 0x0900 <= ord(c) <= 0x0DFF else
               1 for c in text)


def wrap(text, limit=36, measure=None):
    measure = measure or width
    text = " ".join(text.split())
    lines, current = [], ""
    units = text.split(" ") if " " in text else list(text)
    separator = " " if " " in text else ""
    for unit in units:
        candidate = current + (separator if current else "") + unit
        if current and measure(candidate) > limit:
            lines.append(current)
            current = unit
        else:
            current = candidate
        # Break an overlong token only at caption line boundaries, without
        # introducing artificial spaces inside names or unspaced scripts.
        while measure(current) > limit:
            cut = 1
            while cut < len(current) and (measure(current[:cut+1]) <= limit
                    or unicodedata.category(current[cut]).startswith("M")):
                cut += 1
            if cut == len(current):
                break
            lines.append(current[:cut])
            current = current[cut:]
    if current:
        lines.append(current)
    return lines


def cues(transcript, subtitles_only=False, media_duration=None, line_limit=36, measure=None):
    # Combine short adjacent utterances only when speaker identity is known and
    # the result still fits one two-line caption. Repeated words are retained.
    segments = []
    for item in transcript:
        timing = item if subtitles_only else item.get("timing", item)
        start, end = max(0.0, timing["start"]), timing["end"]
        if end <= start or not item.get("text", "").strip():
            continue
        speaker = item.get("speaker", item.get("speaker_id"))
        text = " ".join(item["text"].split())
        previous = segments[-1] if segments else None
        if (previous and speaker is not None and previous["speaker"] == speaker
                and 0 <= start - previous["end"] <= .25
                and end - start < 1 and previous["end"] - previous["start"] < 1
                and len(wrap(previous["text"] + " " + text, line_limit, measure)) <= 2):
            previous.update(end=end, text=previous["text"] + " " + text)
        else:
            segments.append({"start": start, "end": end, "text": text, "speaker": speaker})
    result = []
    for item in sorted(segments, key=lambda row: row["start"]):
        start, end = item["start"], item["end"]
        lines = wrap(item["text"], line_limit, measure)
        pages = [lines[i:i+2] for i in range(0, len(lines), 2)]
        weights = [max(1, sum(len(line) for line in page)) for page in pages]
        total, cursor = sum(weights), start
        for i, page in enumerate(pages):
            stop = end if i == len(pages)-1 else cursor + (end-start)*weights[i]/total
            result.append({"start": cursor, "end": stop, "text": "\n".join(page)})
            cursor = stop
    # A cue may borrow only the following empty gap, never the next cue's
    # speech window. Crowded captions remain short rather than overlap.
    for i, cue in enumerate(result):
        if i:
            cue["start"] = max(cue["start"], result[i-1]["end"])
        boundary = result[i+1]["start"] if i+1 < len(result) else (media_duration if media_duration is not None else cue["end"])
        cue["end"] = max(cue["start"] + .001, min(max(cue["end"], cue["start"] + 1), boundary))
    return result


def stamp(seconds, separator="."):
    milliseconds = max(0, round(seconds * 1000))
    hours, rest = divmod(milliseconds, 3600000)
    minutes, rest = divmod(rest, 60000)
    seconds, ms = divmod(rest, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}{separator}{ms:03d}"


def ass_stamp(seconds):
    return stamp(seconds)[1:-1]


def style_geometry(frame_size, position="bottom", size="medium", language="en"):
    if position not in {"bottom", "middle"} or size not in {"small", "medium", "large"}:
        raise ValueError("Choose a valid subtitle position and size.")
    canvas_height = max(1, round(1920 * frame_size[1] / frame_size[0]))
    font = FONTS.get(language.split("-")[0], "Noto Sans")
    # A floor in actual output pixels, not ASS canvas units. No maximum/clamp:
    # Large must keep growing independently of the width/wrapping budget.
    font_size = round(canvas_height * max({"small": .035, "medium": .045, "large": .060}[size],
                                        12 / max(1, frame_size[1]))
                      * FONT_HEIGHT_SCALE.get(font, 1.9))
    return canvas_height, max(12, font_size), max(6, int(1740 / (max(12, font_size) * .5)))


def write_captions(directory, transcript, language, subtitles_only=False, frame_size=(1920, 1080), media_duration=None,
                   position="bottom", size="medium"):
    canvas_height, font_size, line_limit = style_geometry(frame_size, position, size, language)
    code = language.split("-")[0]
    from subtitle_metrics import shaped_width
    font = FONTS.get(code, "Noto Sans")
    # Use shaped advances, not character counts. Reserve box/overhang space;
    # never shrink the chosen font to fit. Longer text becomes another cue.
    pages = cues(transcript, subtitles_only, media_duration,
                 max(font_size, 1740 - font_size * .3),
                 lambda text: shaped_width(font, text) * font_size)
    vtt = "WEBVTT\n\n"
    srt = ""
    for i, cue in enumerate(pages, 1):
        # Escape VTT markup but retain Unicode tone marks and native scripts.
        text = cue["text"].replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        vtt += f'{i}\n{stamp(cue["start"])} --> {stamp(cue["end"])}\n{text}\n\n'
        srt += f'{i}\n{stamp(cue["start"], ",")} --> {stamp(cue["end"], ",")}\n{cue["text"]}\n\n'
    font = FONTS.get(code, "Noto Sans")
    # Preserve the video's aspect ratio. A fixed landscape ASS canvas clips
    # wide Indic glyphs on portrait uploads even when the line count is two.
    ass = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: {canvas_height}
ScaledBorderAndShadow: yes
WrapStyle: 2
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Default,{font},{font_size},&H00FFFFFF,&H00FFFFFF,&H80000000,&H80000000,0,0,0,0,100,100,0,0,3,{max(3, round(font_size*.12))},0,{5 if position == "middle" else 2},90,90,{round(canvas_height*.045)},1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
"""
    for cue in pages:
        text = cue["text"].replace("\\", "＼").replace("{", "｛").replace("}", "｝").replace("\n", "\\N")
        if code in RTL:
            text = "\u200f" + text
        ass += f'Dialogue: 0,{ass_stamp(cue["start"])},{ass_stamp(cue["end"])},Default,,0,0,0,,{text}\n'
    for name, text in [("captions.vtt", vtt), ("subtitles.srt", srt), ("captions.ass", ass)]:
        (directory / name).write_text(text, encoding="utf-8")


def burn_filter(directory):
    def escape(path):
        return str(path.resolve()).replace("\\", "\\\\").replace(":", "\\:").replace("'", "'\\''")
    return f"ass=filename='{escape(directory / 'captions.ass')}':fontsdir='{escape(FONT_DIR)}'"
