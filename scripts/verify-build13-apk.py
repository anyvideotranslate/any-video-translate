"""Inspect the finished artifact, not just Expo's intended configuration."""
import importlib.util
import json
import sys
from pathlib import Path
from zipfile import ZipFile

build_number = int(sys.argv[1]) if len(sys.argv) > 1 else 13
root = Path(f"generated-artifacts/build{build_number}")
apk_path = root / f"any-video-translate-v1.0.3-build{build_number}-test.apk"
spec = importlib.util.spec_from_file_location("inspect_apk", "scripts/inspect-android-apk.py")
inspector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inspector)
manifest = inspector.inspect_apk(apk_path)
with ZipFile(apk_path) as archive:
    config = json.loads(archive.read("assets/app.config"))
    bundle = archive.read("assets/index.android.bundle")
profile = json.loads(Path("artifacts/blank-expo-app/eas.json").read_text())["build"]["final-unpublished-test"]
extra = config["extra"]
excluded = {
    "android.permission.CAMERA", "android.permission.USE_BIOMETRIC",
    "android.permission.USE_FINGERPRINT", "android.permission.RECORD_AUDIO",
    "android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.SYSTEM_ALERT_WINDOW", "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE", "android.permission.READ_MEDIA_AUDIO",
    "android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_MEDIA_VISUAL_USER_SELECTED", "android.permission.VIBRATE",
}
permissions = {p["name"] for p in manifest["permissions"]}
checks = {
    "version": manifest["versionName"] == "1.0.3",
    "build_number": manifest["versionCode"] == build_number,
    "package": manifest["package"] == "com.anyvideotranslate.app",
    "unpublished_test_build": extra.get("unpublishedTestBuild") is True,
    "manifest_test_api": extra.get("translationApiBase") == profile["env"]["EXPO_PUBLIC_TRANSLATION_API_BASE"],
    "bundled_test_api": profile["env"]["EXPO_PUBLIC_TRANSLATION_API_BASE"].encode() in bundle,
    "development_auth": extra.get("clerkPublishableKey", "").startswith("pk_test_"),
    "no_production_auth_proxy": not extra.get("clerkProxyUrl"),
    "source_correction_wording": b"Choose the correct language" in bundle,
    "endpoint_specific_errors": b"POST /api/translation/previews/:id/prepare" in bundle,
    "latin_american_group": b"Latin American" in bundle,
    "removed_old_upload_text": b"Max upload:" not in bundle,
    "settings_build_label": b"build " in bundle,
    "permissions_clean": not permissions.intersection(excluded),
}
if build_number == 14:
    checks.update({
        "top_up_wording": b"Not enough minutes. Top up to continue." in bundle,
        "no_change_selection_link": b"home-change-selection" not in bundle,
    })
if build_number >= 15:
    checks.update({
        "inline_shortfall_wording": b" more needed). " in bundle and b"Top up" in bundle,
        "no_change_selection_link": b"home-change-selection" not in bundle,
        "sign_in_deadline_wording": b"Sign-in didn't finish. Please try again." in bundle,
        "logout_barrier": b"sign_out_cleanup" in bundle,
        "welcome_description_removed": b"Your free minutes and videos are saved in your account." not in bundle,
        "zero_guest_popup": b"No free minutes left. Sign up and buy minutes to continue." in bundle,
        "copy_transcript": b"Copy transcript" in bundle and b"Copied" in bundle,
    })
    with ZipFile(apk_path) as archive:
        checks["native_clipboard_module"] = any(
            b"Lexpo/modules/clipboard/ClipboardModule;" in archive.read(name)
            for name in archive.namelist() if name.startswith("classes") and name.endswith(".dex")
        )
if build_number >= 16:
    checks.update({
        "background_upload_progress": b"Uploading" in bundle,
        "language_check_label": any("Checking language…".encode(encoding) in bundle
                                    for encoding in ("utf-8", "utf-16le")),
        "manual_source_confirmation": b"Choose the spoken language" in bundle,
        "repricing_consent": b"Accept new cost" in bundle,
        "friendly_save_failure": b"Could not save the file." in bundle,
    })
    with ZipFile(apk_path) as archive:
        native = b"".join(archive.read(name) for name in archive.namelist()
                          if name.startswith("classes") and name.endswith(".dex"))
    checks.update({
        "native_mediastore_save": b"saveFile" in native and b"MediaStore$Downloads" in native
                                 and b"MediaStore$Video$Media" in native,
        "native_completed_save_messages": b"Saved to Gallery" in native and b"Saved to Downloads" in native,
        "native_pending_write_protocol": b"is_pending" in native and b"relative_path" in native,
    })
if build_number >= 17:
    # Build 17 intentionally replaces the old zero-balance-only popup copy.
    checks.pop("zero_guest_popup", None)
    def bundled(text):
        return any(text.encode(encoding) in bundle for encoding in ("utf-8", "utf-16le"))
    checks.update({
        "guest_actual_balance_popup": bundled("free minutes left. Top up to continue." if build_number >= 18 else "free minutes left. Sign up to top up."),
        "diagnostics_share_action": bundled(f"Share build {build_number} diagnostics"),
        "diagnostics_local_log": bundled("avt.translation-diagnostics.v1"),
        "diagnostics_request_correlation": bundled("X-AVT-Client-Request-ID"),
        "diagnostics_server_and_worker_identity": all(bundled(name) for name in (
            "x-avt-server-instance-id", "x-avt-server-started-at",
            "x-avt-worker-instance-id", "x-avt-worker-started-at")),
        "bounded_request_waits": bundled("RequestTimeoutError"),
        "specific_missing_preparation_guard": bundled("missingPreparation") and bundled("Prepared file expired."),
    })
if build_number >= 18:
    checks.update({
        "fresh_export_access": bundled("This file link isn't valid. Refresh your Library and try again."),
        "honest_server_unreachable_message": bundled("Can't reach the server. Check your connection and try again."),
        "explicit_24_hour_expiry": bundled("This file has expired after 24 hours."),
        "legacy_settings_panel_unbundled": not bundled("Off · Coming soon"),
        "no_ambiguous_download_expiry": not bundled("It may have expired, or your connection may have stopped."),
        "native_legacy_download_transport": b"downloadResumableStartAsync" in native
                                            and b"downloadResumablePauseAsync" in native,
    })
result = json.loads((root / "result.json").read_text())
evidence = {"apk": manifest, "checks": checks, "apkUrl": result["apkUrl"], "physicalAndroidVerification": False}
(root / "apk-checks.json").write_text(json.dumps(evidence, indent=2))
print(json.dumps(evidence, indent=2))
assert all(checks.values()), "Finished APK inspection failed"
