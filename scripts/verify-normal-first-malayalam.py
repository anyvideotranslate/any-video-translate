"""Exactly one newly authorized different-clip English->Malayalam test; no rerun."""
import importlib.util
import logging
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/normal-first-malayalam"
SOURCE = ROOT / "attached_assets/2_Best_Short_Motivational_Speech_Video_-_24_HOURS_-_1-Minute_M_1791659907997.mp4"

if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING)
    spec = importlib.util.spec_from_file_location(
        "isolated_benchmark", ROOT / "scripts/verify-dubbing-fixed-window-213.py")
    benchmark = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(benchmark)
    benchmark.main(output_directory=OUT, soft_length_policy=True, source_path=SOURCE,
                   source_lang="en", target_lang="ml")
