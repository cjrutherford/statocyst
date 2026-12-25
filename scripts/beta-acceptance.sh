#!/usr/bin/env bash
# Run against sibling checkouts and a disposable local S3 stack.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export STATOCYST_RELAY_REPO="${STATOCYST_RELAY_REPO:-$root/../statocyst-relay}"
export STATOCYST_RELAY_PLUGIN_REPO="${STATOCYST_RELAY_PLUGIN_REPO:-$root/../statocyst-relay-plugin}"
case "${1:-12.4}" in 10.10.7|12.4) ;; *) echo 'Expected 10.10.7 or 12.4' >&2; exit 2;; esac
if [[ -n "$(docker ps -aq --filter label=com.docker.compose.project=s3)" ]]; then
  echo "An existing s3 project is present. Use a clean Docker host." >&2
  exit 1
fi
(cd "$STATOCYST_RELAY_REPO/controlplane" && go test ./internal/web -count=1 -run '^TestBetaJourney$' -v | grep 'PASS: TestBetaJourney')
(cd "$STATOCYST_RELAY_REPO/e2e" && go test -count=1 -run '^TestComplimentaryAccessExpires$' -v | grep 'PASS: TestComplimentaryAccessExpires')
dotnet test "$STATOCYST_RELAY_PLUGIN_REPO"/tests/Jellyfin.Plugin.StatocystRelay.Tests --filter FullyQualifiedName~AccountSignInTests
exec bash "$root/scripts/relay-e2e.sh" "${1:-12.4}"
