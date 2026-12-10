"""Run worker tests with a hard network deny: free checks cannot spend money."""
from pathlib import Path
import os
import socket
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
os.environ["TRANSLATION_V2_ENABLED"] = "false"


def denied(*args, **kwargs):
    raise AssertionError("Network access forbidden during free dubbing verification")


socket.socket.connect = denied
socket.socket.connect_ex = denied
socket.create_connection = denied
pattern = sys.argv[1] if len(sys.argv) > 1 else "test*.py"
suite = unittest.defaultTestLoader.discover(str(ROOT / "services/translation-worker"), pattern=pattern)
result = unittest.TextTestRunner(verbosity=2).run(suite)
raise SystemExit(not result.wasSuccessful())
