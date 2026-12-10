"""The ONE paid grouped-mini test authorized by the creator; no rerun/resume."""
from pathlib import Path
import importlib.util
import logging

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/grouped-mini-213"

if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING)
    spec = importlib.util.spec_from_file_location(
        "isolated_benchmark", ROOT / "scripts/verify-dubbing-fixed-window-213.py")
    benchmark = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(benchmark)
    benchmark.main(output_directory=OUT, soft_length_policy=True)
