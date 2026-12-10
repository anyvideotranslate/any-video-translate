#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname "$0")/.."
node scripts/check-worker-layout.mjs

echo "Checking the standalone Android build profile and deployment target..."
python3 - <<'PY'
import json
import tomllib
from pathlib import Path
from urllib.parse import urlparse

def require(condition, message):
    if not condition:
        raise SystemExit(f"Pre-publish configuration error: {message}")

profiles = json.loads(Path("artifacts/blank-expo-app/eas.json").read_text())["build"]
profile = profiles["standalone-test"]
shared = profiles[profile["extends"]]
url = urlparse(profile["env"]["EXPO_PUBLIC_TRANSLATION_API_BASE"])
require(profile["env"]["EXPO_PUBLIC_LOCAL_API_TEST"] == "0", "Standalone build must disable USB relay mode")
require(shared["android"]["buildType"] == "apk", "Standalone profile must produce an APK")
require(url.scheme == "https" and url.hostname and url.hostname not in ("localhost", "127.0.0.1"), "Android API must use HTTPS")
require(not url.hostname.endswith(".replit.dev"), "Do not build an APK against the development domain")
require(url.path == "/api/translation", "Android API base must point to the translation route")
share_module = Path("artifacts/blank-expo-app/modules/share-delivery/android/build.gradle").read_text()
require("versionName" in share_module and "versionCode" in share_module, "The Android sharing module must declare versionName and versionCode for Expo autolinking")
with Path(".replit").open("rb") as file:
    config = tomllib.load(file)
require(config.get("deployment", {}).get("deploymentTarget") == "vm", "Publish target must be an always-on VM (current settings changed; check Publishing settings before republishing)")
PY

echo "Checking API and Android types..."
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/blank-expo-app run typecheck
echo "Checking audio-only content detection and Expo preparation options..."
node --test artifacts/avt-website/tests/media-tracks.test.ts \
  artifacts/blank-expo-app/scripts/media-tracks.test.mjs \
  artifacts/blank-expo-app/scripts/test-previews-audio.mjs

echo "Checking bounded translation startup and error logging..."
pnpm --filter @workspace/scripts exec tsx --test \
  "$PWD/artifacts/blank-expo-app/scripts/test-server-resilience.mjs" \
  "$PWD/artifacts/blank-expo-app/scripts/test-request-deadline.mjs"
NODE_ENV=production pnpm --filter @workspace/scripts exec tsx --test \
  "$PWD/lib/db/test/pool-recovery.test.mjs" \
  "$PWD/artifacts/api-server/test/backend-startup.test.mjs" \
  "$PWD/artifacts/api-server/test/startup-gate.test.mjs"

echo "Checking and building the root website and production routing..."
pnpm --filter @workspace/avt-website run typecheck
PORT=25769 BASE_PATH=/ NODE_ENV=production pnpm --filter @workspace/avt-website run build
node --test artifacts/avt-website/tests/production-routing.test.mjs

echo "Building the production API and Python dependencies..."
NODE_ENV=production pnpm --filter @workspace/api-server run build

echo "Running Python backend regression tests..."
PYTHONDONTWRITEBYTECODE=1 \
PYTHONPATH="$PWD/artifacts/api-server/python-deps:$PWD/services/translation-worker" \
python3 scripts/worker-regression-check.py services/translation-worker
node --test artifacts/api-server/test/starter-grant-recovery.test.mjs
pnpm --filter @workspace/scripts exec tsx --test "$PWD/artifacts/blank-expo-app/scripts/test-translation-errors.mjs"
pnpm --filter @workspace/scripts exec tsx --test "$PWD/artifacts/api-server/test/minute-history.test.mjs"
pnpm --filter @workspace/scripts exec tsx --experimental-test-module-mocks --test \
  "$PWD/artifacts/api-server/test/minutes-http.test.mjs" \
  "$PWD/artifacts/api-server/test/minute-history-service.test.mjs"
pnpm --filter @workspace/scripts exec tsx --test \
  "$PWD/artifacts/api-server/tests/website-pricing.test.mjs" \
  "$PWD/artifacts/api-server/tests/web-checkout-policy.test.mjs" \
  "$PWD/artifacts/blank-expo-app/scripts/minute-packs.test.mjs" \
  "$PWD/artifacts/avt-website/tests/price-format.test.mjs"
