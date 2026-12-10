"""Run worker regressions with named progress and a bounded diagnostic timeout."""
import faulthandler
from pathlib import Path
import sys
import unittest

root = Path(sys.argv[1] if len(sys.argv) > 1 else "services/translation-worker").resolve()
sys.path.insert(0, str(root))
# A hung mock or native dependency must report its stack, not freeze publishing.
faulthandler.dump_traceback_later(180, exit=True)
try:
    suite = unittest.defaultTestLoader.discover(str(root), pattern="test_*.py")
    result = unittest.TextTestRunner(verbosity=2).run(suite)
finally:
    faulthandler.cancel_dump_traceback_later()
raise SystemExit(0 if result.wasSuccessful() else 1)
