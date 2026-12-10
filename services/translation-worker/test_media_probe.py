import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from media_probe import probe


class MediaProbeTests(unittest.TestCase):
    def test_real_fragmented_and_regular_containers_need_no_packet_probe(self):
        with tempfile.TemporaryDirectory() as root:
            for fragmented in (False, True):
                file = Path(root) / "voice.mp4"
                args = ["ffmpeg", "-v", "error", "-nostdin", "-y", "-f", "lavfi",
                        "-i", "sine=duration=2", "-c:a", "aac"]
                if fragmented:
                    args += ["-movflags", "frag_keyframe+empty_moov"]
                subprocess.run(args + [str(file)], check=True, capture_output=True, timeout=15)
                expected = json.loads(subprocess.check_output([
                    "ffprobe", "-v", "error", "-show_entries", "format=duration",
                    "-of", "json", str(file)], timeout=15))["format"]["duration"]
                with patch("media_probe.subprocess.run", side_effect=AssertionError("No packet analysis allowed")):
                    result = probe(file)
                self.assertAlmostEqual(result["duration"], float(expected), delta=0.03)
                self.assertTrue(result["has_audio"])
                self.assertFalse(result["has_video"])

    def test_fragmented_video_and_audio_duration_matches_independent_demuxer(self):
        with tempfile.TemporaryDirectory() as root:
            file = Path(root) / "video.mp4"
            subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i",
                            "color=s=32x32:d=3:r=25", "-f", "lavfi", "-i", "sine=duration=3",
                            "-c:v", "libx264", "-g", "25", "-c:a", "aac", "-movflags",
                            "frag_keyframe+empty_moov+default_base_moof", str(file)],
                           check=True, capture_output=True, timeout=15)
            expected = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-show_entries", "format=duration",
                "-of", "json", str(file)], timeout=15))["format"]["duration"]
            with patch("media_probe.subprocess.run", side_effect=AssertionError("No packet analysis allowed")):
                result = probe(file)
            self.assertAlmostEqual(result["duration"], float(expected), delta=0.03)
            self.assertTrue(result["has_audio"])
            self.assertTrue(result["has_video"])


if __name__ == "__main__":
    unittest.main()
