#!/usr/bin/env bash
# Relay end-to-end against the spikes/s3 stack. Usage: scripts/relay-e2e.sh <10.10.7|12.4> [...]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RELAY="${STATOCYST_RELAY_REPO:-$ROOT/../statocyst-relay}"
PLUGIN="${STATOCYST_RELAY_PLUGIN_REPO:-$ROOT/../statocyst-relay-plugin}"
S3="$RELAY/spikes/s3"
export UID_GID="$(id -u):$(id -g)"
cleanup() {
  if [[ -n "${CID:-}" ]]; then
    docker rm -f "$CID" >/dev/null 2>&1 || true
    CID=""
  fi
  (cd "$S3" && docker compose down >/dev/null 2>&1) || return 1
  if [[ -n "$fixture" ]]; then
    # Only remove the per-run directory created below. Keep developer fixtures intact.
    rm -rf -- "$fixture"
    fixture=""
  fi
}
CID=""
fixture=""
trap cleanup EXIT
for TAG in "${@:?usage: relay-e2e.sh <jellyfin-tag>...}"; do
  case "$TAG" in 10.10.7|12.4) ;; *) echo "Unsupported Jellyfin tag" >&2; exit 2;; esac
  export JF_TAG="$TAG"
  case "$TAG" in 10.10*) TFM=net8.0;; *) TFM=net10.0;; esac
  cleanup
  # Pebble generates a new root per run. Never reuse an old plugin certificate.
  fixture=$(mktemp -d "$S3/work-$TAG.XXXXXXXX")
  export WORK="${fixture##*/}"
  "$S3/run.sh" up
  PDIR="$fixture/jf-config/plugins/StatocystRelay_0.0.1.0"
  cp "$PLUGIN/src/Jellyfin.Plugin.StatocystRelay/bin/Release/$TFM/BouncyCastle.Cryptography.dll" "$PDIR/"
  (cd "$S3" && docker compose restart jellyfin >/dev/null 2>&1)
  (cd "$S3" && docker compose exec -T client /bin-s3/harness -direct http://jellyfin:8096 -swag abcde12345.tunnel.localtest:443 wizard)
  (cd "$S3" && docker compose exec -T client /bin-s3/harness -direct http://jellyfin:8096 -swag abcde12345.tunnel.localtest:443 library)
  echo "== relay e2e on Jellyfin $TAG"
  # The plugin refuses private client addresses behind the broker, so the run sits in a container on the edge
  # network with a public-looking address (203.0.113.x) and also on the inner network for Jellyfin and Pebble.
  CID=$(docker create --user "$UID_GID" --network s3_inner -v "$ROOT:/repo" \
    -v "$S3/pebble/pebble.minica.pem:/pebble.minica.pem:ro" -w /repo \
    -e STATOCYST_RELAY_E2E=1 -e STATOCYST_RELAY_E2E_MINICA=/pebble.minica.pem \
    -e STATOCYST_RELAY_E2E_JF=http://jellyfin:8096 -e STATOCYST_RELAY_E2E_EDGE=203.0.113.10 \
    -e HOME=/tmp node:22 timeout 300 node_modules/.bin/vitest run --config apps/desktop-electron/vitest.config.ts relay-e2e)
  docker network connect --ip 203.0.113.52 s3_edge "$CID"
  docker start -a "$CID" 2>&1 | tee "${E2E_LOG:-/dev/null}" | tail -25
  test "$(docker inspect --format '{{.State.ExitCode}}' "$CID")" = 0
  cleanup
done
