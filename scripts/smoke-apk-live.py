"""Release gate: inspect the finished APK and test the server it actually targets.

Usage: python3 scripts/smoke-apk-live.py APK TEN_SECOND_CLIP OUTPUT DEPLOYMENT_METADATA
DEPLOYMENT_METADATA must be freshly obtained with getDeploymentInfo().
No credentials, session tokens or signed URLs are written to the evidence.
"""
import hashlib
import importlib.util
import json
import sys
from pathlib import Path
from urllib.parse import urlparse
from zipfile import ZipFile


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


def main(apk_path, source, output, metadata_path):
    output.mkdir(parents=True, exist_ok=True)
    gate = output / "apk-handoff-gate.json"
    # Failed metadata/APK validation must also invalidate an older pass.
    if gate.exists():
        gate.unlink()
    metadata = json.loads(metadata_path.read_text())
    assert metadata["success"] and metadata["isDeployed"] and metadata["hasSuccessfulBuild"]
    assert metadata["visibility"] == "public", "The APK's live API must be publicly reachable"
    origin = metadata["primaryUrl"].rstrip("/")
    manifest = module("apk_inspector", "scripts/inspect-android-apk.py").inspect_apk(apk_path)
    assert manifest["package"] == "com.anyvideotranslate.app"
    assert manifest["versionCode"] >= 19
    with ZipFile(apk_path) as archive:
        config = json.loads(archive.read("assets/app.config"))
        bundle = archive.read("assets/index.android.bundle")
    extra = config["extra"]
    api = extra["translationApiBase"]
    assert api == origin + "/api/translation", "APK manifest and verified live deployment disagree"
    assert not extra.get("unpublishedTestBuild"), "This gate requires the live-server APK"
    assert extra["clerkPublishableKey"].startswith("pk_live_"), "APK uses non-production Clerk"
    assert extra["clerkProxyUrl"] == origin + "/api/__clerk"
    assert api.encode() in bundle or api.encode("utf-16-le") in bundle, "Compiled API target is unverified"
    forbidden = {
        "android.permission.CAMERA", "android.permission.RECORD_AUDIO",
        "android.permission.ACCESS_FINE_LOCATION", "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.SYSTEM_ALERT_WINDOW", "android.permission.READ_MEDIA_IMAGES",
        "android.permission.READ_MEDIA_VIDEO", "android.permission.READ_MEDIA_AUDIO",
        "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE",
    }
    assert not forbidden & {p["name"] for p in manifest["permissions"]}
    module("live_smoke", "scripts/live-published-flow-verification.py").main(origin, source, output)
    report = json.loads((output / "report.json").read_text())
    assert report["completed"] and report["language_count"] >= 50
    gate.write_text(json.dumps({
        "passed": True, "apk_sha256": hashlib.file_digest(apk_path.open("rb"), "sha256").hexdigest(),
        "build_number": manifest["versionCode"], "origin": origin,
        "production_clerk": True, "smoke": report,
        "physical_android_google_sign_in_verified": False,
    }, indent=2))
    print("APK_HANDOFF_GATE_PASSED", manifest["versionCode"], origin)


if __name__ == "__main__":
    main(*(Path(value) for value in sys.argv[1:]))
