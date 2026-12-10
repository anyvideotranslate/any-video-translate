import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from response_diagnostics import install_response_diagnostics


class ResponseDiagnosticsTests(unittest.TestCase):
    def test_every_worker_response_has_identity_and_404_logs_private_existence(self):
        app = FastAPI()

        @app.get("/jobs/{job_id}")
        def missing(job_id):
            raise HTTPException(404, "Not available")

        install_response_diagnostics(app, "worker-fixture", 1)
        with patch("response_diagnostics.object_history", return_value="known"):
            with self.assertLogs("uvicorn.error.translation_worker", level="WARNING") as logs:
                response = TestClient(app).get("/jobs/" + "a" * 32)
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.headers["x-avt-worker-instance-id"], "worker-fixture")
        self.assertIn("1970-01-01", response.headers["x-avt-worker-started-at"])
        self.assertNotIn("x-avt-internal-object-history", response.headers)
        self.assertIn('"ever_existed": true', logs.output[0])

    def test_missing_history_is_unknown_not_false_and_plain_route_404_is_logged(self):
        app = FastAPI()
        install_response_diagnostics(app, "worker-fixture", 1)
        with patch("response_diagnostics.object_history", return_value="not_recorded_may_predate_tracking"):
            with self.assertLogs("uvicorn.error.translation_worker", level="WARNING") as logs:
                TestClient(app).get("/jobs/" + "b" * 32)
        self.assertIn('"ever_existed": null', logs.output[0])
        with self.assertLogs("uvicorn.error.translation_worker", level="WARNING") as logs:
            TestClient(app).get("/missing")
        self.assertIn('"file_job_id": null', logs.output[0])


if __name__ == "__main__":
    unittest.main()
