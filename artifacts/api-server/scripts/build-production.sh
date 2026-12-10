#!/usr/bin/env bash
set -euo pipefail

if [ "${NODE_ENV:-}" != "production" ]; then
  exit 0
fi

# Replit's Python runtime has no writable system site-packages. Install into
# the artifact's build output, which is shipped with the production service.
uv pip install --target python-deps \
  --python "$(command -v python3)" \
  -r ../../services/translation-worker/requirements.txt