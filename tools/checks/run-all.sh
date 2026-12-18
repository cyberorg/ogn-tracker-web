#!/bin/sh
# F4 harness runner: everything that must pass before a push.
# defs gate (N6) + syntax lint + pure-parser unit tests.
# Runs locally (pre-push hook) and in GitHub Actions (.github/workflows/ci.yml).
# Probes (headless) are NOT part of pre-push — run them only when needed.
# Usage: sh tools/checks/run-all.sh [repo-path]  (default: this repo's root)
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="${1:-$(cd "$DIR/../.." && pwd)}"
echo "== defs check (N6) =="
node "$DIR/defs-check.mjs" "$REPO"
echo "== syntax lint =="
node "$DIR/lint.mjs" "$REPO"
echo "== unit tests (replay parsers) =="
node "$DIR/unit-replay.test.mjs" "$REPO"
echo "== unit tests (compact track transport) =="
node "$DIR/unit-track-transport.test.mjs" "$REPO"
echo "== unit tests (compact live transport) =="
node "$DIR/unit-live-transport.test.mjs" "$REPO"
echo "== unit tests (1 Hz display resampling) =="
php "$DIR/unit-resample.php"
echo "== unit tests (task time zones) =="
node "$DIR/unit-task-time.test.mjs"
echo "== build id =="
node "$DIR/build-id.mjs" check "$REPO"
echo "== unit tests (topographic profile) =="
node "$DIR/unit-profile.test.mjs"
echo "== unit tests (cinematic director) =="
node "$DIR/unit-cine.test.mjs" "$REPO"
echo "== unit tests (service worker fetch routing) =="
node "$DIR/unit-sw.test.mjs"
echo "== competition scoring parity (comp-scoring.js vs ogn-proxy.php) =="
node "$DIR/scoring-parity.test.mjs" "$REPO"
echo "== all checks passed =="