pnpm test:published
pnpm --filter @workspace/scripts exec tsx --experimental-test-module-mocks --test \
  "$PWD/artifacts/api-server/test/translation-health.test.mjs"
pnpm --filter @workspace/scripts exec tsx --experimental-test-module-mocks --test \
  "$PWD/artifacts/api-server/test/translation-quota-sql.test.mjs"
AVT_OWNER_TEST_EMAIL='' pnpm --filter @workspace/scripts exec tsx --experimental-test-module-mocks --test \
  "$PWD/artifacts/api-server/test/account-admin-http.test.mjs" \
  "$PWD/artifacts/api-server/test/owner-testing.test.mjs" \
  "$PWD/artifacts/api-server/test/translation-feedback.test.mjs" \
  "$PWD/artifacts/api-server/test/translation-pricing-current.test.mjs" \
  "$PWD/artifacts/api-server/test/purchase-priority.test.mjs" \
  "$PWD/artifacts/api-server/test/trial-limit-alerts.test.mjs" \
  "$PWD/artifacts/api-server/test/owner-alert-configuration.test.mjs" \
  "$PWD/artifacts/api-server/test/translation-proxy-quotes.test.mjs"

# Use separate ephemeral ports so the development workflows can remain running.
read -r api_port worker_port < <(python3 - <<'PY'
import socket

ports = []
listeners = []
for _ in range(2):
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listeners.append(listener)
    ports.append(listener.getsockname()[1])
print(*ports)
for listener in listeners:
    listener.close()
PY
)

db_schema="avt_prepublish_${api_port}_${worker_port}"
db_helper="$PWD/artifacts/api-server/scripts/prepublish-billing-db.mjs"
schema_created=0
public_worker_before=""
public_worker_snapshot_ready=0
log_dir="$(mktemp -d)"
server_pid=""
cleanup() {
  local exit_code=$?
  trap - EXIT
  set +e
  if [[ -n "$server_pid" ]]; then
    kill -TERM "$server_pid" 2>/dev/null || true
    for _ in $(seq 1 20); do
      if ! kill -0 "$server_pid" 2>/dev/null; then
        break
      fi
      sleep 0.1
    done
    kill -KILL "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  if [[ "$schema_created" == 1 ]]; then
    PREPUBLISH_DB_SCHEMA="$db_schema" PGOPTIONS= \
      pnpm --filter @workspace/scripts exec tsx "$db_helper" drop-schema || {
        echo "Failed to remove the isolated prepublish schema $db_schema." >&2
        [[ "$exit_code" != 0 ]] || exit_code=1
      }
  fi
  if [[ "$public_worker_snapshot_ready" == 1 ]]; then
    PREPUBLISH_DB_SCHEMA="$db_schema" PREPUBLISH_EXPECTED_WORKER="$public_worker_before" PGOPTIONS= \
      pnpm --filter @workspace/scripts exec tsx "$db_helper" assert-worker-unchanged || {
        echo "The real billing worker generation changed during prepublish verification." >&2
        [[ "$exit_code" != 0 ]] || exit_code=1
      }
  fi
  rm -rf "$log_dir"
  exit "$exit_code"
}
trap cleanup EXIT

echo "Creating an isolated billing schema for prepublish verification..."
public_worker_before="$(PREPUBLISH_DB_SCHEMA="$db_schema" PGOPTIONS= \
  pnpm --filter @workspace/scripts exec tsx "$db_helper" snapshot-worker)"
public_worker_snapshot_ready=1
PREPUBLISH_DB_SCHEMA="$db_schema" PGOPTIONS= \
  pnpm --filter @workspace/scripts exec tsx "$db_helper" create-schema
schema_created=1
PREPUBLISH_DB_SCHEMA="$db_schema" PGOPTIONS="-c search_path=$db_schema" \
  pnpm --filter @workspace/scripts exec tsx "$db_helper" verify-search-path
PREPUBLISH_DB_SCHEMA="$db_schema" PGOPTIONS="-c search_path=$db_schema" \
  pnpm --filter @workspace/scripts exec tsx --test \
    "$PWD/artifacts/api-server/test/account-deletion-sql.test.mjs" \
    "$PWD/artifacts/api-server/test/runtime-settings-sql.test.mjs"
