import os
import unittest
from pathlib import Path
from unittest import mock

import fault_injection

STAGING = {"APP_ENV": "staging", "GOOGLE_CLOUD_PROJECT": "any-video-translator",
           "K_SERVICE": "avt-worker-staging"}
MARKED = "avt-fault-exit-dubbing.mp4"


class FaultInjectionTests(unittest.TestCase):
    def _exits(self, env, stage="dubbing", filename=MARKED):
        with mock.patch.dict(os.environ, env, clear=True), \
             mock.patch.object(fault_injection.os, "_exit") as hard_exit:
            fault_injection.maybe_exit(stage, filename)
        return hard_exit.called

    def test_exits_only_for_marked_staging_job(self):
        self.assertTrue(self._exits(STAGING))
        self.assertFalse(self._exits(STAGING, filename="clip.mp4"))
        self.assertFalse(self._exits(STAGING, stage="mixing"))

    def test_every_gate_is_required(self):
        for key, production in (("APP_ENV", "production"), ("GOOGLE_CLOUD_PROJECT", "avt-prod-avt"),
                                ("K_SERVICE", "avt-worker-prod")):
            self.assertFalse(self._exits({**STAGING, key: production}), key)
            self.assertFalse(self._exits({k: v for k, v in STAGING.items() if k != key}), key)

    def test_production_workflow_never_declares_staging(self):
        workflow = Path(__file__).parents[2] / ".github/workflows/deploy-production.yml"
        self.assertNotIn("APP_ENV=staging", workflow.read_text())


if __name__ == "__main__":
    unittest.main()
