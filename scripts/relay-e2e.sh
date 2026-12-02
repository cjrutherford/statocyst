#!/usr/bin/env bash
# Relay end-to-end against the spikes/s3 stack. Usage: scripts/relay-e2e.sh <10.10.7|12.4> [...]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RELAY="${STATOCYST_RELAY_REPO:-$ROOT/../statocyst-relay}"
PLUGIN="${STATOCYST_RELAY_PLUGIN_REPO:-$ROOT/../statocyst-relay-plugin}"
S3="$RELAY/spikes/s3"
export UID_GID="$(id -u):$(id -g)"
cleanup() { (cd "$S3" && docker compose down >/dev/null 2>&1) || true; }
trap cleanup EXIT
for TAG in "${@:?usage: relay-e2e.sh <jellyfin-tag>...}"; do
  export JF_TAG="$TAG"
  case "$TAG" in 10.10*) TFM=net8.0;; *) TFM=net10.0;; esac
  cleanup
  "$S3/run.sh" up
  PDIR="$S3/work-$TAG/jf-config/plugins/StatocystRelay_0.0.1.0"
  cp "$PLUGIN/src/Jellyfin.Plugin.StatocystRelay/bin/Release/$TFM/BouncyCastle.Cryptography.dll" "$PDIR/"
  (cd "$S3" && docker compose restart jellyfin >/dev/null 2>&1)
  (cd "$S3" && docker compose exec -T client /bin-s3/harness -direct http://jellyfin:8096 -swag abcde12345.tunnel.localtest:443 wizard)
  echo "== relay e2e on Jellyfin $TAG"
  (cd "$ROOT" && STATOCYST_RELAY_E2E=1 STATOCYST_RELAY_E2E_MINICA="$S3/pebble/pebble.minica.pem" \
    timeout 300 node_modules/.bin/vitest run --config apps/desktop-electron/vitest.config.ts relay-e2e 2>&1 | tail -25)
  cleanup
done