PREPUBLISH_DB_SCHEMA="$db_schema" PGOPTIONS="-c search_path=$db_schema" AVT_OWNER_TEST_EMAIL='' \
  pnpm --filter @workspace/scripts exec tsx --experimental-test-module-mocks --test \
    "$PWD/artifacts/api-server/test/welcome-minutes-sql.test.mjs"

echo "Starting the production API and its Python worker with an isolated billing search_path..."
PREPUBLISH_DB_SCHEMA="$db_schema" PGOPTIONS="-c search_path=$db_schema" NODE_ENV=production PORT="$api_port" TRANSLATION_BACKEND_PORT="$worker_port" \
  node artifacts/api-server/dist/index.mjs >"$log_dir/server.log" 2>&1 &
server_pid=$!

ready=0
# Allow the worker's bounded 180-second cold start plus account/billing setup.
# Use elapsed time, not a poll count, because each curl also consumes time.
startup_deadline=$((SECONDS + 240))
while (( SECONDS < startup_deadline )); do
  # The Python worker becomes healthy before the API finishes its account-policy
  # and billing startup checks. Both listeners must be ready for the smoke test.
  if curl --silent --fail --max-time 2 "http://127.0.0.1:$worker_port/health" >"$log_dir/health.json" &&
     curl --silent --fail --max-time 2 "http://127.0.0.1:$api_port/api/healthz" >"$log_dir/api-health.json" &&
     python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("ready") is True else 1)' "$log_dir/api-health.json"; then
    ready=1
    break
  fi
  if ! kill -0 "$server_pid" 2>/dev/null; then
    break
  fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  echo "Production server did not become ready. Recent output:" >&2
  tail -n 35 "$log_dir/server.log" >&2
  exit 1
fi

echo "Checking worker health and authenticated API fail-closed behavior..."
PREPUBLISH_API_PORT="$api_port" PREPUBLISH_WORKER_PORT="$worker_port" python3 - <<'PY'
import json
import os
from urllib.error import HTTPError
from urllib.request import Request, urlopen

base = f"http://127.0.0.1:{os.environ['PREPUBLISH_API_PORT']}"

def call(path, method="GET"):
    with urlopen(Request(base + path, method=method,
                         headers={"X-Billing-Unit-Version": "2"}), timeout=5) as response:
        return response.status, json.load(response)

status, health = call("/api/healthz")
assert status == 200 and health["status"] == "ok", "API is not ready"
status, health = call("/api/translation/health")
assert status == 200 and health["status"] == "ok", "Public translation health is not ready"
status, settings = call("/api/credits/settings")
assert status == 200 and isinstance(settings.get("welcomeMinutes"), int), "Welcome configuration is not ready"
status, pricing = call("/api/pricing")
assert status == 200 and isinstance(pricing, dict), "Website display prices are not ready"
worker_base = f"http://127.0.0.1:{os.environ['PREPUBLISH_WORKER_PORT']}"
with urlopen(worker_base + "/health", timeout=5) as response:
    health = json.load(response)
assert status == 200 and health["ffmpeg_installed"], "FFmpeg is not ready"
assert health["api_keys"] and all(health["api_keys"].values()), "Provider Secrets are missing"
for path, method in (
    ("/api/translation/upload-intents", "POST"),
    ("/api/translation/jobs", "POST"),
    ("/api/credits", "GET"),
):
    try:
        call(path, method)
    except HTTPError as error:
        assert error.code == 401, f"{path} did not require Clerk auth: HTTP {error.code}"
    else:
        raise AssertionError(f"{path} unexpectedly allowed an unauthenticated request")
PY

echo "Verifying and building the frozen preparation, trial-limit and alert release..."
node scripts/check-preparation-release.mjs
node scripts/build-billing-release.mjs seconds --verify-preparations
git diff --check
echo "Pre-publish checks passed. This does not test the published server, paid providers, or Android device behavior."
echo "After publishing, refresh deployment metadata and run pnpm check:published --metadata <snapshot.json> (see scripts/POSTPUBLISH.md)."